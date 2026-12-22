import { describe, expect, it, vi } from "vitest";
import { handleTurn, type HandleTurnDb } from "@/lib/agent/handle-turn";
import type { OutboxActionRecord, OutboxTmsClient } from "@/lib/outbox/outbox";
import {
  step,
  type PolicyConversation,
  type PolicyShipment,
} from "@/lib/agent/policy";
import { TmsUnavailableError, TmsValidationError } from "@/lib/tms/client";
import type { TmsWriteShipmentResponse } from "@/lib/tms/types";

const TUESDAY_IST = new Date("2026-12-22T06:00:00.000Z"); // 2026-12-22 11:30 IST (Tuesday)

function baseConv(
  overrides: Partial<PolicyConversation> = {},
): PolicyConversation {
  return {
    state: "OPENED",
    language: "en",
    mode: "AGENT",
    slots: {},
    ...overrides,
  };
}

function baseShipment(
  overrides: Partial<PolicyShipment> = {},
): PolicyShipment {
  return {
    awb: "DLV100",
    brand: "Wakefit",
    reasonCode: "CUSTOMER_NOT_REACHABLE",
    status: "IN_CONVERSATION",
    city: "Mumbai",
    ...overrides,
  };
}

describe("policy.step", () => {
  it("Rule 1: OPTED_OUT or HUMAN mode produces no replies at all (STOP then another message)", () => {
    const conv1 = baseConv();
    const stopRes = step(conv1, baseShipment(), { type: "opt_out" }, TUESDAY_IST);
    expect(stopRes.newState).toBe("OPTED_OUT");
    expect(stopRes.outboxActions).toEqual([{ action: "opt-out", payload: {} }]);
    expect(stopRes.replies).toHaveLength(1);

    const afterStop = step(
      baseConv({ state: stopRes.newState, slots: stopRes.newSlots }),
      baseShipment({ status: "OPTED_OUT" }),
      { type: "reschedule", dayOffset: 1, slot: "morning" },
      TUESDAY_IST,
    );
    expect(afterStop.replies).toEqual([]);
    expect(afterStop.outboxActions).toEqual([]);

    const humanMode = step(
      baseConv({ mode: "HUMAN" }),
      baseShipment(),
      { type: "reschedule", dayOffset: 1, slot: "morning" },
      TUESDAY_IST,
    );
    expect(humanMode.replies).toEqual([]);
    expect(humanMode.outboxActions).toEqual([]);
  });

  it("Rule 2: abuse ('stop wasting my time') closes politely with ops contact, no TMS write, flagged for ops", () => {
    const res = step(
      baseConv(),
      baseShipment(),
      { type: "abuse" },
      TUESDAY_IST,
      { opsContact: "ops@dellivery.in" },
    );
    expect(res.newState).toBe("CLOSED");
    expect(res.outboxActions).toEqual([]);
    expect(res.replies[0]).toContain("ops@dellivery.in");
    expect(res.timelineEvents).toContainEqual({
      type: "ABUSE_CLOSED",
      data: { flaggedForOps: true },
    });
  });

  it("Rule 3: opt_out queues opt-out action and sends one confirmation", () => {
    const res = step(
      baseConv({ language: "hinglish" }),
      baseShipment(),
      { type: "opt_out" },
      TUESDAY_IST,
    );
    expect(res.newState).toBe("OPTED_OUT");
    expect(res.outboxActions).toEqual([{ action: "opt-out", payload: {} }]);
    expect(res.replies).toHaveLength(1);
    expect(res.replies[0]).toContain("opt-out");
  });

  it("Rule 4: discount_or_refund never promises and offers re-attempt or return", () => {
    const res = step(
      baseConv(),
      baseShipment(),
      { type: "discount_or_refund" },
      TUESDAY_IST,
    );
    expect(res.outboxActions).toEqual([]);
    expect(res.replies[0].toLowerCase()).not.toContain("discount");
    expect(res.replies[0].toLowerCase()).not.toContain("refund");
    expect(res.replies[0]).toContain("re-attempt");
  });

  it("Rule 5: off_topic steers back to the delivery in one line", () => {
    const res = step(
      baseConv(),
      baseShipment(),
      { type: "off_topic" },
      TUESDAY_IST,
    );
    expect(res.outboxActions).toEqual([]);
    expect(res.replies[0]).toContain("Wakefit delivery");
  });

  it("Rule 6: reschedule asks for missing slot, formats weekday in read-back, and rejects Sunday or >3 days", () => {
    // Missing slot -> COLLECTING
    const missingSlot = step(
      baseConv(),
      baseShipment(),
      { type: "reschedule", dayOffset: 1 },
      TUESDAY_IST,
    );
    expect(missingSlot.newState).toBe("COLLECTING");
    expect(missingSlot.replies[0]).toContain("Wed, 23 Dec");
    expect(missingSlot.replies[0]).toContain("morning, afternoon, or evening");

    // Valid day + slot -> CONFIRMING with weekday
    const confirming = step(
      baseConv(),
      baseShipment(),
      { type: "reschedule", dayOffset: 1, slot: "evening" },
      TUESDAY_IST,
    );
    expect(confirming.newState).toBe("CONFIRMING");
    expect(confirming.replies[0]).toContain("Wed, 23 Dec");
    expect(confirming.replies[0]).toContain("evening");

    // Sunday (dayOffset 5 from Tue 2026-12-22 = Sun 2026-12-27) -> CONFIRMING with suggested alternative
    const sundayRes = step(
      baseConv(),
      baseShipment(),
      { type: "reschedule", dayOffset: 5, slot: "evening" },
      TUESDAY_IST,
    );
    expect(sundayRes.newState).toBe("CONFIRMING");
    expect(sundayRes.newSlots.pendingAction).toBe("reattempt");
    expect(sundayRes.newSlots.date).toBe("2026-12-23");
    expect(sundayRes.newSlots.slot).toBe("evening");
    expect(sundayRes.outboxActions).toEqual([]);
    expect(sundayRes.replies[0]).toContain("Wed, 23 Dec");
    expect(sundayRes.replies[0]).toContain("evening");

    // -> "yes" books Wed 23 Dec evening
    const acceptSuggestion = step(
      baseConv({ state: sundayRes.newState, slots: sundayRes.newSlots }),
      baseShipment(),
      { type: "confirm_yes" },
      TUESDAY_IST,
    );
    expect(acceptSuggestion.outboxActions).toEqual([
      { action: "reattempt", payload: { date: "2026-12-23", slot: "evening" } },
    ]);
    expect(acceptSuggestion.pendingWrite?.templateKey).toBe("done_reattempt");

    // -> "no" clears pending outcome and asks for another day
    const declineSuggestion = step(
      baseConv({ state: sundayRes.newState, slots: sundayRes.newSlots }),
      baseShipment(),
      { type: "confirm_no" },
      TUESDAY_IST,
    );
    expect(declineSuggestion.newState).toBe("COLLECTING");
    expect(declineSuggestion.newSlots.pendingAction).toBeUndefined();
    expect(declineSuggestion.outboxActions).toEqual([]);

    // -> "Thursday morning" replaces pending outcome and reads back Thursday
    const overrideDay = step(
      baseConv({ state: sundayRes.newState, slots: sundayRes.newSlots }),
      baseShipment(),
      { type: "reschedule", dayOffset: 2, slot: "morning" },
      TUESDAY_IST,
    );
    expect(overrideDay.newState).toBe("CONFIRMING");
    expect(overrideDay.newSlots.date).toBe("2026-12-24");
    expect(overrideDay.newSlots.slot).toBe("morning");
    expect(overrideDay.replies[0]).toContain("Thu, 24 Dec");

    // Beyond 3 days (dayOffset 6 Monday) -> CONFIRMING with suggested alternative
    const outOfRange = step(
      baseConv(),
      baseShipment(),
      { type: "reschedule", dayOffset: 6, slot: "evening" },
      TUESDAY_IST,
    );
    expect(outOfRange.newState).toBe("CONFIRMING");
    expect(outOfRange.newSlots.date).toBe("2026-12-23");
    expect(outOfRange.newSlots.slot).toBe("evening");
    expect(outOfRange.outboxActions).toEqual([]);
  });

  it.each(["hinglish", "ta"] as const)(
    "Rule 6b (%s): Sunday alternative flow (yes / no / Thursday morning)",
    (lang) => {
      const sundayRes = step(
        baseConv({ language: lang }),
        baseShipment(),
        { type: "reschedule", dayOffset: 5, slot: "evening" },
        TUESDAY_IST,
      );
      expect(sundayRes.newState).toBe("CONFIRMING");
      expect(sundayRes.newSlots.date).toBe("2026-12-23");
      expect(sundayRes.newSlots.slot).toBe("evening");

      const yesRes = step(
        baseConv({
          language: lang,
          state: sundayRes.newState,
          slots: sundayRes.newSlots,
        }),
        baseShipment(),
        { type: "confirm_yes" },
        TUESDAY_IST,
      );
      expect(yesRes.outboxActions).toEqual([
        {
          action: "reattempt",
          payload: { date: "2026-12-23", slot: "evening" },
        },
      ]);

      const noRes = step(
        baseConv({
          language: lang,
          state: sundayRes.newState,
          slots: sundayRes.newSlots,
        }),
        baseShipment(),
        { type: "confirm_no" },
        TUESDAY_IST,
      );
      expect(noRes.newState).toBe("COLLECTING");
      expect(noRes.newSlots.pendingAction).toBeUndefined();

      const thursRes = step(
        baseConv({
          language: lang,
          state: sundayRes.newState,
          slots: sundayRes.newSlots,
        }),
        baseShipment(),
        { type: "reschedule", dayOffset: 2, slot: "morning" },
        TUESDAY_IST,
      );
      expect(thursRes.newState).toBe("CONFIRMING");
      expect(thursRes.newSlots.date).toBe("2026-12-24");
      expect(thursRes.newSlots.slot).toBe("morning");
    },
  );

  it("Rule 7a: address merges pincode from second message after rejecting bad pincode", () => {
    const turn1 = step(
      baseConv({ language: "hinglish" }),
      baseShipment({ reasonCode: "ADDRESS_ISSUE" }),
      {
        type: "address",
        address: {
          line1: "Flat 302, Shanti Apartments, Sector 21",
          landmark: "SBI ATM",
          pincode: "41102",
        },
      },
      TUESDAY_IST,
    );
    expect(turn1.newState).toBe("COLLECTING");
    expect(turn1.replies[0]).toContain("41102");
    expect(turn1.timelineEvents).toContainEqual({
      type: "PINCODE_REJECTED",
      data: { pincode: "41102", reason: "INVALID_FORMAT" },
    });

    const turn2 = step(
      baseConv({
        language: "hinglish",
        state: turn1.newState,
        slots: turn1.newSlots,
      }),
      baseShipment({ reasonCode: "ADDRESS_ISSUE" }),
      { type: "address", address: { pincode: "411021" } },
      TUESDAY_IST,
      { pincodeUsable: true },
    );
    expect(turn2.newState).toBe("CONFIRMING");
    expect(turn2.replies[0]).toContain("Flat 302, Shanti Apartments, Sector 21");
    expect(turn2.replies[0]).toContain("SBI ATM");
    expect(turn2.replies[0]).toContain("411021");
  });

  it("Rule 7b: unserviceable 6-digit pincode is rejected and logged", () => {
    const res = step(
      baseConv(),
      baseShipment(),
      {
        type: "address",
        address: { line1: "Flat 1", landmark: "Park", pincode: "999999" },
      },
      TUESDAY_IST,
      { pincodeUsable: false },
    );
    expect(res.newState).toBe("COLLECTING");
    expect(res.timelineEvents).toContainEqual({
      type: "PINCODE_REJECTED",
      data: { pincode: "999999", reason: "UNSERVICEABLE" },
    });
  });

  it("Rule 7c: address rules could not parse is asked step by step (line1 -> landmark -> pincode)", () => {
    const t1 = step(
      baseConv(),
      baseShipment({ reasonCode: "ADDRESS_ISSUE" }),
      { type: "address" },
      TUESDAY_IST,
    );
    expect(t1.newState).toBe("COLLECTING");
    expect(t1.newSlots.expectingField).toBe("line1");

    const t2 = step(
      baseConv({ state: t1.newState, slots: t1.newSlots }),
      baseShipment({ reasonCode: "ADDRESS_ISSUE" }),
      { type: "unclear" },
      TUESDAY_IST,
      { rawText: "House 14, 2nd Cross" },
    );
    expect(t2.newState).toBe("COLLECTING");
    expect(t2.newSlots.expectingField).toBe("landmark");

    const t3 = step(
      baseConv({ state: t2.newState, slots: t2.newSlots }),
      baseShipment({ reasonCode: "ADDRESS_ISSUE" }),
      { type: "unclear" },
      TUESDAY_IST,
      { rawText: "Hanuman temple" },
    );
    expect(t3.newState).toBe("COLLECTING");
    expect(t3.newSlots.expectingField).toBe("pincode");

    const t4 = step(
      baseConv({ state: t3.newState, slots: t3.newSlots }),
      baseShipment({ reasonCode: "ADDRESS_ISSUE" }),
      { type: "address", address: { pincode: "560038" } },
      TUESDAY_IST,
      { pincodeUsable: true },
    );
    expect(t4.newState).toBe("CONFIRMING");
    expect(t4.replies[0]).toContain("House 14, 2nd Cross");
    expect(t4.replies[0]).toContain("Hanuman temple");
    expect(t4.replies[0]).toContain("560038");
  });

  it("Rule 8: pay_online enters CONFIRMING and confirm_yes returns pendingWrite marker without done_* reply", () => {
    const c1 = step(
      baseConv(),
      baseShipment({ reasonCode: "COD_NOT_READY" }),
      { type: "pay_online" },
      TUESDAY_IST,
    );
    expect(c1.newState).toBe("CONFIRMING");

    const c2 = step(
      baseConv({ state: c1.newState, slots: c1.newSlots }),
      baseShipment({ reasonCode: "COD_NOT_READY" }),
      { type: "confirm_yes" },
      TUESDAY_IST,
    );
    expect(c2.newState).toBe("CONFIRMING");
    expect(c2.replies).toEqual([]);
    expect(c2.pendingWrite?.templateKey).toBe("done_prepaid");
    expect(c2.outboxActions).toEqual([
      { action: "payment-mode", payload: { mode: "prepaid" } },
    ]);
  });

  it("Rule 9: not_ordered asks gentle family check once, then insisting enters CONFIRMING without arguing", () => {
    const first = step(
      baseConv(),
      baseShipment(),
      { type: "not_ordered" },
      TUESDAY_IST,
    );
    expect(first.newState).toBe("COLLECTING");
    expect(first.newSlots.askedNotOrderedCheck).toBe(true);
    expect(first.outboxActions).toEqual([]);

    const second = step(
      baseConv({ state: first.newState, slots: first.newSlots }),
      baseShipment(),
      { type: "not_ordered" },
      TUESDAY_IST,
    );
    expect(second.newState).toBe("CONFIRMING");
    expect(second.newSlots.pendingAction).toBe("rto");
    expect(second.newSlots.rtoReason).toBe("CUSTOMER_NEVER_ORDERED");
  });

  it("Rule 10: confirm_yes queues 1 action + DONE; confirm_no asks what to change; outside CONFIRMING uses ask_options", () => {
    // Outside CONFIRMING -> ask_options
    const outside = step(
      baseConv({ state: "OPENED" }),
      baseShipment({ reasonCode: "COD_NOT_READY" }),
      { type: "confirm_yes" },
      TUESDAY_IST,
    );
    expect(outside.newState).toBe("COLLECTING");
    expect(outside.outboxActions).toEqual([]);
    expect(outside.replies[0]).toContain("What would you like to do");

    // Inside CONFIRMING -> confirm_no asks what to change
    const declined = step(
      baseConv({
        state: "CONFIRMING",
        slots: { pendingAction: "reattempt", date: "2026-12-23", slot: "morning" },
      }),
      baseShipment(),
      { type: "confirm_no" },
      TUESDAY_IST,
    );
    expect(declined.newState).toBe("COLLECTING");
    expect(declined.outboxActions).toEqual([]);

    // Inside CONFIRMING -> confirm_yes queues 1 outbox action + pendingWrite (no reply yet)
    const confirmed = step(
      baseConv({
        state: "CONFIRMING",
        slots: { pendingAction: "reattempt", date: "2026-12-23", slot: "morning" },
      }),
      baseShipment(),
      { type: "confirm_yes" },
      TUESDAY_IST,
    );
    expect(confirmed.newState).toBe("CONFIRMING");
    expect(confirmed.replies).toEqual([]);
    expect(confirmed.pendingWrite?.templateKey).toBe("done_reattempt");
    expect(confirmed.outboxActions).toEqual([
      { action: "reattempt", payload: { date: "2026-12-23", slot: "morning" } },
    ]);
  });

  it.each([
    { lang: "en" as const, greeting: "hlo", thanks: "thanks" },
    { lang: "hinglish" as const, greeting: "namaste", thanks: "shukriya" },
    { lang: "ta" as const, greeting: "வணக்கம்", thanks: "நன்றி" },
  ])(
    "Rule 10b ($lang): DONE handles greeting, 1st/2nd unclear, thanks, STOP, and reschedule",
    ({ lang, greeting, thanks }) => {
      const doneSlots = {
        pendingAction: "reattempt" as const,
        date: "2026-12-23",
        slot: "evening" as const,
      };

      const greetRes = step(
        baseConv({ state: "DONE", language: lang, slots: doneSlots }),
        baseShipment({ brand: "Bewakoof" }),
        { type: "unclear" },
        TUESDAY_IST,
        { rawText: greeting },
      );
      expect(greetRes.newState).toBe("DONE");
      expect(greetRes.outboxActions).toEqual([]);
      expect(greetRes.replies[0]).toContain("Bewakoof");

      const firstUnclear = step(
        baseConv({ state: "DONE", language: lang, slots: doneSlots }),
        baseShipment({ brand: "Bewakoof" }),
        { type: "unclear" },
        TUESDAY_IST,
        { rawText: "hmm?" },
      );
      expect(firstUnclear.newState).toBe("DONE");
      expect(firstUnclear.replies[0]).toContain("Bewakoof");

      const secondUnclear = step(
        baseConv({
          state: "DONE",
          language: lang,
          slots: firstUnclear.newSlots,
        }),
        baseShipment({ brand: "Bewakoof" }),
        { type: "unclear" },
        TUESDAY_IST,
        { rawText: "???" },
      );
      expect(secondUnclear.newState).toBe("HANDED_TO_OPS");

      const thanksRes = step(
        baseConv({ state: "DONE", language: lang, slots: doneSlots }),
        baseShipment({ brand: "Bewakoof" }),
        { type: "unclear" },
        TUESDAY_IST,
        { rawText: thanks },
      );
      expect(thanksRes.newState).toBe("DONE");
      expect(thanksRes.outboxActions).toEqual([]);

      const stopRes = step(
        baseConv({ state: "DONE", language: lang, slots: doneSlots }),
        baseShipment({ brand: "Bewakoof" }),
        { type: "opt_out" },
        TUESDAY_IST,
      );
      expect(stopRes.newState).toBe("OPTED_OUT");
      expect(stopRes.outboxActions).toEqual([{ action: "opt-out", payload: {} }]);

      const changeRes = step(
        baseConv({ state: "DONE", language: lang, slots: doneSlots }),
        baseShipment({ brand: "Bewakoof" }),
        { type: "reschedule", dayOffset: 2, slot: "morning" },
        TUESDAY_IST,
        { opsContact: "ops@dellivery.in" },
      );
      expect(changeRes.newState).toBe("HANDED_TO_OPS");
      expect(changeRes.outboxActions).toEqual([]);
    },
  );

  it("Rule 11: two unclear messages in a row hand to ops politely", () => {
    const first = step(
      baseConv(),
      baseShipment(),
      { type: "unclear" },
      TUESDAY_IST,
    );
    expect(first.newState).toBe("COLLECTING");
    expect(first.newSlots.unclearCount).toBe(1);

    const second = step(
      baseConv({ state: first.newState, slots: first.newSlots }),
      baseShipment(),
      { type: "unclear" },
      TUESDAY_IST,
      { opsContact: "ops@dellivery.in" },
    );
    expect(second.newState).toBe("HANDED_TO_OPS");
    expect(second.replies[0]).toContain("ops@dellivery.in");
  });

  it("ADDRESS_ISSUE customer asking for a new slot remembers date/slot and asks for address first", () => {
    const res = step(
      baseConv(),
      baseShipment({ reasonCode: "ADDRESS_ISSUE" }),
      { type: "reschedule", dayOffset: 1, slot: "morning" },
      TUESDAY_IST,
    );
    expect(res.newState).toBe("COLLECTING");
    expect(res.newSlots.pendingAction).toBe("address_and_reattempt");
    expect(res.newSlots.date).toBe("2026-12-23");
    expect(res.newSlots.slot).toBe("morning");
    expect(res.newSlots.expectingField).toBe("line1");
  });
});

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
    reattempt: vi.fn(async () => okResponse),
    getShipment: vi.fn(async () => ({
      awb: "DLV100",
      status: "NDR",
      payment_mode: "COD",
      address: { line1: "Line 1", city: "Mumbai", pincode: "400013" },
      next_attempt: null,
      opted_out: false,
      timeline: [],
    })),
    updateAddress: vi.fn(async () => okResponse),
    setPaymentModePrepaid: vi.fn(async () => ({
      ...okResponse,
      payment_mode: "PREPAID",
      payment_link: "https://pay.example.com/live",
    })),
    markRto: vi.fn(async () => ({ ...okResponse, status: "RTO_INITIATED" })),
    optOut: vi.fn(async () => ({ ...okResponse, opted_out: true })),
    ...overrides,
  };
}

function makeFakeHandleTurnDb(): HandleTurnDb & {
  outbox: OutboxActionRecord[];
  conversations: Map<string, { state: string; slots?: unknown }>;
  timelines: Array<{ awb: string; type: string; data: unknown }>;
} {
  const outbox: OutboxActionRecord[] = [];
  const conversations = new Map<string, { state: string; slots?: unknown }>();
  const timelines: Array<{ awb: string; type: string; data: unknown }> = [];

  return {
    outbox,
    conversations,
    timelines,
    async $transaction(fn) {
      return fn({
        conversation: {
          async update({ where, data }) {
            conversations.set(where.id, data);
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
        const existing = conversations.get(where.id) ?? {};
        conversations.set(where.id, { ...existing, state: data.state });
      },
    },
    timelineEvent: {
      async create({ data }) {
        timelines.push(data);
      },
    },
  };
}

describe("handleTurn (pincode pre-check + transactional outbox execution)", () => {
  it("success: enqueues outbox in transaction, executes prepaid write, marks DONE, and renders done_prepaid with payment_link", async () => {
    const tmsClient = makeFakeTmsClient();
    const db = makeFakeHandleTurnDb();
    const res = await handleTurn({
      conversationId: "conv_1",
      conversation: baseConv({
        state: "CONFIRMING",
        slots: { pendingAction: "prepaid" },
      }),
      shipment: baseShipment({ reasonCode: "COD_NOT_READY" }),
      intent: { type: "confirm_yes" },
      now: TUESDAY_IST,
      tmsClient,
      db,
    });

    expect(res.newState).toBe("DONE");
    expect(res.replies[0]).toContain("https://pay.example.com/live");
    expect(db.outbox).toHaveLength(1);
    expect(db.outbox[0]?.status).toBe("DONE");
    expect(db.outbox[0]?.attempts).toBe(1);
  });

  it("422 TmsValidationError: marks outbox FAILED, transitions to HANDED_TO_OPS, and renders handoff_to_ops", async () => {
    const tmsClient = makeFakeTmsClient({
      reattempt: vi.fn(async () => {
        throw new TmsValidationError(422, "BAD_DATE", "Invalid date", {});
      }),
    });
    const db = makeFakeHandleTurnDb();

    const res = await handleTurn({
      conversationId: "conv_1",
      conversation: baseConv({
        state: "CONFIRMING",
        slots: {
          pendingAction: "reattempt",
          date: "2026-12-23",
          slot: "morning",
        },
      }),
      shipment: baseShipment(),
      intent: { type: "confirm_yes" },
      now: TUESDAY_IST,
      tmsClient,
      db,
      opsContact: "ops@dellivery.in",
    });

    expect(res.newState).toBe("HANDED_TO_OPS");
    expect(db.conversations.get("conv_1")?.state).toBe("HANDED_TO_OPS");
    expect(db.outbox[0]?.status).toBe("FAILED");
    expect(res.replies[0]).toContain("ops@dellivery.in");
    expect(res.timelineEvents.some((e) => e.type === "HANDED_TO_OPS")).toBe(
      true,
    );
  });

  it("TMS-down TmsUnavailableError: leaves action PENDING and replies request_saved", async () => {
    const tmsClient = makeFakeTmsClient({
      reattempt: vi.fn(async () => {
        throw new TmsUnavailableError("TMS 503 after 5 attempts", 5, 503);
      }),
    });
    const db = makeFakeHandleTurnDb();

    const res = await handleTurn({
      conversationId: "conv_1",
      conversation: baseConv({
        state: "CONFIRMING",
        slots: {
          pendingAction: "reattempt",
          date: "2026-12-23",
          slot: "morning",
        },
      }),
      shipment: baseShipment(),
      intent: { type: "confirm_yes" },
      now: TUESDAY_IST,
      tmsClient,
      db,
      opsContact: "ops@dellivery.in",
    });

    expect(res.newState).toBe("CONFIRMING");
    expect(db.outbox[0]?.status).toBe("PENDING");
    expect(res.replies[0]).toContain("Your request is saved; we will confirm shortly.");
  });

  it("checks pincode serviceability via TMS before calling pure step()", async () => {
    const tmsClient = makeFakeTmsClient({
      checkPincode: vi.fn(async (pincode) => ({
        pincode,
        valid: true,
        serviceable: false,
        usable: false,
      })),
    });
    const db = makeFakeHandleTurnDb();

    const res = await handleTurn({
      conversationId: "conv_1",
      conversation: baseConv(),
      shipment: baseShipment({ reasonCode: "ADDRESS_ISSUE" }),
      intent: {
        type: "address",
        address: { line1: "Flat 1", landmark: "Park", pincode: "999999" },
      },
      now: TUESDAY_IST,
      tmsClient,
      db,
    });

    expect(tmsClient.checkPincode).toHaveBeenCalledWith("999999");
    expect(res.newState).toBe("COLLECTING");
    expect(res.timelineEvents).toContainEqual({
      type: "PINCODE_REJECTED",
      data: { pincode: "999999", reason: "UNSERVICEABLE" },
    });
  });

  it("never confirms an address when pincode check fails due to TMS unavailability", async () => {
    const tmsClient = makeFakeTmsClient({
      checkPincode: vi.fn(async () => {
        throw new TmsUnavailableError("TMS 503", 5, 503);
      }),
    });
    const db = makeFakeHandleTurnDb();

    const res = await handleTurn({
      conversationId: "conv_1",
      conversation: baseConv(),
      shipment: baseShipment({ reasonCode: "ADDRESS_ISSUE" }),
      intent: {
        type: "address",
        address: { line1: "Flat 1", landmark: "Park", pincode: "560038" },
      },
      now: TUESDAY_IST,
      tmsClient,
      db,
      opsContact: "ops@dellivery.in",
    });

    expect(res.newState).toBe("HANDED_TO_OPS");
    expect(res.newState).not.toBe("CONFIRMING");
    expect(res.replies[0]).toContain("ops@dellivery.in");
    expect(res.timelineEvents).toContainEqual({
      type: "PINCODE_CHECK_UNAVAILABLE",
      data: { pincode: "560038" },
    });
  });
});
