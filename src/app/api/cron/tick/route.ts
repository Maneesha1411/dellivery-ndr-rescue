import { after, NextResponse } from "next/server";
import { redactingLogger } from "@/lib/agent/pii";
import { runCronTick } from "@/lib/cron-tick";
import { prisma } from "@/lib/db/prisma";
import type { LifecycleDb } from "@/lib/lifecycle";
import { createPrismaOutboxRunnerDb } from "@/lib/outbox/outbox";
import { createTmsClient } from "@/lib/tms/client";
import { PostgresTmsRateLimiter } from "@/lib/tms/rate-limiter";

export const maxDuration = 60;

async function handleTick(req: Request) {
  const expectedSecret = process.env.CRON_SECRET?.trim();
  const providedSecret = req.headers.get("x-cron-secret")?.trim();

  if (!expectedSecret || !providedSecret || providedSecret !== expectedSecret) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const baseUrl = (
    process.env.TMS_BASE_URL || "https://d2fx6o52qv8n2b.cloudfront.net"
  ).trim();
  const apiKey = process.env.TMS_API_KEY?.trim();

  if (!apiKey) {
    return NextResponse.json(
      { error: "Missing TMS_API_KEY" },
      { status: 500 },
    );
  }

  const backgroundClient = createTmsClient({
    baseUrl,
    apiKey,
    priority: "background",
    rateLimiter: new PostgresTmsRateLimiter(prisma),
  });

  after(async () => {
    try {
      await runCronTick({
        intakeClient: backgroundClient,
        intakeDb: prisma,
        lifecycleDb: prisma as unknown as LifecycleDb,
        outboxDb: createPrismaOutboxRunnerDb(prisma),
        tmsClient: backgroundClient,
      });
    } catch (err) {
      redactingLogger.error("cron_tick_failed", {
        error: err instanceof Error ? err.message : "unknown",
      });
    }
  });

  return NextResponse.json({ accepted: true }, { status: 202 });
}

export async function GET(req: Request) {
  return handleTick(req);
}

export async function POST(req: Request) {
  return handleTick(req);
}
