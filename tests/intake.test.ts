import { describe, expect, it } from "vitest";
import {
  runIntake,
  type IntakeClient,
  type IntakeDb,
  type IntakeTx,
  type ShipmentCreateInput,
} from "@/lib/intake";
import type { TmsNdrEvent } from "@/lib/tms/types";

function makeNdr(awb: string): TmsNdrEvent {
  return {
    ndr_id: `NDR_${awb}`,
    awb,
    brand: "Wakefit",
    reason_code: "CUSTOMER_NOT_REACHABLE",
    courier_remark: "Phone switched off",
    attempt_no: 1,
    attempted_at: "2026-12-22T04:00:00.000Z",
    payment_mode: "COD",
    cod_amount: 499,
    customer: {
      name: "Customer",
      phone: "9999999999",
      preferred_language: null,
    },
    address: {
      line1: "Line 1",
      city: "Mumbai",
      pincode: "400013",
    },
    items: [{ sku: "SKU1", name: "Item", qty: 1 }],
  };
}

function createFakeDb(): IntakeDb & {
  shipments: Map<string, Record<string, unknown>>;
  timelineEvents: Array<{ awb: string; type: string; data: unknown }>;
  conversations: Array<{ awb: string; state: string }>;
  cursors: Map<string, number>;
} {
  const shipments = new Map<string, Record<string, unknown>>();
  const timelineEvents: Array<{ awb: string; type: string; data: unknown }> = [];
  const conversations: Array<{ awb: string; state: string }> = [];
  const cursors = new Map<string, number>();

  const tx: IntakeTx = {
    shipment: {
      async findMany({ where }) {
        return where.awb.in
          .filter((awb) => shipments.has(awb))
          .map((awb) => ({ awb }));
      },
      async createMany({ data }: { data: ShipmentCreateInput[] }) {
        for (const row of data) {
          if (!shipments.has(row.awb)) {
            shipments.set(row.awb, { ...row });
          }
        }
      },
      async update({ where, data }) {
        const existing = shipments.get(where.awb);
        if (existing) {
          shipments.set(where.awb, { ...existing, ...data });
        }
      },
    },
    timelineEvent: {
      async findMany({ where }) {
        const awbSet = new Set(where.awb.in);
        return timelineEvents
          .filter((e) => awbSet.has(e.awb) && e.type === where.type)
          .map((e) => ({ awb: e.awb }));
      },
      async createMany({ data }) {
        timelineEvents.push(...data);
      },
    },
    conversation: {
      async findMany({ where }) {
        const awbSet = new Set(where.awb.in);
        return conversations
          .filter((c) => awbSet.has(c.awb))
          .map((c) => ({ awb: c.awb }));
      },
      async createMany({ data }) {
        conversations.push(...data);
      },
    },
  };

  return {
    shipments,
    timelineEvents,
    conversations,
    cursors,
    intakeCursor: {
      async findUnique({ where }) {
        const lastPage = cursors.get(where.id);
        return lastPage !== undefined ? { lastPage } : null;
      },
      async upsert({ where, create, update }) {
        if (cursors.has(where.id)) {
          cursors.set(where.id, update.lastPage);
        } else {
          cursors.set(where.id, create.lastPage);
        }
      },
    },
    async $transaction(fn) {
      return fn(tx);
    },
  };
}

describe("runIntake", () => {
  it("picks up an item that moves to an earlier page between ticks via 1-page overlap", async () => {
    const db = createFakeDb();

    let openList = ["AWB1", "AWB2", "AWB3"];
    const client: IntakeClient = {
      async listNdrPage(page, perPage = 1) {
        const start = (page - 1) * perPage;
        const slice = openList.slice(start, start + perPage);
        const hasNext = start + perPage < openList.length;
        return {
          data: slice.map(makeNdr),
          page,
          per_page: perPage,
          total: openList.length,
          next_page: hasNext ? page + 1 : null,
        };
      },
    };

    const tick1 = await runIntake({
      client,
      db,
      maxPages: 2,
      perPage: 1,
      log: () => {},
    });
    expect(tick1.pagesRead).toBe(2);
    expect(tick1.lastPageRead).toBe(2);
    expect(tick1.nextCursorPage).toBe(2);
    expect(Array.from(db.shipments.keys())).toEqual(["AWB1", "AWB2"]);

    // Between ticks: AWB1 is resolved, so AWB3 shifts from page 3 to page 2
    openList = ["AWB2", "AWB3"];

    const tick2 = await runIntake({
      client,
      db,
      maxPages: 2,
      perPage: 1,
      log: () => {},
    });
    expect(tick2.startPage).toBe(1);
    expect(tick2.nextCursorPage).toBe(1);
    expect(Array.from(db.shipments.keys())).toEqual(["AWB1", "AWB2", "AWB3"]);
  });

  it("is idempotent when run twice on the same data", async () => {
    const db = createFakeDb();
    const client: IntakeClient = {
      async listNdrPage(page, perPage = 50) {
        return {
          data: [makeNdr("AWB1"), makeNdr("AWB2")],
          page,
          per_page: perPage,
          total: 2,
          next_page: null,
        };
      },
    };

    const first = await runIntake({ client, db, log: () => {} });
    expect(first.created).toBe(2);
    expect(first.updated).toBe(0);
    expect(db.timelineEvents).toHaveLength(2);
    expect(db.conversations).toHaveLength(2);

    const second = await runIntake({ client, db, log: () => {} });
    expect(second.created).toBe(0);
    expect(second.updated).toBe(2);
    expect(db.timelineEvents).toHaveLength(2);
    expect(db.conversations).toHaveLength(2);
  });

  it("keeps status RESOLVED when the same NDR is read again while refreshing TMS fields", async () => {
    const db = createFakeDb();
    db.shipments.set("AWB1", {
      awb: "AWB1",
      ndrId: "NDR_AWB1",
      brand: "Wakefit",
      reasonCode: "CUSTOMER_NOT_REACHABLE",
      paymentMode: "COD",
      codAmount: 499,
      city: "Mumbai",
      pincode: "400013",
      attemptNo: 1,
      attemptedAt: new Date("2026-12-22T04:00:00.000Z"),
      customerName: "Customer",
      phone: "9999999999",
      phoneHash: "hash",
      addressLine1: "Line 1",
      preferredLanguage: null,
      status: "RESOLVED",
      tmsKeyRef: "key1",
    });
    db.conversations.push({ awb: "AWB1", state: "CONFIRMED" });

    const updatedNdr: TmsNdrEvent = {
      ...makeNdr("AWB1"),
      attempt_no: 2,
      payment_mode: "PREPAID",
      address: {
        line1: "Updated Line 1",
        city: "Mumbai",
        pincode: "400013",
      },
    };

    const client: IntakeClient = {
      async listNdrPage(page, perPage = 50) {
        return {
          data: [updatedNdr],
          page,
          per_page: perPage,
          total: 1,
          next_page: null,
        };
      },
    };

    const result = await runIntake({ client, db, log: () => {} });
    expect(result.created).toBe(0);
    expect(result.updated).toBe(1);

    const shipment = db.shipments.get("AWB1");
    expect(shipment?.status).toBe("RESOLVED");
    expect(shipment?.tmsKeyRef).toBe("key1");
    expect(shipment?.attemptNo).toBe(2);
    expect(shipment?.paymentMode).toBe("PREPAID");
    expect(shipment?.addressLine1).toBe("Updated Line 1");
    expect(db.conversations).toEqual([{ awb: "AWB1", state: "CONFIRMED" }]);
  });

  it("per-page log created and updated counts sum to the summary totals", async () => {
    const db = createFakeDb();
    // Pre-seed page 1 (2 items)
    for (const awb of ["AWB1", "AWB2"]) {
      db.shipments.set(awb, { awb, status: "NEW" });
    }

    const pages: Record<number, string[]> = {
      1: ["AWB1", "AWB2"],
      2: ["AWB3", "AWB4", "AWB5"],
      3: ["AWB6", "AWB7"],
    };

    const client: IntakeClient = {
      async listNdrPage(page) {
        const awbs = pages[page] ?? [];
        return {
          data: awbs.map(makeNdr),
          page,
          per_page: 3,
          total: 7,
          next_page: page < 3 ? page + 1 : null,
        };
      },
    };

    const logs: string[] = [];
    const result = await runIntake({
      client,
      db,
      maxPages: 5,
      perPage: 3,
      log: (msg) => logs.push(msg),
    });

    expect(result.created).toBe(5);
    expect(result.updated).toBe(2);

    let sumCreated = 0;
    let sumUpdated = 0;
    for (const line of logs) {
      const m = /created=(\d+)\s+updated=(\d+)/.exec(line);
      expect(m).not.toBeNull();
      sumCreated += Number(m![1]);
      sumUpdated += Number(m![2]);
    }
    expect(sumCreated).toBe(result.created);
    expect(sumUpdated).toBe(result.updated);
  });

  it("always reads page 1 first for new NDRs before continuing the backlog cursor", async () => {
    const db = createFakeDb();
    await db.intakeCursor.upsert({
      where: { id: "default" },
      create: { id: "default", lastPage: 5 },
      update: { lastPage: 5 },
    });

    const pagesCalled: number[] = [];
    const client: IntakeClient = {
      async listNdrPage(page) {
        pagesCalled.push(page);
        return {
          data: [makeNdr(`AWB_P${page}`)],
          page,
          per_page: 1,
          total: 10,
          next_page: page + 1,
        };
      },
    };

    const res = await runIntake({
      client,
      db,
      maxPages: 3,
      perPage: 1,
      log: () => {},
    });

    expect(pagesCalled).toEqual([1, 4, 5]);
    expect(res.nextCursorPage).toBe(5);
    expect(db.shipments.has("AWB_P1")).toBe(true);
  });
});
