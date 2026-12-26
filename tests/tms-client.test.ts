import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  TmsAuthError,
  TmsClient,
  TmsUnavailableError,
  TmsValidationError,
  deriveIdempotencyKey,
} from "@/lib/tms/client";
import { InMemoryTmsRateLimiter } from "@/lib/tms/rate-limiter";
import type { TmsNdrEvent, TmsWriteShipmentResponse } from "@/lib/tms/types";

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

function makeWriteResponse(
  overrides: Partial<TmsWriteShipmentResponse> = {},
): TmsWriteShipmentResponse {
  return {
    awb: "DLV123",
    status: "REATTEMPT_SCHEDULED",
    next_attempt: { date: "2026-12-23", slot: "morning" },
    address: { line1: "Line 1", city: "Mumbai", pincode: "400013" },
    payment_mode: "COD",
    payment_link: null,
    opted_out: false,
    ...overrides,
  };
}

function jsonResponse(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

describe("TmsClient", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("listNdrPage returns one page with next_page and listOpenNdrs paginates until null", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          data: [makeNdr("AWB1"), makeNdr("AWB2")],
          page: 1,
          per_page: 2,
          total: 3,
          next_page: 2,
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          data: [makeNdr("AWB3")],
          page: 2,
          per_page: 2,
          total: 3,
          next_page: null,
        }),
      );

    const client = new TmsClient({
      baseUrl: "https://tms.example.com",
      apiKey: "test-key",
      fetchFn: fetchMock,
    });

    const page1 = await client.listNdrPage(1, 2);
    expect(page1.data).toHaveLength(2);
    expect(page1.next_page).toBe(2);

    // Reset mock to test full pagination from page 1
    fetchMock.mockReset();
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse({
          data: [makeNdr("AWB1"), makeNdr("AWB2")],
          page: 1,
          per_page: 2,
          total: 3,
          next_page: 2,
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          data: [makeNdr("AWB3")],
          page: 2,
          per_page: 2,
          total: 3,
          next_page: null,
        }),
      );

    const ndrs = await client.listOpenNdrs(2);
    expect(ndrs.map((n) => n.awb)).toEqual(["AWB1", "AWB2", "AWB3"]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("retries 500 and succeeds using fake timers", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({ error: { code: "INTERNAL", message: "Flaky" } }, 500),
      )
      .mockResolvedValueOnce(
        jsonResponse({ pincode: "400013", valid: true, serviceable: true }),
      );

    const client = new TmsClient({
      baseUrl: "https://tms.example.com",
      apiKey: "test-key",
      fetchFn: fetchMock,
      random: () => 0,
    });

    const promise = client.checkPincode("400013");
    await vi.runAllTimersAsync();
    const res = await promise;

    expect(res.usable).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("honours Retry-After on 429 and notifies the rate limiter", async () => {
    const rateLimiter = new InMemoryTmsRateLimiter();
    const notifySpy = vi.spyOn(rateLimiter, "notifyRateLimited");

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse(
          { error: { code: "RATE_LIMITED", message: "Too many requests" } },
          429,
          { "Retry-After": "7" },
        ),
      )
      .mockResolvedValueOnce(
        jsonResponse({ pincode: "41102", valid: false, serviceable: false }),
      );

    const client = new TmsClient({
      baseUrl: "https://tms.example.com",
      apiKey: "test-key",
      rateLimiter,
      fetchFn: fetchMock,
    });

    const promise = client.checkPincode("41102");
    await vi.runAllTimersAsync();
    const res = await promise;

    expect(res.usable).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(notifySpy).toHaveBeenCalledWith(expect.any(String), 7_000);
  });

  it("reuses the same Idempotency-Key across retries and includes outboxActionId in note", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({ error: { code: "INTERNAL", message: "boom" } }, 502),
      )
      .mockResolvedValueOnce(jsonResponse(makeWriteResponse()));

    const client = new TmsClient({
      baseUrl: "https://tms.example.com",
      apiKey: "test-key",
      fetchFn: fetchMock,
      random: () => 0,
    });

    const payload = {
      date: "2026-12-23",
      slot: "morning" as const,
      outboxActionId: "act_123",
    };
    const key = deriveIdempotencyKey("reattempt", "DLV123", payload);

    const promise = client.reattempt("DLV123", payload, key);
    await vi.runAllTimersAsync();
    const res = await promise;

    expect(res.status).toBe("REATTEMPT_SCHEDULED");
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const headers1 = fetchMock.mock.calls[0]?.[1]?.headers as Record<
      string,
      string
    >;
    const headers2 = fetchMock.mock.calls[1]?.[1]?.headers as Record<
      string,
      string
    >;
    expect(headers1["Idempotency-Key"]).toBe(key);
    expect(headers2["Idempotency-Key"]).toBe(key);
    expect(headers1["Authorization"]).toBe("Bearer test-key");

    const sentBody = JSON.parse(
      String(fetchMock.mock.calls[0]?.[1]?.body),
    ) as { note: string };
    expect(sentBody.note).toContain("ndr-rescue:act_123");
  });

  it("does not retry 401 and throws TmsAuthError", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse(
        {
          error: {
            code: "UNAUTHORIZED",
            message: "Missing or invalid API key",
          },
        },
        401,
      ),
    );

    const client = new TmsClient({
      baseUrl: "https://tms.example.com",
      apiKey: "bad-key",
      fetchFn: fetchMock,
    });

    await expect(client.getShipment("DLV123")).rejects.toThrow(TmsAuthError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not retry 400 and throws TmsValidationError", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse(
        { error: { code: "BAD_REQUEST", message: "Invalid payload" } },
        400,
      ),
    );

    const client = new TmsClient({
      baseUrl: "https://tms.example.com",
      apiKey: "test-key",
      fetchFn: fetchMock,
    });

    await expect(client.getShipment("DLV123")).rejects.toThrow(
      TmsValidationError,
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("raises an error when idempotent-replay returns a mismatched shipment state", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse(
        makeWriteResponse({
          next_attempt: { date: "2026-12-23", slot: "morning" },
        }),
        200,
        { "idempotent-replay": "true" },
      ),
    );

    const client = new TmsClient({
      baseUrl: "https://tms.example.com",
      apiKey: "test-key",
      fetchFn: fetchMock,
    });

    await expect(
      client.reattempt(
        "DLV123",
        { date: "2026-12-23", slot: "evening", outboxActionId: "act_999" },
        "reused-key",
      ),
    ).rejects.toThrow(TmsValidationError);
  });

  it("throws TmsUnavailableError after 5 failed 5xx attempts", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementation(async () =>
        jsonResponse({ error: { code: "DOWN", message: "Service down" } }, 503),
      );

    const client = new TmsClient({
      baseUrl: "https://tms.example.com",
      apiKey: "test-key",
      fetchFn: fetchMock,
      random: () => 0,
    });

    const promise = client.getShipment("DLV123");
    const assertion = expect(promise).rejects.toThrow(TmsUnavailableError);
    await vi.runAllTimersAsync();
    await assertion;
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it("accepts idempotent replay for setPaymentModePrepaid with PREPAID_PENDING or COD + payment_link", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse(
          makeWriteResponse({
            status: "NDR",
            payment_mode: "PREPAID_PENDING",
            payment_link: "https://pay.dellivery.example/DLV123",
          }),
          200,
          { "idempotent-replay": "true" },
        ),
      )
      .mockResolvedValueOnce(
        jsonResponse(
          makeWriteResponse({
            status: "NDR",
            payment_mode: "COD",
            payment_link: "https://pay.dellivery.example/DLV123",
          }),
          200,
          { "idempotent-replay": "true" },
        ),
      )
      .mockResolvedValueOnce(
        jsonResponse(
          makeWriteResponse({
            status: "NDR",
            payment_mode: "COD",
            payment_link: null,
          }),
          200,
          { "idempotent-replay": "true" },
        ),
      );

    const client = new TmsClient({
      baseUrl: "https://tms.example.com",
      apiKey: "test-key",
      fetchFn: fetchMock,
    });

    const r1 = await client.setPaymentModePrepaid("DLV123", "k1");
    expect(r1.payment_mode).toBe("PREPAID_PENDING");
    expect(r1.payment_link).toBe("https://pay.dellivery.example/DLV123");

    const r2 = await client.setPaymentModePrepaid("DLV123", "k2");
    expect(r2.payment_link).toBe("https://pay.dellivery.example/DLV123");

    await expect(
      client.setPaymentModePrepaid("DLV123", "k3"),
    ).rejects.toThrow(TmsValidationError);
  });

  it("accepts idempotent replays for updateAddress and markRto with real TMS shapes", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse(
          makeWriteResponse({
            status: "NDR",
            address: {
              line1: "Flat 12, MG Road",
              city: "pune",
              pincode: "411021",
            },
          }),
          200,
          { "idempotent-replay": "true" },
        ),
      )
      .mockResolvedValueOnce(
        jsonResponse(
          makeWriteResponse({
            status: "RTO_INITIATED",
          }),
          200,
          { "idempotent-replay": "true" },
        ),
      );

    const client = new TmsClient({
      baseUrl: "https://tms.example.com",
      apiKey: "test-key",
      fetchFn: fetchMock,
    });

    const addrRes = await client.updateAddress(
      "DLV123",
      {
        line1: "Flat 12, MG Road",
        landmark: "SBI ATM",
        city: "Pune",
        pincode: "411021",
      },
      "addr-key",
    );
    expect(addrRes.address.pincode).toBe("411021");

    const rtoRes = await client.markRto("DLV123", "CUSTOMER_REFUSED", "rto-key");
    expect(rtoRes.status).toBe("RTO_INITIATED");
  });
});
