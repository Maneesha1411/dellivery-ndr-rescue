import { getBrandConfig } from "@/config/brands";
import type { Language } from "@/lib/agent/language";
import { formatSlot, renderTemplate } from "@/lib/agent/templates";
import type { PrismaClient } from "@/generated/prisma/client";
import {
  deriveIdempotencyKey,
  TmsNoCapacityError,
  TmsUnavailableError,
  TmsValidationError,
} from "@/lib/tms/client";
import type {
  TmsPincodeCheckResult,
  TmsShipment,
  TmsWriteShipmentResponse,
} from "@/lib/tms/types";

export interface OutboxActionRecord {
  id: string;
  awb: string;
  action: string;
  payload: Record<string, unknown>;
  idempotencyKey: string;
  status: "PENDING" | "DONE" | "FAILED";
  attempts: number;
  lastError: string | null;
}

export interface OutboxTx {
  outboxAction: {
    create(args: {
      data: {
        awb: string;
        action: string;
        payload: Record<string, unknown>;
        idempotencyKey: string;
        status: "PENDING";
      };
    }): Promise<OutboxActionRecord>;
  };
}

export interface OutboxDb {
  outboxAction: {
    update(args: {
      where: { id: string };
      data: {
        status?: "PENDING" | "DONE" | "FAILED";
        attempts?: { increment: number };
        lastError?: string | null;
        doneAt?: Date | null;
      };
    }): Promise<unknown>;
  };
  timelineEvent: {
    create(args: {
      data: {
        awb: string;
        type: string;
        data: Record<string, string | number | boolean | null>;
      };
    }): Promise<unknown>;
  };
}

export interface OutboxRunnerDb extends OutboxDb {
  claimAndRunPending(
    awb: string | undefined,
    limit: number,
    handler: (ctx: {
      record: OutboxActionRecord;
      shipment: {
        awb: string;
        brand: string;
        city: string;
      };
      conversation: {
        id: string;
        language: Language;
      } | null;
      tx: OutboxRunnerTx;
    }) => Promise<void>,
  ): Promise<number>;
}

export interface OutboxRunnerTx {
  outboxAction: OutboxDb["outboxAction"];
  timelineEvent: OutboxDb["timelineEvent"];
  conversation: {
    update(args: {
      where: { id: string };
      data: { state: string; resolvedAt?: Date | null; outcome?: string | null };
    }): Promise<unknown>;
  };
  message: {
    create(args: {
      data: {
        conversationId: string;
        direction: "OUT";
        author: "AGENT";
        text: string;
      };
    }): Promise<unknown>;
  };
}

export interface OutboxTmsClient {
  checkPincode(pincode: string): Promise<TmsPincodeCheckResult>;
  getShipment(awb: string): Promise<TmsShipment>;
  reattempt(
    awb: string,
    input: {
      date: string;
      slot: "morning" | "afternoon" | "evening";
      outboxActionId: string;
    },
    idempotencyKey: string,
  ): Promise<TmsWriteShipmentResponse>;
  updateAddress(
    awb: string,
    address: { line1: string; landmark: string; city: string; pincode: string },
    idempotencyKey: string,
  ): Promise<TmsWriteShipmentResponse>;
  setPaymentModePrepaid(
    awb: string,
    idempotencyKey: string,
  ): Promise<TmsWriteShipmentResponse>;
  markRto(
    awb: string,
    reason: string,
    idempotencyKey: string,
  ): Promise<TmsWriteShipmentResponse>;
  optOut(awb: string, idempotencyKey: string): Promise<TmsWriteShipmentResponse>;
}

export async function enqueueOutboxAction(
  tx: OutboxTx,
  input: {
    awb: string;
    action: string;
    payload: Record<string, unknown>;
  },
): Promise<OutboxActionRecord> {
  const idempotencyKey = deriveIdempotencyKey(
    input.action,
    input.awb,
    input.payload,
  );
  return tx.outboxAction.create({
    data: {
      awb: input.awb,
      action: input.action,
      payload: input.payload,
      idempotencyKey,
      status: "PENDING",
    },
  });
}

export type RunOutboxActionResult =
  | {
      ok: true;
      response: TmsWriteShipmentResponse;
      verifiedViaTimeline?: boolean;
    }
  | {
      ok: false;
      pending: boolean;
      noCapacity?: boolean;
      error: TmsValidationError | TmsUnavailableError | TmsNoCapacityError;
    };

async function verifyLostResponseViaTimeline(
  tmsClient: OutboxTmsClient,
  record: OutboxActionRecord,
): Promise<TmsWriteShipmentResponse | null> {
  try {
    const shipment = await tmsClient.getShipment(record.awb);
    const marker = `ndr-rescue:${record.id}`;
    const hasTimelineEntry = shipment.timeline?.some((entry) =>
      entry.detail.includes(marker),
    );

    if (!hasTimelineEntry) {
      return null;
    }

    if (record.action === "reattempt") {
      const expectedDate = String(record.payload.date);
      const expectedSlot = String(record.payload.slot);
      if (
        shipment.next_attempt?.date !== expectedDate ||
        shipment.next_attempt?.slot !== expectedSlot
      ) {
        return null;
      }
    }

    return {
      awb: shipment.awb,
      status: shipment.status,
      next_attempt: shipment.next_attempt,
      address: shipment.address,
      payment_mode: shipment.payment_mode,
      payment_link: shipment.payment_link ?? null,
      opted_out: shipment.opted_out,
    };
  } catch {
    return null;
  }
}

export async function runOutboxAction(
  db: OutboxDb,
  tmsClient: OutboxTmsClient,
  record: OutboxActionRecord,
  shipmentCity = "",
): Promise<RunOutboxActionResult> {
  await db.timelineEvent.create({
    data: {
      awb: record.awb,
      type: "TMS_CALL",
      data: {
        outboxActionId: record.id,
        action: record.action,
        attempt: record.attempts + 1,
      },
    },
  });

  try {
    let response: TmsWriteShipmentResponse;

    switch (record.action) {
      case "reattempt":
        response = await tmsClient.reattempt(
          record.awb,
          {
            date: String(record.payload.date),
            slot: record.payload.slot as "morning" | "afternoon" | "evening",
            outboxActionId: record.id,
          },
          record.idempotencyKey,
        );
        break;
      case "address":
        response = await tmsClient.updateAddress(
          record.awb,
          {
            line1: String(record.payload.line1),
            landmark: String(record.payload.landmark),
            city: shipmentCity,
            pincode: String(record.payload.pincode),
          },
          record.idempotencyKey,
        );
        break;
      case "payment-mode":
        response = await tmsClient.setPaymentModePrepaid(
          record.awb,
          record.idempotencyKey,
        );
        break;
      case "rto":
        response = await tmsClient.markRto(
          record.awb,
          String(record.payload.reason ?? "CUSTOMER_REFUSED"),
          record.idempotencyKey,
        );
        break;
      case "opt-out":
        response = await tmsClient.optOut(record.awb, record.idempotencyKey);
        break;
      default:
        throw new Error(`Unsupported outbox action: ${record.action}`);
    }

    await db.outboxAction.update({
      where: { id: record.id },
      data: {
        status: "DONE",
        attempts: { increment: 1 },
        lastError: null,
        doneAt: new Date(),
      },
    });

    await db.timelineEvent.create({
      data: {
        awb: record.awb,
        type: "TMS_CONFIRMED",
        data: { outboxActionId: record.id, action: record.action },
      },
    });

    return { ok: true, response };
  } catch (err) {
    if (err instanceof TmsNoCapacityError) {
      return { ok: false, pending: true, noCapacity: true, error: err };
    }

    if (err instanceof TmsUnavailableError) {
      await db.timelineEvent.create({
        data: {
          awb: record.awb,
          type: "TMS_RETRY",
          data: {
            outboxActionId: record.id,
            action: record.action,
            error: err.message,
          },
        },
      });

      const verified = await verifyLostResponseViaTimeline(tmsClient, record);
      if (verified) {
        await db.outboxAction.update({
          where: { id: record.id },
          data: {
            status: "DONE",
            attempts: { increment: 1 },
            lastError: null,
            doneAt: new Date(),
          },
        });
        await db.timelineEvent.create({
          data: {
            awb: record.awb,
            type: "TMS_CONFIRMED",
            data: {
              outboxActionId: record.id,
              action: record.action,
              verifiedViaTimeline: true,
            },
          },
        });
        return { ok: true, response: verified, verifiedViaTimeline: true };
      }

      // Leave status PENDING so the next cron tick retries it
      await db.outboxAction.update({
        where: { id: record.id },
        data: {
          status: "PENDING",
          attempts: { increment: 1 },
          lastError: err.message,
        },
      });
      return { ok: false, pending: true, error: err };
    }

    if (err instanceof TmsValidationError) {
      await db.outboxAction.update({
        where: { id: record.id },
        data: {
          status: "FAILED",
          attempts: { increment: 1 },
          lastError: err.message,
        },
      });
      await db.timelineEvent.create({
        data: {
          awb: record.awb,
          type: "ACTION_FAILED",
          data: {
            outboxActionId: record.id,
            action: record.action,
            code: err.code,
            error: err.message,
          },
        },
      });
      return { ok: false, pending: false, error: err };
    }

    throw err;
  }
}

export function formatDoneMessage(
  record: OutboxActionRecord,
  response: TmsWriteShipmentResponse,
  language: Language,
  brand: string,
): string {
  switch (record.action) {
    case "reattempt": {
      const slot = String(record.payload.slot) as
        | "morning"
        | "afternoon"
        | "evening";
      return renderTemplate("done_reattempt", language, {
        brand,
        date: String(record.payload.date),
        slot: formatSlot(slot, language),
      });
    }
    case "address":
      return renderTemplate("done_address", language, {
        brand,
        line1: String(record.payload.line1),
        landmark: String(record.payload.landmark),
        pincode: String(record.payload.pincode),
      });
    case "payment-mode":
      return renderTemplate("done_prepaid", language, {
        brand,
        paymentLink: response.payment_link,
      });
    case "rto":
      return renderTemplate("done_return", language, { brand });
    case "opt-out":
      return renderTemplate("opt_out_confirm", language, { brand });
    default:
      return "";
  }
}

export function createPrismaOutboxRunnerDb(
  prisma: PrismaClient,
): OutboxRunnerDb {
  return {
    outboxAction: prisma.outboxAction,
    timelineEvent: prisma.timelineEvent,
    async claimAndRunPending(awb, limit, handler) {
      let processed = 0;
      for (let i = 0; i < limit; i++) {
        const claimedOne = await prisma.$transaction(async (tx) => {
          const rows = awb
            ? await tx.$queryRaw<OutboxActionRecord[]>`
                SELECT id, awb, action, payload, "idempotencyKey", status, attempts, "lastError"
                FROM "OutboxAction"
                WHERE status = 'PENDING' AND awb = ${awb}
                ORDER BY "createdAt" ASC
                LIMIT 1
                FOR UPDATE SKIP LOCKED
              `
            : await tx.$queryRaw<OutboxActionRecord[]>`
                SELECT id, awb, action, payload, "idempotencyKey", status, attempts, "lastError"
                FROM "OutboxAction"
                WHERE status = 'PENDING'
                ORDER BY "createdAt" ASC
                LIMIT 1
                FOR UPDATE SKIP LOCKED
              `;

          const record = rows[0];
          if (!record) return false;

          const shipment = await tx.shipment.findUnique({
            where: { awb: record.awb },
            select: { awb: true, brand: true, city: true },
          });
          if (!shipment) return false;

          const conv = await tx.conversation.findFirst({
            where: { awb: record.awb },
            orderBy: { createdAt: "desc" },
            select: { id: true, language: true },
          });

          const lang = (conv?.language as Language | null) ?? "en";
          await handler({
            record,
            shipment,
            conversation: conv ? { id: conv.id, language: lang } : null,
            tx: {
              outboxAction: tx.outboxAction,
              timelineEvent: tx.timelineEvent,
              conversation: tx.conversation,
              message: tx.message,
            },
          });

          return true;
        });

        if (!claimedOne) break;
        processed += 1;
      }
      return processed;
    },
  };
}

export interface RunOutboxOptions {
  db: OutboxRunnerDb;
  tmsClient: OutboxTmsClient;
  awb?: string;
  opsContact?: string;
  limit?: number;
  hasBudget?: () => boolean;
}

export interface RunOutboxSummary {
  processed: number;
  confirmed: number;
  stillPending: number;
  failed: number;
  stoppedReason?: "capacity" | "time";
}

/**
 * Claims PENDING outbox actions using SELECT ... FOR UPDATE SKIP LOCKED,
 * executes them against TMS, and updates Conversation + Messages + Timeline.
 */
export async function runOutbox(
  options: RunOutboxOptions,
): Promise<RunOutboxSummary> {
  const {
    db,
    tmsClient,
    awb,
    opsContact,
    limit = 20,
    hasBudget = () => true,
  } = options;

  let confirmed = 0;
  let stillPending = 0;
  let failed = 0;
  let stoppedReason: "capacity" | "time" | undefined;

  const processed = await db.claimAndRunPending(
    awb,
    limit,
    async ({ record, shipment, conversation, tx }) => {
      if (stoppedReason) {
        return;
      }
      if (!hasBudget()) {
        stoppedReason = "time";
        return;
      }

      const res = await runOutboxAction(
        {
          outboxAction: tx.outboxAction,
          timelineEvent: tx.timelineEvent,
        },
        tmsClient,
        record,
        shipment.city,
      );

      if (res.ok) {
        confirmed += 1;
        if (conversation) {
          await tx.conversation.update({
            where: { id: conversation.id },
            data: {
              state: record.action === "opt-out" ? "OPTED_OUT" : "DONE",
              resolvedAt: new Date(),
              outcome: record.action,
            },
          });
          const doneText = formatDoneMessage(
            record,
            res.response,
            conversation.language,
            shipment.brand,
          );
          if (doneText) {
            await tx.message.create({
              data: {
                conversationId: conversation.id,
                direction: "OUT",
                author: "AGENT",
                text: doneText,
              },
            });
          }
        }
        return;
      }

      if (res.pending) {
        stillPending += 1;
        if (res.noCapacity) {
          stoppedReason = "capacity";
        }
        return;
      }

      failed += 1;
      if (conversation) {
        await tx.conversation.update({
          where: { id: conversation.id },
          data: { state: "HANDED_TO_OPS" },
        });
        await tx.timelineEvent.create({
          data: {
            awb: shipment.awb,
            type: "HANDED_TO_OPS",
            data: { reason: "TMS_VALIDATION_ERROR", action: record.action },
          },
        });
        await tx.message.create({
          data: {
            conversationId: conversation.id,
            direction: "OUT",
            author: "AGENT",
            text: renderTemplate("handoff_to_ops", conversation.language, {
              brand: shipment.brand,
              opsContact:
                opsContact ?? getBrandConfig(shipment.brand).supportContact,
            }),
          },
        });
      }
    },
  );

  return {
    processed,
    confirmed,
    stillPending,
    failed,
    ...(stoppedReason ? { stoppedReason } : {}),
  };
}
