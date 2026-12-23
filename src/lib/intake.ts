import { createHash } from "node:crypto";
import { TmsNoCapacityError } from "@/lib/tms/client";
import type { TmsNdrEvent, TmsNdrListResponse } from "@/lib/tms/types";

export interface IntakeClient {
  listNdrPage(page: number, perPage?: number): Promise<TmsNdrListResponse>;
}

export interface ShipmentCreateInput {
  awb: string;
  ndrId: string;
  brand: string;
  reasonCode: string;
  paymentMode: string;
  codAmount: number;
  city: string;
  pincode: string;
  attemptNo: number;
  attemptedAt: Date;
  customerName: string;
  phone: string;
  phoneHash: string;
  addressLine1: string;
  preferredLanguage: string | null;
  status: "NEW";
  tmsKeyRef: string | null;
}

export interface IntakeTx {
  $executeRaw?: (
    query: TemplateStringsArray,
    ...values: unknown[]
  ) => Promise<unknown>;
  shipment: {
    findMany(args: {
      where: { awb: { in: string[] } };
      select: { awb: true };
    }): Promise<Array<{ awb: string }>>;
    createMany(args: {
      data: ShipmentCreateInput[];
      skipDuplicates?: boolean;
    }): Promise<unknown>;
    update(args: {
      where: { awb: string };
      data: Omit<ShipmentCreateInput, "awb" | "status" | "tmsKeyRef">;
    }): Promise<unknown>;
  };
  timelineEvent: {
    findMany(args: {
      where: { awb: { in: string[] }; type: string };
      select: { awb: true };
    }): Promise<Array<{ awb: string }>>;
    createMany(args: {
      data: Array<{
        awb: string;
        type: string;
        data: Record<string, string | number>;
      }>;
    }): Promise<unknown>;
  };
  conversation: {
    findMany(args: {
      where: { awb: { in: string[] } };
      select: { awb: true };
    }): Promise<Array<{ awb: string }>>;
    createMany(args: {
      data: Array<{
        awb: string;
        state: string;
        language: string | null;
        mode: "AGENT";
      }>;
    }): Promise<unknown>;
  };
}

export interface IntakeDb {
  intakeCursor: {
    findUnique(args: {
      where: { id: string };
    }): Promise<{ lastPage: number } | null>;
    upsert(args: {
      where: { id: string };
      create: { id: string; lastPage: number };
      update: { lastPage: number };
    }): Promise<unknown>;
  };
  $transaction<T>(fn: (tx: IntakeTx) => Promise<T>): Promise<T>;
}

export interface RunIntakeOptions {
  client: IntakeClient;
  db: IntakeDb;
  maxPages?: number;
  perPage?: number;
  cursorId?: string;
  tmsKeyRef?: string | null;
  log?: (message: string) => void;
  hasBudget?: () => boolean;
}

export interface RunIntakeResult {
  pagesRead: number;
  startPage: number;
  lastPageRead: number;
  nextCursorPage: number;
  fetched: number;
  created: number;
  updated: number;
  durationMs: number;
  stoppedReason?: "capacity" | "time";
}

export function hashPhone(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  const normalized = digits.length >= 10 ? digits.slice(-10) : digits;
  return createHash("sha256").update(normalized).digest("hex");
}

function toShipmentFields(ndr: TmsNdrEvent) {
  return {
    ndrId: ndr.ndr_id,
    brand: ndr.brand,
    reasonCode: ndr.reason_code,
    paymentMode: ndr.payment_mode,
    codAmount: ndr.cod_amount,
    city: ndr.address.city,
    pincode: ndr.address.pincode,
    attemptNo: ndr.attempt_no,
    attemptedAt: new Date(ndr.attempted_at),
    customerName: ndr.customer.name,
    phone: ndr.customer.phone,
    phoneHash: hashPhone(ndr.customer.phone),
    addressLine1: ndr.address.line1,
    preferredLanguage: ndr.customer.preferred_language,
  };
}

export async function runIntake(
  options: RunIntakeOptions,
): Promise<RunIntakeResult> {
  const {
    client,
    db,
    maxPages = 5,
    perPage = 50,
    cursorId = "default",
    tmsKeyRef = null,
    log = (msg) => console.log(msg),
    hasBudget = () => true,
  } = options;

  const totalStartMs = Date.now();
  const cursor = await db.intakeCursor.findUnique({ where: { id: cursorId } });
  const storedPage = cursor?.lastPage ?? 1;
  const startPage = 1;
  const backlogStart = storedPage > 1 ? Math.max(2, storedPage - 1) : 2;

  let page: number | null = startPage;
  let readingBacklog = false;
  let pagesRead = 0;
  let lastPageRead = startPage;
  let nextCursorPage = storedPage;
  let fetched = 0;
  let created = 0;
  let updated = 0;
  let stoppedReason: "capacity" | "time" | undefined;

  while (page !== null && pagesRead < maxPages) {
    if (!hasBudget()) {
      stoppedReason = "time";
      break;
    }

    const pageStartMs = Date.now();
    let res: TmsNdrListResponse;
    try {
      res = await client.listNdrPage(page, perPage);
    } catch (err) {
      if (err instanceof TmsNoCapacityError) {
        stoppedReason = "capacity";
        break;
      }
      throw err;
    }
    pagesRead += 1;
    lastPageRead = page;
    fetched += res.data.length;

    // Deduplicate within page by awb just in case
    const byAwb = new Map<string, TmsNdrEvent>();
    for (const ndr of res.data) {
      byAwb.set(ndr.awb, ndr);
    }
    const items = Array.from(byAwb.values());
    const awbs = items.map((i) => i.awb);

    let pageCreated = 0;
    let pageUpdated = 0;

    if (awbs.length > 0) {
      const counts = await db.$transaction(async (tx) => {
        const [existingShipments, existingTimelines, existingConvs] =
          await Promise.all([
            tx.shipment.findMany({
              where: { awb: { in: awbs } },
              select: { awb: true },
            }),
            tx.timelineEvent.findMany({
              where: { awb: { in: awbs }, type: "NDR_RECEIVED" },
              select: { awb: true },
            }),
            tx.conversation.findMany({
              where: { awb: { in: awbs } },
              select: { awb: true },
            }),
          ]);

        const existingShipmentSet = new Set(existingShipments.map((s) => s.awb));
        const existingTimelineSet = new Set(existingTimelines.map((t) => t.awb));
        const existingConvSet = new Set(existingConvs.map((c) => c.awb));

        const toCreate: ShipmentCreateInput[] = [];
        const toUpdate: TmsNdrEvent[] = [];

        for (const ndr of items) {
          if (existingShipmentSet.has(ndr.awb)) {
            toUpdate.push(ndr);
          } else {
            toCreate.push({
              awb: ndr.awb,
              ...toShipmentFields(ndr),
              status: "NEW",
              tmsKeyRef,
            });
          }
        }

        if (toCreate.length > 0) {
          await tx.shipment.createMany({
            data: toCreate,
            skipDuplicates: true,
          });
        }

        if (toUpdate.length > 0) {
          if (tx.$executeRaw) {
            const fields = toUpdate.map((ndr) => ({
              awb: ndr.awb,
              ...toShipmentFields(ndr),
            }));
            await tx.$executeRaw`
              UPDATE "Shipment" AS s
              SET
                "ndrId" = v.ndr_id,
                "brand" = v.brand,
                "reasonCode" = v.reason_code,
                "paymentMode" = v.payment_mode,
                "codAmount" = v.cod_amount,
                "city" = v.city,
                "pincode" = v.pincode,
                "attemptNo" = v.attempt_no,
                "attemptedAt" = v.attempted_at,
                "customerName" = v.customer_name,
                "phone" = v.phone,
                "phoneHash" = v.phone_hash,
                "addressLine1" = v.address_line1,
                "preferredLanguage" = v.preferred_language,
                "updatedAt" = NOW()
              FROM UNNEST(
                ${fields.map((f) => f.awb)}::text[],
                ${fields.map((f) => f.ndrId)}::text[],
                ${fields.map((f) => f.brand)}::text[],
                ${fields.map((f) => f.reasonCode)}::text[],
                ${fields.map((f) => f.paymentMode)}::text[],
                ${fields.map((f) => f.codAmount)}::integer[],
                ${fields.map((f) => f.city)}::text[],
                ${fields.map((f) => f.pincode)}::text[],
                ${fields.map((f) => f.attemptNo)}::integer[],
                ${fields.map((f) => f.attemptedAt)}::timestamptz[],
                ${fields.map((f) => f.customerName)}::text[],
                ${fields.map((f) => f.phone)}::text[],
                ${fields.map((f) => f.phoneHash)}::text[],
                ${fields.map((f) => f.addressLine1)}::text[],
                ${fields.map((f) => f.preferredLanguage)}::text[]
              ) AS v(
                awb, ndr_id, brand, reason_code, payment_mode, cod_amount,
                city, pincode, attempt_no, attempted_at, customer_name,
                phone, phone_hash, address_line1, preferred_language
              )
              WHERE s."awb" = v.awb;
            `;
          } else {
            await Promise.all(
              toUpdate.map((ndr) =>
                tx.shipment.update({
                  where: { awb: ndr.awb },
                  data: toShipmentFields(ndr),
                }),
              ),
            );
          }
        }

        const timelineRows = items
          .filter((ndr) => !existingTimelineSet.has(ndr.awb))
          .map((ndr) => ({
            awb: ndr.awb,
            type: "NDR_RECEIVED",
            data: {
              ndrId: ndr.ndr_id,
              reasonCode: ndr.reason_code,
              attemptNo: ndr.attempt_no,
            },
          }));

        if (timelineRows.length > 0) {
          await tx.timelineEvent.createMany({ data: timelineRows });
        }

        const convRows = items
          .filter((ndr) => !existingConvSet.has(ndr.awb))
          .map((ndr) => ({
            awb: ndr.awb,
            state: "INIT",
            language: ndr.customer.preferred_language,
            mode: "AGENT" as const,
          }));

        if (convRows.length > 0) {
          await tx.conversation.createMany({ data: convRows });
        }

        return { created: toCreate.length, updated: toUpdate.length };
      });

      pageCreated = counts.created;
      pageUpdated = counts.updated;
      created += pageCreated;
      updated += pageUpdated;
    }

    const pageDurationMs = Date.now() - pageStartMs;
    log(
      `[intake] page=${page} items=${items.length} created=${pageCreated} updated=${pageUpdated} durationMs=${pageDurationMs}`,
    );

    if (res.next_page === null) {
      nextCursorPage = 1;
      page = null;
      break;
    }

    if (!readingBacklog) {
      readingBacklog = true;
      page = res.next_page === 2 ? backlogStart : res.next_page;
      if (backlogStart === 2) {
        nextCursorPage = 2;
      }
    } else {
      nextCursorPage = page;
      page = res.next_page;
    }
  }

  await db.intakeCursor.upsert({
    where: { id: cursorId },
    create: { id: cursorId, lastPage: nextCursorPage },
    update: { lastPage: nextCursorPage },
  });

  return {
    pagesRead,
    startPage,
    lastPageRead,
    nextCursorPage,
    fetched,
    created,
    updated,
    durationMs: Date.now() - totalStartMs,
    ...(stoppedReason ? { stoppedReason } : {}),
  };
}
