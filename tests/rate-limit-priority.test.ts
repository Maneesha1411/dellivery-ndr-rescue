import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runCronTick } from "@/lib/cron-tick";
import type { IntakeDb } from "@/lib/intake";
import type { LifecycleConversationRow, LifecycleDb } from "@/lib/lifecycle";
import type { OutboxRunnerDb } from "@/lib/outbox/outbox";
import { TmsClient, TmsNoCapacityError, TmsUnavailableError } from "@/lib/tms/client";
import { InMemoryTmsRateLimiter } from "@/lib/tms/rate-limiter";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("rate-limiter priority lanes and 60s tick budget", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("background stops when 10 tokens remain, while interactive write still succeeds", async () => {
    let nowMs = 1_000_000;
    const rateLimiter = new InMemoryTmsRateLimiter({
      capacity: 30,
      windowMs: 60_000,
      now: () => nowMs,
      sleep: async (ms) => {
        nowMs += ms;
      },
    });

    const fetchMock = vi.fn<typeof fetch>(async (url) => {
      if (String(url).includes("/reattempt")) {
        return jsonResponse({
          awb: "DLV1",
          status: "REATTEMPT_SCHEDULED",
          next_attempt: { date: "2026-12-23", slot: "morning" },
          address: { line1: "L1", city: "Mumbai", pincode: "400013" },
          payment_mode: "COD",
          payment_link: null,
          opted_out: false,
        });
      }
      return jsonResponse({ pincode: "400013", valid: true, serviceable: true });
    });

    const bgClient = new TmsClient({
      baseUrl: "https://tms.example.com",
      apiKey: "shared-key",
      rateLimiter,
      priority: "background",
      fetchFn: fetchMock,
    });

    const fgClient = new TmsClient({
      baseUrl: "https://tms.example.com",
      apiKey: "shared-key",
      rateLimiter,
      priority: "interactive",
      fetchFn: fetchMock,
    });

    // Background can take 20 tokens (30 -> 10 remaining), then 21st throws TmsNoCapacityError immediately
    for (let i = 0; i < 20; i++) {
      await bgClient.checkPincode("400013");
    }
    await expect(bgClient.checkPincode("400013")).rejects.toThrow(
      TmsNoCapacityError,
    );

    // Interactive write still succeeds immediately using the 10 reserved tokens
    const writeRes = await fgClient.reattempt(
      "DLV1",
      { date: "2026-12-23", slot: "morning", outboxActionId: "act_1" },
      "key_1",
    );
    expect(writeRes.status).toBe("REATTEMPT_SCHEDULED");
    expect(fetchMock).toHaveBeenCalledTimes(21);
  });

  it("cron tick respects the 60s time budget using fake timers and stops cleanly", async () => {
    const startMs = Date.parse("2026-12-22T06:00:00.000Z");
    vi.setSystemTime(startMs);

    const intakeClient = {
      listNdrPage: vi.fn(async (page: number) => {
        // Simulate 35 seconds per page
        vi.setSystemTime(Date.now() + 35_000);
        return {
          data: [],
          page,
          per_page: 50,
          total: 200,
          next_page: page + 1,
        };
      }),
    };

    const intakeDb: IntakeDb = {
      intakeCursor: {
        async findUnique() {
          return { lastPage: 1 };
        },
        async upsert() {},
      },
      async $transaction(fn) {
        return fn({
          shipment: {
            async findMany() { return []; },
            async createMany() {},
            async update() {},
          },
          timelineEvent: {
            async findMany() { return []; },
            async createMany() {},
          },
          conversation: {
            async findMany() { return []; },
            async createMany() {},
          },
        });
      },
    };

    const convs: LifecycleConversationRow[] = [];
    const lifecycleDb: LifecycleDb = {
      conversation: {
        async findMany() { return convs; },
        async updateMany() { return { count: 0 }; },
        async count() { return 0; },
      },
      shipment: { async update() {} },
      optOut: { async findMany() { return []; } },
      timelineEvent: {
        async findFirst() { return null; },
        async create() {},
      },
      message: { async create() {} },
    };

    const outboxDb: OutboxRunnerDb = {
      outboxAction: { async update() {} },
      timelineEvent: { async create() {} },
      async claimAndRunPending() { return 0; },
    };

    const tmsClient = {
      checkPincode: vi.fn(),
      getShipment: vi.fn(),
      reattempt: vi.fn(),
      updateAddress: vi.fn(),
      setPaymentModePrepaid: vi.fn(),
      markRto: vi.fn(),
      optOut: vi.fn(),
    };

    const summary = await runCronTick({
      intakeClient,
      intakeDb,
      lifecycleDb,
      outboxDb,
      tmsClient,
      now: () => Date.now(),
      budgetMs: 60_000,
    });

    // Page 1 takes 35s, Page 2 takes +35s = 70s (> 60s), so Page 3 is never started!
    expect(intakeClient.listNdrPage).toHaveBeenCalledTimes(2);
    expect(summary.stoppedReason).toBe("time");
    expect(summary.durationMs).toBeGreaterThanOrEqual(60_000);
  });

  it("background TmsClient defaults to 8s timeout and at most 1 retry (2 attempts)", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse({ error: { code: "UPSTREAM", message: "503" } }, 503),
    );
    const client = new TmsClient({
      baseUrl: "https://tms.example",
      apiKey: "test-key",
      priority: "background",
      fetchFn: fetchMock,
      sleep: async () => {},
      random: () => 0,
    });

    await expect(client.getShipment("DLV1")).rejects.toBeInstanceOf(
      TmsUnavailableError,
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("POST /api/cron/tick returns 202 immediately and schedules runCronTick via after()", async () => {
    vi.resetModules();
    const afterCallbacks: Array<() => Promise<void> | void> = [];
    vi.doMock("next/server", async (importOriginal) => {
      const actual = await importOriginal<typeof import("next/server")>();
      return {
        ...actual,
        after: (fn: () => Promise<void> | void) => {
          afterCallbacks.push(fn);
        },
      };
    });
    vi.doMock("@/lib/db/prisma", () => ({
      prisma: {},
    }));
    const runCronTickSpy = vi.fn(async () => ({ ok: true }));
    vi.doMock("@/lib/cron-tick", () => ({
      runCronTick: runCronTickSpy,
    }));

    process.env.CRON_SECRET = "cron-secret-test";
    process.env.TMS_API_KEY = "tms-key-test";

    const { POST, maxDuration } = await import("@/app/api/cron/tick/route");
    expect(maxDuration).toBe(60);

    const unauth = await POST(
      new Request("http://localhost/api/cron/tick", {
        method: "POST",
        headers: { "x-cron-secret": "wrong" },
      }),
    );
    expect(unauth.status).toBe(401);

    const res = await POST(
      new Request("http://localhost/api/cron/tick", {
        method: "POST",
        headers: { "x-cron-secret": "cron-secret-test" },
      }),
    );
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ accepted: true });
    expect(afterCallbacks.length).toBe(1);
    expect(runCronTickSpy).not.toHaveBeenCalled();

    await afterCallbacks[0]();
    expect(runCronTickSpy).toHaveBeenCalledTimes(1);

    vi.doUnmock("next/server");
    vi.doUnmock("@/lib/db/prisma");
    vi.doUnmock("@/lib/cron-tick");
  });
});
