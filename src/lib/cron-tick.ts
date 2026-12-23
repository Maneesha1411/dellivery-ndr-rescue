import { redactingLogger } from "@/lib/agent/pii";
import { runIntake, type IntakeClient, type IntakeDb } from "@/lib/intake";
import {
  runRemindersAndHandoffs,
  sendPendingOpenings,
  type LifecycleDb,
  type OpeningTmsClient,
} from "@/lib/lifecycle";
import {
  runOutbox,
  type OutboxRunnerDb,
  type OutboxTmsClient,
} from "@/lib/outbox/outbox";

export interface CronTickOptions {
  intakeClient: IntakeClient;
  intakeDb: IntakeDb;
  lifecycleDb: LifecycleDb;
  outboxDb: OutboxRunnerDb;
  tmsClient: OpeningTmsClient & OutboxTmsClient;
  now?: () => number;
  budgetMs?: number;
}

export async function runCronTick(options: CronTickOptions) {
  const {
    intakeClient,
    intakeDb,
    lifecycleDb,
    outboxDb,
    tmsClient,
    now = () => Date.now(),
    budgetMs = Number(process.env.TICK_BUDGET_MS) || 60_000,
  } = options;

  const startMs = now();
  const deadlineMs = startMs + budgetMs;
  const hasBudget = () => now() < deadlineMs;

  const intake = await runIntake({
    client: intakeClient,
    db: intakeDb,
    hasBudget,
    log: (msg) => redactingLogger.info(msg),
  });

  const openings = await sendPendingOpenings({
    db: lifecycleDb,
    tmsClient,
    limit: 20,
    hasBudget,
  });

  const lifecycle = hasBudget()
    ? await runRemindersAndHandoffs({
        db: lifecycleDb,
        now: () => new Date(now()),
      })
    : { remindersSent: 0, handedOff: 0, skippedForTime: true };

  const outbox = await runOutbox({
    db: outboxDb,
    tmsClient,
    hasBudget,
  });

  const stoppedReason =
    intake.stoppedReason ??
    openings.stoppedReason ??
    outbox.stoppedReason ??
    (hasBudget() ? undefined : ("time" as const));

  const summary = {
    ok: true,
    durationMs: now() - startMs,
    callsPerStage: {
      intake: intake.pagesRead,
      openings: openings.tmsCalls,
      outbox: outbox.processed,
    },
    leftOver: {
      openings: openings.leftOver,
      outboxStillPending: outbox.stillPending,
    },
    ...(stoppedReason ? { stoppedReason } : {}),
    intake,
    openings,
    lifecycle,
    outbox,
  };

  redactingLogger.info("cron_tick_completed", {
    durationMs: summary.durationMs,
    callsPerStage: summary.callsPerStage,
    leftOver: summary.leftOver,
    skippedResolved: openings.skippedResolved,
    stoppedReason: stoppedReason ?? "none",
  });

  return summary;
}
