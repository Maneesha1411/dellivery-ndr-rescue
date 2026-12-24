import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { getBrandConfig, validateBrandConfigs } from "@/config/brands";
import { handleTurn } from "@/lib/agent/handle-turn";
import {
  OPS_COOKIE_NAME,
  checkLoginRateLimit,
  createOpsSessionToken,
  hashLoginIp,
  recordLoginFailure,
  recordPostgresLoginFailure,
  verifyOpsCredentials,
  verifyOpsSessionToken,
} from "@/lib/ops/auth";
import { formatReasonCode, getStatusChipClass } from "@/lib/ops/format";
import {
  buildNeedsAttentionWhere,
  getNeedsYouReasons,
  getOpsConversationDetail,
  getOpsListData,
  getOpsMetricsSql,
  istDateRangeToUtc,
  maskPhoneLast4,
} from "@/lib/ops/queries";
import { PostgresTmsRateLimiter } from "@/lib/tms/rate-limiter";

const mockConvRecord = {
  id: "conv_optout_1",
  awb: "DLV_OPT_1",
  state: "OPTED_OUT",
  mode: "HUMAN",
  shipment: {
    awb: "DLV_OPT_1",
    brand: "Wakefit",
    city: "Mumbai",
    status: "OPTED_OUT",
    phoneHash: "optout_phone_hash",
    tmsKeyRef: null,
  },
};

vi.mock("@/lib/db/prisma", () => ({
  prisma: {
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({
        $executeRaw: vi.fn(async () => 1),
        $queryRaw: vi.fn(async () => [
          {
            tokens: 5,
            last_refill_at: new Date(),
            blocked_until: null,
            db_now: new Date(),
          },
        ]),
      }),
    ),
    $executeRaw: vi.fn(async () => 1),
    $queryRaw: vi.fn(async () => [
      {
        ndrs_received: 2,
        contacted: 1,
        replied: 1,
        resolved: 0,
        handed_to_ops: 1,
        opted_out: 0,
        not_contacted_yet: 1,
        new_ndrs_contacted: 1,
        median_contact_min: 5,
        contacted_within_30m_pct: 100,
        backlog_count: 0,
        backlog_contacted: 0,
        backlog_median_contact_min: null,
        median_resolve_min: null,
        rescued_count: 0,
        rto_confirmed: 0,
        outbox_pending: 0,
        outbox_failed: 0,
        llm_calls: 0,
        llm_cost_inr: 0,
        inr_per_rescue: null,
        rescued_pct_all: 0,
        rescued_pct_contacted: 0,
      },
    ]),
    conversation: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
        where.id === mockConvRecord.id ? mockConvRecord : null,
      ),
      count: vi.fn(async () => 0),
      findMany: vi.fn(async () => []),
    },
    shipment: {
      findMany: vi.fn(async () => []),
    },
    outboxAction: {
      findFirst: vi.fn(async () => null),
    },
    timelineEvent: {
      create: vi.fn(async () => ({})),
    },
    optOut: {
      findUnique: vi.fn(async () => ({ phoneHash: "optout_phone_hash" })),
    },
  },
}));

describe("ops console auth, masking, opt-out, and takeover", () => {
  it("rejects wrong password and rate-limits repeated failures", () => {
    expect(
      verifyOpsCredentials("ops", "wrong-pass", "ops", "correct-pass"),
    ).toBe(false);
    expect(
      verifyOpsCredentials("ops", "correct-pass", "ops", "correct-pass"),
    ).toBe(true);

    const key = hashLoginIp("127.0.0.1");
    const t0 = 1_700_000_000_000;
    for (let i = 0; i < 5; i++) {
      expect(checkLoginRateLimit(key, t0 + i * 1000).allowed).toBe(true);
      recordLoginFailure(key, t0 + i * 1000);
    }
    const blocked = checkLoginRateLimit(key, t0 + 6000);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSec).toBeGreaterThan(0);
  });

  it("validates httpOnly session tokens and rejects missing/tampered tokens", () => {
    const secret = "test-secret-32-bytes-placeholder";
    const now = 1_700_000_000_000;
    const token = createOpsSessionToken("ops_lead", secret, now);

    expect(verifyOpsSessionToken(token, secret, now + 1000)).toEqual({
      username: "ops_lead",
      exp: expect.any(Number),
    });
    expect(verifyOpsSessionToken(undefined, secret, now)).toBeNull();
    expect(verifyOpsSessionToken(`${token}tampered`, secret, now)).toBeNull();
    expect(
      verifyOpsSessionToken(token, secret, now + 13 * 60 * 60 * 1000),
    ).toBeNull();
    expect(OPS_COOKIE_NAME).toBe("ops_session");
  });

  it("POST /api/ops/login rejects wrong password (401), sets 12h httpOnly lax cookie on success, and GET /api/ops/conversations rejects no session (401)", async () => {
    process.env.OPS_USERNAME = "ops_admin";
    process.env.OPS_PASSWORD = "secret-password";
    process.env.ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");

    const { POST: loginPost } = await import("@/app/api/ops/login/route");
    const badRes = await loginPost(
      new Request("http://localhost/api/ops/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "ops_admin", password: "wrong" }),
      }),
    );
    expect(badRes.status).toBe(401);

    const okRes = await loginPost(
      new Request("http://localhost/api/ops/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: "ops_admin",
          password: "secret-password",
        }),
      }),
    );
    expect(okRes.status).toBe(200);
    const setCookie = okRes.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("ops_session=");
    expect(setCookie.toLowerCase()).toContain("httponly");
    expect(setCookie.toLowerCase()).toContain("samesite=lax");
    expect(setCookie).toContain("Max-Age=43200");

    const { GET: listGet } = await import("@/app/api/ops/conversations/route");
    const unauthRes = await listGet(
      new Request("http://localhost/api/ops/conversations"),
    );
    expect(unauthRes.status).toBe(401);
  });

  it("rejects OPS messages and manual actions on opted-out conversations/phones", async () => {
    const secret = Buffer.alloc(32, 7).toString("base64");
    process.env.ENCRYPTION_KEY = secret;
    const token = createOpsSessionToken("ops_admin", secret);

    const { POST: sendMsgPost } = await import(
      "@/app/api/ops/conversations/[id]/messages/route"
    );
    const msgRes = await sendMsgPost(
      new Request("http://localhost/api/ops/conversations/conv_optout_1/messages", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `${OPS_COOKIE_NAME}=${token}`,
        },
        body: JSON.stringify({ text: "Hello?" }),
      }),
      { params: Promise.resolve({ id: "conv_optout_1" }) },
    );
    expect(msgRes.status).toBe(403);

    const { POST: actionPost } = await import(
      "@/app/api/ops/conversations/[id]/actions/route"
    );
    const actRes = await actionPost(
      new Request("http://localhost/api/ops/conversations/conv_optout_1/actions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `${OPS_COOKIE_NAME}=${token}`,
        },
        body: JSON.stringify({
          action: "reattempt",
          date: "2026-12-23",
          slot: "morning",
        }),
      }),
      { params: Promise.resolve({ id: "conv_optout_1" }) },
    );
    expect(actRes.status).toBe(403);
  });

  it("masks customer phone numbers to last 4 digits only and formats reason codes", () => {
    expect(maskPhoneLast4("+91 98765 43210")).toBe("******3210");
    expect(maskPhoneLast4("9876543210")).toBe("******3210");
    expect(formatReasonCode("CUSTOMER_NOT_REACHABLE")).toBe(
      "Customer not reachable",
    );
    expect(formatReasonCode("COD_NOT_READY")).toBe("COD not ready");
  });

  it("bot stays silent after ops takeover (mode HUMAN)", async () => {
    const res = await handleTurn({
      conversationId: "conv_ops_human",
      conversation: {
        state: "OPENED",
        language: "en",
        mode: "HUMAN",
        slots: {},
      },
      shipment: {
        awb: "DLV_OPS_1",
        brand: "Wakefit",
        reasonCode: "CUSTOMER_NOT_REACHABLE",
        status: "IN_CONVERSATION",
        city: "Mumbai",
      },
      intent: { type: "reschedule", dayOffset: 1, slot: "morning" },
      now: new Date("2026-12-22T06:00:00.000Z"),
      tmsClient: {
        checkPincode: vi.fn(),
        getShipment: vi.fn(),
        reattempt: vi.fn(),
        updateAddress: vi.fn(),
        setPaymentModePrepaid: vi.fn(),
        markRto: vi.fn(),
        optOut: vi.fn(),
      },
      db: {
        async $transaction(fn) {
          return fn({
            conversation: { async update() {} },
            timelineEvent: { async createMany() {} },
            outboxAction: {
              async create() {
                throw new Error("should not enqueue in HUMAN mode");
              },
            },
          });
        },
        outboxAction: { async update() {} },
        timelineEvent: { async create() {} },
        conversation: { async update() {} },
      },
    });

    expect(res.replies).toEqual([]);
    expect(res.outboxActions).toEqual([]);
  });

  it("validates brand configs at startup with clear brand + field error", () => {
    expect(() =>
      validateBrandConfigs({
        default: {
          displayName: "Default",
          supportContact: "Care, care@dellivery.example",
          allowedOutcomes: ["reattempt"],
          maxReattemptDays: 3,
        },
        BadBrand: {
          displayName: "BadBrand",
          supportContact: "bad@gmail.com",
          allowedOutcomes: ["reattempt"],
          maxReattemptDays: 3,
        },
      }),
    ).toThrow(/BadBrand.*supportContact/);
    expect(getBrandConfig("Bombay Shaving Co").allowedOutcomes).toEqual([
      "reattempt",
      "address",
      "prepaid",
      "rto",
    ]);
  });

  it("computes IST day boundaries and SQL metrics including median and zero-rescue safety", async () => {
    const range = istDateRangeToUtc("2026-12-22", "2026-12-22");
    expect(range.startUtc?.toISOString()).toBe("2026-12-21T18:30:00.000Z");
    expect(range.endExclusiveUtc?.toISOString()).toBe(
      "2026-12-22T18:30:00.000Z",
    );

    let capturedSql = "";
    const fakeDbZeroRescues = {
      $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
        capturedSql = strings.join("?");
        return [
          {
            ndrs_received: 10,
            contacted: 4,
            replied: 2,
            resolved: 0,
            handed_to_ops: 1,
            opted_out: 1,
            not_contacted_yet: 6,
            new_ndrs_contacted: 2,
            median_contact_min: 12.0,
            contacted_within_30m_pct: 100.0,
            backlog_count: 8,
            backlog_contacted: 2,
            backlog_median_contact_min: 240.0,
            median_resolve_min: null,
            rescued_count: 0,
            rto_confirmed: 0,
            outbox_pending: 1,
            outbox_failed: 0,
            llm_calls: 5,
            llm_cost_inr: 0.25,
            inr_per_rescue: null,
            rescued_pct_all: 0,
            rescued_pct_contacted: 0,
          },
        ];
      }),
    };

    const zeroMetrics = await getOpsMetricsSql(
      fakeDbZeroRescues as never,
      { brand: "Wakefit", from: "2026-12-22", to: "2026-12-22" },
    );
    expect(capturedSql).toContain("PERCENTILE_CONT(0.5)");
    expect(capturedSql).toContain("COUNT(DISTINCT o.awb)");
    expect(capturedSql).toContain('MIN(COALESCE(o."doneAt", o."updatedAt"))');
    expect(capturedSql).toContain('fo.first_done_at >= c."openedAt"');
    expect(capturedSql).toContain("ALREADY_RESOLVED");
    expect(capturedSql).toContain(
      `c."state" = 'HANDED_TO_OPS' AND c."mode" = 'AGENT'`,
    );
    expect(capturedSql).toContain("go_live_at");
    expect(capturedSql).toContain('fs."attemptedAt" >= gl.go_live_at');
    expect(capturedSql).toContain('fs."attemptedAt" < gl.go_live_at');
    expect(capturedSql).toContain("CASE");
    expect(zeroMetrics.newNdrsContacted).toBe(2);
    expect(zeroMetrics.backlogCount).toBe(8);
    expect(zeroMetrics.backlogMedianContactMin).toBe(240);
    expect(zeroMetrics.inrPerRescue).toBeNull();
    expect(zeroMetrics.rescuedPctAll).toBe(0);
    expect(zeroMetrics.rescuedPctContacted).toBe(0);
    expect(zeroMetrics.reattemptSuccessNote).toBe(
      "n/a - needs delivery outcome from TMS",
    );

    const fakeDbWithRescues = {
      $queryRaw: vi.fn(async () => [
        {
          ndrs_received: 20,
          contacted: 10,
          replied: 8,
          resolved: 5,
          handed_to_ops: 1,
          opted_out: 1,
          not_contacted_yet: 10,
          new_ndrs_contacted: 4,
          median_contact_min: 8.5,
          contacted_within_30m_pct: 90.0,
          backlog_count: 16,
          backlog_contacted: 6,
          backlog_median_contact_min: 180.0,
          median_resolve_min: 14.5,
          rescued_count: 5,
          rto_confirmed: 1,
          outbox_pending: 0,
          outbox_failed: 0,
          llm_calls: 10,
          llm_cost_inr: 0.5,
          inr_per_rescue: 0.1,
          rescued_pct_all: 25,
          rescued_pct_contacted: 50,
        },
      ]),
    };

    const metrics = await getOpsMetricsSql(fakeDbWithRescues as never);
    expect(metrics.ndrsReceived).toBe(20);
    expect(metrics.rescuedCount).toBe(5);
    expect(metrics.rescuedPctAll).toBe(25);
    expect(metrics.rescuedPctContacted).toBe(50);
    expect(metrics.newNdrsContacted).toBe(4);
    expect(metrics.medianContactMin).toBe(8.5);
    expect(metrics.contactedWithin30mPct).toBe(90);
    expect(metrics.backlogCount).toBe(16);
    expect(metrics.backlogContacted).toBe(6);
    expect(metrics.backlogMedianContactMin).toBe(180);
    expect(metrics.medianResolveMin).toBe(14.5);
    expect(metrics.inrPerRescue).toBe(0.1);
  });

  it("uses one shared needs-attention definition so count and filtered list match, and paginates 50 per page", async () => {
    const { prisma } = await import("@/lib/db/prisma");
    const staleCutoff = new Date(Date.now() - 30 * 60_000);
    const sharedWhere = buildNeedsAttentionWhere(staleCutoff);
    expect(sharedWhere.OR).toEqual(
      expect.arrayContaining([
        { state: "HANDED_TO_OPS", mode: "AGENT" },
      ]),
    );

    const now = new Date();
    const convs = [
      {
        id: "c_ops_agent",
        awb: "DLV_OPS_1",
        state: "HANDED_TO_OPS",
        mode: "AGENT" as const,
        language: null,
        outcome: null,
        updatedAt: now,
        shipment: {
          brand: "Wakefit",
          reasonCode: "CUSTOMER_NOT_REACHABLE",
          outboxActions: [],
          timelineEvents: [],
        },
        messages: [],
      },
      {
        id: "c_ops_human",
        awb: "DLV_OPS_2",
        state: "HANDED_TO_OPS",
        mode: "HUMAN" as const,
        language: "en",
        outcome: null,
        updatedAt: now,
        shipment: {
          brand: "Wakefit",
          reasonCode: "CUSTOMER_NOT_REACHABLE",
          outboxActions: [],
          timelineEvents: [],
        },
        messages: [],
      },
      {
        id: "c_failed",
        awb: "DLV_FAIL_1",
        state: "CONFIRMING",
        mode: "AGENT" as const,
        language: "hinglish",
        outcome: null,
        updatedAt: now,
        shipment: {
          brand: "Wakefit",
          reasonCode: "ADDRESS_ISSUE",
          outboxActions: [{ status: "FAILED", createdAt: now }],
          timelineEvents: [],
        },
        messages: [],
      },
    ];

    const matching = convs.filter(
      (c) => getNeedsYouReasons(c, staleCutoff).length > 0,
    );
    expect(matching.map((c) => c.id)).toEqual(["c_ops_agent", "c_failed"]);

    vi.mocked(prisma.conversation.count).mockImplementation(
      (async (args?: { where?: unknown }) => {
        const whereStr = JSON.stringify(args?.where ?? {});
        if (whereStr.includes("HANDED_TO_OPS")) {
          return matching.length;
        }
        return convs.length;
      }) as never,
    );
    vi.mocked(prisma.conversation.findMany).mockImplementation(
      (async (args?: { where?: unknown }) => {
        const whereStr = JSON.stringify(args?.where ?? {});
        if (whereStr.includes("HANDED_TO_OPS")) {
          return matching;
        }
        return convs;
      }) as never,
    );

    const listData = await getOpsListData({ needsAttention: true });
    expect(listData.pageSize).toBe(50);
    expect(listData.needsAttentionCount).toBe(2);
    expect(listData.totalCount).toBe(2);
    expect(listData.items.length).toBe(listData.needsAttentionCount);
    expect(listData.items.map((i) => i.id)).toEqual(["c_ops_agent", "c_failed"]);
  });

  it("maps status chips to expected colour-coded classes", () => {
    expect(getStatusChipClass("INIT")).toContain("bg-slate-100");
    expect(getStatusChipClass("OPENED")).toContain("bg-blue-100");
    expect(getStatusChipClass("COLLECTING")).toContain("bg-amber-100");
    expect(getStatusChipClass("CONFIRMING")).toContain("bg-amber-100");
    expect(getStatusChipClass("DONE")).toContain("bg-emerald-100");
    expect(getStatusChipClass("HANDED_TO_OPS")).toContain("bg-orange-100");
    expect(getStatusChipClass("OPTED_OUT")).toContain("bg-slate-700");
    expect(getStatusChipClass("CLOSED")).toContain("bg-slate-700");
  });

  it("rate_limit_buckets.tokens migration type is DOUBLE PRECISION and accepts fractional tokens from login and TMS limiters", async () => {
    const migrationsDir = path.join(process.cwd(), "prisma", "migrations");
    const migrationDirs = fs
      .readdirSync(migrationsDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();

    let effectiveTokensType: string | null = null;
    for (const dir of migrationDirs) {
      const sqlPath = path.join(migrationsDir, dir, "migration.sql");
      if (!fs.existsSync(sqlPath)) continue;
      const sql = fs.readFileSync(sqlPath, "utf8");
      const createMatch = sql.match(
        /CREATE TABLE\s+"rate_limit_buckets"[\s\S]*?"tokens"\s+([A-Z ]+?)\s+NOT NULL/i,
      );
      if (createMatch) {
        effectiveTokensType = createMatch[1].trim().toUpperCase();
      }
      const alterMatch = sql.match(
        /ALTER TABLE\s+"rate_limit_buckets"[\s\S]*?ALTER COLUMN\s+"tokens"\s+TYPE\s+([A-Z ]+?)(?:\s+USING|\s*;)/i,
      );
      if (alterMatch) {
        effectiveTokensType = alterMatch[1].trim().toUpperCase();
      }
    }

    expect(effectiveTokensType).toBe("DOUBLE PRECISION");

    const writtenTokens: number[] = [];
    const now = new Date("2026-12-24T06:00:10.000Z");
    const lastRefill = new Date("2026-12-24T06:00:00.000Z");

    const makeMockDb = (initialTokens: number) => ({
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          $executeRaw: vi.fn(
            async (strings: TemplateStringsArray, ...values: unknown[]) => {
              const sql = strings.join("?");
              if (sql.includes("UPDATE rate_limit_buckets")) {
                const tokenVal = Number(values[0]);
                if (
                  effectiveTokensType === "INTEGER" &&
                  !Number.isInteger(tokenVal)
                ) {
                  throw new Error(
                    `22P02: invalid input syntax for type integer: "${tokenVal}"`,
                  );
                }
                writtenTokens.push(tokenVal);
              }
              return 1;
            },
          ),
          $queryRaw: vi.fn(async () => [
            {
              tokens: initialTokens,
              last_refill_at: lastRefill,
              blocked_until: null,
              db_now: now,
            },
          ]),
        }),
      ),
    });

    // Login limiter: 3.745 + 10s * (5/60) - 1 = 3.5783... (fractional)
    await recordPostgresLoginFailure(makeMockDb(3.745) as never, "iphash_1");
    // TMS limiter: 20.5 + 10s * (30/60) - 1 = 24.5 (fractional)
    const tmsLimiter = new PostgresTmsRateLimiter(makeMockDb(20.5) as never);
    const acquired = await tmsLimiter.acquire("keyhash_1");

    expect(acquired).toBe(true);
    expect(writtenTokens.length).toBe(2);
    expect(Number.isInteger(writtenTokens[0])).toBe(false);
    expect(writtenTokens[0]).toBeCloseTo(3.5783, 3);
    expect(Number.isInteger(writtenTokens[1])).toBe(false);
    expect(writtenTokens[1]).toBeCloseTo(24.5, 3);
  });

  it("POST /api/ops/login fails open with a warning (no PII) when the rate limiter throws", async () => {
    process.env.OPS_USERNAME = "ops_admin";
    process.env.OPS_PASSWORD = "secret-password";
    process.env.ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");

    const { prisma } = await import("@/lib/db/prisma");
    vi.mocked(prisma.$transaction).mockRejectedValueOnce(
      new Error("22P02: invalid input syntax for type integer"),
    );
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    const { POST: loginPost } = await import("@/app/api/ops/login/route");
    const res = await loginPost(
      new Request("http://localhost/api/ops/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-forwarded-for": "203.0.113.42",
        },
        body: JSON.stringify({
          username: "ops_admin",
          password: "secret-password",
        }),
      }),
    );

    expect(res.status).toBe(200);
    expect(warnSpy).toHaveBeenCalledWith(
      "login_rate_limit_check_failed",
      expect.objectContaining({
        error: expect.stringContaining("22P02"),
      }),
    );
    const warnText = JSON.stringify(warnSpy.mock.calls);
    expect(warnText).not.toContain("203.0.113.42");
    expect(warnText).not.toContain("secret-password");
    warnSpy.mockRestore();
  });

  it("masks PII in detail/list responses and only reveal endpoint returns unmasked PII while logging PII_REVEALED", async () => {
    const secret = Buffer.alloc(32, 7).toString("base64");
    process.env.ENCRYPTION_KEY = secret;
    const token = createOpsSessionToken("ops_lead", secret);

    const { prisma } = await import("@/lib/db/prisma");
    const now = new Date("2026-12-24T06:00:00.000Z");
    vi.mocked(prisma.conversation.findUnique).mockResolvedValueOnce({
      id: "conv_pii_1",
      awb: "DLV_PII_1",
      state: "OPENED",
      mode: "AGENT",
      language: "en",
      outcome: null,
      closeReason: null,
      openedAt: now,
      reminderSentAt: null,
      lastCustomerAt: null,
      resolvedAt: null,
      shipment: {
        awb: "DLV_PII_1",
        brand: "Wakefit",
        reasonCode: "CUSTOMER_NOT_REACHABLE",
        paymentMode: "COD",
        codAmount: 999,
        city: "Bengaluru",
        pincode: "560001",
        attemptNo: 1,
        attemptedAt: now,
        status: "IN_CONVERSATION",
        phone: "9876501234",
        phoneHash: "pii_hash_1",
        addressLine1: "Flat 42, Indiranagar",
        customerName: "Asha Rao",
        timelineEvents: [],
        outboxActions: [],
      },
      messages: [],
    } as never);
    vi.mocked(prisma.optOut.findUnique).mockResolvedValueOnce(null);

    const detail = await getOpsConversationDetail("conv_pii_1");
    expect(detail).not.toBeNull();
    const detailJson = JSON.stringify(detail);
    expect(detail?.shipment.maskedPhone).toBe("******1234");
    expect(detail?.shipment.maskedAddress).toBe("[MASKED]");
    expect(detail?.shipment.maskedCustomerName).toBe("[MASKED]");
    expect(detailJson).not.toContain("9876501234");
    expect(detailJson).not.toContain("Flat 42, Indiranagar");
    expect(detailJson).not.toContain("Asha Rao");

    vi.mocked(prisma.conversation.findUnique).mockResolvedValueOnce({
      id: "conv_pii_1",
      awb: "DLV_PII_1",
      shipment: {
        awb: "DLV_PII_1",
        phone: "9876501234",
        addressLine1: "Flat 42, Indiranagar",
        customerName: "Asha Rao",
      },
    } as never);

    const { POST: revealPost } = await import(
      "@/app/api/ops/conversations/[id]/reveal/route"
    );
    const revealRes = await revealPost(
      new Request("http://localhost/api/ops/conversations/conv_pii_1/reveal", {
        method: "POST",
        headers: { Cookie: `${OPS_COOKIE_NAME}=${token}` },
      }),
      { params: Promise.resolve({ id: "conv_pii_1" }) },
    );
    expect(revealRes.status).toBe(200);
    expect(await revealRes.json()).toEqual({
      phone: "9876501234",
      addressLine1: "Flat 42, Indiranagar",
      customerName: "Asha Rao",
    });
    expect(prisma.timelineEvent.create).toHaveBeenCalledWith({
      data: {
        awb: "DLV_PII_1",
        type: "PII_REVEALED",
        data: {
          opsUser: "ops_lead",
          fields: ["phone", "addressLine1", "customerName"],
        },
      },
    });
  });

  it("POST /api/ops/conversations/[id]/actions rejects manual actions with 409 when a DONE outbox action already exists", async () => {
    const secret = Buffer.alloc(32, 7).toString("base64");
    process.env.ENCRYPTION_KEY = secret;
    const token = createOpsSessionToken("ops_lead", secret);

    const { prisma } = await import("@/lib/db/prisma");
    vi.mocked(prisma.conversation.findUnique).mockResolvedValueOnce({
      id: "conv_done_1",
      awb: "DLV_DONE_1",
      state: "DONE",
      mode: "AGENT",
      shipment: {
        awb: "DLV_DONE_1",
        brand: "Wakefit",
        city: "Mumbai",
        status: "RESOLVED",
        phoneHash: "done_hash_1",
        tmsKeyRef: null,
      },
    } as never);
    vi.mocked(prisma.optOut.findUnique).mockResolvedValueOnce(null);
    vi.mocked(prisma.outboxAction.findFirst).mockResolvedValueOnce({
      action: "reattempt",
    } as never);

    const { POST: actionPost } = await import(
      "@/app/api/ops/conversations/[id]/actions/route"
    );
    const res = await actionPost(
      new Request("http://localhost/api/ops/conversations/conv_done_1/actions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `${OPS_COOKIE_NAME}=${token}`,
        },
        body: JSON.stringify({ action: "rto", reason: "OPS_MANUAL_RTO" }),
      }),
      { params: Promise.resolve({ id: "conv_done_1" }) },
    );

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: "Outcome already confirmed: reattempt",
    });
  });
});
