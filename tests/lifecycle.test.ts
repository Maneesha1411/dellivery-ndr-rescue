import { describe, expect, it, vi } from "vitest";
import {
  runRemindersAndHandoffs,
  sendPendingOpenings,
  type LifecycleConversationRow,
  type LifecycleDb,
} from "@/lib/lifecycle";

function createFakeLifecycleDb(initial: {
  conversations: LifecycleConversationRow[];
  optOuts?: string[];
  existingMessages?: Array<{ conversationId: string; text: string }>;
}) {
  const conversations = initial.conversations;
  const optOuts = new Set(initial.optOuts ?? []);
  const messages: Array<{
    conversationId: string;
    direction: string;
    author: string;
    text: string;
  }> = (initial.existingMessages ?? []).map((m) => ({
    ...m,
    direction: "OUT",
    author: "AGENT",
  }));
  const timelines: Array<{ awb: string; type: string; data: unknown }> = [];
  const shipmentStatuses = new Map<string, string>(
    conversations.map((c) => [c.awb, c.shipment.status]),
  );

  function matchesWhere(
    c: LifecycleConversationRow,
    where: Record<string, unknown>,
  ): boolean {
    if (where.id !== undefined && c.id !== where.id) return false;
    if (where.mode !== undefined && c.mode !== where.mode) return false;
    if (
      typeof where.awb === "object" &&
      where.awb !== null &&
      "in" in where.awb
    ) {
      const awbs = (where.awb as { in: string[] }).in;
      if (!awbs.includes(c.awb)) return false;
    }
    if (Array.isArray(where.OR)) {
      const anyMatch = where.OR.some((sub) =>
        matchesWhere(c, sub as Record<string, unknown>),
      );
      if (!anyMatch) return false;
    }
    if (where.state !== undefined) {
      if (typeof where.state === "string" && c.state !== where.state) {
        return false;
      }
      if (
        typeof where.state === "object" &&
        where.state !== null &&
        "in" in where.state
      ) {
        const list = (where.state as { in: string[] }).in;
        if (!list.includes(c.state)) return false;
      }
    }
    if (
      typeof where.outcome === "object" &&
      where.outcome !== null &&
      "not" in where.outcome
    ) {
      if (c.outcome === (where.outcome as { not: unknown }).not) return false;
      if (c.outcome === undefined) return false;
    }
    if (
      typeof where.openedAt === "object" &&
      where.openedAt !== null &&
      "lte" in where.openedAt
    ) {
      const lte = (where.openedAt as { lte: Date }).lte;
      if (!c.openedAt || c.openedAt.getTime() > lte.getTime()) {
        return false;
      }
    }
    if (where.reminderSentAt === null && c.reminderSentAt !== null) {
      return false;
    }
    if (
      typeof where.reminderSentAt === "object" &&
      where.reminderSentAt !== null &&
      "lte" in where.reminderSentAt
    ) {
      const lte = (where.reminderSentAt as { lte: Date }).lte;
      if (!c.reminderSentAt || c.reminderSentAt.getTime() > lte.getTime()) {
        return false;
      }
    }
    if (where.lastCustomerAt === null && c.lastCustomerAt !== null) {
      return false;
    }
    if (
      typeof where.createdAt === "object" &&
      where.createdAt !== null &&
      "lte" in where.createdAt
    ) {
      const lte = (where.createdAt as { lte: Date }).lte;
      if (c.createdAt.getTime() > lte.getTime()) return false;
    }
    if (where.messages && typeof where.messages === "object") {
      const hasAny = messages.some((m) => m.conversationId === c.id);
      if (hasAny) return false;
    }
    if (where.shipment && typeof where.shipment === "object") {
      const st = shipmentStatuses.get(c.awb) ?? c.shipment.status;
      const cond = where.shipment as { status?: { not?: string } };
      if (cond.status?.not && st === cond.status.not) return false;
    }
    return true;
  }

  const db: LifecycleDb = {
    conversation: {
      async count({ where }) {
        return conversations.filter((c) => matchesWhere(c, where)).length;
      },
      async findMany({ where, take }) {
        const filtered = conversations.filter((c) => matchesWhere(c, where));
        return take ? filtered.slice(0, take) : filtered;
      },
      async updateMany({ where, data }) {
        let count = 0;
        for (const c of conversations) {
          if (matchesWhere(c, where)) {
            if (data.state !== undefined) c.state = String(data.state);
            if (data.language !== undefined) {
              c.language = String(data.language);
            }
            if (data.openedAt !== undefined) {
              c.openedAt = data.openedAt as Date | null;
            }
            if (data.reminderSentAt !== undefined) {
              c.reminderSentAt = data.reminderSentAt as Date;
            }
            count += 1;
          }
        }
        return { count };
      },
    },
    shipment: {
      async update({ where, data }) {
        shipmentStatuses.set(where.awb, data.status);
        for (const c of conversations) {
          if (c.awb === where.awb) {
            c.shipment.status = data.status;
          }
        }
      },
    },
    optOut: {
      async findMany({ where }) {
        return where.phoneHash.in
          .filter((h) => optOuts.has(h))
          .map((phoneHash) => ({ phoneHash }));
      },
    },
    timelineEvent: {
      async findFirst({ where }) {
        const found = timelines.find(
          (t) => t.awb === where.awb && t.type === where.type,
        );
        return found ? { id: `${found.awb}:${found.type}` } : null;
      },
      async create({ data }) {
        timelines.push(data);
      },
    },
    message: {
      async create({ data }) {
        messages.push(data);
      },
    },
  };

  return { db, conversations, messages, timelines, shipmentStatuses };
}

function makeConv(
  id: string,
  overrides: Partial<LifecycleConversationRow> = {},
): LifecycleConversationRow {
  return {
    id,
    awb: `AWB_${id}`,
    state: "OPENED",
    language: "en",
    mode: "AGENT",
    openedAt: new Date("2026-12-22T06:00:00.000Z"),
    reminderSentAt: null,
    lastCustomerAt: null,
    createdAt: new Date("2026-12-22T06:00:00.000Z"),
    shipment: {
      awb: `AWB_${id}`,
      brand: "Wakefit",
      reasonCode: "CUSTOMER_NOT_REACHABLE",
      city: "Mumbai",
      phoneHash: `hash_${id}`,
      preferredLanguage: null,
      status: "IN_CONVERSATION",
    },
    ...overrides,
  };
}

describe("lifecycle: reminders, handoffs, and openings", () => {
  it("no reply -> one reminder after 30 min -> handoff after 120 min", async () => {
    const startMs = Date.parse("2026-12-22T06:00:00.000Z");
    let nowMs = startMs;
    const { db, conversations, messages, timelines } = createFakeLifecycleDb({
      conversations: [makeConv("c1", { createdAt: new Date(startMs) })],
    });

    // At +10 min: nothing happens
    nowMs = startMs + 10 * 60_000;
    expect(
      await runRemindersAndHandoffs({ db, now: () => new Date(nowMs) }),
    ).toEqual({ remindersSent: 0, handedOff: 0 });

    // At +31 min: sends 1 reminder
    nowMs = startMs + 31 * 60_000;
    expect(
      await runRemindersAndHandoffs({ db, now: () => new Date(nowMs) }),
    ).toEqual({ remindersSent: 1, handedOff: 0 });
    expect(messages).toHaveLength(1);
    expect(conversations[0].reminderSentAt).toEqual(new Date(nowMs));

    // At +60 min: no second reminder, not yet handoff
    nowMs = startMs + 60 * 60_000;
    expect(
      await runRemindersAndHandoffs({ db, now: () => new Date(nowMs) }),
    ).toEqual({ remindersSent: 0, handedOff: 0 });

    // At +31 + 121 min: handed to ops
    nowMs = startMs + (31 + 121) * 60_000;
    expect(
      await runRemindersAndHandoffs({ db, now: () => new Date(nowMs) }),
    ).toEqual({ remindersSent: 0, handedOff: 1 });
    expect(conversations[0].state).toBe("HANDED_TO_OPS");
    expect(timelines.some((t) => t.type === "HANDED_TO_OPS")).toBe(true);
  });

  it("two ticks at the same moment still send only one reminder", async () => {
    const startMs = Date.parse("2026-12-22T06:00:00.000Z");
    const now = () => new Date(startMs + 35 * 60_000);
    const { db, messages } = createFakeLifecycleDb({
      conversations: [makeConv("c1", { createdAt: new Date(startMs) })],
    });

    const [r1, r2] = await Promise.all([
      runRemindersAndHandoffs({ db, now }),
      runRemindersAndHandoffs({ db, now }),
    ]);

    expect(r1.remindersSent + r2.remindersSent).toBe(1);
    expect(messages).toHaveLength(1);
  });

  it("skips reminder/handoff if customer replied, or if OPTED_OUT / CLOSED / HUMAN", async () => {
    const startMs = Date.parse("2026-12-22T06:00:00.000Z");
    const now = () => new Date(startMs + 200 * 60_000);
    const { db, messages } = createFakeLifecycleDb({
      conversations: [
        makeConv("replied", {
          lastCustomerAt: new Date(startMs + 40 * 60_000),
          reminderSentAt: new Date(startMs + 31 * 60_000),
        }),
        makeConv("opted_out", { state: "OPTED_OUT" }),
        makeConv("closed", { state: "CLOSED" }),
        makeConv("human", { mode: "HUMAN" }),
      ],
    });

    const res = await runRemindersAndHandoffs({ db, now });
    expect(res).toEqual({ remindersSent: 0, handedOff: 0 });
    expect(messages).toHaveLength(0);
  });

  it("sendPendingOpenings sends up to 50, skips OptOut and TMS opted_out, and never sends a second opening", async () => {
    const cNormal = makeConv("c_normal", { state: "INIT", language: null });
    const cOptOutDb = makeConv("c_optout_db", { state: "INIT", language: null });
    const cOptOutTms = makeConv("c_optout_tms", {
      state: "INIT",
      language: null,
    });

    const { db, messages, timelines, shipmentStatuses } = createFakeLifecycleDb({
      conversations: [cNormal, cOptOutDb, cOptOutTms],
      optOuts: ["hash_c_optout_db"],
    });

    const tmsClient = {
      getShipment: vi.fn(async (awb: string) => ({
        awb,
        status: "NDR",
        payment_mode: "COD",
        address: { line1: "L1", city: "Mumbai", pincode: "400013" },
        next_attempt: null,
        opted_out: awb === "AWB_c_optout_tms",
      })),
    };

    const res1 = await sendPendingOpenings({ db, tmsClient, limit: 50 });
    expect(res1).toEqual({
      checked: 3,
      sent: 1,
      skippedOptOut: 2,
      skippedResolved: 0,
      tmsCalls: 2,
      leftOver: 0,
    });
    expect(messages).toHaveLength(1);
    expect(messages[0].conversationId).toBe("c_normal");
    expect(timelines).toContainEqual({
      awb: "AWB_c_normal",
      type: "OPENING_SENT",
      data: { language: "en" },
    });
    expect(shipmentStatuses.get("AWB_c_optout_db")).toBe("OPTED_OUT");
    expect(shipmentStatuses.get("AWB_c_optout_tms")).toBe("OPTED_OUT");

    // Second tick sends nothing
    const res2 = await sendPendingOpenings({ db, tmsClient, limit: 50 });
    expect(res2).toEqual({
      checked: 0,
      sent: 0,
      skippedOptOut: 0,
      skippedResolved: 0,
      tmsCalls: 0,
      leftOver: 0,
    });
    expect(messages).toHaveLength(1);
  });

  it("sendPendingOpenings reports leftOver as total remaining INIT conversations", async () => {
    const { db } = createFakeLifecycleDb({
      conversations: [
        makeConv("i1", { state: "INIT", openedAt: null }),
        makeConv("i2", { state: "INIT", openedAt: null }),
        makeConv("i3", { state: "INIT", openedAt: null }),
        makeConv("i4", { state: "INIT", openedAt: null }),
        makeConv("i5", { state: "INIT", openedAt: null }),
      ],
    });

    const res = await sendPendingOpenings({ db, limit: 2 });
    expect(res).toEqual({
      checked: 2,
      sent: 2,
      skippedOptOut: 0,
      skippedResolved: 0,
      tmsCalls: 0,
      leftOver: 3,
    });
  });

  it("never reminds when openedAt is null", async () => {
    const startMs = Date.parse("2026-12-22T06:00:00.000Z");
    const { db, messages } = createFakeLifecycleDb({
      conversations: [
        makeConv("null_open", {
          state: "OPENED",
          openedAt: null,
          createdAt: new Date(startMs),
        }),
      ],
    });

    const res = await runRemindersAndHandoffs({
      db,
      now: () => new Date(startMs + 200 * 60_000),
    });
    expect(res).toEqual({ remindersSent: 0, handedOff: 0 });
    expect(messages).toHaveLength(0);
  });
});
