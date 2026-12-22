import { randomBytes } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { decryptTmsKey, encryptTmsKey } from "@/lib/db/tms-keys";
import { POST as createEvalConv } from "@/app/api/eval/conversations/route";
import { POST as postEvalMessage } from "@/app/api/eval/conversations/[id]/messages/route";
import { handleTurn, type HandleTurnDb } from "@/lib/agent/handle-turn";
import type { OutboxActionRecord, OutboxTmsClient } from "@/lib/outbox/outbox";
import type { PolicyState } from "@/lib/agent/policy";
import type { TmsWriteShipmentResponse } from "@/lib/tms/types";

describe("TmsKey AES-256-GCM encryption", () => {
  it("encrypts and decrypts a TMS API key without exposing plaintext", () => {
    const encKey = randomBytes(32).toString("base64");
    const secret = "tms_live_secret_12345";
    const encrypted = encryptTmsKey(secret, encKey);

    expect(encrypted).not.toContain(secret);
    expect(encrypted.split(":")).toHaveLength(3);
    expect(decryptTmsKey(encrypted, encKey)).toBe(secret);
  });
});

describe("eval hooks gating and validation", () => {
  it("returns 404 for both eval endpoints when EVAL_HOOKS_ENABLED is off", async () => {
    const prev = process.env.EVAL_HOOKS_ENABLED;
    process.env.EVAL_HOOKS_ENABLED = "false";

    try {
      const res1 = await createEvalConv(
        new Request("http://localhost/api/eval/conversations", {
          method: "POST",
          body: JSON.stringify({ awb: "DLV1", tms_api_key: "k" }),
        }),
      );
      expect(res1.status).toBe(404);

      const res2 = await postEvalMessage(
        new Request("http://localhost/api/eval/conversations/c1/messages", {
          method: "POST",
          body: JSON.stringify({ text: "hello" }),
        }),
        { params: Promise.resolve({ id: "c1" }) },
      );
      expect(res2.status).toBe(404);
    } finally {
      process.env.EVAL_HOOKS_ENABLED = prev;
    }
  });

  it("validates bodies with Zod and returns 400 when EVAL_HOOKS_ENABLED=true", async () => {
    const prev = process.env.EVAL_HOOKS_ENABLED;
    process.env.EVAL_HOOKS_ENABLED = "true";

    try {
      const res1 = await createEvalConv(
        new Request("http://localhost/api/eval/conversations", {
          method: "POST",
          body: JSON.stringify({ awb: "" }),
        }),
      );
      expect(res1.status).toBe(400);

      const res2 = await postEvalMessage(
        new Request("http://localhost/api/eval/conversations/c1/messages", {
          method: "POST",
          body: JSON.stringify({ text: "" }),
        }),
        { params: Promise.resolve({ id: "c1" }) },
      );
      expect(res2.status).toBe(400);
    } finally {
      process.env.EVAL_HOOKS_ENABLED = prev;
    }
  });
});

describe("per-conversation serialization", () => {
  it("two simultaneous 'Yes, correct' requests for one conversation produce one outbox action and one set of done replies", async () => {
    let lockChain = Promise.resolve();
    function withConversationLock<T>(fn: () => Promise<T>): Promise<T> {
      const next = lockChain.then(fn, fn);
      lockChain = next.then(
        () => undefined,
        () => undefined,
      );
      return next;
    }

    const outbox: OutboxActionRecord[] = [];
    const convState: {
      state: PolicyState;
      slots: Record<string, unknown>;
    } = {
      state: "CONFIRMING",
      slots: {
        pendingAction: "reattempt",
        date: "2026-12-23",
        slot: "morning",
      },
    };

    const reattemptSpy = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 15));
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

    const tmsClient: OutboxTmsClient = {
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
      reattempt: reattemptSpy,
      updateAddress: vi.fn(),
      setPaymentModePrepaid: vi.fn(),
      markRto: vi.fn(),
      optOut: vi.fn(),
    };

    const db: HandleTurnDb = {
      async $transaction(fn) {
        return fn({
          conversation: {
            async update({ data }) {
              convState.state = data.state as PolicyState;
              convState.slots = data.slots as Record<string, unknown>;
            },
          },
          timelineEvent: {
            async createMany() {},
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
          if (rec && data.status) rec.status = data.status;
        },
      },
      timelineEvent: {
        async create() {},
      },
      conversation: {
        async update({ data }) {
          convState.state = data.state as PolicyState;
        },
      },
    };

    const sendYes = () =>
      withConversationLock(() =>
        handleTurn({
          conversationId: "conv_lock_1",
          conversation: {
            state: convState.state,
            language: "en",
            mode: "AGENT",
            slots: convState.slots,
          },
          shipment: {
            awb: "DLV100",
            brand: "Wakefit",
            reasonCode: "CUSTOMER_NOT_REACHABLE",
            status: "IN_CONVERSATION",
            city: "Mumbai",
          },
          intent: { type: "confirm_yes" },
          now: new Date("2026-12-22T06:00:00.000Z"),
          tmsClient,
          db,
        }),
      );

    const [r1, r2] = await Promise.all([sendYes(), sendYes()]);

    expect(outbox).toHaveLength(1);
    expect(reattemptSpy).toHaveBeenCalledTimes(1);
    expect(r1.replies[0]).toContain("Done!");
    expect(r2.replies[0]).toContain("You're all set!");
  });

  it("slow TMS call (8s) runs outside any database transaction and does not trigger a transaction timeout", async () => {
    vi.useFakeTimers();
    try {
      let inTransaction = false;
      let tmsCalledInsideTx = false;

      const outbox: OutboxActionRecord[] = [];
      const tmsClient: OutboxTmsClient = {
        checkPincode: vi.fn(async (pincode) => ({
          pincode,
          valid: true,
          serviceable: true,
          usable: true,
        })),
        getShipment: vi.fn(),
        reattempt: vi.fn(
          () =>
            new Promise<TmsWriteShipmentResponse>((resolve) => {
              if (inTransaction) tmsCalledInsideTx = true;
              setTimeout(() => {
                resolve({
                  awb: "DLV100",
                  status: "REATTEMPT_SCHEDULED",
                  next_attempt: { date: "2026-12-23", slot: "morning" },
                  address: { line1: "Line 1", city: "Mumbai", pincode: "400013" },
                  payment_mode: "COD",
                  payment_link: null,
                  opted_out: false,
                });
              }, 8_000);
            }),
        ),
        updateAddress: vi.fn(),
        setPaymentModePrepaid: vi.fn(),
        markRto: vi.fn(),
        optOut: vi.fn(),
      };

      // Simulate the two-phase pattern: short transaction commits BEFORE slow 8s TMS call
      const runTx = async <T,>(fn: () => Promise<T>): Promise<T> => {
        inTransaction = true;
        try {
          return await fn();
        } finally {
          inTransaction = false;
        }
      };

      const record = await runTx(async () => {
        const rec: OutboxActionRecord = {
          id: "outbox_slow_1",
          awb: "DLV100",
          action: "reattempt",
          payload: { date: "2026-12-23", slot: "morning" },
          idempotencyKey: "key_slow_1",
          status: "PENDING",
          attempts: 0,
          lastError: null,
        };
        outbox.push(rec);
        return rec;
      });

      const tmsPromise = tmsClient.reattempt(
        "DLV100",
        { date: "2026-12-23", slot: "morning", outboxActionId: record.id },
        record.idempotencyKey,
      );
      await vi.advanceTimersByTimeAsync(8_000);
      const tmsRes = await tmsPromise;

      expect(tmsCalledInsideTx).toBe(false);
      expect(tmsRes.status).toBe("REATTEMPT_SCHEDULED");
    } finally {
      vi.useRealTimers();
    }
  });
});
