import { NextResponse } from "next/server";
import { prisma } from "@/lib/db/prisma";
import { runIntake } from "@/lib/intake";
import { createPrismaOutboxRunnerDb, runOutbox } from "@/lib/outbox/outbox";
import { createTmsClient } from "@/lib/tms/client";
import { PostgresTmsRateLimiter } from "@/lib/tms/rate-limiter";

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

  const client = createTmsClient({
    baseUrl,
    apiKey,
    rateLimiter: new PostgresTmsRateLimiter(prisma),
  });

  const intake = await runIntake({ client, db: prisma });
  const outbox = await runOutbox({
    db: createPrismaOutboxRunnerDb(prisma),
    tmsClient: client,
  });

  return NextResponse.json({ ok: true, intake, outbox });
}

export async function GET(req: Request) {
  return handleTick(req);
}

export async function POST(req: Request) {
  return handleTick(req);
}
