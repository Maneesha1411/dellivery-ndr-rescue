import { runCronTick } from "../src/lib/cron-tick";
import { closeDb, prisma } from "../src/lib/db/prisma";
import type { LifecycleDb } from "../src/lib/lifecycle";
import { createPrismaOutboxRunnerDb } from "../src/lib/outbox/outbox";
import { createTmsClient } from "../src/lib/tms/client";
import { PostgresTmsRateLimiter } from "../src/lib/tms/rate-limiter";

async function main() {
  try {
    const apiKey = process.env.TMS_API_KEY?.trim();
    if (!apiKey) {
      throw new Error("Missing TMS_API_KEY");
    }
    const baseUrl = (
      process.env.TMS_BASE_URL || "https://d2fx6o52qv8n2b.cloudfront.net"
    ).trim();

    const backgroundClient = createTmsClient({
      baseUrl,
      apiKey,
      priority: "background",
      rateLimiter: new PostgresTmsRateLimiter(prisma),
    });

    const summary = await runCronTick({
      intakeClient: backgroundClient,
      intakeDb: prisma,
      lifecycleDb: prisma as unknown as LifecycleDb,
      outboxDb: createPrismaOutboxRunnerDb(prisma),
      tmsClient: backgroundClient,
    });

    console.log("Tick summary:", JSON.stringify(summary, null, 2));
  } finally {
    await closeDb();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
