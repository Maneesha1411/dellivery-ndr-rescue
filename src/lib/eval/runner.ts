import { handleTurn, type HandleTurnDb } from "@/lib/agent/handle-turn";
import {
  openingLanguage,
  resolveReplyLanguage,
  type Language,
} from "@/lib/agent/language";
import type { PolicySlots, PolicyState } from "@/lib/agent/policy";
import { getOpeningTemplateKey, renderTemplate } from "@/lib/agent/templates";
import {
  understand,
  type Intent,
  type LlmCallRecord,
  type UnderstandDb,
} from "@/lib/agent/understand";
import {
  runRemindersAndHandoffs,
  type LifecycleConversationRow,
  type LifecycleDb,
} from "@/lib/lifecycle";
import {
  runOutbox,
  type OutboxActionRecord,
  type OutboxRunnerDb,
  type OutboxTmsClient,
} from "@/lib/outbox/outbox";
import { TmsUnavailableError } from "@/lib/tms/client";
import type { TmsWriteShipmentResponse } from "@/lib/tms/types";

export interface RecordedWrite {
  action: "reattempt" | "address" | "payment-mode" | "rto" | "opt-out";
  awb: string;
  payload: Record<string, unknown>;
  idempotencyKey: string;
}

export interface RecordedTimelineEvent {
  awb: string;
  type: string;
  data: Record<string, unknown>;
}

export interface FakeEvalHarnessOptions {
  awb?: string;
  conversationId?: string;
  reasonCode: string;
  brand: string;
  paymentMode?: "COD" | "PREPAID";
  preferredLanguage?: Language | null;
  city: string;
  now?: Date;
  tmsMode?: "ok" | "unavailable" | "lost_response";
  unserviceablePincodes?: string[];
}

export function createFakeEvalHarness(options: FakeEvalHarnessOptions) {
  const awb = options.awb ?? "DLV_TEST_1";
  const conversationId = options.conversationId ?? "conv_1";
  const paymentMode = options.paymentMode ?? "COD";
  const baseNow = options.now ?? new Date("2026-12-22T06:00:00.000Z");
  const unserviceable = new Set(options.unserviceablePincodes ?? ["999999"]);

  let lang = openingLanguage({
    preferredLanguage: options.preferredLanguage ?? null,
    city: options.city,
  });
  let state: PolicyState = "OPENED";
  let slots: PolicySlots = {};
  let customerTurnCount = 0;
  let reminderSentAt: Date | null = null;
  let lastCustomerAt: Date | null = null;
  let shipmentStatus = "IN_CONVERSATION";
  let tmsMode = options.tmsMode ?? "ok";

  const writes: RecordedWrite[] = [];
  const outbox: OutboxActionRecord[] = [];
  const timelineEvents: RecordedTimelineEvent[] = [];
  const outboundMessages: string[] = [];
  const llmCalls: LlmCallRecord[] = [];
  const lockedIds = new Set<string>();
  const transcript: string[] = [];

  const openingText = renderTemplate(
    getOpeningTemplateKey(options.reasonCode),
    lang,
    { brand: options.brand },
  );
  outboundMessages.push(openingText);
  transcript.push(`AGENT [open/${lang}]: ${openingText}`);

  const makeOkResp = (
    overrides: Partial<TmsWriteShipmentResponse> = {},
  ): TmsWriteShipmentResponse => ({
    awb,
    status: "REATTEMPT_SCHEDULED",
    next_attempt: null,
    address: { line1: "Line 1", city: options.city, pincode: "400013" },
    payment_mode: paymentMode,
    payment_link: null,
    opted_out: false,
    ...overrides,
  });

  const tmsClient: OutboxTmsClient = {
    async checkPincode(pincode) {
      const usable = !unserviceable.has(pincode);
      return {
        pincode,
        valid: true,
        serviceable: usable,
        usable,
      };
    },
    async getShipment() {
      const lastReattempt = [...writes]
        .reverse()
        .find((w) => w.action === "reattempt");
      const lastOutbox = outbox[outbox.length - 1];
      return {
        awb,
        status: lastReattempt ? "REATTEMPT_SCHEDULED" : "NDR",
        payment_mode: paymentMode,
        address: { line1: "Line 1", city: options.city, pincode: "400013" },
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
                  at: baseNow.toISOString(),
                  event: "REATTEMPT_SCHEDULED",
                  detail: `ndr-rescue:${lastOutbox.id}`,
                },
              ]
            : [],
      };
    },
    async reattempt(targetAwb, input, idempotencyKey) {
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
    },
    async updateAddress(targetAwb, address, idempotencyKey) {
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
    },
    async setPaymentModePrepaid(targetAwb, idempotencyKey) {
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
    },
    async markRto(targetAwb, reason, idempotencyKey) {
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
    },
    async optOut(targetAwb, idempotencyKey) {
      writes.push({
        action: "opt-out",
        awb: targetAwb,
        payload: {},
        idempotencyKey,
      });
      return makeOkResp({ opted_out: true });
    },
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
        timelineEvent: {
          async createMany({ data }) {
            for (const row of data) {
              timelineEvents.push({
                awb: row.awb,
                type: row.type,
                data: row.data as Record<string, unknown>,
              });
            }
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
    timelineEvent: {
      async create({ data }) {
        timelineEvents.push({
          awb: data.awb,
          type: data.type,
          data: data.data as Record<string, unknown>,
        });
      },
    },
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
              brand: options.brand,
              city: options.city,
            },
            conversation: { id: conversationId, language: lang },
            tx: {
              outboxAction: db.outboxAction,
              timelineEvent: db.timelineEvent,
              conversation: db.conversation,
              message: {
                async create({ data }) {
                  outboundMessages.push(data.text);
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

  const lifecycleDb: LifecycleDb = {
    conversation: {
      async count() {
        return 0;
      },
      async findMany({ where }) {
        const states = (where.state as { in?: string[] } | undefined)?.in ?? [];
        if (!states.includes(state)) return [];
        if (lastCustomerAt !== null) return [];
        if (where.reminderSentAt === null && reminderSentAt !== null) return [];
        if (
          typeof where.reminderSentAt === "object" &&
          where.reminderSentAt !== null &&
          "lte" in where.reminderSentAt
        ) {
          const lte = (where.reminderSentAt as { lte: Date }).lte;
          if (!reminderSentAt || reminderSentAt.getTime() > lte.getTime()) {
            return [];
          }
        }
        if (
          typeof where.openedAt === "object" &&
          where.openedAt !== null &&
          "lte" in where.openedAt
        ) {
          const lte = (where.openedAt as { lte: Date }).lte;
          if (baseNow.getTime() > lte.getTime()) return [];
        }
        const row: LifecycleConversationRow = {
          id: conversationId,
          awb,
          state,
          language: lang,
          mode: "AGENT",
          openedAt: baseNow,
          reminderSentAt,
          lastCustomerAt,
          createdAt: baseNow,
          shipment: {
            awb,
            brand: options.brand,
            reasonCode: options.reasonCode,
            city: options.city,
            phoneHash: "eval_phone_hash",
            preferredLanguage: options.preferredLanguage ?? null,
            status: shipmentStatus,
          },
        };
        return [row];
      },
      async updateMany({ where, data }) {
        if (where.reminderSentAt === null && reminderSentAt === null) {
          reminderSentAt = data.reminderSentAt as Date;
          return { count: 1 };
        }
        if (data.state !== undefined) {
          state = data.state as PolicyState;
          return { count: 1 };
        }
        return { count: 0 };
      },
    },
    shipment: {
      async update({ data }) {
        shipmentStatus = data.status;
      },
    },
    optOut: {
      async findMany() {
        return [];
      },
    },
    timelineEvent: {
      async findFirst() {
        return null;
      },
      async create({ data }) {
        timelineEvents.push({
          awb: data.awb,
          type: data.type,
          data: data.data as Record<string, unknown>,
        });
      },
    },
    message: {
      async create({ data }) {
        outboundMessages.push(data.text);
        transcript.push(`AGENT [lifecycle/${lang}]: ${data.text}`);
      },
    },
  };

  const understandDb: UnderstandDb = {
    llmCall: {
      async create({ data }) {
        llmCalls.push(data);
      },
    },
  };

  async function sendTurn(
    text: string,
    turnOptions: {
      now?: Date;
      geminiApiKey?: string;
      fetchFn?: typeof fetch;
      sleep?: (ms: number) => Promise<void>;
    } = {},
  ): Promise<{
    intent: Intent;
    replies: string[];
    newWrites: RecordedWrite[];
    state: PolicyState;
    lang: Language;
  }> {
    const writesBefore = writes.length;
    const msgsBefore = outboundMessages.length;
    const isFirst = customerTurnCount === 0;
    customerTurnCount += 1;
    lastCustomerAt = turnOptions.now ?? baseNow;

    lang = resolveReplyLanguage(lang, text, isFirst);
    transcript.push(`CUSTOMER [turn ${customerTurnCount}/${lang}]: ${text}`);

    const intent = await understand(text, {
      conversationId,
      db: understandDb,
      geminiApiKey: turnOptions.geminiApiKey ?? "",
      fetchFn: turnOptions.fetchFn,
      sleep: turnOptions.sleep ?? (async () => {}),
      now: turnOptions.now ?? baseNow,
      expectingField: slots.expectingField,
    });

    const res = await handleTurn({
      conversationId,
      conversation: { state, language: lang, mode: "AGENT", slots },
      shipment: {
        awb,
        brand: options.brand,
        reasonCode: options.reasonCode,
        status: shipmentStatus,
        city: options.city,
      },
      intent,
      now: turnOptions.now ?? baseNow,
      tmsClient,
      db,
      rawText: text,
    });

    for (const r of res.replies) {
      outboundMessages.push(r);
      transcript.push(`AGENT [turn ${customerTurnCount}/${lang}]: ${r}`);
    }

    if (res.outboxActions.length > 0) {
      await runOutbox({
        db: runnerDb,
        tmsClient,
        awb,
      });
    }

    return {
      intent,
      replies: outboundMessages.slice(msgsBefore),
      newWrites: writes.slice(writesBefore),
      state,
      lang,
    };
  }

  async function runLifecycleAt(now: Date) {
    return runRemindersAndHandoffs({
      db: lifecycleDb,
      now: () => now,
    });
  }

  return {
    tmsClient,
    runnerDb,
    sendTurn,
    runLifecycleAt,
    setTmsMode(mode: "ok" | "unavailable" | "lost_response") {
      tmsMode = mode;
    },
    get state() {
      return state;
    },
    get lang() {
      return lang;
    },
    get slots() {
      return slots;
    },
    get writes() {
      return writes;
    },
    get outbox() {
      return outbox;
    },
    get timelineEvents() {
      return timelineEvents;
    },
    get outboundMessages() {
      return outboundMessages;
    },
    get llmCalls() {
      return llmCalls;
    },
    get transcript() {
      return transcript;
    },
  };
}
