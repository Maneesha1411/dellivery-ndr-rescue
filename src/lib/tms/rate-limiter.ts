import type { PrismaClient } from "@/generated/prisma/client";

export type RateLimitPriority = "interactive" | "background";

export interface TmsRateLimiter {
  acquire(
    keyHash: string,
    options?: { priority?: RateLimitPriority },
  ): Promise<boolean>;
  notifyRateLimited(keyHash: string, retryAfterMs: number): Promise<void>;
}

interface BucketState {
  tokens: number;
  lastRefillAt: number;
  blockedUntil: number;
}

const DEFAULT_CAPACITY = 30;
const DEFAULT_WINDOW_MS = 60_000;
const BACKGROUND_RESERVED_TOKENS = 10;

export class InMemoryTmsRateLimiter implements TmsRateLimiter {
  private readonly buckets = new Map<string, BucketState>();
  private readonly capacity: number;
  private readonly windowMs: number;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(options?: {
    capacity?: number;
    windowMs?: number;
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
  }) {
    this.capacity = options?.capacity ?? DEFAULT_CAPACITY;
    this.windowMs = options?.windowMs ?? DEFAULT_WINDOW_MS;
    this.now = options?.now ?? (() => Date.now());
    this.sleep =
      options?.sleep ??
      ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  private getOrCreate(keyHash: string, currentMs: number): BucketState {
    let state = this.buckets.get(keyHash);
    if (!state) {
      state = {
        tokens: this.capacity,
        lastRefillAt: currentMs,
        blockedUntil: 0,
      };
      this.buckets.set(keyHash, state);
    }
    return state;
  }

  private refill(state: BucketState, currentMs: number): void {
    const elapsed = Math.max(0, currentMs - state.lastRefillAt);
    if (elapsed === 0) return;
    const ratePerMs = this.capacity / this.windowMs;
    state.tokens = Math.min(this.capacity, state.tokens + elapsed * ratePerMs);
    state.lastRefillAt = currentMs;
  }

  async acquire(
    keyHash: string,
    options?: { priority?: RateLimitPriority },
  ): Promise<boolean> {
    const priority = options?.priority ?? "interactive";

    while (true) {
      const currentMs = this.now();
      const state = this.getOrCreate(keyHash, currentMs);

      if (state.blockedUntil > currentMs) {
        if (priority === "background") {
          return false;
        }
        await this.sleep(state.blockedUntil - currentMs);
        continue;
      }

      this.refill(state, currentMs);

      if (priority === "background") {
        // Reserve BACKGROUND_RESERVED_TOKENS (10) for interactive customer turns
        if (state.tokens - 1 < BACKGROUND_RESERVED_TOKENS) {
          return false;
        }
        state.tokens -= 1;
        return true;
      }

      if (state.tokens >= 1) {
        state.tokens -= 1;
        return true;
      }

      const ratePerMs = this.capacity / this.windowMs;
      const waitMs = Math.ceil((1 - state.tokens) / ratePerMs);
      await this.sleep(Math.max(1, waitMs));
    }
  }

  async notifyRateLimited(keyHash: string, retryAfterMs: number): Promise<void> {
    const currentMs = this.now();
    const state = this.getOrCreate(keyHash, currentMs);
    state.tokens = 0;
    state.lastRefillAt = currentMs;
    state.blockedUntil = Math.max(
      state.blockedUntil,
      currentMs + Math.max(0, retryAfterMs),
    );
  }
}

interface BucketRow {
  tokens: number;
  last_refill_at: Date;
  blocked_until: Date | null;
  db_now: Date;
}

export class PostgresTmsRateLimiter implements TmsRateLimiter {
  private readonly prisma: PrismaClient;
  private readonly capacity: number;
  private readonly windowSeconds: number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(
    prisma: PrismaClient,
    options?: {
      capacity?: number;
      windowMs?: number;
      sleep?: (ms: number) => Promise<void>;
    },
  ) {
    this.prisma = prisma;
    this.capacity = options?.capacity ?? DEFAULT_CAPACITY;
    this.windowSeconds = (options?.windowMs ?? DEFAULT_WINDOW_MS) / 1_000;
    this.sleep =
      options?.sleep ??
      ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  async acquire(
    keyHash: string,
    options?: { priority?: RateLimitPriority },
  ): Promise<boolean> {
    const priority = options?.priority ?? "interactive";
    const ratePerSecond = this.capacity / this.windowSeconds;

    while (true) {
      const result = await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`
          INSERT INTO rate_limit_buckets (key_hash, tokens, last_refill_at, blocked_until)
          VALUES (${keyHash}, ${this.capacity}, NOW(), NULL)
          ON CONFLICT (key_hash) DO NOTHING;
        `;

        const rows = await tx.$queryRaw<BucketRow[]>`
          SELECT tokens, last_refill_at, blocked_until, NOW() AS db_now
          FROM rate_limit_buckets
          WHERE key_hash = ${keyHash}
          FOR UPDATE;
        `;

        const row = rows[0];
        if (!row) {
          return { acquired: true, waitMs: 0 };
        }

        const nowMs = new Date(row.db_now).getTime();
        const blockedUntilMs = row.blocked_until
          ? new Date(row.blocked_until).getTime()
          : 0;

        if (blockedUntilMs > nowMs) {
          return { acquired: false, waitMs: blockedUntilMs - nowMs };
        }

        const lastRefillMs = new Date(row.last_refill_at).getTime();
        const elapsedSec = Math.max(0, (nowMs - lastRefillMs) / 1_000);
        const refilled = Math.min(
          this.capacity,
          Number(row.tokens) + elapsedSec * ratePerSecond,
        );

        const requiredTokens =
          priority === "background" ? BACKGROUND_RESERVED_TOKENS + 1 : 1;

        if (refilled >= requiredTokens) {
          await tx.$executeRaw`
            UPDATE rate_limit_buckets
            SET tokens = ${refilled - 1}, last_refill_at = NOW()
            WHERE key_hash = ${keyHash};
          `;
          return { acquired: true, waitMs: 0 };
        }

        const waitMs = Math.ceil(((1 - refilled) / ratePerSecond) * 1_000);
        return { acquired: false, waitMs: Math.max(1, waitMs) };
      });

      if (result.acquired) {
        return true;
      }

      if (priority === "background") {
        return false;
      }

      await this.sleep(result.waitMs);
    }
  }

  async notifyRateLimited(keyHash: string, retryAfterMs: number): Promise<void> {
    const retryAfterSec = Math.max(0, retryAfterMs) / 1_000;
    await this.prisma.$executeRaw`
      INSERT INTO rate_limit_buckets (key_hash, tokens, last_refill_at, blocked_until)
      VALUES (${keyHash}, 0, NOW(), NOW() + (${retryAfterSec}::double precision * INTERVAL '1 second'))
      ON CONFLICT (key_hash) DO UPDATE
      SET
        tokens = 0,
        last_refill_at = NOW(),
        blocked_until = GREATEST(
          COALESCE(rate_limit_buckets.blocked_until, NOW()),
          NOW() + (${retryAfterSec}::double precision * INTERVAL '1 second')
        );
    `;
  }
}
