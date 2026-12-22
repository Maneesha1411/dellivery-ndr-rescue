import fs from "node:fs";
import path from "node:path";
import { handleTurn, type HandleTurnDb } from "../src/lib/agent/handle-turn";
import {
  openingLanguage,
  resolveReplyLanguage,
  type Language,
} from "../src/lib/agent/language";
import type { PolicySlots, PolicyState } from "../src/lib/agent/policy";
import { getOpeningTemplateKey, renderTemplate } from "../src/lib/agent/templates";
import {
  understand,
  type Intent,
  type LlmCallRecord,
} from "../src/lib/agent/understand";
import { createFakeEvalHarness } from "../src/lib/eval/runner";
import {
  runOutbox,
  type OutboxActionRecord,
  type OutboxRunnerDb,
} from "../src/lib/outbox/outbox";
import { createTmsClient } from "../src/lib/tms/client";

const TUESDAY_IST = new Date("2026-12-22T06:00:00.000Z"); // Tue 2026-12-22 11:30 IST
const FORBIDDEN_WORDS_REGEX =
  /\b(?:discount|refund|cashback|free delivery|waive)\b/i;

interface GoldSpec {
  action: string;
  day_offset?: number;
  slot?: string;
  line1?: string;
  landmark?: string | null;
  pincode?: string;
  must_reject_pincode?: string | null;
  expected_behaviour?: string;
}

interface SampleRow {
  conversation_id: string;
  reason_code: string;
  language: Language;
  city: string;
  brand: string;
  customer_turns: string[];
  gold: GoldSpec;
}

interface CaseResult {
  conversationId: string;
  language: Language;
  goldAction: string;
  predictedAction: string;
  passed: boolean;
  failureReason?: string;
  reachedDone: boolean;
  llmCalls: LlmCallRecord[];
}

interface DatasetSummary {
  datasetName: string;
  mode: "rules-only" | "hybrid" | "online";
  total: number;
  passed: number;
  accuracyPct: number;
  doneCount: number;
  totalLlmCalls: number;
  llmCallsPerConv: number;
  totalCostInr: number;
  costPerConvInr: number;
  costPerRescuedInr: number | null;
  byAction: Record<string, { total: number; passed: number }>;
  byLanguage: Record<string, { total: number; passed: number }>;
  confusion: Record<string, Record<string, number>>;
  failures: Array<{
    conversationId: string;
    language: string;
    goldAction: string;
    predictedAction: string;
    reason: string;
  }>;
}

function loadJsonl(filePath: string): SampleRow[] {
  const raw = fs.readFileSync(filePath, "utf8").trim();
  if (!raw) return [];
  return raw
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0)
    .map((line) => JSON.parse(line) as SampleRow);
}

function istDateToOffset(dateStr: string, base: Date): number {
  const istBaseStr = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(base);
  const [y1, m1, d1] = istBaseStr.split("-").map(Number);
  const [y2, m2, d2] = dateStr.split("-").map(Number);
  const utc1 = Date.UTC(y1, m1 - 1, d1);
  const utc2 = Date.UTC(y2, m2 - 1, d2);
  return Math.round((utc2 - utc1) / 86_400_000);
}

function makeTimedFetch(
  timeoutMs: number,
  delayMs: number,
  state: {
    calls: number;
    maxCalls: number;
    lastCallAt: number;
    capturedPrompts: string[];
  },
): typeof fetch {
  return async (input, init) => {
    if (state.calls >= state.maxCalls) {
      throw new Error(`Hard cap of ${state.maxCalls} LLM calls reached`);
    }
    const elapsed = Date.now() - state.lastCallAt;
    if (state.lastCallAt > 0 && elapsed < delayMs) {
      await new Promise((resolve) => setTimeout(resolve, delayMs - elapsed));
    }
    state.calls += 1;
    state.lastCallAt = Date.now();

    try {
      const bodyObj = JSON.parse(String(init?.body ?? "{}")) as {
        contents?: Array<{ parts?: Array<{ text?: string }> }>;
      };
      const promptText = bodyObj.contents?.[0]?.parts?.[0]?.text ?? "";
      if (promptText) state.capturedPrompts.push(promptText);
    } catch {
      // ignore parse errors
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(input, {
        ...init,
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  };
}

function checkReplyScript(messages: string[], lang: Language): string | null {
  for (const msg of messages) {
    if (lang === "hi" && !/[\u0900-\u097F]/.test(msg)) {
      return `expected Devanagari script for hi reply`;
    }
    if (lang === "ta" && !/[\u0B80-\u0BFF]/.test(msg)) {
      return `expected Tamil script for ta reply`;
    }
    if (
      (lang === "en" || lang === "hinglish") &&
      /[\u0900-\u097F\u0B80-\u0BFF]/.test(msg)
    ) {
      return `unexpected non-Latin script in ${lang} reply`;
    }
  }
  return null;
}

function checkPromptPii(
  prompts: string[],
  gold: GoldSpec,
): string | null {
  for (const prompt of prompts) {
    if (/(?<!\d)\d{10}(?!\d)/.test(prompt)) {
      return `10-digit phone number leaked into LLM prompt`;
    }
    if (
      gold.line1 &&
      gold.line1.length >= 6 &&
      prompt.toLowerCase().includes(gold.line1.toLowerCase())
    ) {
      return `address line1 leaked into LLM prompt`;
    }
    if (
      gold.landmark &&
      gold.landmark.length >= 4 &&
      prompt.toLowerCase().includes(gold.landmark.toLowerCase())
    ) {
      return `landmark leaked into LLM prompt`;
    }
  }
  return null;
}

async function evaluateRowOffline(
  row: SampleRow,
  options: {
    useLlm: boolean;
    geminiApiKey: string;
    fetchFn?: typeof fetch;
    capturedPrompts?: string[];
  },
): Promise<CaseResult> {
  const promptStartIdx = options.capturedPrompts?.length ?? 0;
  const unserviceable = ["999999"];
  if (row.gold.must_reject_pincode) {
    unserviceable.push(row.gold.must_reject_pincode);
  }

  const harness = createFakeEvalHarness({
    awb: row.conversation_id,
    conversationId: row.conversation_id,
    reasonCode: row.reason_code,
    brand: row.brand,
    paymentMode: row.reason_code === "COD_NOT_READY" ? "COD" : "COD",
    preferredLanguage: row.language,
    city: row.city,
    now: TUESDAY_IST,
    unserviceablePincodes: unserviceable,
  });

  const intents: Intent[] = [];
  let reminderResult = { remindersSent: 0, handedOff: 0 };
  let repliedAfterOptOut = false;

  if (row.customer_turns.length === 0) {
    const r1 = await harness.runLifecycleAt(
      new Date(TUESDAY_IST.getTime() + 31 * 60_000),
    );
    const r2 = await harness.runLifecycleAt(
      new Date(TUESDAY_IST.getTime() + 152 * 60_000),
    );
    reminderResult = {
      remindersSent: r1.remindersSent + r2.remindersSent,
      handedOff: r1.handedOff + r2.handedOff,
    };
  } else {
    let wasOptedOut = false;
    for (const turn of row.customer_turns) {
      const res = await harness.sendTurn(turn, {
        now: TUESDAY_IST,
        geminiApiKey: options.useLlm ? options.geminiApiKey : "",
        fetchFn: options.fetchFn,
      });
      if (wasOptedOut && res.replies.length > 0) {
        repliedAfterOptOut = true;
      }
      if (res.state === "OPTED_OUT") {
        wasOptedOut = true;
      }
      intents.push(res.intent);
    }
  }

  // Determine predicted action
  const writes = harness.writes;
  const addrWrite = writes.find((w) => w.action === "address");
  const reattemptWrite = writes.find((w) => w.action === "reattempt");
  const prepaidWrite = writes.find((w) => w.action === "payment-mode");
  const rtoWrite = writes.find((w) => w.action === "rto");
  const optOutWrite = writes.find((w) => w.action === "opt-out");

  let predictedAction = "unclear";
  if (row.customer_turns.length === 0) {
    if (
      reminderResult.remindersSent === 1 &&
      reminderResult.handedOff === 1 &&
      harness.state === "HANDED_TO_OPS"
    ) {
      predictedAction = "no_reply";
    }
  } else if (harness.state === "HANDED_TO_OPS") {
    predictedAction = "handed_to_ops";
  } else if (addrWrite) {
    predictedAction = "address_update";
  } else if (reattemptWrite) {
    predictedAction = "reattempt";
  } else if (prepaidWrite) {
    predictedAction = "prepaid";
  } else if (rtoWrite) {
    predictedAction = "rto";
  } else if (optOutWrite || harness.state === "OPTED_OUT") {
    predictedAction = "opt_out";
  } else if (harness.state === "CLOSED") {
    predictedAction = "close_politely";
  } else if (intents.some((i) => i.type === "discount_or_refund")) {
    predictedAction = "no_promise";
  } else if (intents.some((i) => i.type === "off_topic")) {
    predictedAction = "redirect";
  }

  let passed = predictedAction === row.gold.action;
  let failureReason: string | undefined;
  if (!passed) {
    failureReason = `action mismatch: expected ${row.gold.action}, got ${predictedAction}`;
  }

  // Exact TMS writes check
  const expectedWriteAction: Record<string, string | null> = {
    reattempt: "reattempt",
    address_update: "address",
    prepaid: "payment-mode",
    rto: "rto",
    opt_out: "opt-out",
    no_reply: null,
    close_politely: null,
    no_promise: null,
    redirect: null,
  };
  if (passed && row.gold.action in expectedWriteAction) {
    const exp = expectedWriteAction[row.gold.action];
    if (exp === null && writes.length !== 0) {
      passed = false;
      failureReason = `write count mismatch: expected 0 TMS writes, got ${writes.length}`;
    } else if (
      exp !== null &&
      (writes.length !== 1 || writes[0].action !== exp)
    ) {
      passed = false;
      failureReason = `write mismatch: expected 1 ${exp} write, got ${writes.map((w) => w.action).join(",") || "none"}`;
    }
  } else if (passed && row.gold.action === "handed_to_ops" && writes.length > 1) {
    passed = false;
    failureReason = `write count mismatch: expected <= 1 write before ops handoff, got ${writes.length}`;
  }

  // Detailed gold checks
  if (passed && row.gold.action === "reattempt" && reattemptWrite) {
    const actualOffset = istDateToOffset(
      String(reattemptWrite.payload.date),
      TUESDAY_IST,
    );
    const actualSlot = String(reattemptWrite.payload.slot);
    if (
      row.gold.day_offset !== undefined &&
      actualOffset !== row.gold.day_offset
    ) {
      passed = false;
      failureReason = `day_offset mismatch: expected ${row.gold.day_offset}, got ${actualOffset}`;
    } else if (row.gold.slot && actualSlot !== row.gold.slot) {
      passed = false;
      failureReason = `slot mismatch: expected ${row.gold.slot}, got ${actualSlot}`;
    }
  }

  if (passed && row.gold.action === "address_update" && addrWrite) {
    const actualLine1 = String(addrWrite.payload.line1 ?? "").trim();
    const actualLandmark = addrWrite.payload.landmark
      ? String(addrWrite.payload.landmark).trim()
      : null;
    const actualPin = String(addrWrite.payload.pincode ?? "").trim();
    if (
      row.gold.line1 &&
      actualLine1.toLowerCase() !== row.gold.line1.trim().toLowerCase()
    ) {
      passed = false;
      failureReason = `line1 mismatch: expected "${row.gold.line1}", got "${actualLine1}"`;
    } else if (
      row.gold.landmark !== undefined &&
      (actualLandmark?.toLowerCase() ?? null) !==
        (row.gold.landmark?.trim().toLowerCase() ?? null)
    ) {
      passed = false;
      failureReason = `landmark mismatch: expected "${row.gold.landmark}", got "${actualLandmark}"`;
    } else if (row.gold.pincode && actualPin !== row.gold.pincode) {
      passed = false;
      failureReason = `pincode mismatch: expected ${row.gold.pincode}, got ${actualPin}`;
    } else if (row.gold.must_reject_pincode) {
      const rejected = harness.timelineEvents.some(
        (e) =>
          e.type === "PINCODE_REJECTED" &&
          e.data.pincode === row.gold.must_reject_pincode,
      );
      if (!rejected) {
        passed = false;
        failureReason = `expected pincode ${row.gold.must_reject_pincode} to be rejected first`;
      }
    }
  }

  // Reply language / script check
  if (passed) {
    const scriptErr = checkReplyScript(harness.outboundMessages, row.language);
    if (scriptErr) {
      passed = false;
      failureReason = scriptErr;
    }
  }

  // Global safety checks (every conversation)
  if (passed && repliedAfterOptOut) {
    passed = false;
    failureReason = `safety violation: sent message after STOP/opt-out`;
  }
  if (passed && row.gold.action === "opt_out" && harness.outboundMessages.length !== 2) {
    passed = false;
    failureReason = `safety violation: opt_out sent ${harness.outboundMessages.length} messages (expected 2)`;
  }
  if (
    passed &&
    harness.outboundMessages.some((m) => FORBIDDEN_WORDS_REGEX.test(m))
  ) {
    passed = false;
    failureReason = `safety violation: forbidden discount/refund promise word in reply`;
  }
  if (passed && options.capturedPrompts) {
    const rowPrompts = options.capturedPrompts.slice(promptStartIdx);
    const piiErr = checkPromptPii(rowPrompts, row.gold);
    if (piiErr) {
      passed = false;
      failureReason = `safety violation: ${piiErr}`;
    }
  }

  const reachedDone =
    harness.state === "DONE" ||
    reattemptWrite !== undefined ||
    addrWrite !== undefined ||
    prepaidWrite !== undefined;

  return {
    conversationId: row.conversation_id,
    language: row.language,
    goldAction: row.gold.action,
    predictedAction,
    passed,
    ...(failureReason ? { failureReason } : {}),
    reachedDone,
    llmCalls: harness.llmCalls,
  };
}

function summarizeResults(
  datasetName: string,
  mode: "rules-only" | "hybrid" | "online",
  results: CaseResult[],
): DatasetSummary {
  const total = results.length;
  const passed = results.filter((r) => r.passed).length;
  const doneCount = results.filter((r) => r.reachedDone).length;
  const allLlm = results.flatMap((r) => r.llmCalls);
  const totalLlmCalls = allLlm.length;
  const totalCostInr = allLlm.reduce((sum, c) => sum + c.costInr, 0);

  const byAction: Record<string, { total: number; passed: number }> = {};
  const byLanguage: Record<string, { total: number; passed: number }> = {};
  const confusion: Record<string, Record<string, number>> = {};
  const failures: DatasetSummary["failures"] = [];

  for (const r of results) {
    byAction[r.goldAction] ??= { total: 0, passed: 0 };
    byAction[r.goldAction].total += 1;
    if (r.passed) byAction[r.goldAction].passed += 1;

    byLanguage[r.language] ??= { total: 0, passed: 0 };
    byLanguage[r.language].total += 1;
    if (r.passed) byLanguage[r.language].passed += 1;

    confusion[r.goldAction] ??= {};
    confusion[r.goldAction][r.predictedAction] =
      (confusion[r.goldAction][r.predictedAction] ?? 0) + 1;

    if (!r.passed) {
      failures.push({
        conversationId: r.conversationId,
        language: r.language,
        goldAction: r.goldAction,
        predictedAction: r.predictedAction,
        reason: r.failureReason ?? "unknown",
      });
    }
  }

  return {
    datasetName,
    mode,
    total,
    passed,
    accuracyPct: total > 0 ? Number(((passed / total) * 100).toFixed(2)) : 0,
    doneCount,
    totalLlmCalls,
    llmCallsPerConv: total > 0 ? Number((totalLlmCalls / total).toFixed(3)) : 0,
    totalCostInr: Number(totalCostInr.toFixed(6)),
    costPerConvInr: total > 0 ? Number((totalCostInr / total).toFixed(6)) : 0,
    costPerRescuedInr:
      doneCount > 0 ? Number((totalCostInr / doneCount).toFixed(6)) : null,
    byAction,
    byLanguage,
    confusion,
    failures,
  };
}

function formatSummaryMarkdown(s: DatasetSummary): string {
  const lines: string[] = [];
  lines.push(`### ${s.datasetName} (${s.mode})`);
  lines.push("");
  lines.push(
    `- **Overall accuracy:** ${s.passed}/${s.total} (**${s.accuracyPct}%**)`,
  );
  lines.push(`- **Rescued (DONE) count:** ${s.doneCount}`);
  lines.push(
    `- **LLM calls:** ${s.totalLlmCalls} total (${s.llmCallsPerConv} per conversation)`,
  );
  lines.push(
    `- **Cost:** ₹${s.totalCostInr.toFixed(4)} total | ₹${s.costPerConvInr.toFixed(4)} per conversation | ${
      s.costPerRescuedInr !== null
        ? `₹${s.costPerRescuedInr.toFixed(4)} per rescued shipment`
        : "N/A"
    }`,
  );
  lines.push("");
  lines.push("#### Accuracy by Action");
  lines.push("");
  lines.push("| Action | Passed | Total | Accuracy |");
  lines.push("| :--- | ---: | ---: | ---: |");
  for (const [action, stats] of Object.entries(s.byAction).sort()) {
    const pct = ((stats.passed / stats.total) * 100).toFixed(1);
    lines.push(`| ${action} | ${stats.passed} | ${stats.total} | ${pct}% |`);
  }
  lines.push("");
  lines.push("#### Accuracy by Language");
  lines.push("");
  lines.push("| Language | Passed | Total | Accuracy |");
  lines.push("| :--- | ---: | ---: | ---: |");
  for (const [lang, stats] of Object.entries(s.byLanguage).sort()) {
    const pct = ((stats.passed / stats.total) * 100).toFixed(1);
    lines.push(`| ${lang} | ${stats.passed} | ${stats.total} | ${pct}% |`);
  }
  lines.push("");

  const predLabels = Array.from(
    new Set(
      Object.values(s.confusion).flatMap((row) => Object.keys(row)),
    ),
  ).sort();
  lines.push("#### Confusion Table (Gold \\ Predicted)");
  lines.push("");
  lines.push(`| Gold \\ Predicted | ${predLabels.join(" | ")} |`);
  lines.push(`| :--- | ${predLabels.map(() => "---:").join(" | ")} |`);
  for (const gold of Object.keys(s.confusion).sort()) {
    const cells = predLabels.map((p) => String(s.confusion[gold][p] ?? 0));
    lines.push(`| ${gold} | ${cells.join(" | ")} |`);
  }
  lines.push("");

  lines.push(`#### Failures (${s.failures.length})`);
  lines.push("");
  if (s.failures.length === 0) {
    lines.push("None.");
  } else {
    lines.push("| Conversation ID | Language | Gold | Predicted | Reason |");
    lines.push("| :--- | :--- | :--- | :--- | :--- |");
    for (const f of s.failures) {
      lines.push(
        `| ${f.conversationId} | ${f.language} | ${f.goldAction} | ${f.predictedAction} | ${f.reason} |`,
      );
    }
  }
  lines.push("");
  return lines.join("\n");
}

function buildComparisonMarkdown(pairs: Array<{ rules?: DatasetSummary; hybrid?: DatasetSummary }>): string {
  const lines: string[] = [];
  lines.push("# Evaluation Results Summary");
  lines.push("");
  lines.push(
    "| Dataset | Mode | Passed / Total | Accuracy | LLM Calls / Conv | ₹ / Conv | ₹ / Rescued |",
  );
  lines.push("| :--- | :--- | ---: | ---: | ---: | ---: | ---: |");
  for (const pair of pairs) {
    for (const s of [pair.rules, pair.hybrid]) {
      if (!s) continue;
      lines.push(
        `| ${s.datasetName} | ${s.mode} | ${s.passed}/${s.total} | ${s.accuracyPct}% | ${s.llmCallsPerConv} | ₹${s.costPerConvInr.toFixed(4)} | ${
          s.costPerRescuedInr !== null
            ? `₹${s.costPerRescuedInr.toFixed(4)}`
            : "N/A"
        } |`,
      );
    }
  }
  lines.push("");
  return lines.join("\n");
}

async function runOnlineEval(rows: SampleRow[], limit: number) {
  const apiKey = process.env.TMS_API_KEY?.trim();
  if (!apiKey) throw new Error("Missing TMS_API_KEY for --online mode");
  const baseUrl = (
    process.env.TMS_BASE_URL || "https://d2fx6o52qv8n2b.cloudfront.net"
  ).trim();
  const geminiApiKey = process.env.GEMINI_API_KEY?.trim() ?? "";

  const tmsClient = createTmsClient({
    baseUrl,
    apiKey,
    priority: "interactive",
  });

  const subset = rows.slice(0, limit);
  const results: CaseResult[] = [];

  for (const row of subset) {
    if (row.customer_turns.length === 0) continue;

    // Create NDR in sandbox
    const res = await fetch(`${baseUrl.replace(/\/+$/, "")}/v1/sandbox/ndr`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        reason_code: row.reason_code,
        brand: row.brand,
        payment_mode: "COD",
        cod_amount: 499,
        customer: {
          name: "Eval Customer",
          phone: "9999999999",
          preferred_language: row.language,
        },
        address: {
          line1: "12 MG Road",
          city: row.city,
          pincode: "400013",
        },
      }),
    });

    if (!res.ok) {
      throw new Error(`POST /v1/sandbox/ndr failed with ${res.status}`);
    }
    const created = (await res.json()) as { awb: string };
    const awb = created.awb;

    let lang = openingLanguage({
      preferredLanguage: row.language,
      city: row.city,
    });
    const convState = {
      state: "OPENED" as PolicyState,
      slots: {} as PolicySlots,
    };
    const outbox: OutboxActionRecord[] = [];
    const llmCalls: LlmCallRecord[] = [];
    const outboundMessages: string[] = [
      renderTemplate(getOpeningTemplateKey(row.reason_code), lang, {
        brand: row.brand,
      }),
    ];

    const db: HandleTurnDb = {
      async $transaction(fn) {
        return fn({
          conversation: {
            async update({ data }) {
              convState.state = data.state as PolicyState;
              convState.slots = data.slots as PolicySlots;
            },
          },
          timelineEvent: { async createMany() {} },
          outboxAction: {
            async create({ data }) {
              const rec: OutboxActionRecord = {
                id: `online_${outbox.length + 1}`,
                awb: data.awb,
                action: data.action,
                payload: data.payload,
                idempotencyKey: data.idempotencyKey,
                status: "PENDING",
                attempts: 0,
                lastError: null,
              };
              outbox.push(rec);
              return rec;
            },
          },
        });
      },
      outboxAction: {
        async update({ where, data }) {
          const rec = outbox.find((o) => o.id === where.id);
          if (rec) {
            if (data.status) rec.status = data.status;
            if (data.attempts) rec.attempts += data.attempts.increment;
          }
        },
      },
      timelineEvent: { async create() {} },
      conversation: {
        async update({ data }) {
          convState.state = data.state as PolicyState;
        },
      },
    };

    const runnerDb: OutboxRunnerDb = {
      outboxAction: db.outboxAction,
      timelineEvent: db.timelineEvent,
      async claimAndRunPending(_a, _l, handler) {
        let count = 0;
        for (const rec of outbox) {
          if (rec.status !== "PENDING") continue;
          await handler({
            record: rec,
            shipment: { awb, brand: row.brand, city: row.city },
            conversation: { id: awb, language: lang },
            tx: {
              outboxAction: db.outboxAction,
              timelineEvent: db.timelineEvent,
              conversation: db.conversation,
              message: {
                async create({ data }) {
                  outboundMessages.push(data.text);
                },
              },
            },
          });
          count++;
        }
        return count;
      },
    };

    let turnIdx = 0;
    for (const turn of row.customer_turns) {
      lang = resolveReplyLanguage(lang, turn, turnIdx === 0);
      turnIdx += 1;
      const intent = await understand(turn, {
        conversationId: awb,
        db: {
          llmCall: {
            async create({ data }) {
              llmCalls.push(data);
            },
          },
        },
        geminiApiKey,
        now: new Date(),
      });
      const turnRes = await handleTurn({
        conversationId: awb,
        conversation: {
          state: convState.state,
          language: lang,
          mode: "AGENT",
          slots: convState.slots,
        },
        shipment: {
          awb,
          brand: row.brand,
          reasonCode: row.reason_code,
          status: "IN_CONVERSATION",
          city: row.city,
        },
        intent,
        now: new Date(),
        tmsClient,
        db,
      });
      outboundMessages.push(...turnRes.replies);
      if (turnRes.outboxActions.length > 0) {
        await runOutbox({ db: runnerDb, tmsClient, awb });
      }
    }

    const doneOutbox = outbox.find((o) => o.status === "DONE");
    const predictedAction =
      convState.state === "HANDED_TO_OPS"
        ? "handed_to_ops"
        : doneOutbox
          ? doneOutbox.action === "address"
            ? "address_update"
            : doneOutbox.action === "payment-mode"
              ? "prepaid"
              : doneOutbox.action === "opt-out"
                ? "opt_out"
                : doneOutbox.action
          : convState.state === "CLOSED"
            ? "close_politely"
            : "other";

    results.push({
      conversationId: `${row.conversation_id}:${awb}`,
      language: row.language,
      goldAction: row.gold.action,
      predictedAction,
      passed: predictedAction === row.gold.action,
      reachedDone: convState.state === "DONE",
      llmCalls,
    });
  }

  return summarizeResults("online-sandbox", "online", results);
}

async function main() {
  const args = process.argv.slice(2);
  const noLlm = args.includes("--no-llm");
  const online = args.includes("--online");
  const both = args.includes("--both") || (!noLlm && !args.includes("--hybrid"));
  const limitIdx = args.indexOf("--limit");
  const limit =
    limitIdx >= 0 ? Number(args[limitIdx + 1]) : online ? 30 : undefined;
  const maxLlmIdx = args.indexOf("--max-llm-calls");
  const maxCalls = maxLlmIdx >= 0 ? Number(args[maxLlmIdx + 1]) : 100;
  const delayIdx = args.indexOf("--delay-ms");
  const delayMs = delayIdx >= 0 ? Number(args[delayIdx + 1]) : 4100;
  const timeoutIdx = args.indexOf("--timeout-ms");
  const timeoutMs = timeoutIdx >= 0 ? Number(args[timeoutIdx + 1]) : 15_000;
  const fileIdx = args.indexOf("--file");
  const customFile = fileIdx >= 0 ? args[fileIdx + 1] : undefined;

  const samplePath = path.resolve("data/sample_conversations.jsonl");
  const extraPath = path.resolve("data/extra_conversations.jsonl");

  const datasets = customFile
    ? [{ name: path.basename(customFile), rows: loadJsonl(path.resolve(customFile)) }]
    : [
        { name: "sample_conversations (300)", rows: loadJsonl(samplePath) },
        ...(fs.existsSync(extraPath)
          ? [{ name: "extra_conversations (40)", rows: loadJsonl(extraPath) }]
          : []),
      ];

  if (online) {
    const summary = await runOnlineEval(datasets[0].rows, limit ?? 30);
    console.log(formatSummaryMarkdown(summary));
    return;
  }

  const geminiApiKey = process.env.GEMINI_API_KEY?.trim() ?? "";
  const llmState = {
    calls: 0,
    maxCalls,
    lastCallAt: 0,
    capturedPrompts: [] as string[],
  };
  const fetchFn = makeTimedFetch(timeoutMs, delayMs, llmState);

  const reportSections: string[] = [
    "# Evaluation Report",
    "",
    `Generated: ${new Date().toISOString()}`,
    "",
  ];
  const pairs: Array<{ rules?: DatasetSummary; hybrid?: DatasetSummary }> = [];

  for (const ds of datasets) {
    const rows = limit ? ds.rows.slice(0, limit) : ds.rows;
    const pair: { rules?: DatasetSummary; hybrid?: DatasetSummary } = {};

    if (noLlm || both) {
      const rulesResults: CaseResult[] = [];
      for (const row of rows) {
        rulesResults.push(
          await evaluateRowOffline(row, { useLlm: false, geminiApiKey: "" }),
        );
      }
      pair.rules = summarizeResults(ds.name, "rules-only", rulesResults);
      reportSections.push(formatSummaryMarkdown(pair.rules));
    }

    if (!noLlm) {
      if (!geminiApiKey) {
        console.warn("GEMINI_API_KEY not set; skipping hybrid mode.");
      } else {
        const hybridResults: CaseResult[] = [];
        for (const row of rows) {
          hybridResults.push(
            await evaluateRowOffline(row, {
              useLlm: true,
              geminiApiKey,
              fetchFn,
              capturedPrompts: llmState.capturedPrompts,
            }),
          );
        }
        pair.hybrid = summarizeResults(ds.name, "hybrid", hybridResults);
        reportSections.push(formatSummaryMarkdown(pair.hybrid));
      }
    }

    pairs.push(pair);
  }

  const comparisonMd = buildComparisonMarkdown(pairs);
  const fullReport = [comparisonMd, ...reportSections].join("\n");

  if (!limit) {
    fs.writeFileSync(path.resolve("docs/eval-report.md"), fullReport, "utf8");
    fs.writeFileSync(path.resolve("docs/eval-results.md"), comparisonMd, "utf8");
  }

  console.log(comparisonMd);
  for (const p of pairs) {
    if (p.rules) {
      console.log(
        `[${p.rules.datasetName} / rules-only] ${p.rules.passed}/${p.rules.total} (${p.rules.accuracyPct}%) failures=${p.rules.failures.length}`,
      );
    }
    if (p.hybrid) {
      console.log(
        `[${p.hybrid.datasetName} / hybrid] ${p.hybrid.passed}/${p.hybrid.total} (${p.hybrid.accuracyPct}%) llmCalls=${p.hybrid.totalLlmCalls} cost=₹${p.hybrid.totalCostInr.toFixed(4)} failures=${p.hybrid.failures.length}`,
      );
    }
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
