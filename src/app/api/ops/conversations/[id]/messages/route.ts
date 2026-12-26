import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db/prisma";
import { getOpsSession } from "@/lib/ops/auth";
import { isConversationOptedOut } from "@/lib/ops/queries";

const msgSchema = z.object({
  text: z.string().trim().min(1).max(2000),
});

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

  const parsed = msgSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Message text is required" }, { status: 400 });
  }

  const { id } = await context.params;
  const conv = await prisma.conversation.findUnique({
    where: { id },
    select: {
      id: true,
      awb: true,
      state: true,
      mode: true,
      shipment: { select: { status: true, phoneHash: true } },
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
    if (conv.state !== "OPTED_OUT" || conv.shipment.status !== "OPTED_OUT") {
      await prisma.$transaction([
        prisma.conversation.update({
          where: { id: conv.id },
          data: { state: "OPTED_OUT" },
        }),
        prisma.shipment.update({
          where: { awb: conv.awb },
          data: { status: "OPTED_OUT" },
        }),
      ]);
    }
    return NextResponse.json(
      { error: "Customer opted out - no messages" },
      { status: 403 },
    );
  }
  if (conv.mode !== "HUMAN") {
    return NextResponse.json(
      { error: "Take over the conversation before sending OPS messages" },
      { status: 409 },
    );
  }

  const message = await prisma.message.create({
    data: {
      conversationId: conv.id,
      direction: "OUT",
      author: "OPS",
      text: parsed.data.text,
    },
    select: {
      id: true,
      direction: true,
      author: true,
      text: true,
      createdAt: true,
    },
  });

  await prisma.conversation.update({
    where: { id: conv.id },
    data: { updatedAt: new Date() },
  });

  return NextResponse.json({
    ok: true,
    message: {
      ...message,
      createdAt: message.createdAt.toISOString(),
    },
  });
}
