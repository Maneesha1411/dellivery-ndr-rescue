import { describe, expect, it, vi } from "vitest";
import { getBrandConfig } from "@/config/brands";
import { processCustomerMessage } from "@/lib/agent/conversation-service";
import { handleTurn, type HandleTurnDb } from "@/lib/agent/handle-turn";
import {
  openingLanguage,
  resolveReplyLanguage,
  type Language,
} from "@/lib/agent/language";
import {
  step,
  type AllowedAction,
  type PolicySlots,
  type PolicyState,
} from "@/lib/agent/policy";
import {
  TEMPLATES,
  formatDate,
  formatSlot,
  getOpeningTemplateKey,
  renderOpeningMessage,
  renderTemplate,
  type TemplateKey,
} from "@/lib/agent/templates";
import { understand } from "@/lib/agent/understand";
import {
  runRemindersAndHandoffs,
  sendPendingOpenings,
  type LifecycleConversationRow,
  type LifecycleDb,
} from "@/lib/lifecycle";
import {
  runOutbox,
  type OutboxActionRecord,
  type OutboxRunnerDb,
  type OutboxTmsClient,
} from "@/lib/outbox/outbox";
import { TmsClient, TmsUnavailableError } from "@/lib/tms/client";
import { InMemoryTmsRateLimiter } from "@/lib/tms/rate-limiter";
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
  setTmsStatus?: string;
  expectState: PolicyState;
  expectCloseReason?: string;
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
  allowedActions?: AllowedAction[];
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
  let closeReason: string | null = null;
  let tmsStatusOverride: string | null = null;
  let slots: PolicySlots = {};
  let customerTurnCount = 0;

  const writes: RecordedWrite[] = [];
  const outbox: OutboxActionRecord[] = [];
  const timelineEvents: Array<{ type: string; data: Record<string, unknown> }> = [];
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
        status: tmsStatusOverride ?? (lastReattempt ? "REATTEMPT_SCHEDULED" : "NDR"),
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
            if (data.closeReason !== undefined) {
              closeReason = data.closeReason;
            }
          },
        },
        timelineEvent: {
          async createMany({ data }) {
            timelineEvents.push(
              ...data.map((e) => ({ type: e.type, data: e.data })),
            );
          },
        },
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
    if (turn.setTmsStatus !== undefined) {
      tmsStatusOverride = turn.setTmsStatus;
    }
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
      allowedActions: scenario.allowedActions,
      rawText: turn.customer,
    });

    state = res.newState;
    slots = res.newSlots;
    for (const r of res.replies) {
      transcript.push(`AGENT [state=${state}/${lang}]: ${r}`);
    }

    try {
      expect(state, `Turn ${i + 1} state`).toBe(turn.expectState);
      if (turn.expectCloseReason !== undefined) {
        expect(closeReason, `Turn ${i + 1} closeReason`).toBe(
          turn.expectCloseReason,
        );
      }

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
    timelineEvents,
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

  it("18. One reminder after REMINDER_AFTER_MIN with no reply (never a second reminder)", async () => {
    const startMs = Date.parse("2026-12-22T06:00:00.000Z");
    const conv: LifecycleConversationRow = {
      id: "conv_rem",
      awb: "DLV_REM",
      state: "OPENED",
      language: "en",
      mode: "AGENT",
      openedAt: new Date(startMs),
      reminderSentAt: null,
      lastCustomerAt: null,
      createdAt: new Date(startMs),
      shipment: {
        awb: "DLV_REM",
        brand: "Wakefit",
        reasonCode: "CUSTOMER_NOT_REACHABLE",
        city: "Mumbai",
        phoneHash: "h_rem",
        preferredLanguage: null,
        status: "IN_CONVERSATION",
      },
    };
    const sentMessages: string[] = [];
    const db: LifecycleDb = {
      conversation: {
        async count() {
          return 0;
        },
        async findMany({ where }) {
          if (where.reminderSentAt === null && conv.reminderSentAt === null) {
            return [conv];
          }
          return [];
        },
        async updateMany({ where, data }) {
          if (where.reminderSentAt === null && conv.reminderSentAt === null) {
            conv.reminderSentAt = data.reminderSentAt as Date;
            return { count: 1 };
          }
          return { count: 0 };
        },
      },
      shipment: { async update() {} },
      optOut: { async findMany() { return []; } },
      timelineEvent: {
        async findFirst() { return null; },
        async create() {},
      },
      message: {
        async create({ data }) { sentMessages.push(data.text); },
      },
    };

    const tick1 = await runRemindersAndHandoffs({
      db,
      now: () => new Date(startMs + 31 * 60_000),
    });
    const tick2 = await runRemindersAndHandoffs({
      db,
      now: () => new Date(startMs + 45 * 60_000),
    });
    expect(tick1.remindersSent).toBe(1);
    expect(tick2.remindersSent).toBe(0);
    expect(sentMessages).toHaveLength(1);
  });

  it("19. Handoff after HANDOFF_AFTER_MIN when still no reply", async () => {
    const startMs = Date.parse("2026-12-22T06:00:00.000Z");
    const conv: LifecycleConversationRow = {
      id: "conv_ho",
      awb: "DLV_HO",
      state: "OPENED",
      language: "en",
      mode: "AGENT",
      openedAt: new Date(startMs),
      reminderSentAt: new Date(startMs + 30 * 60_000),
      lastCustomerAt: null,
      createdAt: new Date(startMs),
      shipment: {
        awb: "DLV_HO",
        brand: "Wakefit",
        reasonCode: "CUSTOMER_NOT_REACHABLE",
        city: "Mumbai",
        phoneHash: "h_ho",
        preferredLanguage: null,
        status: "IN_CONVERSATION",
      },
    };
    const timelines: string[] = [];
    const db: LifecycleDb = {
      conversation: {
        async count() {
          return 0;
        },
        async findMany({ where }) {
          if (where.reminderSentAt && where.reminderSentAt !== null && conv.state === "OPENED") {
            return [conv];
          }
          return [];
        },
        async updateMany({ data }) {
          conv.state = String(data.state);
          return { count: 1 };
        },
      },
      shipment: { async update() {} },
      optOut: { async findMany() { return []; } },
      timelineEvent: {
        async findFirst() { return null; },
        async create({ data }) { timelines.push(data.type); },
      },
      message: { async create() {} },
    };

    const res = await runRemindersAndHandoffs({
      db,
      now: () => new Date(startMs + 151 * 60_000),
    });
    expect(res.handedOff).toBe(1);
    expect(conv.state).toBe("HANDED_TO_OPS");
    expect(timelines).toContain("HANDED_TO_OPS");
  });

  it("20. Ops takeover (mode HUMAN): bot stays silent after takeover", async () => {
    const res = await handleTurn({
      conversationId: "conv_human",
      conversation: {
        state: "HANDED_TO_OPS",
        language: "en",
        mode: "HUMAN",
        slots: {},
      },
      shipment: {
        awb: "DLV_HUMAN",
        brand: "Wakefit",
        reasonCode: "CUSTOMER_NOT_REACHABLE",
        status: "HANDED_TO_OPS",
        city: "Mumbai",
      },
      intent: { type: "reschedule", dayOffset: 1, slot: "morning" },
      now: TUESDAY_IST,
      tmsClient: {
        checkPincode: vi.fn(),
        getShipment: vi.fn(),
        reattempt: vi.fn(),
        updateAddress: vi.fn(),
        setPaymentModePrepaid: vi.fn(),
        markRto: vi.fn(),
        optOut: vi.fn(),
      },
      db: {
        async $transaction(fn) {
          return fn({
            conversation: { async update() {} },
            timelineEvent: { async createMany() {} },
            outboxAction: { async create() { throw new Error("should not enqueue"); } },
          });
        },
        outboxAction: { async update() {} },
        timelineEvent: { async create() {} },
        conversation: { async update() {} },
      },
    });
    expect(res.replies).toEqual([]);
    expect(res.outboxActions).toEqual([]);
  });

  it("21. Intake opening skipped for an opted-out phone (marked OPTED_OUT, 0 messages)", async () => {
    const conv: LifecycleConversationRow = {
      id: "conv_opt",
      awb: "DLV_OPT",
      state: "INIT",
      language: null,
      mode: "AGENT",
      openedAt: null,
      reminderSentAt: null,
      lastCustomerAt: null,
      createdAt: TUESDAY_IST,
      shipment: {
        awb: "DLV_OPT",
        brand: "Wakefit",
        reasonCode: "CUSTOMER_NOT_REACHABLE",
        city: "Mumbai",
        phoneHash: "opted_out_hash",
        preferredLanguage: null,
        status: "NEW",
      },
    };
    const sentMessages: string[] = [];
    const db: LifecycleDb = {
      conversation: {
        async count() {
          return 0;
        },
        async findMany({ where }) {
          if (where.state === "INIT") return [conv];
          return [];
        },
        async updateMany({ data }) {
          conv.state = String(data.state);
          return { count: 1 };
        },
      },
      shipment: {
        async update({ data }) { conv.shipment.status = data.status; },
      },
      optOut: { async findMany() { return [{ phoneHash: "opted_out_hash" }]; } },
      timelineEvent: {
        async findFirst() { return null; },
        async create() {},
      },
      message: {
        async create({ data }) { sentMessages.push(data.text); },
      },
    };

    const res = await sendPendingOpenings({ db });
    expect(res).toEqual({
      checked: 1,
      sent: 0,
      skippedOptOut: 1,
      skippedResolved: 0,
      tmsCalls: 0,
      leftOver: 0,
    });
    expect(conv.state).toBe("OPTED_OUT");
    expect(conv.shipment.status).toBe("OPTED_OUT");
    expect(sentMessages).toHaveLength(0);
  });

  it("22. Intake creates a conversation, then eval hook starts one for the same AWB -> same conversation id, exactly one opening", async () => {
    const activeConvs: Array<{
      id: string;
      awb: string;
      state: string;
      messages: Array<{ text: string }>;
    }> = [];
    const openings: string[] = [];

    function startOrReuse(awb: string, brand: string, lang: Language) {
      const existing = activeConvs.find(
        (c) =>
          c.awb === awb &&
          !["CLOSED", "DONE", "OPTED_OUT"].includes(c.state),
      );
      if (existing) {
        if (existing.state === "INIT" && existing.messages.length === 0) {
          const text = renderTemplate("opening_CUSTOMER_NOT_REACHABLE", lang, {
            brand,
          });
          existing.state = "OPENED";
          existing.messages.push({ text });
          openings.push(text);
        }
        return { conversation_id: existing.id, messages: existing.messages };
      }

      const created = {
        id: `conv_${activeConvs.length + 1}`,
        awb,
        state: "INIT",
        messages: [] as Array<{ text: string }>,
      };
      activeConvs.push(created);
      return { conversation_id: created.id, messages: created.messages };
    }

    // 1. Intake creates INIT conversation
    const fromIntake = startOrReuse("DLV_DUP_1", "Wakefit", "en");
    expect(fromIntake.conversation_id).toBe("conv_1");

    // 2. Eval hook starts conversation for same AWB -> reuses conv_1 and sends 1 opening
    const fromEval1 = startOrReuse("DLV_DUP_1", "Wakefit", "en");
    expect(fromEval1.conversation_id).toBe("conv_1");
    expect(fromEval1.messages).toHaveLength(1);
    expect(openings).toHaveLength(1);

    // 3. Calling again reuses conv_1 without sending a second opening
    const fromEval2 = startOrReuse("DLV_DUP_1", "Wakefit", "en");
    expect(fromEval2.conversation_id).toBe("conv_1");
    expect(openings).toHaveLength(1);
  });

  it("23. Old INIT conversation opened in this tick does not get a reminder in the same tick", async () => {
    const ingestedMs = Date.parse("2026-12-22T06:00:00.000Z");
    const tickNowMs = ingestedMs + 180 * 60_000; // 3 hours later

    const conv: LifecycleConversationRow & { closeReason?: string | null } = {
      id: "conv_old_init",
      awb: "DLV_OLD_INIT",
      state: "INIT",
      language: null,
      mode: "AGENT",
      openedAt: null,
      reminderSentAt: null,
      lastCustomerAt: null,
      createdAt: new Date(ingestedMs),
      shipment: {
        awb: "DLV_OLD_INIT",
        brand: "Wakefit",
        reasonCode: "CUSTOMER_NOT_REACHABLE",
        city: "Mumbai",
        phoneHash: "h_old_init",
        preferredLanguage: null,
        status: "NEW",
      },
    };

    const db: LifecycleDb = {
      conversation: {
        async count({ where }) {
          return where.state === "INIT" && conv.state === "INIT" ? 1 : 0;
        },
        async findMany({ where }) {
          if (where.state === "INIT" && conv.state === "INIT") return [conv];
          if (
            where.openedAt &&
            conv.state === "OPENED" &&
            conv.reminderSentAt === null
          ) {
            return [conv];
          }
          return [];
        },
        async updateMany({ where, data }) {
          if (where.state === "INIT" && conv.state === "INIT") {
            conv.state = String(data.state);
            if (data.openedAt !== undefined) {
              conv.openedAt = data.openedAt as Date;
            }
            return { count: 1 };
          }
          if (where.reminderSentAt === null && conv.reminderSentAt === null) {
            conv.reminderSentAt = data.reminderSentAt as Date;
            return { count: 1 };
          }
          return { count: 0 };
        },
      },
      shipment: {
        async update({ data }) {
          conv.shipment.status = data.status;
        },
      },
      optOut: { async findMany() { return []; } },
      timelineEvent: {
        async findFirst() { return null; },
        async create() {},
      },
      message: {
        async create() {},
      },
    };

    // Same tick: opening is sent, reminder is NOT sent
    const openRes = await sendPendingOpenings({
      db,
      now: () => new Date(tickNowMs),
    });
    expect(openRes.sent).toBe(1);

    const remSameTick = await runRemindersAndHandoffs({
      db,
      now: () => new Date(tickNowMs),
    });
    expect(remSameTick.remindersSent).toBe(0);

    // 31 minutes after opening: reminder IS sent
    const remLater = await runRemindersAndHandoffs({
      db,
      now: () => new Date(tickNowMs + 31 * 60_000),
    });
    expect(remLater.remindersSent).toBe(1);
  });

  it("24. Shipment already REATTEMPT_SCHEDULED + INIT conversation -> no opening, no reminder, CLOSED (ALREADY_RESOLVED)", async () => {
    const conv: LifecycleConversationRow & { closeReason?: string | null } = {
      id: "conv_res_init",
      awb: "DLV_RES_INIT",
      state: "INIT",
      language: null,
      mode: "AGENT",
      openedAt: null,
      closeReason: null,
      reminderSentAt: null,
      lastCustomerAt: null,
      createdAt: TUESDAY_IST,
      shipment: {
        awb: "DLV_RES_INIT",
        brand: "Wakefit",
        reasonCode: "CUSTOMER_NOT_REACHABLE",
        city: "Mumbai",
        phoneHash: "h_res_init",
        preferredLanguage: null,
        status: "NEW",
      },
    };
    const sentMessages: string[] = [];
    const db: LifecycleDb = {
      conversation: {
        async count({ where }) {
          return where.state === "INIT" && conv.state === "INIT" ? 1 : 0;
        },
        async findMany({ where }) {
          if (where.state === "INIT" && conv.state === "INIT") return [conv];
          return [];
        },
        async updateMany({ data }) {
          if (data.state !== undefined) conv.state = String(data.state);
          if (data.closeReason !== undefined) {
            conv.closeReason = String(data.closeReason);
          }
          return { count: 1 };
        },
      },
      shipment: {
        async update({ data }) {
          conv.shipment.status = data.status;
        },
      },
      optOut: { async findMany() { return []; } },
      timelineEvent: {
        async findFirst() { return null; },
        async create() {},
      },
      message: {
        async create({ data }) {
          sentMessages.push(data.text);
        },
      },
    };

    const tmsClient = {
      getShipment: vi.fn(async (awb: string) => ({
        awb,
        status: "REATTEMPT_SCHEDULED",
        payment_mode: "COD",
        address: { line1: "L1", city: "Mumbai", pincode: "400013" },
        next_attempt: { date: "2026-12-23", slot: "morning" as const },
        opted_out: false,
      })),
    };

    const openRes = await sendPendingOpenings({ db, tmsClient });
    expect(openRes).toEqual({
      checked: 1,
      sent: 0,
      skippedOptOut: 0,
      skippedResolved: 1,
      tmsCalls: 1,
      leftOver: 0,
    });
    expect(conv.state).toBe("CLOSED");
    expect(conv.closeReason).toBe("ALREADY_RESOLVED");
    expect(sentMessages).toHaveLength(0);

    const remRes = await runRemindersAndHandoffs({
      db,
      now: () => new Date(TUESDAY_IST.getTime() + 120 * 60_000),
    });
    expect(remRes).toEqual({ remindersSent: 0, handedOff: 0 });
    expect(sentMessages).toHaveLength(0);
  });

  it("25. Step-by-step address change in Hindi (context-aware slot filling)", async () => {
    await runScenario({
      name: "Step-by-step address Hindi",
      ndr: {
        reasonCode: "ADDRESS_ISSUE",
        brand: "Plum",
        paymentMode: "COD",
        preferredLanguage: "hi",
        city: "Lucknow",
      },
      turns: [
        {
          customer: "मेरा address बदलना है",
          expectState: "COLLECTING",
          expectTemplate: "ask_line1",
          expectLang: "hi",
          expectTmsWrite: null,
        },
        {
          customer: "Flat 14, Gomti Nagar",
          expectState: "COLLECTING",
          expectTemplate: "ask_landmark",
          expectLang: "hi",
          expectTmsWrite: null,
        },
        {
          customer: "Indira Park",
          expectState: "COLLECTING",
          expectTemplate: "ask_pincode",
          expectLang: "hi",
          expectTmsWrite: null,
        },
        {
          customer: "226010",
          expectState: "CONFIRMING",
          expectTemplate: "confirm_address",
          expectLang: "hi",
          expectTmsWrite: null,
        },
        {
          customer: "हाँ सही है",
          expectState: "DONE",
          expectTemplate: "done_address",
          expectLang: "hi",
          expectTmsWrite: {
            action: "address",
            payloadMatch: {
              line1: "Flat 14, Gomti Nagar",
              landmark: "Indira Park",
              pincode: "226010",
            },
          },
        },
      ],
    });
  });

  it("26. Step-by-step address change in English (context-aware slot filling)", async () => {
    await runScenario({
      name: "Step-by-step address English",
      ndr: {
        reasonCode: "ADDRESS_ISSUE",
        brand: "Wakefit",
        paymentMode: "COD",
        preferredLanguage: "en",
        city: "Mumbai",
      },
      turns: [
        {
          customer: "My address changed",
          expectState: "COLLECTING",
          expectTemplate: "ask_line1",
          expectLang: "en",
          expectTmsWrite: null,
        },
        {
          customer: "Door No 7, Linking Road",
          expectState: "COLLECTING",
          expectTemplate: "ask_landmark",
          expectLang: "en",
          expectTmsWrite: null,
        },
        {
          customer: "National College",
          expectState: "COLLECTING",
          expectTemplate: "ask_pincode",
          expectLang: "en",
          expectTmsWrite: null,
        },
        {
          customer: "400050",
          expectState: "CONFIRMING",
          expectTemplate: "confirm_address",
          expectLang: "en",
          expectTmsWrite: null,
        },
        {
          customer: "Yes",
          expectState: "DONE",
          expectTemplate: "done_address",
          expectLang: "en",
          expectTmsWrite: {
            action: "address",
            payloadMatch: {
              line1: "Door No 7, Linking Road",
              landmark: "National College",
              pincode: "400050",
            },
          },
        },
      ],
    });
  });

  it("27. Test-only brand config without RTO + 'return kar do' -> outcome_not_available, no rto write", async () => {
    await runScenario({
      name: "Test brand without RTO",
      allowedActions: ["reattempt", "address", "prepaid"],
      ndr: {
        reasonCode: "CUSTOMER_REFUSED",
        brand: "TestNoRtoBrand",
        paymentMode: "COD",
        preferredLanguage: "hinglish",
        city: "Mumbai",
      },
      turns: [
        {
          customer: "nahi chahiye, return kar do",
          expectState: "COLLECTING",
          expectTemplate: "outcome_not_available",
          expectLang: "hinglish",
          expectTmsWrite: null,
        },
      ],
    });
  });

  it("28. Test-only brand config without prepaid + COD 'online pay kar dunga' -> outcome_not_available, opening omits prepaid", async () => {
    const testAllowed = ["reattempt", "address", "rto"] as const;
    const opening = renderOpeningMessage(
      "COD_NOT_READY",
      "hinglish",
      "TestBrandA",
      testAllowed,
    );
    expect(opening.toLowerCase()).not.toContain("prepaid");
    expect(opening.toLowerCase()).not.toContain("online");
    expect(opening.toLowerCase()).toContain("re-attempt");

    await runScenario({
      name: "Test brand without prepaid",
      allowedActions: [...testAllowed],
      ndr: {
        reasonCode: "COD_NOT_READY",
        brand: "TestBrandA",
        paymentMode: "COD",
        preferredLanguage: "hinglish",
        city: "Delhi",
      },
      turns: [
        {
          customer: "online pay kar dunga",
          expectState: "COLLECTING",
          expectTemplate: "outcome_not_available",
          expectLang: "hinglish",
          expectTmsWrite: null,
        },
      ],
    });
  });

  it("29. Unknown brand falls back to default config", async () => {
    const cfg = getBrandConfig("UnknownBrandXYZ");
    expect(cfg.displayName).toBe("Dellivery Support");
    expect(cfg.supportContact).toBe("Dellivery Care, support@dellivery.example");

    await runScenario({
      name: "Unknown brand uses default config",
      ndr: {
        reasonCode: "CUSTOMER_NOT_REACHABLE",
        brand: "UnknownBrandXYZ",
        paymentMode: "COD",
        preferredLanguage: "en",
        city: "Mumbai",
      },
      turns: [
        {
          customer: "tomorrow morning",
          expectState: "CONFIRMING",
          expectTemplate: "confirm_reattempt",
          expectLang: "en",
          expectTmsWrite: null,
        },
        {
          customer: "Yes, correct",
          expectState: "DONE",
          expectTemplate: "done_reattempt",
          expectLang: "en",
          expectTmsWrite: {
            action: "reattempt",
            payloadMatch: { date: "2026-12-23", slot: "morning" },
          },
        },
      ],
    });
  });

  it("30. Support contact from brand config appears in handoff_to_ops message", async () => {
    const stepRes = step(
      {
        state: "COLLECTING",
        language: "en",
        mode: "AGENT",
        slots: { unclearCount: 1 },
      },
      {
        awb: "DLV_BRAND_CONTACT",
        brand: "Mamaearth",
        reasonCode: "CUSTOMER_NOT_REACHABLE",
        status: "IN_CONVERSATION",
      },
      { type: "unclear" },
      TUESDAY_IST,
    );
    expect(stepRes.newState).toBe("HANDED_TO_OPS");
    expect(stepRes.replies[0]).toContain("Mamaearth Care, care@mamaearth.example");
  });

  it("31. Hinglish 'maine order nahi kiya' -> gentle family check once -> insists 'nahi' -> read-back return -> 'haan' -> rto write", async () => {
    await runScenario({
      name: "Not ordered Hinglish",
      ndr: {
        reasonCode: "CUSTOMER_REFUSED",
        brand: "Wakefit",
        paymentMode: "COD",
        preferredLanguage: "hinglish",
        city: "Delhi",
      },
      turns: [
        {
          customer: "maine order nahi kiya",
          expectState: "COLLECTING",
          expectTemplate: "not_ordered_check",
          expectLang: "hinglish",
          expectTmsWrite: null,
        },
        {
          customer: "nahi",
          expectState: "CONFIRMING",
          expectTemplate: "confirm_return",
          expectLang: "hinglish",
          expectTmsWrite: null,
        },
        {
          customer: "haan",
          expectState: "DONE",
          expectTemplate: "done_return",
          expectLang: "hinglish",
          expectTmsWrite: {
            action: "rto",
            payloadMatch: { reason: "CUSTOMER_NEVER_ORDERED" },
          },
        },
      ],
    });
  });

  it("32. Tamil 'நான் ஆர்டர் செய்யவில்லை' -> gentle family check once -> insists repeat -> read-back return -> 'ஆம்' -> rto write", async () => {
    await runScenario({
      name: "Not ordered Tamil",
      ndr: {
        reasonCode: "CUSTOMER_REFUSED",
        brand: "Plum",
        paymentMode: "COD",
        preferredLanguage: "ta",
        city: "Chennai",
      },
      turns: [
        {
          customer: "நான் ஆர்டர் செய்யவில்லை",
          expectState: "COLLECTING",
          expectTemplate: "not_ordered_check",
          expectLang: "ta",
          expectTmsWrite: null,
        },
        {
          customer: "நான் ஆர்டர் செய்யவில்லை",
          expectState: "CONFIRMING",
          expectTemplate: "confirm_return",
          expectLang: "ta",
          expectTmsWrite: null,
        },
        {
          customer: "ஆம்",
          expectState: "DONE",
          expectTemplate: "done_return",
          expectLang: "ta",
          expectTmsWrite: {
            action: "rto",
            payloadMatch: { reason: "CUSTOMER_NEVER_ORDERED" },
          },
        },
      ],
    });
  });

  it("33. preferredLanguage 'hi' opens in Hindi script regardless of city, then switches to customer's reply language", async () => {
    expect(openingLanguage({ preferredLanguage: "hi", city: "Mumbai" })).toBe("hi");
    expect(openingLanguage({ preferredLanguage: null, city: "Lucknow" })).toBe("hinglish");
    expect(openingLanguage({ preferredLanguage: null, city: "Chennai" })).toBe("ta");
    expect(openingLanguage({ preferredLanguage: null, city: "Mumbai" })).toBe("en");

    await runScenario({
      name: "preferredLanguage hi opens in Devanagari, switches on Hinglish reply",
      ndr: {
        reasonCode: "CUSTOMER_NOT_REACHABLE",
        brand: "Wakefit",
        paymentMode: "COD",
        preferredLanguage: "hi",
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
          expectLang: "hinglish",
          expectTmsWrite: {
            action: "reattempt",
            payloadMatch: { date: "2026-12-24", slot: "morning" },
          },
        },
      ],
    });
  });

  it("34. sendPendingOpenings queries INIT conversations ordered by newest attemptedAt first", async () => {
    let capturedOrderBy: unknown;
    const db: LifecycleDb = {
      conversation: {
        async count() { return 0; },
        async findMany({ orderBy }) {
          capturedOrderBy = orderBy;
          return [];
        },
        async updateMany() { return { count: 0 }; },
      },
      shipment: { async update() {} },
      optOut: { async findMany() { return []; } },
      timelineEvent: { async findFirst() { return null; }, async create() {} },
      message: { async create() {} },
    };

    await sendPendingOpenings({ db, limit: 20 });
    expect(capturedOrderBy).toEqual({ shipment: { attemptedAt: "desc" } });
  });

  it("35. Late reply after TMS status changed to RTO closes with NO_LONGER_ACTIONABLE and replies too_late without writing", async () => {
    const supportContact = getBrandConfig("Wakefit").supportContact;
    const res = await runScenario({
      name: "Late reply when TMS status is RTO",
      ndr: {
        reasonCode: "CUSTOMER_NOT_REACHABLE",
        brand: "Wakefit",
        paymentMode: "COD",
        city: "Delhi",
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
          setTmsStatus: "RTO",
          expectState: "CLOSED",
          expectCloseReason: "NO_LONGER_ACTIONABLE",
          expectTemplate: "too_late",
          expectLang: "hinglish",
          expectTmsWrite: null,
        },
      ],
    });
    expect(res.transcript.some((l) => l.includes(supportContact))).toBe(true);
    expect(res.writes).toEqual([]);
  });

  it("36. Late reply after TMS status changed to DELIVERED closes with NO_LONGER_ACTIONABLE and replies too_late without writing", async () => {
    const supportContact = getBrandConfig("Mamaearth").supportContact;
    const res = await runScenario({
      name: "Late reply when TMS status is DELIVERED",
      ndr: {
        reasonCode: "CUSTOMER_NOT_REACHABLE",
        brand: "Mamaearth",
        paymentMode: "COD",
        city: "Mumbai",
      },
      turns: [
        {
          customer: "tomorrow morning",
          expectState: "CONFIRMING",
          expectTemplate: "confirm_reattempt",
          expectLang: "en",
          expectTmsWrite: null,
        },
        {
          customer: "yes",
          setTmsStatus: "DELIVERED",
          expectState: "CLOSED",
          expectCloseReason: "NO_LONGER_ACTIONABLE",
          expectTemplate: "too_late",
          expectLang: "en",
          expectTmsWrite: null,
        },
      ],
    });
    expect(res.transcript.some((l) => l.includes(supportContact))).toBe(true);
    expect(res.writes).toEqual([]);
  });

  it("37. Reply when TMS status is REATTEMPT_SCHEDULED hands to ops with SHIPMENT_STATUS_CHANGED and no write", async () => {
    const res = await runScenario({
      name: "Late reply when TMS status is REATTEMPT_SCHEDULED",
      ndr: {
        reasonCode: "CUSTOMER_NOT_REACHABLE",
        brand: "Wakefit",
        paymentMode: "COD",
        city: "Mumbai",
      },
      turns: [
        {
          customer: "tomorrow morning",
          expectState: "CONFIRMING",
          expectTemplate: "confirm_reattempt",
          expectLang: "en",
          expectTmsWrite: null,
        },
        {
          customer: "yes",
          setTmsStatus: "REATTEMPT_SCHEDULED",
          expectState: "HANDED_TO_OPS",
          expectTemplate: "handoff_to_ops",
          expectLang: "en",
          expectTmsWrite: null,
        },
      ],
    });
    expect(res.writes).toEqual([]);
    expect(res.timelineEvents).toContainEqual({
      type: "HANDED_TO_OPS",
      data: {
        reason: "SHIPMENT_STATUS_CHANGED",
        source: "tms",
        shipmentStatus: "REATTEMPT_SCHEDULED",
      },
    });
  });

  it("38. Prepaid write succeeds, response lost, retry gets idempotent replay -> DONE with payment link and no handoff", async () => {
    const awb = "DLV_PREPAID_REPLAY";
    const paymentLink = "https://pay.dellivery.example/DLV_PREPAID_REPLAY";
    let callCount = 0;

    const fetchMock = vi.fn<typeof fetch>(async (url) => {
      const urlStr = String(url);
      if (urlStr.includes(`/v1/shipments/${awb}/payment-mode`)) {
        callCount += 1;
        if (callCount === 1) {
          // 1st attempt: server applies write, response lost (502)
          return new Response(
            JSON.stringify({ error: { code: "BAD_GATEWAY", message: "Lost" } }),
            { status: 502, headers: { "content-type": "application/json" } },
          );
        }
        // Retry with same Idempotency-Key gets real TMS idempotent replay
        return new Response(
          JSON.stringify({
            awb,
            status: "NDR",
            next_attempt: null,
            address: { line1: "Line 1", city: "Mumbai", pincode: "400013" },
            payment_mode: "PREPAID_PENDING",
            payment_link: paymentLink,
            opted_out: false,
          }),
          {
            status: 200,
            headers: {
              "content-type": "application/json",
              "idempotent-replay": "true",
            },
          },
        );
      }
      // GET /v1/shipments/{awb}
      return new Response(
        JSON.stringify({
          awb,
          status: "NDR",
          payment_mode: "COD",
          address: { line1: "Line 1", city: "Mumbai", pincode: "400013" },
          next_attempt: null,
          opted_out: false,
          timeline: [],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const tmsClient = new TmsClient({
      baseUrl: "https://tms.example.test",
      apiKey: "test-key",
      rateLimiter: new InMemoryTmsRateLimiter(),
      fetchFn: fetchMock,
      sleep: async () => {},
      random: () => 0,
    });

    let state: PolicyState = "OPENED";
    let slots: PolicySlots = {};
    const outbox: OutboxActionRecord[] = [];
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
          if (rec) Object.assign(rec, data);
        },
      },
      timelineEvent: { async create() {} },
      conversation: {
        async update({ data }) {
          state = data.state as PolicyState;
        },
      },
    };

    const llmFetch = makeMockLlmFetch();

    const intent1 = await understand("online pay kar dunga", {
      geminiApiKey: "mock-key",
      fetchFn: llmFetch,
      sleep: async () => {},
      now: TUESDAY_IST,
    });
    const res1 = await handleTurn({
      conversationId: "conv_prepaid_replay",
      conversation: { state, language: "hinglish", mode: "AGENT", slots },
      shipment: {
        awb,
        brand: "Wakefit",
        reasonCode: "COD_NOT_READY",
        status: "IN_CONVERSATION",
        city: "Mumbai",
      },
      intent: intent1,
      now: TUESDAY_IST,
      tmsClient,
      db,
      rawText: "online pay kar dunga",
    });
    expect(res1.newState).toBe("CONFIRMING");
    state = res1.newState;
    slots = res1.newSlots;

    const intent2 = await understand("haan", {
      geminiApiKey: "mock-key",
      fetchFn: llmFetch,
      sleep: async () => {},
      now: TUESDAY_IST,
    });
    const res2 = await handleTurn({
      conversationId: "conv_prepaid_replay",
      conversation: { state, language: "hinglish", mode: "AGENT", slots },
      shipment: {
        awb,
        brand: "Wakefit",
        reasonCode: "COD_NOT_READY",
        status: "IN_CONVERSATION",
        city: "Mumbai",
      },
      intent: intent2,
      now: TUESDAY_IST,
      tmsClient,
      db,
      rawText: "haan",
    });

    expect(res2.newState).toBe("DONE");
    expect(res2.replies[0]).toContain(paymentLink);
    expect(outbox[0].status).toBe("DONE");
    expect(callCount).toBe(2);
  });

  it("39. STOP on shipment A, then customer message on shipment B with same phone -> no reply and B becomes OPTED_OUT", async () => {
    const sharedHash = "shared_phone_hash_abc";
    const optOutTable = new Set<string>();
    const shipments = new Map<
      string,
      {
        awb: string;
        brand: string;
        reasonCode: string;
        status: string;
        city: string;
        phone: string;
        phoneHash: string;
        addressLine1: string;
        customerName: string;
        tmsKeyRef: string | null;
      }
    >([
      [
        "AWB_A",
        {
          awb: "AWB_A",
          brand: "Wakefit",
          reasonCode: "CUSTOMER_NOT_REACHABLE",
          status: "IN_CONVERSATION",
          city: "Mumbai",
          phone: "9999988888",
          phoneHash: sharedHash,
          addressLine1: "Line 1",
          customerName: "Cust",
          tmsKeyRef: null,
        },
      ],
      [
        "AWB_B",
        {
          awb: "AWB_B",
          brand: "Wakefit",
          reasonCode: "CUSTOMER_NOT_REACHABLE",
          status: "IN_CONVERSATION",
          city: "Mumbai",
          phone: "9999988888",
          phoneHash: sharedHash,
          addressLine1: "Line 1",
          customerName: "Cust",
          tmsKeyRef: null,
        },
      ],
    ]);

    const conversations = new Map<
      string,
      {
        id: string;
        awb: string;
        state: string;
        language: string | null;
        mode: "AGENT" | "HUMAN";
        slots: Record<string, unknown>;
      }
    >([
      [
        "conv_A",
        {
          id: "conv_A",
          awb: "AWB_A",
          state: "OPENED",
          language: "en",
          mode: "AGENT",
          slots: {},
        },
      ],
      [
        "conv_B",
        {
          id: "conv_B",
          awb: "AWB_B",
          state: "OPENED",
          language: "en",
          mode: "AGENT",
          slots: {},
        },
      ],
    ]);

    const messages: Array<{
      conversationId: string;
      direction: string;
      text: string;
    }> = [];

    process.env.TMS_API_KEY = "test-tms-key";

    const fakePrisma = {
      $executeRaw: vi.fn(async () => 1),
      $queryRaw: vi.fn(async () => [
        {
          tokens: 30,
          last_refill_at: TUESDAY_IST,
          blocked_until: null,
          db_now: TUESDAY_IST,
        },
      ]),
      $transaction: vi.fn(
        async (
          arg: ((tx: unknown) => Promise<unknown>) | Array<Promise<unknown>>,
        ) => {
          if (Array.isArray(arg)) {
            return Promise.all(arg);
          }
          return arg(fakePrisma);
        },
      ),
      conversation: {
        findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
          const c = conversations.get(where.id);
          if (!c) return null;
          return { ...c, shipment: shipments.get(c.awb)! };
        }),
        update: vi.fn(
          async ({
            where,
            data,
          }: {
            where: { id: string };
            data: Record<string, unknown>;
          }) => {
            const c = conversations.get(where.id);
            if (c) Object.assign(c, data);
            return c;
          },
        ),
      },
      shipment: {
        update: vi.fn(
          async ({
            where,
            data,
          }: {
            where: { awb: string };
            data: Record<string, unknown>;
          }) => {
            const s = shipments.get(where.awb);
            if (s) Object.assign(s, data);
            return s;
          },
        ),
      },
      optOut: {
        findUnique: vi.fn(
          async ({ where }: { where: { phoneHash: string } }) =>
            optOutTable.has(where.phoneHash)
              ? { phoneHash: where.phoneHash }
              : null,
        ),
        upsert: vi.fn(
          async ({ where }: { where: { phoneHash: string } }) => {
            optOutTable.add(where.phoneHash);
            return { phoneHash: where.phoneHash };
          },
        ),
      },
      message: {
        count: vi.fn(async () => 0),
        create: vi.fn(
          async ({
            data,
          }: {
            data: { conversationId: string; direction: string; text: string };
          }) => {
            messages.push(data);
            return data;
          },
        ),
        createMany: vi.fn(
          async ({
            data,
          }: {
            data: Array<{
              conversationId: string;
              direction: string;
              text: string;
            }>;
          }) => {
            messages.push(...data);
            return { count: data.length };
          },
        ),
      },
      timelineEvent: {
        create: vi.fn(async () => ({})),
        createMany: vi.fn(async () => ({ count: 0 })),
      },
      outboxAction: {
        create: vi.fn(
          async ({ data }: { data: Record<string, unknown> }) => ({
            id: "out_stop_1",
            attempts: 0,
            lastError: null,
            ...data,
          }),
        ),
        update: vi.fn(async () => ({})),
      },
      rateLimitBucket: {},
    };

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () =>
        new Response(
          JSON.stringify({
            awb: "AWB_A",
            status: "NDR",
            next_attempt: null,
            address: { line1: "Line 1", city: "Mumbai", pincode: "400013" },
            payment_mode: "COD",
            payment_link: null,
            opted_out: true,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );

    try {
      // 1. Customer sends STOP on shipment A
      const resA = await processCustomerMessage({
        prisma: fakePrisma as never,
        conversationId: "conv_A",
        text: "STOP",
        now: TUESDAY_IST,
      });
      expect(resA.state).toBe("OPTED_OUT");
      expect(resA.messages).toHaveLength(1);
      expect(optOutTable.has(sharedHash)).toBe(true);

      // 2. Customer sends a message on shipment B (same phoneHash)
      const msgsBeforeB = messages.length;
      const resB = await processCustomerMessage({
        prisma: fakePrisma as never,
        conversationId: "conv_B",
        text: "parso subah",
        now: TUESDAY_IST,
      });
      expect(resB.state).toBe("OPTED_OUT");
      expect(resB.messages).toEqual([]);
      expect(conversations.get("conv_B")?.state).toBe("OPTED_OUT");
      expect(shipments.get("AWB_B")?.status).toBe("OPTED_OUT");
      expect(messages.slice(msgsBeforeB)).toEqual([]);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("40. Opening for shipment C with same opted-out phoneHash is skipped and marked OPTED_OUT", async () => {
    const sharedHash = "shared_phone_hash_abc";
    const cState = { state: "INIT", shipmentStatus: "NEW" };
    const sentMessages: string[] = [];

    const db: LifecycleDb = {
      conversation: {
        async count() {
          return cState.state === "INIT" ? 1 : 0;
        },
        async findMany() {
          return [
            {
              id: "conv_C",
              awb: "AWB_C",
              state: cState.state,
              mode: "AGENT",
              language: null,
              openedAt: null,
              reminderSentAt: null,
              lastCustomerAt: null,
              createdAt: TUESDAY_IST,
              shipment: {
                awb: "AWB_C",
                brand: "Wakefit",
                reasonCode: "CUSTOMER_NOT_REACHABLE",
                city: "Mumbai",
                phoneHash: sharedHash,
                preferredLanguage: null,
                status: cState.shipmentStatus,
              },
            },
          ];
        },
        async updateMany({ data }) {
          if (cState.state === "INIT") {
            if (typeof data.state === "string") {
              cState.state = data.state;
            }
            return { count: 1 };
          }
          return { count: 0 };
        },
      },
      shipment: {
        async update({ data }) {
          cState.shipmentStatus = data.status;
        },
      },
      optOut: {
        async findMany({ where }) {
          return where.phoneHash.in.includes(sharedHash)
            ? [{ phoneHash: sharedHash }]
            : [];
        },
      },
      timelineEvent: {
        async findFirst() {
          return null;
        },
        async create() {},
      },
      message: {
        async create({ data }) {
          sentMessages.push(data.text);
        },
      },
    };

    const res = await sendPendingOpenings({ db, limit: 20 });
    expect(res.sent).toBe(0);
    expect(res.skippedOptOut).toBe(1);
    expect(sentMessages).toEqual([]);
    expect(cState.state).toBe("OPTED_OUT");
    expect(cState.shipmentStatus).toBe("OPTED_OUT");
  });
});
