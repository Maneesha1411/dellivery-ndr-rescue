import { describe, expect, it, vi } from "vitest";
import { handleTurn, type HandleTurnDb } from "@/lib/agent/handle-turn";
import {
  runOutbox,
  type OutboxActionRecord,
  type OutboxRunnerDb,
  type OutboxTmsClient,
} from "@/lib/outbox/outbox";
import { TmsUnavailableError, TmsValidationError } from "@/lib/tms/client";
import type { TmsWriteShipmentResponse } from "@/lib/tms/types";

const TUESDAY_IST = new Date("2026-12-22T06:00:00.000Z");

function makeFakeTmsClient(
  overrides: Partial<OutboxTmsClient> = {},
): OutboxTmsClient {
  const okResponse: TmsWriteShipmentResponse = {
    awb: "DLV100",
    status: "REATTEMPT_SCHEDULED",
    next_attempt: { date: "2026-12-23", slot: "morning" },
    address: { line1: "Line 1", city: "Mumbai", pincode: "400013" },
    payment_mode: "COD",
    payment_link: null,
    opted_out: false,
  };
  return {
    checkPincode: vi.fn(async (pincode) => ({
      pincode,
      valid: true,
      serviceable: true,
      usable: true,
    })),
    getShipment: vi.fn(async () => ({
      awb: "DLV100",
      status: "NDR",
      payment_mode: "COD",
      address: { line1: "Line 1", city: "Mumbai", pincode: "400013" },
      next_attempt: null,
      opted_out: false,
      timeline: [],
    })),
    reattempt: vi.fn(async () => okResponse),
    updateAddress: vi.fn(async () => okResponse),
    setPaymentModePrepaid: vi.fn(async () => okResponse),
    markRto: vi.fn(async () => ({ ...okResponse, status: "RTO_INITIATED" })),
    optOut: vi.fn(async () => ({ ...okResponse, opted_out: true })),
    ...overrides,
  };
}

function makeInMemorySystem() {
  const outbox: OutboxActionRecord[] = [];
  const lockedIds = new Set<string>();
  const conversations = new Map<
    string,
    { id: string; awb: string; state: string; language: "en"; slots?: unknown }
  >([
    [
      "conv_1",
      { id: "conv_1", awb: "DLV100", state: "CONFIRMING", language: "en" },
    ],
  ]);
  const timelines: Array<{ awb: string; type: string; data: unknown }> = [];
  const messages: Array<{ conversationId: string; text: string }> = [];

  const handleTurnDb: HandleTurnDb = {
    async $transaction(fn) {
      return fn({
        conversation: {
          async update({ where, data }) {
            const c = conversations.get(where.id);
            if (c) {
              c.state = data.state;
              c.slots = data.slots;
            }
          },
        },
        timelineEvent: {
          async createMany({ data }) {
            timelines.push(...data);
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
    conversation: {
      async update({ where, data }) {
        const c = conversations.get(where.id);
        if (c) c.state = data.state;
      },
    },
    timelineEvent: {
      async create({ data }) {
        timelines.push(data);
      },
    },
  };

  const runnerDb: OutboxRunnerDb = {
    outboxAction: handleTurnDb.outboxAction,
    timelineEvent: handleTurnDb.timelineEvent,
    async claimAndRunPending(awb, limit, handler) {
      let count = 0;
      for (const rec of outbox) {
        if (count >= limit) break;
        if (rec.status !== "PENDING") continue;
        if (awb && rec.awb !== awb) continue;
        if (lockedIds.has(rec.id)) continue; // Simulate FOR UPDATE SKIP LOCKED

        lockedIds.add(rec.id);
        try {
          const conv = Array.from(conversations.values()).find(
            (c) => c.awb === rec.awb,
          );
          await handler({
            record: rec,
            shipment: { awb: rec.awb, brand: "Wakefit", city: "Mumbai" },
            conversation: conv
              ? { id: conv.id, language: conv.language }
              : null,
            tx: {
              outboxAction: handleTurnDb.outboxAction,
              timelineEvent: handleTurnDb.timelineEvent,
              conversation: handleTurnDb.conversation,
              message: {
                async create({ data }) {
                  messages.push({
                    conversationId: data.conversationId,
                    text: data.text,
                  });
                },
              },
            },
          });
          count += 1;
        } finally {
          lockedIds.delete(rec.id);
        }
      }
      return count;
    },
  };

  return { outbox, conversations, timelines, messages, handleTurnDb, runnerDb };
}

describe("outbox & runOutbox", () => {
  it("TMS down then recovered on next tick: PENDING -> DONE, done message sent once", async () => {
    const sys = makeInMemorySystem();
    const tmsDown = makeFakeTmsClient({
      reattempt: vi.fn(async () => {
        throw new TmsUnavailableError("TMS 503", 5, 503);
      }),
    });

    const turnRes = await handleTurn({
      conversationId: "conv_1",
      conversation: {
        state: "CONFIRMING",
        language: "en",
        mode: "AGENT",
        slots: {
          pendingAction: "reattempt",
          date: "2026-12-23",
          slot: "morning",
        },
      },
      shipment: {
        awb: "DLV100",
        brand: "Wakefit",
        reasonCode: "CUSTOMER_NOT_REACHABLE",
        status: "IN_CONVERSATION",
        city: "Mumbai",
      },
      intent: { type: "confirm_yes" },
      now: TUESDAY_IST,
      tmsClient: tmsDown,
      db: sys.handleTurnDb,
    });

    expect(turnRes.replies[0]).toBe(
      "Your request is saved; we will confirm shortly.",
    );
    expect(sys.outbox[0]?.status).toBe("PENDING");
    expect(sys.messages).toHaveLength(0);

    // Next cron tick: TMS recovered
    const tmsRecovered = makeFakeTmsClient();
    const tick1 = await runOutbox({
      db: sys.runnerDb,
      tmsClient: tmsRecovered,
    });
    expect(tick1).toEqual({
      processed: 1,
      confirmed: 1,
      stillPending: 0,
      failed: 0,
    });
    expect(sys.outbox[0]?.status).toBe("DONE");
    expect(sys.conversations.get("conv_1")?.state).toBe("DONE");
    expect(sys.messages).toHaveLength(1);
    expect(sys.messages[0]?.text).toContain("Wed, 23 Dec");
    expect(sys.timelines.some((t) => t.type === "TMS_CONFIRMED")).toBe(true);

    // Second tick does nothing
    const tick2 = await runOutbox({
      db: sys.runnerDb,
      tmsClient: tmsRecovered,
    });
    expect(tick2.processed).toBe(0);
    expect(sys.messages).toHaveLength(1);
  });

  it("422 TmsValidationError in runOutbox marks FAILED and hands to ops", async () => {
    const sys = makeInMemorySystem();
    sys.outbox.push({
      id: "outbox_1",
      awb: "DLV100",
      action: "reattempt",
      payload: { date: "2026-12-27", slot: "morning" },
      idempotencyKey: "key_1",
      status: "PENDING",
      attempts: 0,
      lastError: null,
    });

    const tms422 = makeFakeTmsClient({
      reattempt: vi.fn(async () => {
        throw new TmsValidationError(422, "BAD_DATE", "Bad date", {});
      }),
    });

    const summary = await runOutbox({
      db: sys.runnerDb,
      tmsClient: tms422,
      opsContact: "ops@dellivery.in",
    });

    expect(summary.failed).toBe(1);
    expect(sys.outbox[0]?.status).toBe("FAILED");
    expect(sys.conversations.get("conv_1")?.state).toBe("HANDED_TO_OPS");
    expect(sys.messages[0]?.text).toContain("ops@dellivery.in");
    expect(sys.timelines.some((t) => t.type === "ACTION_FAILED")).toBe(true);
    expect(sys.timelines.some((t) => t.type === "HANDED_TO_OPS")).toBe(true);
  });

  it("lost response verified via shipment timeline marks DONE without double-booking", async () => {
    const sys = makeInMemorySystem();
    sys.outbox.push({
      id: "outbox_99",
      awb: "DLV100",
      action: "reattempt",
      payload: { date: "2026-12-23", slot: "morning" },
      idempotencyKey: "key_99",
      status: "PENDING",
      attempts: 0,
      lastError: null,
    });

    const tmsLost = makeFakeTmsClient({
      reattempt: vi.fn(async () => {
        throw new TmsUnavailableError("Timeout reading response", 5);
      }),
      getShipment: vi.fn(async () => ({
        awb: "DLV100",
        status: "REATTEMPT_SCHEDULED",
        payment_mode: "COD",
        address: { line1: "Line 1", city: "Mumbai", pincode: "400013" },
        next_attempt: { date: "2026-12-23", slot: "morning" as const },
        opted_out: false,
        timeline: [
          {
            at: "2026-12-22T06:50:00.000Z",
            event: "REATTEMPT_SCHEDULED",
            detail: "2026-12-23 morning: ndr-rescue:outbox_99",
          },
        ],
      })),
    });

    const summary = await runOutbox({
      db: sys.runnerDb,
      tmsClient: tmsLost,
    });

    expect(summary.confirmed).toBe(1);
    expect(sys.outbox[0]?.status).toBe("DONE");
    expect(sys.timelines.some((t) => t.type === "TMS_CONFIRMED")).toBe(true);
    expect(sys.messages).toHaveLength(1);
  });

  it("two concurrent runOutbox calls execute a PENDING action only once", async () => {
    const sys = makeInMemorySystem();
    sys.outbox.push({
      id: "outbox_1",
      awb: "DLV100",
      action: "reattempt",
      payload: { date: "2026-12-23", slot: "morning" },
      idempotencyKey: "key_1",
      status: "PENDING",
      attempts: 0,
      lastError: null,
    });

    const reattemptSpy = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 20));
      return {
        awb: "DLV100",
        status: "REATTEMPT_SCHEDULED",
        next_attempt: { date: "2026-12-23" as const, slot: "morning" as const },
        address: { line1: "Line 1", city: "Mumbai", pincode: "400013" },
        payment_mode: "COD",
        payment_link: null,
        opted_out: false,
      };
    });

    const tmsClient = makeFakeTmsClient({ reattempt: reattemptSpy });

    const [a, b] = await Promise.all([
      runOutbox({ db: sys.runnerDb, tmsClient }),
      runOutbox({ db: sys.runnerDb, tmsClient }),
    ]);

    expect(a.processed + b.processed).toBe(1);
    expect(reattemptSpy).toHaveBeenCalledTimes(1);
    expect(sys.messages).toHaveLength(1);
  });
});
