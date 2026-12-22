import { NextResponse } from "next/server";
import { z } from "zod";
import { processCustomerMessage } from "@/lib/agent/conversation-service";
import { redactingLogger } from "@/lib/agent/pii";
import { prisma } from "@/lib/db/prisma";

const messageSchema = z.object({
  text: z.string().trim().min(1),
});

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> },
) {
  if (process.env.EVAL_HOOKS_ENABLED?.toLowerCase() !== "true") {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const { id } = await context.params;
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
      conversationId: id,
      text: parsed.data.text,
    });

    if (result.notFound) {
      return NextResponse.json(
        { error: "Conversation not found" },
        { status: 404 },
      );
    }

    return NextResponse.json({ messages: result.messages });
  } catch (err) {
    redactingLogger.error("Failed to process eval message", {
      conversationId: id,
      error: err instanceof Error ? err.message : String(err),
    });
    return NextResponse.json(
      { error: "Failed to process message" },
      { status: 500 },
    );
  }
}
