import { closeDb, prisma } from "../src/lib/db/prisma";
import { runIntake } from "../src/lib/intake";
import { createTmsClient } from "../src/lib/tms/client";
import { PostgresTmsRateLimiter } from "../src/lib/tms/rate-limiter";

async function counts() {
  const [shipments, timelineEvents, conversations, cursor] = await Promise.all([
    prisma.shipment.count(),
    prisma.timelineEvent.count(),
    prisma.conversation.count(),
    prisma.intakeCursor.findUnique({ where: { id: "default" } }),
  ]);
  return {
    shipments,
    timelineEvents,
    conversations,
    cursorLastPage: cursor?.lastPage ?? null,
  };
}

async function main() {
  try {
    const tables = await prisma.$queryRawUnsafe<Array<{ tablename: string }>>(
      "SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename",
    );
    console.log(
      "Tables:",
      tables.map((t) => t.tablename),
    );

    const idx = await prisma.$queryRawUnsafe<Array<{ indexname: string }>>(
      "SELECT indexname FROM pg_indexes WHERE tablename = 'OutboxAction' AND indexname = 'OutboxAction_awb_action_reattempt_rto_key'",
    );
    console.log(
      "Partial unique index:",
      idx.map((i) => i.indexname),
    );

    console.log("Before:", await counts());

    const apiKey = process.env.TMS_API_KEY?.trim();
    if (!apiKey) {
      throw new Error("Missing TMS_API_KEY");
    }

    const client = createTmsClient({
      baseUrl: (
        process.env.TMS_BASE_URL || "https://d2fx6o52qv8n2b.cloudfront.net"
      ).trim(),
      apiKey,
      rateLimiter: new PostgresTmsRateLimiter(prisma),
    });

    console.log("\n--- Run 1 ---");
    const run1 = await runIntake({ client, db: prisma });
    console.log("Run 1 summary:", run1);
    console.log("After Run 1:", await counts());

    console.log("\n--- Run 2 ---");
    const run2 = await runIntake({ client, db: prisma });
    console.log("Run 2 summary:", run2);
    console.log("After Run 2:", await counts());

    console.log("\n--- Idempotency re-check (page 1) ---");
    const recheck = await runIntake({
      client,
      db: prisma,
      maxPages: 1,
      cursorId: "recheck-p1",
    });
    console.log("Recheck summary:", recheck);
    console.log("After Recheck:", await counts());
  } finally {
    await closeDb();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
