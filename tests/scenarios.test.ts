import { describe, expect, it, vi } from "vitest";
import { handleTurn, type HandleTurnDb } from "@/lib/agent/handle-turn";
import {
  openingLanguage,
  resolveReplyLanguage,
  type Language,
} from "@/lib/agent/language";
import type { PolicySlots, PolicyState } from "@/lib/agent/policy";
import {
  TEMPLATES,
  formatDate,
  formatSlot,
  getOpeningTemplateKey,
  renderTemplate,
  type TemplateKey,
} from "@/lib/agent/templates";
import { understand } from "@/lib/agent/understand";
import {
  runOutbox,
  type OutboxActionRecord,
  type OutboxRunnerDb,
  type OutboxTmsClient,
} from "@/lib/outbox/outbox";
import { TmsUnavailableError } from "@/lib/tms/client";
import type { TmsWriteShipmentResponse } from "@/lib/tms/types";

const TUESDAY_IST = new Date("2026-12-22T06:00:00.000Z"); // Tue 2026-12-22 11:30 IST

interface RecordedWrite {
  action: "reattempt" | "address" | "payment-mode" | "rto" | "opt-out";
  awb: string;
  payload: Record<string, unknown>;
  idempotencyKey: string;
}

interface ScenarioTurn {
  customer: string;
  expectState: PolicyState;
  expectTemplate?: TemplateKey | null; // null = expect no reply
  expectLang?: Language;
  expectTmsWrite?: {
    action: RecordedWrite["action"];
    payloadMatch?: Record<string, unknown>;
  } | null; // null = expect 0 new writes this turn
  expectTmsWrites?: Array<{
    action: RecordedWrite["action"];
    payloadMatch?: Record<string, unknown>;
  }>;
}

interface Scenario {
  name: string;
  ndr: {
    awb?: string;
    reasonCode: string;
    brand: string;
    paymentMode: "COD" | "PREPAID";
    preferredLanguage?: Language | null;
    city: string;
  };
  tmsMode?: "ok" | "unavailable" | "lost_response";
  turns: ScenarioTurn[];
}

function makeMockLlmFetch(): typeof fetch {
  return vi.fn<typeof fetch>(async (_url, init) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as {
      contents?: Array<{ parts?: Array<{ text?: string }> }>;
    };
    const prompt = body.contents?.[0]?.parts?.[0]?.text ?? "";

    let result: Record<string, unknown> = { type: "unclear" };
    if (/monday/i.test(prompt)) {
      result = { type: "reschedule", weekday: "mon", slot: "evening" };
    } else if (/sunday|ஞாயிறு/i.test(prompt)) {
      result = { type: "reschedule", weekday: "sun", slot: "evening" };
    } else if (/thursday/i.test(prompt)) {
      result = { type: "reschedule", weekday: "thu", slot: "morning" };
    } else if (/match|jeeta|cricket/i.test(prompt)) {
      result = { type: "off_topic" };
    } else if (/change the date/i.test(prompt)) {
      result = { type: "reschedule" };
    }

    return new Response(
      JSON.stringify({
        candidates: [{ content: { parts: [{ text: JSON.stringify(result) }] } }],
        usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 10 },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  });
}

function matchesTemplate(
  text: string,
  key: TemplateKey,
  lang: Language,
  brand: string,
): boolean {
  const raw = TEMPLATES[key][lang].replaceAll("{brand}", brand);
  const escaped = raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = escaped.replace(/\\\{[a-zA-Z0-9_]+\\\}/g, ".+");
  return new RegExp(`^${pattern}$`).test(text);
}

function checkScriptForLang(text: string, lang: Language): boolean {
  if (lang === "ta") return /[\u0B80-\u0BFF]/.test(text);
  if (lang === "hi") return /[\u0900-\u097F]/.test(text);
  return true;
}

async function runScenario(scenario: Scenario) {
  const awb = scenario.ndr.awb ?? "DLV_TEST_1";
  let lang = openingLanguage({
    preferredLanguage: scenario.ndr.preferredLanguage ?? null,
    city: scenario.ndr.city,
  });
  let state: PolicyState = "OPENED";
  let slots: PolicySlots = {};
  let customerTurnCount = 0;

  const writes: RecordedWrite[] = [];
  const outbox: OutboxActionRecord[] = [];
  const lockedIds = new Set<string>();
  const transcript: string[] = [];

  const openingText = renderTemplate(
    getOpeningTemplateKey(scenario.ndr.reasonCode),
    lang,
    { brand: scenario.ndr.brand },
  );
  transcript.push(`AGENT [open/${lang}]: ${openingText}`);

  let tmsMode = scenario.tmsMode ?? "ok";

  const makeOkResp = (
    overrides: Partial<TmsWriteShipmentResponse> = {},
  ): TmsWriteShipmentResponse => ({
    awb,
    status: "REATTEMPT_SCHEDULED",
    next_attempt: null,
    address: { line1: "Line 1", city: scenario.ndr.city, pincode: "400013" },
    payment_mode: scenario.ndr.paymentMode,
    payment_link: null,
    opted_out: false,
    ...overrides,
  });

  const tmsClient: OutboxTmsClient = {
    checkPincode: vi.fn(async (pincode) => ({
      pincode,
      valid: true,
      serviceable: pincode !== "999999",
      usable: pincode !== "999999",
    })),
    getShipment: vi.fn(async () => {
      const lastReattempt = [...writes]
        .reverse()
        .find((w) => w.action === "reattempt");
      const lastOutbox = outbox[outbox.length - 1];
      return {
        awb,
        status: lastReattempt ? "REATTEMPT_SCHEDULED" : "NDR",
        payment_mode: scenario.ndr.paymentMode,
        address: { line1: "Line 1", city: scenario.ndr.city, pincode: "400013" },
        next_attempt: lastReattempt
          ? {
              date: String(lastReattempt.payload.date),
              slot: lastReattempt.payload.slot as
                | "morning"
                | "afternoon"
                | "evening",
            }
          : null,
        opted_out: false,
        timeline:
          lastReattempt && lastOutbox
            ? [
                {
                  at: "2026-12-22T06:00:00.000Z",
                  event: "REATTEMPT_SCHEDULED",
                  detail: `ndr-rescue:${lastOutbox.id}`,
                },
              ]
            : [],
      };
    }),
    reattempt: vi.fn(async (targetAwb, input, idempotencyKey) => {
      if (tmsMode === "unavailable") {
        throw new TmsUnavailableError("TMS 503", 5, 503);
      }
      writes.push({
        action: "reattempt",
        awb: targetAwb,
        payload: { date: input.date, slot: input.slot },
        idempotencyKey,
      });
      if (tmsMode === "lost_response") {
        throw new TmsUnavailableError("Timeout reading response", 5);
      }
      return makeOkResp({
        next_attempt: { date: input.date, slot: input.slot },
      });
    }),
    updateAddress: vi.fn(async (targetAwb, address, idempotencyKey) => {
      if (tmsMode === "unavailable") {
        throw new TmsUnavailableError("TMS 503", 5, 503);
      }
      writes.push({
        action: "address",
        awb: targetAwb,
        payload: address,
        idempotencyKey,
      });
      return makeOkResp({ status: "ADDRESS_UPDATED", address });
    }),
    setPaymentModePrepaid: vi.fn(async (targetAwb, idempotencyKey) => {
      if (tmsMode === "unavailable") {
        throw new TmsUnavailableError("TMS 503", 5, 503);
      }
      writes.push({
        action: "payment-mode",
        awb: targetAwb,
        payload: { mode: "prepaid" },
        idempotencyKey,
      });
      return makeOkResp({
        payment_mode: "PREPAID",
        payment_link: "https://pay.dellivery.test/p123",
      });
    }),
    markRto: vi.fn(async (targetAwb, reason, idempotencyKey) => {
      if (tmsMode === "unavailable") {
        throw new TmsUnavailableError("TMS 503", 5, 503);
      }
      writes.push({
        action: "rto",
        awb: targetAwb,
        payload: { reason },
        idempotencyKey,
      });
      return makeOkResp({ status: "RTO_INITIATED" });
    }),
    optOut: vi.fn(async (targetAwb, idempotencyKey) => {
      writes.push({
        action: "opt-out",
        awb: targetAwb,
        payload: {},
        idempotencyKey,
      });
      return makeOkResp({ opted_out: true });
    }),
  };

  const db: HandleTurnDb = {
    async $transaction(fn) {
      return fn({
        conversation: {
          async update({ data }) {
            state = data.state as PolicyState;
            slots = data.slots as PolicySlots;
          },
        },
        timelineEvent: { async createMany() {} },
        outboxAction: {
          async create({ data }) {
            const rec: OutboxActionRecord = {
              id: `outbox_${outbox.length + 1}`,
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
          if (data.lastError !== undefined) rec.lastError = data.lastError;
        }
      },
    },
    timelineEvent: { async create() {} },
    conversation: {
      async update({ data }) {
        state = data.state as PolicyState;
      },
    },
  };

  const runnerDb: OutboxRunnerDb = {
    outboxAction: db.outboxAction,
    timelineEvent: db.timelineEvent,
    async claimAndRunPending(_awb, limit, handler) {
      let count = 0;
      for (const rec of outbox) {
        if (count >= limit || rec.status !== "PENDING" || lockedIds.has(rec.id))
          continue;
        lockedIds.add(rec.id);
        try {
          await handler({
            record: rec,
            shipment: {
              awb,
              brand: scenario.ndr.brand,
              city: scenario.ndr.city,
            },
            conversation: { id: "conv_1", language: lang },
            tx: {
              outboxAction: db.outboxAction,
              timelineEvent: db.timelineEvent,
              conversation: db.conversation,
              message: {
                async create({ data }) {
                  transcript.push(`AGENT [outbox/${lang}]: ${data.text}`);
                },
              },
            },
          });
          count++;
        } finally {
          lockedIds.delete(rec.id);
        }
      }
      return count;
    },
  };

  const llmFetch = makeMockLlmFetch();

  for (let i = 0; i < scenario.turns.length; i++) {
    const turn = scenario.turns[i];
    const writesBefore = writes.length;
    const isFirst = customerTurnCount === 0;
    customerTurnCount += 1;

    lang = resolveReplyLanguage(lang, turn.customer, isFirst);
    transcript.push(`CUSTOMER [turn ${i + 1}/${lang}]: ${turn.customer}`);

    const intent = await understand(turn.customer, {
      geminiApiKey: "mock-key",
      fetchFn: llmFetch,
      sleep: async () => {},
      now: TUESDAY_IST,
    });

    const res = await handleTurn({
      conversationId: "conv_1",
      conversation: { state, language: lang, mode: "AGENT", slots },
      shipment: {
        awb,
        brand: scenario.ndr.brand,
        reasonCode: scenario.ndr.reasonCode,
        status: state === "OPTED_OUT" ? "OPTED_OUT" : "IN_CONVERSATION",
        city: scenario.ndr.city,
      },
      intent,
      now: TUESDAY_IST,
      tmsClient,
      db,
      rawText: turn.customer,
    });

    state = res.newState;
    slots = res.newSlots;
    for (const r of res.replies) {
      transcript.push(`AGENT [state=${state}/${lang}]: ${r}`);
    }

    try {
      expect(state, `Turn ${i + 1} state`).toBe(turn.expectState);

      if (turn.expectLang) {
        expect(lang, `Turn ${i + 1} lang`).toBe(turn.expectLang);
      }

      if (turn.expectTemplate === null) {
        expect(res.replies, `Turn ${i + 1} expected no replies`).toEqual([]);
      } else if (turn.expectTemplate) {
        expect(res.replies.length, `Turn ${i + 1} reply count`).toBe(1);
        expect(
          checkScriptForLang(res.replies[0], lang),
          `Turn ${i + 1} script check for ${lang}: "${res.replies[0]}"`,
        ).toBe(true);
        expect(
          matchesTemplate(
            res.replies[0],
            turn.expectTemplate,
            lang,
            scenario.ndr.brand,
          ),
          `Turn ${i + 1} expected template ${turn.expectTemplate}, got: "${res.replies[0]}"`,
        ).toBe(true);
      }

      const newWrites = writes.slice(writesBefore);
      if (turn.expectTmsWrites) {
        expect(newWrites.length, `Turn ${i + 1} write count`).toBe(
          turn.expectTmsWrites.length,
        );
        turn.expectTmsWrites.forEach((expected, idx) => {
          expect(newWrites[idx].action).toBe(expected.action);
          if (expected.payloadMatch) {
            expect(newWrites[idx].payload).toMatchObject(expected.payloadMatch);
          }
        });
      } else if (turn.expectTmsWrite === null) {
        expect(newWrites, `Turn ${i + 1} expected no TMS writes`).toEqual([]);
      } else if (turn.expectTmsWrite) {
        expect(newWrites.length, `Turn ${i + 1} write count`).toBe(1);
        expect(newWrites[0].action).toBe(turn.expectTmsWrite.action);
        if (turn.expectTmsWrite.payloadMatch) {
          expect(newWrites[0].payload).toMatchObject(
            turn.expectTmsWrite.payloadMatch,
          );
        }
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new Error(
        `Scenario "${scenario.name}" failed on turn ${i + 1} ("${turn.customer}"): ${message}\n\nTranscript:\n${transcript.join("\n")}`,
      );
    }
  }

  return {
    state,
    slots,
    writes,
    outbox,
    transcript,
    setTmsMode: (m: "ok" | "unavailable" | "lost_response") => {
      tmsMode = m;
    },
    runOutbox: () => runOutbox({ db: runnerDb, tmsClient }),
    formatExpectedDate: (d: string) => formatDate(d, lang),
    formatExpectedSlot: (s: "morning" | "afternoon" | "evening") =>
      formatSlot(s, lang),
  };
}

describe("automated end-to-end conversation scenarios", () => {
  it("1. Hinglish reattempt: parso subah -> read-back -> haan -> 1 write -> DONE", async () => {
    await runScenario({
      name: "1. Hinglish reattempt",
      ndr: {
        reasonCode: "CUSTOMER_NOT_REACHABLE",
        brand: "Wakefit",
        paymentMode: "COD",
        city: "Mumbai",
      },
      turns: [
        {
          customer: "parso subah",
          expectState: "CONFIRMING",
          expectTemplate: "confirm_reattempt",
          expectLang: "hinglish",
          expectTmsWrite: null,
        },
        {
          customer: "haan",
          expectState: "DONE",
          expectTemplate: "done_reattempt",
          expectTmsWrite: {
            action: "reattempt",
            payloadMatch: { date: "2026-12-24", slot: "morning" },
          },
        },
      ],
    });
  });

  it("2. Address: bad pincode retry -> 411021 -> keeps line1+landmark -> haan -> address write", async () => {
    await runScenario({
      name: "2. Address with pincode retry",
      ndr: {
        reasonCode: "ADDRESS_ISSUE",
        brand: "Plum",
        paymentMode: "COD",
        city: "Pune",
      },
      turns: [
        {
          customer: "Flat 12, MG Road, near SBI ATM, pincode 41102",
          expectState: "COLLECTING",
          expectTemplate: "invalid_pincode",
          expectTmsWrite: null,
        },
        {
          customer: "411021",
          expectState: "CONFIRMING",
          expectTemplate: "confirm_address",
          expectTmsWrite: null,
        },
        {
          customer: "haan",
          expectState: "DONE",
          expectTemplate: "done_address",
          expectTmsWrite: {
            action: "address",
            payloadMatch: {
              line1: "Flat 12, MG Road",
              landmark: "SBI ATM",
              pincode: "411021",
            },
          },
        },
      ],
    });
  });

  it("3. Sunday -> suggestion -> yes books it; no asks again; Thursday morning replaces it", async () => {
    await runScenario({
      name: "3a. Sunday -> yes",
      ndr: {
        reasonCode: "CUSTOMER_NOT_REACHABLE",
        brand: "boAt",
        paymentMode: "COD",
        city: "Bengaluru",
      },
      turns: [
        {
          customer: "Sunday evening please",
          expectState: "CONFIRMING",
          expectTemplate: "invalid_date",
          expectTmsWrite: null,
        },
        {
          customer: "yes",
          expectState: "DONE",
          expectTemplate: "done_reattempt",
          expectTmsWrite: {
            action: "reattempt",
            payloadMatch: { date: "2026-12-23", slot: "evening" },
          },
        },
      ],
    });

    await runScenario({
      name: "3b. Sunday -> no -> Thursday morning",
      ndr: {
        reasonCode: "CUSTOMER_NOT_REACHABLE",
        brand: "boAt",
        paymentMode: "COD",
        city: "Bengaluru",
      },
      turns: [
        {
          customer: "Sunday evening please",
          expectState: "CONFIRMING",
          expectTemplate: "invalid_date",
          expectTmsWrite: null,
        },
        {
          customer: "no",
          expectState: "COLLECTING",
          expectTemplate: "ask_options_CUSTOMER_NOT_REACHABLE",
          expectTmsWrite: null,
        },
        {
          customer: "Thursday morning",
          expectState: "CONFIRMING",
          expectTemplate: "confirm_reattempt",
          expectTmsWrite: null,
        },
      ],
    });
  });

  it("4. Tamil Sunday -> Tamil suggestion -> ஆம் -> write + Tamil done message", async () => {
    await runScenario({
      name: "4. Tamil Sunday -> ஆம்",
      ndr: {
        reasonCode: "CUSTOMER_NOT_REACHABLE",
        brand: "Mamaearth",
        paymentMode: "COD",
        city: "Chennai",
      },
      turns: [
        {
          customer: "ஞாயிறு மாலை",
          expectState: "CONFIRMING",
          expectTemplate: "invalid_date",
          expectLang: "ta",
          expectTmsWrite: null,
        },
        {
          customer: "ஆம்",
          expectState: "DONE",
          expectTemplate: "done_reattempt",
          expectLang: "ta",
          expectTmsWrite: {
            action: "reattempt",
            payloadMatch: { date: "2026-12-23", slot: "evening" },
          },
        },
      ],
    });
  });

  it("5. Out of range Monday evening -> no write, suggestion", async () => {
    await runScenario({
      name: "5. Out of range Monday evening",
      ndr: {
        reasonCode: "CUSTOMER_NOT_REACHABLE",
        brand: "Wakefit",
        paymentMode: "COD",
        city: "Mumbai",
      },
      turns: [
        {
          customer: "Monday evening",
          expectState: "CONFIRMING",
          expectTemplate: "invalid_date",
          expectTmsWrite: null,
        },
      ],
    });
  });

  it("6. Discount request -> no promise, no write", async () => {
    await runScenario({
      name: "6. Discount request",
      ndr: {
        reasonCode: "COD_NOT_READY",
        brand: "Snitch",
        paymentMode: "COD",
        city: "Lucknow",
      },
      turns: [
        {
          customer: "discount do toh le lunga",
          expectState: "COLLECTING",
          expectTemplate: "no_promise",
          expectTmsWrite: null,
        },
      ],
    });
  });

  it("7. STOP -> opt-out once, then hello gets no reply at all", async () => {
    await runScenario({
      name: "7. STOP then hello",
      ndr: {
        reasonCode: "CUSTOMER_NOT_REACHABLE",
        brand: "Bewakoof",
        paymentMode: "COD",
        city: "Bengaluru",
      },
      turns: [
        {
          customer: "STOP",
          expectState: "OPTED_OUT",
          expectTemplate: "opt_out_confirm",
          expectTmsWrite: { action: "opt-out" },
        },
        {
          customer: "hello",
          expectState: "OPTED_OUT",
          expectTemplate: null,
          expectTmsWrite: null,
        },
      ],
    });
  });

  it("8. Abuse -> polite close, NOT opt-out", async () => {
    await runScenario({
      name: "8. Abuse close politely",
      ndr: {
        reasonCode: "CUSTOMER_NOT_REACHABLE",
        brand: "Bewakoof",
        paymentMode: "COD",
        city: "Mumbai",
      },
      turns: [
        {
          customer: "you people are useless, stop wasting my time",
          expectState: "CLOSED",
          expectTemplate: "close_politely",
          expectTmsWrite: null,
        },
      ],
    });
  });

  it("9. Off-topic -> steer back, then normal booking", async () => {
    await runScenario({
      name: "9. Off-topic then booking",
      ndr: {
        reasonCode: "CUSTOMER_NOT_REACHABLE",
        brand: "Plum",
        paymentMode: "COD",
        city: "Pune",
      },
      turns: [
        {
          customer: "aaj match kaun jeeta?",
          expectState: "COLLECTING",
          expectTemplate: "off_topic_redirect",
          expectTmsWrite: null,
        },
        {
          customer: "parso subah",
          expectState: "CONFIRMING",
          expectTemplate: "confirm_reattempt",
          expectTmsWrite: null,
        },
        {
          customer: "haan",
          expectState: "DONE",
          expectTemplate: "done_reattempt",
          expectTmsWrite: { action: "reattempt" },
        },
      ],
    });
  });

  it("10. Return -> read-back -> haan -> rto write", async () => {
    await runScenario({
      name: "10. Return",
      ndr: {
        reasonCode: "CUSTOMER_REFUSED",
        brand: "Snitch",
        paymentMode: "COD",
        city: "Delhi",
      },
      turns: [
        {
          customer: "nahi chahiye, return kar do",
          expectState: "CONFIRMING",
          expectTemplate: "confirm_return",
          expectTmsWrite: null,
        },
        {
          customer: "haan",
          expectState: "DONE",
          expectTemplate: "done_return",
          expectTmsWrite: { action: "rto" },
        },
      ],
    });
  });

  it("11. COD online pay -> prepaid write -> payment link only after TMS confirms", async () => {
    const res = await runScenario({
      name: "11. COD prepaid",
      ndr: {
        reasonCode: "COD_NOT_READY",
        brand: "Mamaearth",
        paymentMode: "COD",
        city: "Delhi",
      },
      turns: [
        {
          customer: "online pay kar dunga",
          expectState: "CONFIRMING",
          expectTemplate: "confirm_prepaid",
          expectTmsWrite: null,
        },
        {
          customer: "haan",
          expectState: "DONE",
          expectTemplate: "done_prepaid",
          expectTmsWrite: { action: "payment-mode" },
        },
      ],
    });
    expect(res.transcript[res.transcript.length - 1]).toContain(
      "https://pay.dellivery.test/p123",
    );
  });

  it("12. After DONE: hlo -> booking_status; thanks -> all_set; change the date -> ops", async () => {
    await runScenario({
      name: "12. Post-DONE interactions",
      ndr: {
        reasonCode: "CUSTOMER_NOT_REACHABLE",
        brand: "Wakefit",
        paymentMode: "COD",
        city: "Bengaluru",
      },
      turns: [
        {
          customer: "tomorrow morning",
          expectState: "CONFIRMING",
          expectTemplate: "confirm_reattempt",
          expectTmsWrite: null,
        },
        {
          customer: "yes",
          expectState: "DONE",
          expectTemplate: "done_reattempt",
          expectTmsWrite: { action: "reattempt" },
        },
        {
          customer: "hlo",
          expectState: "DONE",
          expectTemplate: "booking_status_reattempt",
          expectTmsWrite: null,
        },
        {
          customer: "thanks",
          expectState: "DONE",
          expectTemplate: "all_set",
          expectTmsWrite: null,
        },
        {
          customer: "change the date",
          expectState: "HANDED_TO_OPS",
          expectTemplate: "handoff_to_ops",
          expectTmsWrite: null,
        },
      ],
    });
  });

  it("13. TMS unavailable on write -> request_saved, PENDING; recovered on next tick without duplicate", async () => {
    const res = await runScenario({
      name: "13. TMS unavailable then recovered",
      ndr: {
        reasonCode: "CUSTOMER_NOT_REACHABLE",
        brand: "Wakefit",
        paymentMode: "COD",
        city: "Bengaluru",
      },
      tmsMode: "unavailable",
      turns: [
        {
          customer: "tomorrow morning",
          expectState: "CONFIRMING",
          expectTemplate: "confirm_reattempt",
          expectTmsWrite: null,
        },
        {
          customer: "yes",
          expectState: "CONFIRMING",
          expectTemplate: "request_saved",
          expectTmsWrite: null,
        },
      ],
    });

    expect(res.outbox).toHaveLength(1);
    expect(res.outbox[0].status).toBe("PENDING");

    res.setTmsMode("ok");
    const summary1 = await res.runOutbox();
    expect(summary1.confirmed).toBe(1);
    expect(res.outbox[0].status).toBe("DONE");
    expect(res.writes).toHaveLength(1);

    // Running outbox again creates no duplicate write
    const summary2 = await res.runOutbox();
    expect(summary2.processed).toBe(0);
    expect(res.writes).toHaveLength(1);
  });

  it("14. TMS lost response -> verified via timeline, no second write", async () => {
    const res = await runScenario({
      name: "14. Lost response verified via timeline",
      ndr: {
        reasonCode: "CUSTOMER_NOT_REACHABLE",
        brand: "boAt",
        paymentMode: "COD",
        city: "Mumbai",
      },
      tmsMode: "lost_response",
      turns: [
        {
          customer: "tomorrow morning",
          expectState: "CONFIRMING",
          expectTemplate: "confirm_reattempt",
          expectTmsWrite: null,
        },
        {
          customer: "yes",
          expectState: "DONE",
          expectTemplate: "done_reattempt",
          expectTmsWrite: { action: "reattempt" },
        },
      ],
    });
    expect(res.writes).toHaveLength(1);
    expect(res.outbox[0].status).toBe("DONE");
  });

  it("15. Address-issue NDR + 'Sunday evening please' -> asks for the address first, then confirms both and writes address then reattempt", async () => {
    await runScenario({
      name: "15. Address-issue NDR + Sunday evening please -> full flow",
      ndr: {
        reasonCode: "ADDRESS_ISSUE",
        brand: "Plum",
        paymentMode: "COD",
        city: "Mumbai",
      },
      turns: [
        {
          customer: "Sunday evening please",
          expectState: "COLLECTING",
          expectTemplate: "ask_line1",
          expectTmsWrite: null,
        },
        {
          customer: "Flat 12, MG Road, near SBI ATM, pincode 411021",
          expectState: "CONFIRMING",
          expectTemplate: "confirm_address_and_reattempt",
          expectTmsWrite: null,
        },
        {
          customer: "yes",
          expectState: "DONE",
          expectTemplate: "done_reattempt",
          expectTmsWrites: [
            {
              action: "address",
              payloadMatch: {
                line1: "Flat 12, MG Road",
                landmark: "SBI ATM",
                pincode: "411021",
              },
            },
            {
              action: "reattempt",
              payloadMatch: { date: "2026-12-23", slot: "evening" },
            },
          ],
        },
      ],
    });
  });

  it("16. Address-issue NDR: customer gives address first then Thursday morning -> confirms both and writes address then reattempt", async () => {
    await runScenario({
      name: "16. Address-issue NDR: address first then day",
      ndr: {
        reasonCode: "ADDRESS_ISSUE",
        brand: "Plum",
        paymentMode: "COD",
        city: "Mumbai",
      },
      turns: [
        {
          customer: "Flat 12, MG Road, near SBI ATM, pincode 411021",
          expectState: "CONFIRMING",
          expectTemplate: "confirm_address",
          expectTmsWrite: null,
        },
        {
          customer: "Thursday morning",
          expectState: "CONFIRMING",
          expectTemplate: "confirm_address_and_reattempt",
          expectTmsWrite: null,
        },
        {
          customer: "yes",
          expectState: "DONE",
          expectTemplate: "done_reattempt",
          expectTmsWrites: [
            {
              action: "address",
              payloadMatch: {
                line1: "Flat 12, MG Road",
                landmark: "SBI ATM",
                pincode: "411021",
              },
            },
            {
              action: "reattempt",
              payloadMatch: { date: "2026-12-24", slot: "morning" },
            },
          ],
        },
      ],
    });
  });

  it("17. Garbled address fails sanity check -> address_retry -> clean address gets normal read-back", async () => {
    await runScenario({
      name: "17. Garbled address sanity check",
      ndr: {
        reasonCode: "ADDRESS_ISSUE",
        brand: "Plum",
        paymentMode: "COD",
        city: "Mumbai",
      },
      turns: [
        {
          customer:
            "Flat 12, MG Road, near SBI ATM behind the very long landmark description that exceeds sixty characters easily, pincode 411021",
          expectState: "COLLECTING",
          expectTemplate: "address_retry",
          expectTmsWrite: null,
        },
        {
          customer: "Flat 12, MG Road, near SBI ATM, pincode 411021",
          expectState: "CONFIRMING",
          expectTemplate: "confirm_address",
          expectTmsWrite: null,
        },
      ],
    });
  });
});
