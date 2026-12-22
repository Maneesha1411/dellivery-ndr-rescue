import {
  enqueueOutboxAction,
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
      data: { state: string; slots: unknown };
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
      data: { state: string };
    }): Promise<unknown>;
  };
  timelineEvent: {
    create(args: {
      data: { awb: string; type: string; data: Record<string, unknown> };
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

/**
 * Orchestrates one turn:
 * 1. Pre-checks 6-digit pincode serviceability via TMS client before calling pure step().
 *    If TMS is unavailable, leaves pincodeUsable undefined so step() never confirms an unverified address.
 * 2. Runs pure step().
 * 3. Inside one DB transaction, updates Conversation state/slots, writes TimelineEvents, and enqueues OutboxActions.
 * 4. Runs any enqueued OutboxAction; only on TMS success renders done_* (with paymentLink for prepaid).
 *    On TmsValidationError or TmsUnavailableError, updates Conversation to HANDED_TO_OPS and renders handoff_to_ops.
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
    opsContact = "NDR Support Desk",
    allowedActions,
    rawText,
  } = options;

  // 1. Check pincode serviceability via TMS before calling pure step()
  const candidatePin = intent.address?.pincode;
  let pincodeUsable: boolean | undefined;
  if (candidatePin && /^\d{6}$/.test(candidatePin)) {
    try {
      const check = await tmsClient.checkPincode(candidatePin);
      pincodeUsable = check.usable;
    } catch {
      // Leave pincodeUsable undefined -> step() treats it as unknown and hands to ops
      pincodeUsable = undefined;
    }
  }

  // 2. Call pure policy step()
  const result = step(conversation, shipment, intent, now, {
    pincodeUsable,
    opsContact,
    allowedActions,
    rawText,
  });

  // 3. Persist conversation state + timeline + outbox actions in one transaction
  const enqueued: OutboxActionRecord[] = await db.$transaction(async (tx) => {
    await tx.conversation.update({
      where: { id: conversationId },
      data: {
        state: result.newState,
        slots: result.newSlots,
      },
    });

    if (result.timelineEvents.length > 0) {
      await tx.timelineEvent.createMany({
        data: result.timelineEvents.map((e) => ({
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

  if (!result.pendingWrite || enqueued.length === 0) {
    return result;
  }

  // 4. Execute the enqueued outbox action and render done_* only on TMS success
  const primaryRecord = enqueued[0];
  const outboxResult = await runOutboxAction(
    db,
    tmsClient,
    primaryRecord,
    shipment.city ?? "",
  );

  if (outboxResult.ok) {
    const vars = {
      ...result.pendingWrite.vars,
      ...(result.pendingWrite.templateKey === "done_prepaid"
        ? { paymentLink: outboxResult.response.payment_link }
        : {}),
    };

    return {
      ...result,
      replies: [
        renderTemplate(
          result.pendingWrite.templateKey,
          conversation.language,
          vars,
        ),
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
      type: "TMS_WRITE_FAILED",
      data: {
        action: primaryRecord.action,
        error: outboxResult.error.message,
      },
    },
  });

  return {
    newState: "HANDED_TO_OPS",
    newSlots: result.newSlots,
    replies: [
      renderTemplate("handoff_to_ops", conversation.language, {
        brand: shipment.brand,
        opsContact,
      }),
    ],
    outboxActions: result.outboxActions,
    timelineEvents: [
      ...result.timelineEvents,
      {
        type: "TMS_WRITE_FAILED",
        data: {
          action: primaryRecord.action,
          error: outboxResult.error.message,
        },
      },
    ],
  };
}
