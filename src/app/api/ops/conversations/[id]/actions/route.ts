import { NextResponse } from "next/server";
import { z } from "zod";
import { getBrandConfig } from "@/config/brands";
import { prisma } from "@/lib/db/prisma";
import { resolveTmsKeyForShipment } from "@/lib/db/tms-keys";
import { getOpsSession } from "@/lib/ops/auth";
import { isConversationOptedOut } from "@/lib/ops/queries";
import {
  enqueueOutboxAction,
  runOutboxAction,
  type OutboxActionRecord,
} from "@/lib/outbox/outbox";
import { createTmsClient } from "@/lib/tms/client";
import { PostgresTmsRateLimiter } from "@/lib/tms/rate-limiter";

const actionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("reattempt"),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    slot: z.enum(["morning", "afternoon", "evening"]),
  }),
  z.object({
    action: z.literal("rto"),
    reason: z.string().trim().min(1).max(200).optional(),
  }),
]);

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> },
) {
  const session = await getOpsSession(req);
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = actionSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid manual action payload" },
      { status: 400 },
    );
  }

  const { id } = await context.params;
  const conv = await prisma.conversation.findUnique({
    where: { id },
    include: {
      shipment: {
        select: {
          awb: true,
          brand: true,
          city: true,
          status: true,
          phoneHash: true,
          tmsKeyRef: true,
        },
      },
    },
  });

  if (!conv) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if (
    await isConversationOptedOut(
      conv.state,
      conv.shipment.status,
      conv.shipment.phoneHash,
    )
  ) {
    return NextResponse.json(
      { error: "Customer opted out - no manual actions" },
      { status: 403 },
    );
  }
  const brandConfig = getBrandConfig(conv.shipment.brand);
  if (!brandConfig.allowedOutcomes.includes(parsed.data.action)) {
    return NextResponse.json(
      {
        error: `Action "${parsed.data.action}" is not allowed for ${brandConfig.displayName}`,
      },
      { status: 403 },
    );
  }

  const confirmedOutcome = await prisma.outboxAction.findFirst({
    where: {
      awb: conv.awb,
      status: "DONE",
      action: { in: ["reattempt", "address", "payment-mode", "rto"] },
    },
    orderBy: { createdAt: "asc" },
    select: { action: true },
  });
  if (confirmedOutcome) {
    const label =
      confirmedOutcome.action === "payment-mode"
        ? "prepaid"
        : confirmedOutcome.action;
    return NextResponse.json(
      { error: `Outcome already confirmed: ${label}` },
      { status: 409 },
    );
  }

  const payload =
    parsed.data.action === "reattempt"
      ? { date: parsed.data.date, slot: parsed.data.slot }
      : { reason: parsed.data.reason ?? "OPS_MANUAL_RTO" };

  let outboxRecord: OutboxActionRecord;
  try {
    outboxRecord = await prisma.$transaction(async (tx) => {
      await tx.timelineEvent.create({
        data: {
          awb: conv.awb,
          type: "OPS_MANUAL_ACTION",
          data: {
            opsUser: session.username,
            action: parsed.data.action,
            ...payload,
          },
        },
      });
      return enqueueOutboxAction(
        {
          outboxAction: {
            create: async (args) => {
              const created = await tx.outboxAction.create({
                data: {
                  awb: args.data.awb,
                  action: args.data.action,
                  payload: args.data.payload as never,
                  idempotencyKey: args.data.idempotencyKey,
                  status: args.data.status,
                },
              });
              return {
                id: created.id,
                awb: created.awb,
                action: created.action,
                payload: created.payload as Record<string, unknown>,
                idempotencyKey: created.idempotencyKey,
                status: created.status,
                attempts: created.attempts,
                lastError: created.lastError,
              };
            },
          },
        },
        {
          awb: conv.awb,
          action: parsed.data.action,
          payload,
        },
      );
    });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Action already queued or completed for this AWB",
      },
      { status: 409 },
    );
  }

  const apiKey = await resolveTmsKeyForShipment(
    prisma,
    conv.shipment.tmsKeyRef,
  );
  const baseUrl = (
    process.env.TMS_BASE_URL || "https://d2fx6o52qv8n2b.cloudfront.net"
  ).trim();
  const tmsClient = createTmsClient({
    baseUrl,
    apiKey,
    priority: "interactive",
    rateLimiter: new PostgresTmsRateLimiter(prisma),
  });

  const outcome = await runOutboxAction(
    {
      outboxAction: prisma.outboxAction,
      timelineEvent: prisma.timelineEvent as never,
    },
    tmsClient,
    outboxRecord,
    conv.shipment.city,
  );

  if (outcome.ok) {
    await prisma.$transaction(async (tx) => {
      await tx.conversation.update({
        where: { id: conv.id },
        data: {
          state: "DONE",
          resolvedAt: new Date(),
          outcome: parsed.data.action.toUpperCase(),
        },
      });
      await tx.shipment.update({
        where: { awb: conv.awb },
        data: {
          status: parsed.data.action === "rto" ? "RTO" : "RESOLVED",
        },
      });
    });
    return NextResponse.json({ ok: true, status: "DONE" });
  }

  return NextResponse.json({
    ok: false,
    status: outcome.pending ? "PENDING" : "FAILED",
    error: outcome.error.message,
  });
}
