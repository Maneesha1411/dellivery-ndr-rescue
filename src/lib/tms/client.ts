import { createHash } from "node:crypto";
import {
  InMemoryTmsRateLimiter,
  type RateLimitPriority,
  type TmsRateLimiter,
} from "./rate-limiter";
import type {
  ReattemptInput,
  TmsErrorBody,
  TmsNdrEvent,
  TmsNdrListResponse,
  TmsPincodeCheckResult,
  TmsPincodeResponse,
  TmsShipment,
  TmsWriteShipmentResponse,
  UpdateAddressInput,
} from "./types";

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_ATTEMPTS = 5;
const BASE_BACKOFF_MS = 250;
const MAX_BACKOFF_MS = 5_000;

export class TmsAuthError extends Error {
  readonly status = 401;
  readonly code: string;
  readonly body: unknown;

  constructor(code: string, message: string, body: unknown) {
    super(message);
    this.name = "TmsAuthError";
    this.code = code;
    this.body = body;
  }
}

export class TmsValidationError extends Error {
  readonly status: number;
  readonly code: string;
  readonly body: unknown;

  constructor(status: number, code: string, message: string, body: unknown) {
    super(message);
    this.name = "TmsValidationError";
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

export class TmsUnavailableError extends Error {
  readonly status?: number;
  readonly attempts: number;

  constructor(message: string, attempts: number, status?: number) {
    super(message);
    this.name = "TmsUnavailableError";
    this.attempts = attempts;
    this.status = status;
  }
}

export class TmsNoCapacityError extends Error {
  constructor(message = "TMS background rate-limit capacity exhausted") {
    super(message);
    this.name = "TmsNoCapacityError";
  }
}

export interface TmsClientOptions {
  baseUrl: string;
  apiKey: string;
  rateLimiter?: TmsRateLimiter;
  priority?: RateLimitPriority;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  maxAttempts?: number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

export function hashApiKey(apiKey: string): string {
  return createHash("sha256").update(apiKey).digest("hex");
}

export function deriveIdempotencyKey(
  action: string,
  awb: string,
  payload: unknown,
): string {
  const digest = createHash("sha256")
    .update(JSON.stringify({ action, awb, payload }))
    .digest("hex")
    .slice(0, 24);
  return `ndr-rescue:${action}:${awb}:${digest}`;
}

export function formatReattemptNote(
  outboxActionId: string,
  note?: string,
): string {
  const marker = `ndr-rescue:${outboxActionId}`;
  if (!note || note.trim().length === 0) {
    return marker;
  }
  return note.includes(marker) ? note : `${marker} | ${note}`;
}

function parseRetryAfterMs(headerValue: string | null): number {
  if (!headerValue) return 1_000;
  const seconds = Number(headerValue);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.ceil(seconds * 1_000);
  }
  const dateMs = Date.parse(headerValue);
  if (Number.isFinite(dateMs)) {
    return Math.max(0, dateMs - Date.now());
  }
  return 1_000;
}

function extractErrorInfo(
  status: number,
  body: unknown,
): { code: string; message: string } {
  if (body && typeof body === "object") {
    const err = (body as TmsErrorBody).error;
    if (err && typeof err === "object") {
      return {
        code: typeof err.code === "string" ? err.code : `HTTP_${status}`,
        message:
          typeof err.message === "string"
            ? err.message
            : `TMS request failed with status ${status}`,
      };
    }
  }
  return {
    code: `HTTP_${status}`,
    message: `TMS request failed with status ${status}`,
  };
}

export class TmsClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly keyHash: string;
  private readonly rateLimiter: TmsRateLimiter;
  private readonly priority: RateLimitPriority;
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;
  private readonly maxAttempts: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;

  constructor(options: TmsClientOptions) {
    if (!options.apiKey || options.apiKey.trim().length === 0) {
      throw new Error("TmsClient requires a non-empty apiKey");
    }
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.apiKey = options.apiKey;
    this.keyHash = hashApiKey(options.apiKey);
    this.rateLimiter = options.rateLimiter ?? new InMemoryTmsRateLimiter();
    this.priority = options.priority ?? "interactive";
    this.fetchFn = options.fetchFn ?? fetch;
    this.timeoutMs =
      options.timeoutMs ??
      (this.priority === "background" ? 8_000 : DEFAULT_TIMEOUT_MS);
    this.maxAttempts =
      options.maxAttempts ??
      (this.priority === "background" ? 2 : MAX_ATTEMPTS);
    this.sleep =
      options.sleep ??
      ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.random = options.random ?? (() => Math.random());
  }

  private computeBackoffMs(attempt: number): number {
    const exp = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** (attempt - 1));
    const jitter = Math.floor(exp * 0.3 * this.random());
    return exp + jitter;
  }

  private async request<T>(
    method: "GET" | "POST",
    path: string,
    options?: {
      body?: unknown;
      idempotencyKey?: string;
    },
  ): Promise<{ data: T; headers: Headers }> {
    const url = `${this.baseUrl}${path}`;
    let lastStatus: number | undefined;
    let lastErrorMessage = "TMS request failed";

    for (let attempt = 1; attempt <= this.maxAttempts; attempt++) {
      const acquired = await this.rateLimiter.acquire(this.keyHash, {
        priority: this.priority,
      });
      if (!acquired) {
        throw new TmsNoCapacityError();
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);

      let res: Response;
      try {
        res = await this.fetchFn(url, {
          method,
          headers: {
            Authorization: `Bearer ${this.apiKey}`,
            ...(options?.body !== undefined
              ? { "Content-Type": "application/json" }
              : {}),
            ...(options?.idempotencyKey
              ? { "Idempotency-Key": options.idempotencyKey }
              : {}),
          },
          ...(options?.body !== undefined
            ? { body: JSON.stringify(options.body) }
            : {}),
          signal: controller.signal,
        });
      } catch (err) {
        clearTimeout(timer);
        lastErrorMessage =
          err instanceof Error ? err.message : "Network error calling TMS";
        if (attempt === this.maxAttempts) {
          throw new TmsUnavailableError(
            `TMS unavailable after ${attempt} attempts: ${lastErrorMessage}`,
            attempt,
          );
        }
        await this.sleep(this.computeBackoffMs(attempt));
        continue;
      }

      clearTimeout(timer);
      lastStatus = res.status;

      const rawText = await res.text();
      let parsed: unknown = rawText;
      if (rawText.length > 0) {
        try {
          parsed = JSON.parse(rawText);
        } catch {
          // Leave raw text when response is non-JSON
        }
      }

      if (res.ok) {
        return { data: parsed as T, headers: res.headers };
      }

      if (res.status === 429) {
        const retryAfterMs = parseRetryAfterMs(res.headers.get("retry-after"));
        await this.rateLimiter.notifyRateLimited(this.keyHash, retryAfterMs);
        lastErrorMessage = extractErrorInfo(res.status, parsed).message;
        if (attempt === this.maxAttempts) {
          throw new TmsUnavailableError(
            `TMS rate limited after ${attempt} attempts: ${lastErrorMessage}`,
            attempt,
            429,
          );
        }
        await this.sleep(retryAfterMs);
        continue;
      }

      if (res.status >= 500) {
        lastErrorMessage = extractErrorInfo(res.status, parsed).message;
        if (attempt === this.maxAttempts) {
          throw new TmsUnavailableError(
            `TMS 5xx after ${attempt} attempts: ${lastErrorMessage}`,
            attempt,
            res.status,
          );
        }
        await this.sleep(this.computeBackoffMs(attempt));
        continue;
      }

      // 4xx (other than 429) are never retried
      const { code, message } = extractErrorInfo(res.status, parsed);
      if (res.status === 401) {
        throw new TmsAuthError(code, message, parsed);
      }
      throw new TmsValidationError(res.status, code, message, parsed);
    }

    throw new TmsUnavailableError(lastErrorMessage, this.maxAttempts, lastStatus);
  }

  private async postWrite(
    path: string,
    body: unknown,
    idempotencyKey: string,
    verifyReplay: (data: TmsWriteShipmentResponse) => boolean,
  ): Promise<TmsWriteShipmentResponse> {
    if (!idempotencyKey || idempotencyKey.trim().length === 0) {
      throw new Error("Idempotency-Key is required for TMS write calls");
    }

    const { data, headers } = await this.request<TmsWriteShipmentResponse>(
      "POST",
      path,
      { body, idempotencyKey },
    );

    const isReplay =
      headers.get("idempotent-replay")?.toLowerCase() === "true";
    if (isReplay && !verifyReplay(data)) {
      throw new TmsValidationError(
        409,
        "IDEMPOTENCY_MISMATCH",
        "TMS idempotent replay returned a shipment state that does not match the requested write",
        data,
      );
    }

    return data;
  }

  async listNdrPage(
    page = 1,
    perPage = 50,
  ): Promise<TmsNdrListResponse> {
    const { data } = await this.request<TmsNdrListResponse>(
      "GET",
      `/v1/ndr?status=open&page=${page}&per_page=${perPage}`,
    );
    return data;
  }

  async listOpenNdrs(perPage = 50): Promise<TmsNdrEvent[]> {
    const all: TmsNdrEvent[] = [];
    let page: number | null = 1;

    while (page !== null) {
      const res = await this.listNdrPage(page, perPage);
      all.push(...res.data);
      page = res.next_page;
    }

    return all;
  }

  async getNdrByAwb(awb: string): Promise<TmsNdrEvent | null> {
    const { data } = await this.request<TmsNdrListResponse>(
      "GET",
      `/v1/ndr?awb=${encodeURIComponent(awb)}`,
    );
    return data.data[0] ?? null;
  }

  async getShipment(awb: string): Promise<TmsShipment> {
    const { data } = await this.request<TmsShipment>(
      "GET",
      `/v1/shipments/${encodeURIComponent(awb)}`,
    );
    return data;
  }

  async checkPincode(pincode: string): Promise<TmsPincodeCheckResult> {
    const { data } = await this.request<TmsPincodeResponse>(
      "GET",
      `/v1/pincodes/${encodeURIComponent(pincode)}`,
    );
    return {
      ...data,
      usable: Boolean(data.valid && data.serviceable),
    };
  }

  async reattempt(
    awb: string,
    input: ReattemptInput,
    idempotencyKey: string,
  ): Promise<TmsWriteShipmentResponse> {
    const note = formatReattemptNote(input.outboxActionId, input.note);
    return this.postWrite(
      `/v1/shipments/${encodeURIComponent(awb)}/reattempt`,
      {
        date: input.date,
        slot: input.slot,
        note,
      },
      idempotencyKey,
      (res) =>
        res.next_attempt?.date === input.date &&
        res.next_attempt?.slot?.toLowerCase() === input.slot.toLowerCase(),
    );
  }

  async updateAddress(
    awb: string,
    address: UpdateAddressInput,
    idempotencyKey: string,
  ): Promise<TmsWriteShipmentResponse> {
    return this.postWrite(
      `/v1/shipments/${encodeURIComponent(awb)}/address`,
      address,
      idempotencyKey,
      (res) =>
        res.address?.pincode?.trim() === address.pincode.trim() &&
        res.address?.line1?.trim() === address.line1.trim() &&
        res.address?.city?.trim().toLowerCase() ===
          address.city.trim().toLowerCase(),
    );
  }

  async setPaymentModePrepaid(
    awb: string,
    idempotencyKey: string,
  ): Promise<TmsWriteShipmentResponse> {
    return this.postWrite(
      `/v1/shipments/${encodeURIComponent(awb)}/payment-mode`,
      { mode: "prepaid" },
      idempotencyKey,
      (res) =>
        Boolean(res.payment_link && res.payment_link.trim().length > 0) ||
        res.payment_mode.toLowerCase().includes("prepaid"),
    );
  }

  async markRto(
    awb: string,
    reason: string,
    idempotencyKey: string,
  ): Promise<TmsWriteShipmentResponse> {
    return this.postWrite(
      `/v1/shipments/${encodeURIComponent(awb)}/rto`,
      { reason },
      idempotencyKey,
      (res) => res.status.toUpperCase().includes("RTO"),
    );
  }

  async optOut(
    awb: string,
    idempotencyKey: string,
  ): Promise<TmsWriteShipmentResponse> {
    return this.postWrite(
      `/v1/shipments/${encodeURIComponent(awb)}/opt-out`,
      {},
      idempotencyKey,
      (res) => res.opted_out === true,
    );
  }
}

export function createTmsClient(options: TmsClientOptions): TmsClient {
  return new TmsClient(options);
}
