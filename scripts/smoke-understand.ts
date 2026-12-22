import { readFileSync } from "node:fs";
import path from "node:path";
import {
  understand,
  understandWithRules,
  type LlmCallRecord,
  type UnderstandDb,
} from "../src/lib/agent/understand";

interface SampleConversation {
  conversation_id: string;
  language: string;
  customer_turns: string[];
}

const TEST_MESSAGES = [
  "Can you deliver on Monday evening?",
  "25 Dec morning works",
  "somvar shaam ko bhejo",
  "திங்கள் மாலை அனுப்புங்கள்",
  "Mera address badalna hai",
  "ok",
  "kya bakwaas hai yeh",
];

function runRulesEvaluation() {
  const startMs = Date.now();
  const filePath = path.resolve(
    process.cwd(),
    "data/sample_conversations.jsonl",
  );
  const lines = readFileSync(filePath, "utf8")
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0);

  const byLang: Record<
    string,
    { total: number; answeredByRules: number; unclear: number }
  > = {};
  const unclearItems: Array<{
    conversation_id: string;
    language: string;
    turn: string;
  }> = [];

  for (const line of lines) {
    const conv = JSON.parse(line) as SampleConversation;
    if (!byLang[conv.language]) {
      byLang[conv.language] = { total: 0, answeredByRules: 0, unclear: 0 };
    }
    for (const turn of conv.customer_turns) {
      byLang[conv.language].total += 1;
      const res = understandWithRules(turn);
      if (res.intent.type === "unclear") {
        byLang[conv.language].unclear += 1;
        unclearItems.push({
          conversation_id: conv.conversation_id,
          language: conv.language,
          turn,
        });
      } else {
        byLang[conv.language].answeredByRules += 1;
      }
    }
  }

  console.log("=== 1. Rules-only evaluation on data/sample_conversations.jsonl ===");
  console.log(`Completed in ${Date.now() - startMs}ms`);
  console.log("Breakdown by language:", byLang);
  console.log(`Total unclear turns: ${unclearItems.length}`);
  console.log("Unclear turns:", unclearItems);
}

async function runLiveGeminiSmoke(apiKey: string) {
  console.log("\n=== 2. Real Gemini understand() smoke test ===\n");

  for (const msg of TEST_MESSAGES) {
    const calls: LlmCallRecord[] = [];
    const sentMaskedTexts: string[] = [];

    const db: UnderstandDb = {
      llmCall: {
        async create({ data }) {
          calls.push(data);
        },
      },
    };

    const capturingFetch: typeof fetch = async (input, init) => {
      if (init?.body && typeof init.body === "string") {
        const parsed = JSON.parse(init.body) as {
          contents?: Array<{ parts?: Array<{ text?: string }> }>;
        };
        const promptText = parsed.contents?.[0]?.parts?.[0]?.text ?? "";
        const match = promptText.match(
          /Customer message \(PII masked\):\s*(.+)$/m,
        );
        if (match?.[1]) {
          sentMaskedTexts.push(match[1]);
        }
      }
      return fetch(input, {
        ...init,
        signal: AbortSignal.timeout(20_000),
      });
    };

    const intent = await understand(msg, {
      conversationId: "smoke-conv",
      db,
      geminiApiKey: apiKey,
      fetchFn: capturingFetch,
    });

    const lastOk = calls.findLast((c) => c.ok);
    const pathUsed =
      calls.length === 0
        ? "rules"
        : lastOk
          ? lastOk.model === (process.env.LLM_MODEL ?? "gemini-2.5-flash")
            ? `LLM_MODEL (${lastOk.model})`
            : `fallback (${lastOk.model})`
          : "llm_failed_fallback_unclear";

    const totalIn = calls.reduce((s, c) => s + c.inputTokens, 0);
    const totalOut = calls.reduce((s, c) => s + c.outputTokens, 0);
    const totalCostInr = Number(
      calls.reduce((s, c) => s + c.costInr, 0).toFixed(6),
    );

    console.log({
      message: msg,
      intent,
      path: pathUsed,
      tokens: { input: totalIn, output: totalOut },
      costInr: totalCostInr,
      ...(sentMaskedTexts.length > 0
        ? { maskedSentToGemini: sentMaskedTexts[0] }
        : {}),
    });
  }
}

async function main() {
  runRulesEvaluation();

  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    console.log("\nSkipping live Gemini test: GEMINI_API_KEY is not set.");
    return;
  }

  await runLiveGeminiSmoke(apiKey);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
