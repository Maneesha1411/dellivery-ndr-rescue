import {
  deriveIdempotencyKey,
  TmsUnavailableError,
  TmsValidationError,
} from "@/lib/tms/client";
import type {
  TmsPincodeCheckResult,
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
        status: "DONE" | "FAILED";
        attempts: { increment: number };
        lastError?: string | null;
        doneAt?: Date | null;
      };
    }): Promise<unknown>;
  };
}

export interface OutboxTmsClient {
  checkPincode(pincode: string): Promise<TmsPincodeCheckResult>;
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

export type RunOutboxResult =
  | { ok: true; response: TmsWriteShipmentResponse }
  | { ok: false; error: TmsValidationError | TmsUnavailableError };

export async function runOutboxAction(
  db: OutboxDb,
  tmsClient: OutboxTmsClient,
  record: OutboxActionRecord,
  shipmentCity = "",
): Promise<RunOutboxResult> {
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

    return { ok: true, response };
  } catch (err) {
    if (err instanceof TmsValidationError || err instanceof TmsUnavailableError) {
      await db.outboxAction.update({
        where: { id: record.id },
        data: {
          status: "FAILED",
          attempts: { increment: 1 },
          lastError: err.message,
        },
      });
      return { ok: false, error: err };
    }
    throw err;
  }
}
