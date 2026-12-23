import { afterEach, describe, expect, it, vi } from "vitest";
import { validateEnv } from "@/lib/env";
import { getOpsMetricsSql } from "@/lib/ops/queries";

const VALID_BASE_ENV: Record<string, string | undefined> = {
  DATABASE_URL: "postgresql://user:pass@localhost:5432/db",
  DIRECT_URL: "postgresql://user:pass@localhost:5432/db",
  TMS_BASE_URL: "https://d2fx6o52qv8n2b.cloudfront.net",
  TMS_API_KEY: "test-tms-key",
  GEMINI_API_KEY: "test-gemini-key",
  CRON_SECRET: "test-cron-secret",
  OPS_USERNAME: "ops",
  OPS_PASSWORD: "secret",
  INR_PER_USD: "85",
  ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64"),
};

describe("env validation", () => {
  const originalGoLiveAt = process.env.GO_LIVE_AT;

  afterEach(() => {
    if (originalGoLiveAt === undefined) {
      delete process.env.GO_LIVE_AT;
    } else {
      process.env.GO_LIVE_AT = originalGoLiveAt;
    }
    vi.restoreAllMocks();
  });

  it("treats empty or whitespace GO_LIVE_AT as unset (undefined)", () => {
    const emptyEnv = validateEnv({ ...VALID_BASE_ENV, GO_LIVE_AT: "" });
    expect(emptyEnv.GO_LIVE_AT).toBeUndefined();

    const spacesEnv = validateEnv({ ...VALID_BASE_ENV, GO_LIVE_AT: "   " });
    expect(spacesEnv.GO_LIVE_AT).toBeUndefined();

    const unsetEnv = validateEnv({ ...VALID_BASE_ENV });
    expect(unsetEnv.GO_LIVE_AT).toBeUndefined();
  });

  it("accepts a valid ISO date/timestamp for GO_LIVE_AT", () => {
    const parsed = validateEnv({
      ...VALID_BASE_ENV,
      GO_LIVE_AT: "2026-12-23T00:00:00+05:30",
    });
    expect(parsed.GO_LIVE_AT).toBe("2026-12-23T00:00:00+05:30");
  });

  it("fails validation with a clear message when GO_LIVE_AT is an invalid date", () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() =>
      validateEnv({ ...VALID_BASE_ENV, GO_LIVE_AT: "not-a-date" }),
    ).toThrow(/GO_LIVE_AT.*valid date\/timestamp/);
    expect(errSpy).toHaveBeenCalled();
  });

  it("getOpsMetricsSql treats empty GO_LIVE_AT as null so SQL falls back to first intake time", async () => {
    process.env.GO_LIVE_AT = "";
    let capturedParam: unknown = "not-checked";
    const fakeDb = {
      $queryRaw: vi.fn(async (_strings: TemplateStringsArray, ...values: unknown[]) => {
        capturedParam = values[0];
        return [
          {
            ndrs_received: 0,
            contacted: 0,
            replied: 0,
            resolved: 0,
            handed_to_ops: 0,
            opted_out: 0,
            not_contacted_yet: 0,
            new_ndrs_contacted: 0,
            new_ndrs_within_30_min: 0,
            new_ndrs_pct_within_30_min: null,
            new_ndrs_median_contact_min: null,
            backlog_count: 0,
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
        ];
      }),
    };

    await getOpsMetricsSql(fakeDb as never);
    expect(capturedParam).toBeNull();
  });
});
