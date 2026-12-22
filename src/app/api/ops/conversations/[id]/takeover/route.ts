import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db/prisma";
import { getOpsSession } from "@/lib/ops/auth";

const takeoverSchema = z.object({
  action: z.enum(["takeover", "handback"]),
});

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> },
) {
  const session = await getOpsSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = takeoverSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid action" }, { status: 400 });
  }

  const { id } = await context.params;
  const conv = await prisma.conversation.findUnique({
    where: { id },
    select: { id: true, awb: true },
  });
  if (!conv) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const nextMode = parsed.data.action === "takeover" ? "HUMAN" : "AGENT";
  const eventType =
    parsed.data.action === "takeover" ? "OPS_TAKEOVER" : "OPS_HANDBACK";

  await prisma.$transaction(async (tx) => {
    await tx.conversation.update({
      where: { id: conv.id },
      data: { mode: nextMode },
    });
    await tx.timelineEvent.create({
      data: {
        awb: conv.awb,
        type: eventType,
        data: { opsUser: session.username },
      },
    });
  });

  return NextResponse.json({ ok: true, mode: nextMode });
}
