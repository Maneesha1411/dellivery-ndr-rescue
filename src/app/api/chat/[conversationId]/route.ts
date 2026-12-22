import { NextResponse } from "next/server";
import { z } from "zod";
import { processCustomerMessage } from "@/lib/agent/conversation-service";
import { redactingLogger } from "@/lib/agent/pii";
import { prisma } from "@/lib/db/prisma";

const messageSchema = z.object({
  text: z.string().trim().min(1),
});

export async function GET(
  _req: Request,
  context: { params: Promise<{ conversationId: string }> },
) {
  const { conversationId } = await context.params;
  const conv = await prisma.conversation.findUnique({
    where: { id: conversationId },
    include: {
      shipment: {
        select: { awb: true, brand: true, status: true, reasonCode: true },
      },
      messages: {
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          direction: true,
          author: true,
          text: true,
          createdAt: true,
        },
      },
    },
  });

  if (!conv) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  return NextResponse.json({
    id: conv.id,
    state: conv.state,
    mode: conv.mode,
    language: conv.language,
    shipment: conv.shipment,
    messages: conv.messages,
  });
}

export async function POST(
  req: Request,
  context: { params: Promise<{ conversationId: string }> },
) {
  const { conversationId } = await context.params;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = messageSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid request body" },
      { status: 400 },
    );
  }

  try {
    const result = await processCustomerMessage({
      prisma,
      conversationId,
      text: parsed.data.text,
    });

    if (result.notFound) {
      return NextResponse.json(
        { error: "Conversation not found" },
        { status: 404 },
      );
    }

    return NextResponse.json({
      state: result.state,
      messages: result.messages,
    });
  } catch (err) {
    redactingLogger.error("Failed to process chat message", {
      conversationId,
      error: err instanceof Error ? err.message : String(err),
    });
    return NextResponse.json(
      { error: "Failed to process message" },
      { status: 500 },
    );
  }
}
