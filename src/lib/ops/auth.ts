import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import type { PrismaClient } from "@/generated/prisma/client";

export const OPS_COOKIE_NAME = "ops_session";
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

export interface OpsSession {
  username: string;
  exp: number;
}

function getSigningSecret(): string {
  const key = process.env.ENCRYPTION_KEY?.trim() || process.env.CRON_SECRET?.trim();
  if (!key) {
    throw new Error("Missing ENCRYPTION_KEY or CRON_SECRET for ops session signing");
  }
  return key;
}

function safeCompare(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export function verifyOpsCredentials(
  username: string,
  password: string,
  expectedUser = process.env.OPS_USERNAME ?? "",
  expectedPass = process.env.OPS_PASSWORD ?? "",
): boolean {
  if (!expectedUser || !expectedPass) return false;
  const userOk = safeCompare(username, expectedUser);
  const passOk = safeCompare(password, expectedPass);
  return userOk && passOk;
}

export function createOpsSessionToken(
  username: string,
  secret = getSigningSecret(),
  nowMs = Date.now(),
): string {
  const payload: OpsSession = {
    username,
    exp: nowMs + SESSION_TTL_MS,
  };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = createHmac("sha256", secret).update(encoded).digest("base64url");
  return `${encoded}.${sig}`;
}

export function verifyOpsSessionToken(
  token: string | undefined | null,
  secret = getSigningSecret(),
  nowMs = Date.now(),
): OpsSession | null {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;

  const expectedSig = createHmac("sha256", secret)
    .update(encoded)
    .digest("base64url");
  if (!safeCompare(sig, expectedSig)) return null;

  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, "base64url").toString("utf8"),
    ) as OpsSession;
    if (!parsed.username || typeof parsed.exp !== "number") return null;
    if (nowMs >= parsed.exp) return null;
    return parsed;
  } catch {
    return null;
  }
}

function parseCookieValue(cookieHeader: string, name: string): string | undefined {
  for (const part of cookieHeader.split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k === name) {
      return decodeURIComponent(rest.join("="));
    }
  }
  return undefined;
}

export async function getOpsSession(req?: Request): Promise<OpsSession | null> {
  if (req) {
    const rawCookie = req.headers.get("cookie") ?? "";
    const token = parseCookieValue(rawCookie, OPS_COOKIE_NAME);
    return verifyOpsSessionToken(token);
  }
  try {
    const cookieStore = await cookies();
    const token = cookieStore.get(OPS_COOKIE_NAME)?.value;
    return verifyOpsSessionToken(token);
  } catch {
    return null;
  }
}

// Simple in-memory login rate limiter (max 5 failed attempts per 60s per key)
const loginFailures = new Map<string, number[]>();

export function checkLoginRateLimit(
  key: string,
  nowMs = Date.now(),
  maxAttempts = 5,
  windowMs = 60_000,
): { allowed: boolean; retryAfterSec: number } {
  const recent = (loginFailures.get(key) ?? []).filter(
    (t) => nowMs - t < windowMs,
  );
  loginFailures.set(key, recent);
  if (recent.length >= maxAttempts) {
    const oldest = recent[0];
    const retryAfterSec = Math.max(1, Math.ceil((windowMs - (nowMs - oldest)) / 1000));
    return { allowed: false, retryAfterSec };
  }
  return { allowed: true, retryAfterSec: 0 };
}

export function recordLoginFailure(key: string, nowMs = Date.now()): void {
  const recent = (loginFailures.get(key) ?? []).filter(
    (t) => nowMs - t < 60_000,
  );
  recent.push(nowMs);
  loginFailures.set(key, recent);
}

export function clearLoginFailures(key: string): void {
  loginFailures.delete(key);
}

const LOGIN_RATE_CAPACITY = 5;
const LOGIN_RATE_WINDOW_SEC = 60;

export function hashLoginIp(ip: string): string {
  return createHash("sha256").update(`login:${ip}`).digest("hex");
}

interface LoginBucketRow {
  tokens: number;
  last_refill_at: Date;
  blocked_until: Date | null;
  db_now: Date;
}

export async function checkPostgresLoginRateLimit(
  prisma: PrismaClient,
  ipHash: string,
): Promise<{ allowed: boolean; retryAfterSec: number }> {
  const ratePerSec = LOGIN_RATE_CAPACITY / LOGIN_RATE_WINDOW_SEC;
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`
      INSERT INTO rate_limit_buckets (key_hash, tokens, last_refill_at, blocked_until)
      VALUES (${ipHash}, ${LOGIN_RATE_CAPACITY}, NOW(), NULL)
      ON CONFLICT (key_hash) DO NOTHING;
    `;

    const rows = await tx.$queryRaw<LoginBucketRow[]>`
      SELECT tokens, last_refill_at, blocked_until, NOW() AS db_now
      FROM rate_limit_buckets
      WHERE key_hash = ${ipHash}
      FOR UPDATE;
    `;

    const row = rows[0];
    if (!row) return { allowed: true, retryAfterSec: 0 };

    const nowMs = new Date(row.db_now).getTime();
    const blockedUntilMs = row.blocked_until
      ? new Date(row.blocked_until).getTime()
      : 0;
    if (blockedUntilMs > nowMs) {
      return {
        allowed: false,
        retryAfterSec: Math.max(1, Math.ceil((blockedUntilMs - nowMs) / 1000)),
      };
    }

    const elapsedSec = Math.max(
      0,
      (nowMs - new Date(row.last_refill_at).getTime()) / 1000,
    );
    const refilled = Math.min(
      LOGIN_RATE_CAPACITY,
      Number(row.tokens) + elapsedSec * ratePerSec,
    );
    if (refilled < 1) {
      const waitSec = Math.max(1, Math.ceil((1 - refilled) / ratePerSec));
      return { allowed: false, retryAfterSec: waitSec };
    }

    return { allowed: true, retryAfterSec: 0 };
  });
}

export async function recordPostgresLoginFailure(
  prisma: PrismaClient,
  ipHash: string,
): Promise<void> {
  const ratePerSec = LOGIN_RATE_CAPACITY / LOGIN_RATE_WINDOW_SEC;
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`
      INSERT INTO rate_limit_buckets (key_hash, tokens, last_refill_at, blocked_until)
      VALUES (${ipHash}, ${LOGIN_RATE_CAPACITY - 1}, NOW(), NULL)
      ON CONFLICT (key_hash) DO NOTHING;
    `;

    const rows = await tx.$queryRaw<LoginBucketRow[]>`
      SELECT tokens, last_refill_at, blocked_until, NOW() AS db_now
      FROM rate_limit_buckets
      WHERE key_hash = ${ipHash}
      FOR UPDATE;
    `;
    const row = rows[0];
    if (!row) return;

    const nowMs = new Date(row.db_now).getTime();
    const elapsedSec = Math.max(
      0,
      (nowMs - new Date(row.last_refill_at).getTime()) / 1000,
    );
    const refilled = Math.min(
      LOGIN_RATE_CAPACITY,
      Number(row.tokens) + elapsedSec * ratePerSec,
    );
    const nextTokens = Math.max(0, refilled - 1);
    await tx.$executeRaw`
      UPDATE rate_limit_buckets
      SET
        tokens = ${nextTokens},
        last_refill_at = NOW(),
        blocked_until = CASE WHEN ${nextTokens} < 1 THEN NOW() + INTERVAL '60 seconds' ELSE NULL END
      WHERE key_hash = ${ipHash};
    `;
  });
}

export async function clearPostgresLoginFailures(
  prisma: PrismaClient,
  ipHash: string,
): Promise<void> {
  await prisma.$executeRaw`
    UPDATE rate_limit_buckets
    SET tokens = ${LOGIN_RATE_CAPACITY}, last_refill_at = NOW(), blocked_until = NULL
    WHERE key_hash = ${ipHash};
  `;
}
