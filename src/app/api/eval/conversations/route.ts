import { NextResponse } from "next/server";
import { z } from "zod";
import { startConversationForAwb } from "@/lib/agent/conversation-service";
import { redactingLogger } from "@/lib/agent/pii";
import { prisma } from "@/lib/db/prisma";

const createConversationSchema = z.object({
  awb: z.string().trim().min(1),
  tms_api_key: z.string().trim().min(1),
});

export async function POST(req: Request) {
  if (process.env.EVAL_HOOKS_ENABLED?.toLowerCase() !== "true") {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = createConversationSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid request body" },
      { status: 400 },
    );
  }

  try {
    const result = await startConversationForAwb({
      prisma,
      awb: parsed.data.awb,
      tmsApiKey: parsed.data.tms_api_key,
    });
    return NextResponse.json(result);
  } catch (err) {
    redactingLogger.error("Failed to start eval conversation", {
      awb: parsed.data.awb,
      error: err instanceof Error ? err.message : String(err),
    });
    return NextResponse.json(
      { error: "Failed to start conversation" },
      { status: 500 },
    );
  }
}
