import { getBrandConfig } from "@/config/brands";
import {
  enqueueOutboxAction,
  formatDoneMessage,
  runOutboxAction,
  type OutboxActionRecord,
  type OutboxDb,
  type OutboxTmsClient,
  type OutboxTx,
} from "@/lib/outbox/outbox";
import {
  step,
  type AllowedAction,
  type PolicyConversation,
  type PolicyShipment,
  type PolicyStepResult,
} from "./policy";
import { renderTemplate } from "./templates";
import type { Intent } from "./understand";

export interface HandleTurnTx extends OutboxTx {
  conversation: {
    update(args: {
      where: { id: string };
      data: {
        state: string;
        slots: unknown;
        closeReason?: string | null;
      };
    }): Promise<unknown>;
  };
  timelineEvent: {
    createMany(args: {
      data: Array<{ awb: string; type: string; data: Record<string, unknown> }>;
    }): Promise<unknown>;
  };
}

export interface HandleTurnDb extends OutboxDb {
  $transaction<T>(fn: (tx: HandleTurnTx) => Promise<T>): Promise<T>;
  conversation: {
    update(args: {
      where: { id: string };
      data: { state: string; resolvedAt?: Date | null; outcome?: string | null };
    }): Promise<unknown>;
  };
}

export interface HandleTurnOptions {
  conversationId: string;
  conversation: PolicyConversation;
  shipment: PolicyShipment;
  intent: Intent;
  now: Date;
  tmsClient: OutboxTmsClient;
  db: HandleTurnDb;
  opsContact?: string;
  allowedActions?: AllowedAction[];
  rawText?: string;
}

export function isNonActionableShipmentStatus(
  status?: string | null,
): boolean {
  if (!status) return false;
  const upper = status.toUpperCase();
  return (
    upper.startsWith("RTO") ||
    upper === "DELIVERED" ||
    upper === "CANCELLED" ||
    upper === "CANCELED"
  );
}

/**
 * Orchestrates one turn:
 * 1. Checks local shipment status; if no longer an open NDR, replies with too_late and closes.
 * 2. Pre-checks 6-digit pincode serviceability via TMS client before calling pure step().
 * 3. Runs pure step().
 * 4. When a shipment write would follow, checks TMS shipment status; if no longer NDR, replies with too_late and closes without writing.
 * 5. Inside one DB transaction, updates Conversation state/slots, writes TimelineEvents, and enqueues OutboxActions.
 * 6. Runs any enqueued OutboxAction:
 *    - On TMS success: sets DONE, renders done_* (with paymentLink for prepaid).
 *    - On TmsUnavailableError: leaves action PENDING, replies request_saved.
 *    - On TmsValidationError: marks FAILED, sets HANDED_TO_OPS, writes HANDED_TO_OPS timeline, replies handoff_to_ops.
 */
export async function handleTurn(
  options: HandleTurnOptions,
): Promise<PolicyStepResult> {
  const {
    conversationId,
    conversation,
    shipment,
    intent,
    now,
    tmsClient,
    db,
    opsContact,
    allowedActions,
    rawText,
  } = options;
  const resolvedOpsContact =
    opsContact ?? getBrandConfig(shipment.brand).supportContact;

  const canCheckActionability =
    conversation.state !== "OPTED_OUT" &&
    conversation.state !== "CLOSED" &&
    conversation.mode !== "HUMAN";

  if (canCheckActionability && isNonActionableShipmentStatus(shipment.status)) {
    const timelineEvents = [
      {
        type: "NO_LONGER_ACTIONABLE",
        data: { source: "local", shipmentStatus: shipment.status },
      },
    ];
    await db.$transaction(async (tx) => {
      await tx.conversation.update({
        where: { id: conversationId },
        data: {
          state: "CLOSED",
          slots: conversation.slots,
          closeReason: "NO_LONGER_ACTIONABLE",
        },
      });
      await tx.timelineEvent.createMany({
        data: timelineEvents.map((e) => ({
          awb: shipment.awb,
          type: e.type,
          data: e.data,
        })),
      });
    });
    return {
      newState: "CLOSED",
      newSlots: conversation.slots,
      replies: [
        renderTemplate("too_late", conversation.language, {
          brand: shipment.brand,
          opsContact: resolvedOpsContact,
        }),
      ],
      outboxActions: [],
      timelineEvents,
    };
  }

  const candidatePin = intent.address?.pincode;
  let pincodeUsable: boolean | undefined;
  let pincodeCheckedEvent:
    | { type: "PINCODE_CHECKED"; data: Record<string, unknown> }
    | undefined;
  if (candidatePin && /^\d{6}$/.test(candidatePin)) {
    try {
      const check = await tmsClient.checkPincode(candidatePin);
      pincodeUsable = check.usable;
      pincodeCheckedEvent = {
        type: "PINCODE_CHECKED",
        data: {
          pincode: candidatePin,
          valid: check.valid,
          serviceable: check.serviceable,
        },
      };
    } catch {
      pincodeUsable = undefined;
    }
  }

  const result = step(conversation, shipment, intent, now, {
    pincodeUsable,
    opsContact: resolvedOpsContact,
    allowedActions,
    rawText,
  });

  if (
    canCheckActionability &&
    result.outboxActions.some((a) => a.action !== "opt-out")
  ) {
    let tmsStatus: string | undefined;
    try {
      const tmsShipment = await tmsClient.getShipment(shipment.awb);
      tmsStatus = tmsShipment?.status;
    } catch {
      // Transient TMS failure: proceed to enqueue PENDING outbox action
    }
    if (tmsStatus && tmsStatus !== "NDR") {
      if (isNonActionableShipmentStatus(tmsStatus)) {
        const timelineEvents = [
          ...(pincodeCheckedEvent ? [pincodeCheckedEvent] : []),
          {
            type: "NO_LONGER_ACTIONABLE",
            data: { source: "tms", shipmentStatus: tmsStatus },
          },
        ];
        await db.$transaction(async (tx) => {
          await tx.conversation.update({
            where: { id: conversationId },
            data: {
              state: "CLOSED",
              slots: conversation.slots,
              closeReason: "NO_LONGER_ACTIONABLE",
            },
          });
          await tx.timelineEvent.createMany({
            data: timelineEvents.map((e) => ({
              awb: shipment.awb,
              type: e.type,
              data: e.data,
            })),
          });
        });
        return {
          newState: "CLOSED",
          newSlots: conversation.slots,
          replies: [
            renderTemplate("too_late", conversation.language, {
              brand: shipment.brand,
              opsContact: resolvedOpsContact,
            }),
          ],
          outboxActions: [],
          timelineEvents,
        };
      }

      const timelineEvents = [
        ...(pincodeCheckedEvent ? [pincodeCheckedEvent] : []),
        {
          type: "HANDED_TO_OPS",
          data: {
            reason: "SHIPMENT_STATUS_CHANGED",
            source: "tms",
            shipmentStatus: tmsStatus,
          },
        },
      ];
      await db.$transaction(async (tx) => {
        await tx.conversation.update({
          where: { id: conversationId },
          data: {
            state: "HANDED_TO_OPS",
            slots: conversation.slots,
          },
        });
        await tx.timelineEvent.createMany({
          data: timelineEvents.map((e) => ({
            awb: shipment.awb,
            type: e.type,
            data: e.data,
          })),
        });
      });
      return {
        newState: "HANDED_TO_OPS",
        newSlots: conversation.slots,
        replies: [
          renderTemplate("handoff_to_ops", conversation.language, {
            brand: shipment.brand,
            opsContact: resolvedOpsContact,
          }),
        ],
        outboxActions: [],
        timelineEvents,
      };
    }
  }

  const txTimelineEvents = [
    ...(pincodeCheckedEvent ? [pincodeCheckedEvent] : []),
    ...result.timelineEvents,
  ];

  const enqueued: OutboxActionRecord[] = await db.$transaction(async (tx) => {
    await tx.conversation.update({
      where: { id: conversationId },
      data: {
        state: result.newState,
        slots: result.newSlots,
      },
    });

    if (txTimelineEvents.length > 0) {
      await tx.timelineEvent.createMany({
        data: txTimelineEvents.map((e) => ({
          awb: shipment.awb,
          type: e.type,
          data: e.data,
        })),
      });
    }

    const records: OutboxActionRecord[] = [];
    for (const act of result.outboxActions) {
      const rec = await enqueueOutboxAction(tx, {
        awb: shipment.awb,
        action: act.action,
        payload: act.payload,
      });
      records.push(rec);
    }
    return records;
  });

  if (enqueued.length === 0) {
    return result;
  }

  // Run EVERY enqueued outbox action in order outside the transaction
  let lastResponse = null;
  for (const record of enqueued) {
    const outboxResult = await runOutboxAction(
      db,
      tmsClient,
      record,
      shipment.city ?? "",
    );

    if (outboxResult.ok) {
      lastResponse = outboxResult.response;
      continue;
    }

    if (!result.pendingWrite) {
      // Non-pendingWrite actions (e.g. opt-out) already sent their confirmation; leave PENDING for tick
      return result;
    }

    if (outboxResult.pending) {
      return {
        ...result,
        newState: result.newState,
        replies: [
          renderTemplate("request_saved", conversation.language, {
            brand: shipment.brand,
          }),
        ],
      };
    }

    await db.conversation.update({
      where: { id: conversationId },
      data: { state: "HANDED_TO_OPS" },
    });
    await db.timelineEvent.create({
      data: {
        awb: shipment.awb,
        type: "HANDED_TO_OPS",
        data: {
          reason: "TMS_VALIDATION_ERROR",
          action: record.action,
        },
      },
    });

    return {
      newState: "HANDED_TO_OPS",
      newSlots: result.newSlots,
      replies: [
        renderTemplate("handoff_to_ops", conversation.language, {
          brand: shipment.brand,
          opsContact: resolvedOpsContact,
        }),
      ],
      outboxActions: result.outboxActions,
      timelineEvents: [
        ...result.timelineEvents,
        {
          type: "HANDED_TO_OPS",
          data: {
            reason: "TMS_VALIDATION_ERROR",
            action: record.action,
          },
        },
      ],
    };
  }

  if (!result.pendingWrite || !lastResponse) {
    return result;
  }

  const primaryRecord = enqueued[enqueued.length - 1];
  const finalState = primaryRecord.action === "opt-out" ? "OPTED_OUT" : "DONE";
  await db.conversation.update({
    where: { id: conversationId },
    data: {
      state: finalState,
      resolvedAt: new Date(),
      outcome: primaryRecord.action,
    },
  });

  return {
    ...result,
    newState: finalState,
    replies: [
      formatDoneMessage(
        primaryRecord,
        lastResponse,
        conversation.language,
        shipment.brand,
      ),
    ],
  };
}
