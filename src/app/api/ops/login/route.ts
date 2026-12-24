import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db/prisma";
import {
  OPS_COOKIE_NAME,
  checkPostgresLoginRateLimit,
  clearPostgresLoginFailures,
  createOpsSessionToken,
  hashLoginIp,
  recordPostgresLoginFailure,
  verifyOpsCredentials,
} from "@/lib/ops/auth";

const loginSchema = z.object({
  username: z.string().min(1),
  password: z.string().min(1),
});

export async function POST(req: Request) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = loginSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Username and password are required" },
      { status: 400 },
    );
  }

  const ip =
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
  const ipHash = hashLoginIp(ip);

  let limit = { allowed: true, retryAfterSec: 0 };
  try {
    limit = await checkPostgresLoginRateLimit(prisma, ipHash);
  } catch (err) {
    console.warn("login_rate_limit_check_failed", {
      error: err instanceof Error ? err.message : "unknown",
    });
  }

  if (!limit.allowed) {
    return NextResponse.json(
      { error: "Too many login attempts. Please wait and try again." },
      {
        status: 429,
        headers: { "Retry-After": String(limit.retryAfterSec) },
      },
    );
  }

  if (!verifyOpsCredentials(parsed.data.username, parsed.data.password)) {
    try {
      await recordPostgresLoginFailure(prisma, ipHash);
    } catch (err) {
      console.warn("login_rate_limit_record_failed", {
        error: err instanceof Error ? err.message : "unknown",
      });
    }
    return NextResponse.json(
      { error: "Invalid username or password" },
      { status: 401 },
    );
  }

  try {
    await clearPostgresLoginFailures(prisma, ipHash);
  } catch (err) {
    console.warn("login_rate_limit_clear_failed", {
      error: err instanceof Error ? err.message : "unknown",
    });
  }
  const token = createOpsSessionToken(parsed.data.username);
  const res = NextResponse.json({ ok: true, username: parsed.data.username });
  res.cookies.set(OPS_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: process.env.NODE_ENV === "production",
    maxAge: 12 * 60 * 60,
  });
  return res;
}
