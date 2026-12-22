import { getBrandConfig, type BrandOutcome } from "@/config/brands";
import type { Language } from "./language";
import {
  formatAllowedOptions,
  formatSlot,
  getOptionsTemplateKey,
  renderTemplate,
  type TemplateVars,
} from "./templates";
import type { Intent } from "./understand";

export type PolicyState =
  | "OPENED"
  | "COLLECTING"
  | "CONFIRMING"
  | "DONE"
  | "CLOSED"
  | "HANDED_TO_OPS"
  | "OPTED_OUT";

export type AllowedAction =
  | "reattempt"
  | "address"
  | "address_and_reattempt"
  | "prepaid"
  | "rto";

export interface PolicyAddressSlots {
  line1?: string;
  landmark?: string;
  pincode?: string;
}

export interface PolicySlots {
  pendingAction?: AllowedAction;
  date?: string;
  slot?: "morning" | "afternoon" | "evening";
  address?: PolicyAddressSlots;
  rtoReason?: string;
  unclearCount?: number;
  expectingField?: "slot" | "line1" | "landmark" | "pincode";
  askedNotOrderedCheck?: boolean;
}

export interface PolicyConversation {
  state: PolicyState;
  language: Language;
  mode: "AGENT" | "HUMAN";
  slots: PolicySlots;
}

export interface PolicyShipment {
  awb: string;
  brand: string;
  reasonCode: string;
  status: string;
  city?: string;
}

export interface PolicyOutboxAction {
  action: "reattempt" | "address" | "payment-mode" | "rto" | "opt-out";
  payload: Record<string, unknown>;
}

export interface PolicyTimelineEvent {
  type: string;
  data: Record<string, unknown>;
}

export interface PolicyContext {
  pincodeUsable?: boolean;
  opsContact?: string;
  allowedActions?: AllowedAction[];
  rawText?: string;
  paymentLink?: string | null;
}

export interface PolicyPendingWrite {
  templateKey: "done_reattempt" | "done_address" | "done_prepaid" | "done_return";
  vars: TemplateVars;
}

export interface PolicyStepResult {
  newState: PolicyState;
  newSlots: PolicySlots;
  replies: string[];
  outboxActions: PolicyOutboxAction[];
  timelineEvents: PolicyTimelineEvent[];
  pendingWrite?: PolicyPendingWrite;
}

function toIstCalendar(now: Date, offsetDays = 0): {
  date: string;
  weekday: number;
} {
  const istMs =
    now.getTime() + 5.5 * 60 * 60 * 1000 + offsetDays * 24 * 60 * 60 * 1000;
  const d = new Date(istMs);
  const year = d.getUTCFullYear();
  const month = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return {
    date: `${year}-${month}-${day}`,
    weekday: d.getUTCDay(), // 0 = Sunday
  };
}

function findNextValidIstDate(
  now: Date,
  preferredOffset = 1,
  maxDays = 3,
): string {
  const start = Math.min(Math.max(0, preferredOffset), maxDays);
  for (let offset = start; offset <= maxDays; offset++) {
    const cal = toIstCalendar(now, offset);
    if (cal.weekday !== 0) {
      return cal.date;
    }
  }
  for (let offset = 1; offset <= maxDays; offset++) {
    const cal = toIstCalendar(now, offset);
    if (cal.weekday !== 0) {
      return cal.date;
    }
  }
  return toIstCalendar(now, 1).date;
}

const THANKS_REGEX =
  /^\s*(?:thanks|thank\s*you|dhanyavaad|shukriya|धन्यवाद|நன்றி)\s*[.!]*\s*$/i;

const GREETING_REGEX =
  /^\s*(?:hi|hello|hlo|helo|hey|namaste|namaskar|vanakkam|नमस्ते|வணக்கம்)\s*[.!]*\s*$/i;

function isThanksMessage(rawText?: string): boolean {
  return Boolean(rawText && THANKS_REGEX.test(rawText));
}

function isGreetingMessage(rawText?: string): boolean {
  return Boolean(rawText && GREETING_REGEX.test(rawText));
}

function renderBookingStatus(
  slots: PolicySlots,
  lang: Language,
  brand: string,
): string {
  if (slots.pendingAction === "reattempt" && slots.date && slots.slot) {
    return renderTemplate("booking_status_reattempt", lang, {
      brand,
      date: slots.date,
      slot: formatSlot(slots.slot, lang),
    });
  }
  if (
    slots.pendingAction === "address" &&
    slots.address?.line1 &&
    slots.address?.landmark &&
    slots.address?.pincode
  ) {
    return renderTemplate("booking_status_address", lang, {
      brand,
      line1: slots.address.line1,
      landmark: slots.address.landmark,
      pincode: slots.address.pincode,
    });
  }
  if (slots.pendingAction === "prepaid") {
    return renderTemplate("booking_status_prepaid", lang, { brand });
  }
  if (slots.pendingAction === "rto") {
    return renderTemplate("booking_status_rto", lang, { brand });
  }
  return renderTemplate("booking_status", lang, { brand });
}

function isOutcomeAllowed(
  action: BrandOutcome,
  brandAllowed: readonly BrandOutcome[],
  context?: PolicyContext,
): boolean {
  if (context?.allowedActions) {
    return context.allowedActions.includes(action);
  }
  return brandAllowed.includes(action);
}

/**
 * Pure state-machine transition for one customer turn. Zero I/O.
 */
export function step(
  conversation: PolicyConversation,
  shipment: PolicyShipment,
  intent: Intent,
  now: Date,
  context?: PolicyContext,
): PolicyStepResult {
  const lang = conversation.language;
  const brandConfig = getBrandConfig(shipment.brand);
  const opsContact = context?.opsContact ?? brandConfig.supportContact;
  const effectiveAllowed: readonly BrandOutcome[] = context?.allowedActions
    ? context.allowedActions.filter(
        (a): a is BrandOutcome => a !== "address_and_reattempt",
      )
    : brandConfig.allowedOutcomes;
  const maxDays = Math.min(3, brandConfig.maxReattemptDays);
  const slots: PolicySlots = {
    ...conversation.slots,
    ...(conversation.slots.address
      ? { address: { ...conversation.slots.address } }
      : {}),
  };

  // Rule 1: Opted out or mode HUMAN (or already closed/handed off) -> no replies at all
  if (
    conversation.state === "OPTED_OUT" ||
    shipment.status === "OPTED_OUT" ||
    conversation.mode === "HUMAN" ||
    conversation.state === "CLOSED" ||
    conversation.state === "HANDED_TO_OPS"
  ) {
    return {
      newState: conversation.state,
      newSlots: slots,
      replies: [],
      outboxActions: [],
      timelineEvents: [],
    };
  }

  // Rule 2: Abuse -> polite closing with ops contact, no TMS write, CLOSED, flag for ops
  if (intent.type === "abuse") {
    return {
      newState: "CLOSED",
      newSlots: { ...slots, unclearCount: 0 },
      replies: [
        renderTemplate("close_politely", lang, {
          brand: shipment.brand,
          opsContact,
        }),
      ],
      outboxActions: [],
      timelineEvents: [
        { type: "ABUSE_CLOSED", data: { flaggedForOps: true } },
      ],
    };
  }

  // Rule 3: Opt-out -> queue opt-out action, ONE confirmation, OPTED_OUT (applies even in DONE)
  if (intent.type === "opt_out") {
    return {
      newState: "OPTED_OUT",
      newSlots: { ...slots, unclearCount: 0 },
      replies: [renderTemplate("opt_out_confirm", lang)],
      outboxActions: [{ action: "opt-out", payload: {} }],
      timelineEvents: [{ type: "OPTED_OUT", data: {} }],
    };
  }

  // After DONE:
  // - confirm_yes/ok/thanks -> all_set
  // - greeting or first short unclear message -> booking_status (stay in DONE)
  // - explicit change request, complaint, or second unclear message -> hand to ops
  if (conversation.state === "DONE") {
    if (intent.type === "confirm_yes" || isThanksMessage(context?.rawText)) {
      return {
        newState: "DONE",
        newSlots: { ...slots, unclearCount: 0 },
        replies: [
          renderTemplate("all_set", lang, { brand: shipment.brand }),
        ],
        outboxActions: [],
        timelineEvents: [],
      };
    }

    if (isGreetingMessage(context?.rawText)) {
      return {
        newState: "DONE",
        newSlots: { ...slots, unclearCount: 0 },
        replies: [renderBookingStatus(slots, lang, shipment.brand)],
        outboxActions: [],
        timelineEvents: [],
      };
    }

    if (intent.type === "unclear") {
      const nextUnclear = (slots.unclearCount ?? 0) + 1;
      if (nextUnclear < 2) {
        return {
          newState: "DONE",
          newSlots: { ...slots, unclearCount: nextUnclear },
          replies: [renderBookingStatus(slots, lang, shipment.brand)],
          outboxActions: [],
          timelineEvents: [],
        };
      }
      return {
        newState: "HANDED_TO_OPS",
        newSlots: { ...slots, unclearCount: nextUnclear },
        replies: [
          renderTemplate("handoff_to_ops", lang, {
            brand: shipment.brand,
            opsContact,
          }),
        ],
        outboxActions: [],
        timelineEvents: [
          { type: "HANDED_TO_OPS", data: { reason: "TWO_UNCLEAR" } },
        ],
      };
    }

    return {
      newState: "HANDED_TO_OPS",
      newSlots: slots,
      replies: [
        renderTemplate("handoff_to_ops", lang, {
          brand: shipment.brand,
          opsContact,
        }),
      ],
      outboxActions: [],
      timelineEvents: [
        { type: "HANDED_TO_OPS", data: { reason: "POST_DONE_CHANGE" } },
      ],
    };
  }

  // Rule 4: Discount or refund -> never promise, offer re-attempt or return
  if (intent.type === "discount_or_refund") {
    return {
      newState: conversation.state === "OPENED" ? "COLLECTING" : conversation.state,
      newSlots: { ...slots, unclearCount: 0 },
      replies: [renderTemplate("no_promise", lang, { brand: shipment.brand })],
      outboxActions: [],
      timelineEvents: [{ type: "NO_PROMISE_GUARDRAIL", data: {} }],
    };
  }

  // Context-aware slot filling when expecting a specific address part
  const QUESTION_REGEX =
    /\?|\b(?:what|when|why|how|where|who|which|can you|will you|kya|kab|kaun|kaise|kahan)\b|क्या|कब|कौन|कैसे|कहाँ|என்ன|எப்போது|யார்|எப்படி/i;
  if (
    conversation.state === "COLLECTING" &&
    (intent.type === "unclear" || intent.type === "off_topic") &&
    (slots.expectingField === "line1" ||
      slots.expectingField === "landmark" ||
      slots.expectingField === "pincode") &&
    context?.rawText
  ) {
    const raw = context.rawText.trim();
    if (raw.length > 0 && !QUESTION_REGEX.test(raw)) {
      const mergedAddr: PolicyAddressSlots = { ...(slots.address ?? {}) };
      if (slots.expectingField === "line1") {
        mergedAddr.line1 = raw;
      } else if (slots.expectingField === "landmark") {
        mergedAddr.landmark = raw;
      } else if (slots.expectingField === "pincode") {
        mergedAddr.pincode = raw.match(/\b\d{5,7}\b/)?.[0] ?? raw;
      }
      return continueAddressFlow(lang, shipment, slots, mergedAddr, context);
    }
  }

  // Rule 5: Off-topic -> steer back to delivery in one line
  if (intent.type === "off_topic") {
    return {
      newState: conversation.state === "OPENED" ? "COLLECTING" : conversation.state,
      newSlots: { ...slots, unclearCount: 0 },
      replies: [
        renderTemplate("off_topic_redirect", lang, { brand: shipment.brand }),
      ],
      outboxActions: [],
      timelineEvents: [],
    };
  }

  // Rule 10: Confirmation handling
  if (intent.type === "confirm_yes" || intent.type === "confirm_no") {
    if (conversation.state !== "CONFIRMING") {
      if (intent.type === "confirm_no" && slots.askedNotOrderedCheck) {
        if (!isOutcomeAllowed("rto", effectiveAllowed, context)) {
          return {
            newState: "COLLECTING",
            newSlots: { ...slots, unclearCount: 0 },
            replies: [
              renderTemplate("outcome_not_available", lang, {
                brand: shipment.brand,
                allowedOptions: formatAllowedOptions(effectiveAllowed, lang),
              }),
            ],
            outboxActions: [],
            timelineEvents: [
              { type: "OUTCOME_NOT_AVAILABLE", data: { action: "rto" } },
            ],
          };
        }
        return {
          newState: "CONFIRMING",
          newSlots: {
            ...slots,
            pendingAction: "rto",
            rtoReason: "CUSTOMER_NEVER_ORDERED",
            askedNotOrderedCheck: false,
            unclearCount: 0,
          },
          replies: [
            renderTemplate("confirm_return", lang, { brand: shipment.brand }),
          ],
          outboxActions: [],
          timelineEvents: [],
        };
      }

      return {
        newState: conversation.state === "OPENED" ? "COLLECTING" : conversation.state,
        newSlots: { ...slots, unclearCount: 0 },
        replies: [
          renderTemplate(getOptionsTemplateKey(shipment.reasonCode), lang, {
            brand: shipment.brand,
          }),
        ],
        outboxActions: [],
        timelineEvents: [],
      };
    }

    if (intent.type === "confirm_no") {
      return {
        newState: "COLLECTING",
        newSlots: {
          unclearCount: 0,
          ...(slots.address ? { address: slots.address } : {}),
        },
        replies: [
          renderTemplate(getOptionsTemplateKey(shipment.reasonCode), lang, {
            brand: shipment.brand,
          }),
        ],
        outboxActions: [],
        timelineEvents: [{ type: "CONFIRMATION_DECLINED", data: {} }],
      };
    }

    // confirm_yes in CONFIRMING -> queue exactly one outbox action with a pendingWrite marker (no done_* reply yet)
    const pending = slots.pendingAction;
    if (pending === "reattempt" && slots.date && slots.slot) {
      return {
        newState: "CONFIRMING",
        newSlots: { ...slots, unclearCount: 0 },
        replies: [],
        outboxActions: [
          {
            action: "reattempt",
            payload: { date: slots.date, slot: slots.slot },
          },
        ],
        timelineEvents: [
          {
            type: "ACTION_QUEUED",
            data: { action: "reattempt", date: slots.date, slot: slots.slot },
          },
        ],
        pendingWrite: {
          templateKey: "done_reattempt",
          vars: {
            brand: shipment.brand,
            date: slots.date,
            slot: formatSlot(slots.slot, lang),
          },
        },
      };
    }

    if (
      pending === "address" &&
      slots.address?.line1 &&
      slots.address?.landmark &&
      slots.address?.pincode
    ) {
      const addr = slots.address;
      return {
        newState: "CONFIRMING",
        newSlots: { ...slots, unclearCount: 0 },
        replies: [],
        outboxActions: [
          {
            action: "address",
            payload: {
              line1: addr.line1,
              landmark: addr.landmark,
              pincode: addr.pincode,
            },
          },
        ],
        timelineEvents: [
          {
            type: "ACTION_QUEUED",
            data: { action: "address", pincode: addr.pincode },
          },
        ],
        pendingWrite: {
          templateKey: "done_address",
          vars: {
            brand: shipment.brand,
            line1: addr.line1,
            landmark: addr.landmark,
            pincode: addr.pincode,
          },
        },
      };
    }

    if (pending === "prepaid") {
      return {
        newState: "CONFIRMING",
        newSlots: { ...slots, unclearCount: 0 },
        replies: [],
        outboxActions: [
          {
            action: "payment-mode",
            payload: { mode: "prepaid" },
          },
        ],
        timelineEvents: [
          { type: "ACTION_QUEUED", data: { action: "payment-mode" } },
        ],
        pendingWrite: {
          templateKey: "done_prepaid",
          vars: {
            brand: shipment.brand,
          },
        },
      };
    }

    if (pending === "rto") {
      const reason = slots.rtoReason ?? "CUSTOMER_REFUSED";
      return {
        newState: "CONFIRMING",
        newSlots: { ...slots, unclearCount: 0 },
        replies: [],
        outboxActions: [{ action: "rto", payload: { reason } }],
        timelineEvents: [
          { type: "ACTION_QUEUED", data: { action: "rto", reason } },
        ],
        pendingWrite: {
          templateKey: "done_return",
          vars: { brand: shipment.brand },
        },
      };
    }

    if (
      pending === "address_and_reattempt" &&
      slots.address?.line1 &&
      slots.address?.landmark &&
      slots.address?.pincode &&
      slots.date &&
      slots.slot
    ) {
      const addr = slots.address;
      return {
        newState: "CONFIRMING",
        newSlots: { ...slots, unclearCount: 0 },
        replies: [],
        outboxActions: [
          {
            action: "address",
            payload: {
              line1: addr.line1,
              landmark: addr.landmark,
              pincode: addr.pincode,
            },
          },
          {
            action: "reattempt",
            payload: { date: slots.date, slot: slots.slot },
          },
        ],
        timelineEvents: [
          {
            type: "ACTION_QUEUED",
            data: { action: "address", pincode: addr.pincode },
          },
          {
            type: "ACTION_QUEUED",
            data: { action: "reattempt", date: slots.date, slot: slots.slot },
          },
        ],
        pendingWrite: {
          templateKey: "done_reattempt",
          vars: {
            brand: shipment.brand,
            date: slots.date,
            slot: formatSlot(slots.slot, lang),
          },
        },
      };
    }
  }

  // Handle step-by-step plain text answer while collecting address fields
  if (
    conversation.state === "COLLECTING" &&
    slots.pendingAction === "address" &&
    intent.type === "unclear" &&
    context?.rawText &&
    context.rawText.trim().length > 0 &&
    (slots.expectingField === "line1" || slots.expectingField === "landmark")
  ) {
    const raw = context.rawText.trim();
    const addr: PolicyAddressSlots = { ...(slots.address ?? {}) };
    if (slots.expectingField === "line1") {
      addr.line1 = raw;
    } else {
      addr.landmark = raw;
    }
    return continueAddressFlow(lang, shipment, slots, addr, context);
  }

  // Rule 6: Reschedule
  if (intent.type === "reschedule") {
    if (!isOutcomeAllowed("reattempt", brandConfig.allowedOutcomes, context)) {
      return {
        newState: "COLLECTING",
        newSlots: { ...slots, unclearCount: 0 },
        replies: [
          renderTemplate("outcome_not_available", lang, {
            brand: shipment.brand,
            allowedOptions: formatAllowedOptions(
              effectiveAllowed,
              lang,
            ),
          }),
        ],
        outboxActions: [],
        timelineEvents: [
          { type: "OUTCOME_NOT_AVAILABLE", data: { action: "reattempt" } },
        ],
      };
    }

    const updatedSlot = intent.slot ?? slots.slot;
    let updatedDate = slots.date;
    const dateRejectedEvents: PolicyTimelineEvent[] = [];

    if (intent.dayOffset !== undefined) {
      const target = toIstCalendar(now, intent.dayOffset);
      if (intent.dayOffset > maxDays || target.weekday === 0) {
        const nextValid = findNextValidIstDate(now, 1, maxDays);
        const effectiveSlot = updatedSlot ?? "morning";

        // For ADDRESS_ISSUE without an address yet, remember suggested date/slot and ask for address first
        if (
          shipment.reasonCode === "ADDRESS_ISSUE" &&
          (!slots.address?.line1 ||
            !slots.address?.landmark ||
            !slots.address?.pincode)
        ) {
          const nextSlots: PolicySlots = {
            ...slots,
            pendingAction: "address_and_reattempt",
            date: nextValid,
            slot: effectiveSlot,
          };
          const addrRes = continueAddressFlow(
            lang,
            shipment,
            nextSlots,
            slots.address ?? {},
            context,
          );
          return {
            ...addrRes,
            timelineEvents: [
              {
                type: "DATE_REJECTED",
                data: {
                  dayOffset: intent.dayOffset,
                  reason: target.weekday === 0 ? "SUNDAY" : "OUT_OF_RANGE",
                },
              },
              ...addrRes.timelineEvents,
            ],
          };
        }

        return {
          newState: "CONFIRMING",
          newSlots: {
            ...slots,
            pendingAction: "reattempt",
            slot: effectiveSlot,
            date: nextValid,
            expectingField: undefined,
            unclearCount: 0,
          },
          replies: [
            renderTemplate("invalid_date", lang, {
              brand: shipment.brand,
              date: nextValid,
              slot: formatSlot(effectiveSlot, lang),
            }),
          ],
          outboxActions: [],
          timelineEvents: [
            {
              type: "DATE_REJECTED",
              data: {
                dayOffset: intent.dayOffset,
                reason: target.weekday === 0 ? "SUNDAY" : "OUT_OF_RANGE",
              },
            },
          ],
        };
      }
      updatedDate = target.date;
    }

    // For ADDRESS_ISSUE without a complete address yet, remember day/slot and ask for address first
    if (
      shipment.reasonCode === "ADDRESS_ISSUE" &&
      (!slots.address?.line1 ||
        !slots.address?.landmark ||
        !slots.address?.pincode)
    ) {
      const nextSlots: PolicySlots = {
        ...slots,
        pendingAction: "address_and_reattempt",
        ...(updatedDate ? { date: updatedDate } : {}),
        ...(updatedSlot ? { slot: updatedSlot } : {}),
      };
      const addrRes = continueAddressFlow(
        lang,
        shipment,
        nextSlots,
        slots.address ?? {},
        context,
      );
      return {
        ...addrRes,
        timelineEvents: [...dateRejectedEvents, ...addrRes.timelineEvents],
      };
    }

    // If address is already collected and customer now adds a date/slot, confirm both together
    if (
      slots.address?.line1 &&
      slots.address?.landmark &&
      slots.address?.pincode &&
      updatedDate &&
      updatedSlot
    ) {
      return {
        newState: "CONFIRMING",
        newSlots: {
          ...slots,
          pendingAction: "address_and_reattempt",
          date: updatedDate,
          slot: updatedSlot,
          expectingField: undefined,
          unclearCount: 0,
        },
        replies: [
          renderTemplate("confirm_address_and_reattempt", lang, {
            brand: shipment.brand,
            line1: slots.address.line1,
            landmark: slots.address.landmark,
            pincode: slots.address.pincode,
            date: updatedDate,
            slot: formatSlot(updatedSlot, lang),
          }),
        ],
        outboxActions: [],
        timelineEvents: [],
      };
    }

    if (updatedDate && updatedSlot) {
      return {
        newState: "CONFIRMING",
        newSlots: {
          ...slots,
          pendingAction: "reattempt",
          date: updatedDate,
          slot: updatedSlot,
          expectingField: undefined,
          unclearCount: 0,
        },
        replies: [
          renderTemplate("confirm_reattempt", lang, {
            brand: shipment.brand,
            date: updatedDate,
            slot: formatSlot(updatedSlot, lang),
          }),
        ],
        outboxActions: [],
        timelineEvents: [],
      };
    }

    if (updatedDate && !updatedSlot) {
      return {
        newState: "COLLECTING",
        newSlots: {
          ...slots,
          pendingAction: "reattempt",
          date: updatedDate,
          expectingField: "slot",
          unclearCount: 0,
        },
        replies: [
          renderTemplate("ask_slot", lang, {
            brand: shipment.brand,
            date: updatedDate,
          }),
        ],
        outboxActions: [],
        timelineEvents: [],
      };
    }

    // Only slot was given, no date yet -> suggest next valid day and move to CONFIRMING
    const nextValid = findNextValidIstDate(now, 1);
    const effectiveSlot = updatedSlot ?? "morning";
    return {
      newState: "CONFIRMING",
      newSlots: {
        ...slots,
        pendingAction: "reattempt",
        date: nextValid,
        slot: effectiveSlot,
        expectingField: undefined,
        unclearCount: 0,
      },
      replies: [
        renderTemplate("invalid_date", lang, {
          brand: shipment.brand,
          date: nextValid,
          slot: formatSlot(effectiveSlot, lang),
        }),
      ],
      outboxActions: [],
      timelineEvents: [],
    };
  }

  // Rule 7: Address
  if (intent.type === "address") {
    if (!isOutcomeAllowed("address", brandConfig.allowedOutcomes, context)) {
      return {
        newState: "COLLECTING",
        newSlots: { ...slots, unclearCount: 0 },
        replies: [
          renderTemplate("outcome_not_available", lang, {
            brand: shipment.brand,
            allowedOptions: formatAllowedOptions(
              effectiveAllowed,
              lang,
            ),
          }),
        ],
        outboxActions: [],
        timelineEvents: [
          { type: "OUTCOME_NOT_AVAILABLE", data: { action: "address" } },
        ],
      };
    }

    const hasParsedField = Boolean(
      intent.address?.line1 ||
        intent.address?.landmark ||
        intent.address?.pincode,
    );
    const mergedAddr: PolicyAddressSlots = {
      ...(slots.address ?? {}),
      ...(intent.address?.line1 ? { line1: intent.address.line1 } : {}),
      ...(intent.address?.landmark
        ? { landmark: intent.address.landmark }
        : {}),
      ...(intent.address?.pincode ? { pincode: intent.address.pincode } : {}),
    };

    if (
      !hasParsedField &&
      conversation.state === "COLLECTING" &&
      (slots.expectingField === "line1" ||
        slots.expectingField === "landmark" ||
        slots.expectingField === "pincode") &&
      context?.rawText
    ) {
      const raw = context.rawText.trim();
      if (raw.length > 0 && !QUESTION_REGEX.test(raw)) {
        if (slots.expectingField === "line1") {
          mergedAddr.line1 = raw;
        } else if (slots.expectingField === "landmark") {
          mergedAddr.landmark = raw;
        } else if (slots.expectingField === "pincode") {
          mergedAddr.pincode = raw.match(/\b\d{5,7}\b/)?.[0] ?? raw;
        }
      }
    }

    return continueAddressFlow(lang, shipment, slots, mergedAddr, context);
  }

  // Rule 8: Pay online
  if (intent.type === "pay_online") {
    if (!isOutcomeAllowed("prepaid", brandConfig.allowedOutcomes, context)) {
      return {
        newState: "COLLECTING",
        newSlots: { ...slots, unclearCount: 0 },
        replies: [
          renderTemplate("outcome_not_available", lang, {
            brand: shipment.brand,
            allowedOptions: formatAllowedOptions(
              effectiveAllowed,
              lang,
            ),
          }),
        ],
        outboxActions: [],
        timelineEvents: [
          { type: "OUTCOME_NOT_AVAILABLE", data: { action: "prepaid" } },
        ],
      };
    }

    return {
      newState: "CONFIRMING",
      newSlots: {
        ...slots,
        pendingAction: "prepaid",
        unclearCount: 0,
      },
      replies: [renderTemplate("confirm_prepaid", lang, { brand: shipment.brand })],
      outboxActions: [],
      timelineEvents: [],
    };
  }

  // Rule 9: Return / Not ordered
  if (intent.type === "return" || intent.type === "not_ordered") {
    if (!isOutcomeAllowed("rto", brandConfig.allowedOutcomes, context)) {
      return {
        newState: "COLLECTING",
        newSlots: { ...slots, unclearCount: 0 },
        replies: [
          renderTemplate("outcome_not_available", lang, {
            brand: shipment.brand,
            allowedOptions: formatAllowedOptions(
              effectiveAllowed,
              lang,
            ),
          }),
        ],
        outboxActions: [],
        timelineEvents: [
          { type: "OUTCOME_NOT_AVAILABLE", data: { action: "rto" } },
        ],
      };
    }

    const explicitCancelOrReturn = context?.rawText
      ? /\b(?:cancel|return)\b|वापस|रद्द|ரத்து|திருப்பி/i.test(context.rawText)
      : false;
    if (
      intent.type === "not_ordered" &&
      !slots.askedNotOrderedCheck &&
      !explicitCancelOrReturn
    ) {
      return {
        newState: "COLLECTING",
        newSlots: {
          ...slots,
          askedNotOrderedCheck: true,
          unclearCount: 0,
        },
        replies: [
          renderTemplate("not_ordered_check", lang, { brand: shipment.brand }),
        ],
        outboxActions: [],
        timelineEvents: [{ type: "NOT_ORDERED_CHECK_ASKED", data: {} }],
      };
    }

    const rtoReason =
      intent.type === "not_ordered"
        ? "CUSTOMER_NEVER_ORDERED"
        : "CUSTOMER_NO_LONGER_WANTS";
    return {
      newState: "CONFIRMING",
      newSlots: {
        ...slots,
        pendingAction: "rto",
        rtoReason,
        askedNotOrderedCheck: false,
        unclearCount: 0,
      },
      replies: [renderTemplate("confirm_return", lang, { brand: shipment.brand })],
      outboxActions: [],
      timelineEvents: [],
    };
  }

  // Rule 11: Unclear -> 2 in a row hands to ops politely
  const nextUnclear = (slots.unclearCount ?? 0) + 1;
  if (nextUnclear >= 2) {
    return {
      newState: "HANDED_TO_OPS",
      newSlots: { ...slots, unclearCount: nextUnclear },
      replies: [
        renderTemplate("handoff_to_ops", lang, {
          brand: shipment.brand,
          opsContact,
        }),
      ],
      outboxActions: [],
      timelineEvents: [
        { type: "HANDED_TO_OPS", data: { reason: "TWO_UNCLEAR" } },
      ],
    };
  }

  return {
    newState: conversation.state === "OPENED" ? "COLLECTING" : conversation.state,
    newSlots: { ...slots, unclearCount: nextUnclear },
    replies: [renderTemplate("unclear", lang, { brand: shipment.brand })],
    outboxActions: [],
    timelineEvents: [],
  };
}

function continueAddressFlow(
  lang: Language,
  shipment: PolicyShipment,
  slots: PolicySlots,
  addr: PolicyAddressSlots,
  context?: PolicyContext,
): PolicyStepResult {
  const timelineEvents: PolicyTimelineEvent[] = [];

  if (addr.pincode !== undefined) {
    if (!/^\d{6}$/.test(addr.pincode)) {
      const badPin = addr.pincode;
      const cleanedAddr = { ...addr };
      delete cleanedAddr.pincode;
      timelineEvents.push({
        type: "PINCODE_REJECTED",
        data: { pincode: badPin, reason: "INVALID_FORMAT" },
      });
      return {
        newState: "COLLECTING",
        newSlots: {
          ...slots,
          pendingAction: "address",
          address: cleanedAddr,
          expectingField: "pincode",
          unclearCount: 0,
        },
        replies: [
          renderTemplate("invalid_pincode", lang, {
            brand: shipment.brand,
            pincode: badPin,
          }),
        ],
        outboxActions: [],
        timelineEvents,
      };
    }

    if (context?.pincodeUsable === false) {
      const badPin = addr.pincode;
      const cleanedAddr = { ...addr };
      delete cleanedAddr.pincode;
      timelineEvents.push({
        type: "PINCODE_REJECTED",
        data: { pincode: badPin, reason: "UNSERVICEABLE" },
      });
      return {
        newState: "COLLECTING",
        newSlots: {
          ...slots,
          pendingAction: "address",
          address: cleanedAddr,
          expectingField: "pincode",
          unclearCount: 0,
        },
        replies: [
          renderTemplate("unserviceable_pincode", lang, {
            brand: shipment.brand,
            pincode: badPin,
          }),
        ],
        outboxActions: [],
        timelineEvents,
      };
    }

    if (context?.pincodeUsable !== true) {
      timelineEvents.push({
        type: "PINCODE_CHECK_UNAVAILABLE",
        data: { pincode: addr.pincode },
      });
      return {
        newState: "HANDED_TO_OPS",
        newSlots: {
          ...slots,
          pendingAction: "address",
          address: addr,
          unclearCount: 0,
        },
        replies: [
          renderTemplate("handoff_to_ops", lang, {
            brand: shipment.brand,
            opsContact:
              context?.opsContact ?? getBrandConfig(shipment.brand).supportContact,
          }),
        ],
        outboxActions: [],
        timelineEvents,
      };
    }
  }

  if (addr.line1 && (addr.line1.length > 120 || /\b\d{5,7}\b/.test(addr.line1))) {
    timelineEvents.push({
      type: "ADDRESS_SANITY_REJECTED",
      data: { line1Length: addr.line1.length, landmarkLength: 0 },
    });
    return {
      newState: "COLLECTING",
      newSlots: {
        ...slots,
        pendingAction:
          slots.date && slots.slot ? "address_and_reattempt" : "address",
        address: undefined,
        expectingField: undefined,
        unclearCount: 0,
      },
      replies: [
        renderTemplate("address_retry", lang, { brand: shipment.brand }),
      ],
      outboxActions: [],
      timelineEvents,
    };
  }

  if (!addr.line1) {
    return {
      newState: "COLLECTING",
      newSlots: {
        ...slots,
        pendingAction:
          slots.date && slots.slot ? "address_and_reattempt" : "address",
        address: addr,
        expectingField: "line1",
        unclearCount: 0,
      },
      replies: [renderTemplate("ask_line1", lang, { brand: shipment.brand })],
      outboxActions: [],
      timelineEvents,
    };
  }

  if (
    addr.landmark &&
    (addr.landmark.length > 60 || /\b\d{5,7}\b/.test(addr.landmark))
  ) {
    timelineEvents.push({
      type: "ADDRESS_SANITY_REJECTED",
      data: {
        line1Length: addr.line1.length,
        landmarkLength: addr.landmark.length,
      },
    });
    return {
      newState: "COLLECTING",
      newSlots: {
        ...slots,
        pendingAction:
          slots.date && slots.slot ? "address_and_reattempt" : "address",
        address: undefined,
        expectingField: undefined,
        unclearCount: 0,
      },
      replies: [
        renderTemplate("address_retry", lang, { brand: shipment.brand }),
      ],
      outboxActions: [],
      timelineEvents,
    };
  }

  if (!addr.landmark) {
    return {
      newState: "COLLECTING",
      newSlots: {
        ...slots,
        pendingAction:
          slots.date && slots.slot ? "address_and_reattempt" : "address",
        address: addr,
        expectingField: "landmark",
        unclearCount: 0,
      },
      replies: [renderTemplate("ask_landmark", lang, { brand: shipment.brand })],
      outboxActions: [],
      timelineEvents,
    };
  }

  if (!addr.pincode) {
    return {
      newState: "COLLECTING",
      newSlots: {
        ...slots,
        pendingAction:
          slots.date && slots.slot ? "address_and_reattempt" : "address",
        address: addr,
        expectingField: "pincode",
        unclearCount: 0,
      },
      replies: [renderTemplate("ask_pincode", lang, { brand: shipment.brand })],
      outboxActions: [],
      timelineEvents,
    };
  }

  // Sanity check before building any address read-back
  const hasBadDigitsInLine1 = /\b\d{5,7}\b/.test(addr.line1);
  const hasBadDigitsInLandmark = /\b\d{5,7}\b/.test(addr.landmark);
  if (
    addr.line1.length > 120 ||
    addr.landmark.length > 60 ||
    hasBadDigitsInLine1 ||
    hasBadDigitsInLandmark
  ) {
    timelineEvents.push({
      type: "ADDRESS_SANITY_REJECTED",
      data: {
        line1Length: addr.line1.length,
        landmarkLength: addr.landmark.length,
      },
    });
    return {
      newState: "COLLECTING",
      newSlots: {
        ...slots,
        pendingAction:
          slots.date && slots.slot ? "address_and_reattempt" : "address",
        address: undefined,
        expectingField: undefined,
        unclearCount: 0,
      },
      replies: [
        renderTemplate("address_retry", lang, { brand: shipment.brand }),
      ],
      outboxActions: [],
      timelineEvents,
    };
  }

  if (slots.date && slots.slot) {
    return {
      newState: "CONFIRMING",
      newSlots: {
        ...slots,
        pendingAction: "address_and_reattempt",
        address: addr,
        expectingField: undefined,
        unclearCount: 0,
      },
      replies: [
        renderTemplate("confirm_address_and_reattempt", lang, {
          brand: shipment.brand,
          line1: addr.line1,
          landmark: addr.landmark,
          pincode: addr.pincode,
          date: slots.date,
          slot: formatSlot(slots.slot, lang),
        }),
      ],
      outboxActions: [],
      timelineEvents,
    };
  }

  return {
    newState: "CONFIRMING",
    newSlots: {
      ...slots,
      pendingAction: "address",
      address: addr,
      expectingField: undefined,
      unclearCount: 0,
    },
    replies: [
      renderTemplate("confirm_address", lang, {
        brand: shipment.brand,
        line1: addr.line1,
        landmark: addr.landmark,
        pincode: addr.pincode,
      }),
    ],
    outboxActions: [],
    timelineEvents,
  };
}
