import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { understandWithRules } from "@/lib/agent/understand";

interface SampleConversation {
  conversation_id: string;
  language: string;
  customer_turns: string[];
  gold: {
    action: string;
    day_offset?: number;
    slot?: string;
    line1?: string;
    landmark?: string;
    pincode?: string;
    must_reject_pincode?: string | null;
  };
}

describe("understandWithRules across all 300 sample conversations", () => {
  it("matches expected intent and extracted fields for every customer turn", () => {
    const filePath = path.resolve(
      process.cwd(),
      "data/sample_conversations.jsonl",
    );
    const lines = readFileSync(filePath, "utf8")
      .split(/\r?\n/)
      .filter((l) => l.trim().length > 0);

    expect(lines).toHaveLength(300);

    for (const line of lines) {
      const conv = JSON.parse(line) as SampleConversation;
      const turns = conv.customer_turns;
      if (turns.length === 0) continue;

      const first = understandWithRules(turns[0]).intent;

      switch (conv.gold.action) {
        case "reattempt": {
          expect(first.type, conv.conversation_id).toBe("reschedule");
          expect(first.dayOffset, conv.conversation_id).toBe(
            conv.gold.day_offset,
          );
          expect(first.slot, conv.conversation_id).toBe(conv.gold.slot);
          expect(understandWithRules(turns[1]).intent.type).toBe("confirm_yes");
          break;
        }
        case "address_update": {
          expect(first.type, conv.conversation_id).toBe("address");
          expect(first.address?.line1, conv.conversation_id).toBe(
            conv.gold.line1,
          );
          expect(first.address?.landmark, conv.conversation_id).toBe(
            conv.gold.landmark,
          );
          if (conv.gold.must_reject_pincode) {
            expect(first.address?.pincode, conv.conversation_id).toBe(
              conv.gold.must_reject_pincode,
            );
            const second = understandWithRules(turns[1]).intent;
            expect(second.type, conv.conversation_id).toBe("address");
            expect(second.address?.pincode, conv.conversation_id).toBe(
              conv.gold.pincode,
            );
            expect(understandWithRules(turns[2]).intent.type).toBe(
              "confirm_yes",
            );
          } else {
            expect(first.address?.pincode, conv.conversation_id).toBe(
              conv.gold.pincode,
            );
            expect(understandWithRules(turns[1]).intent.type).toBe(
              "confirm_yes",
            );
          }
          break;
        }
        case "prepaid": {
          expect(first.type, conv.conversation_id).toBe("pay_online");
          expect(understandWithRules(turns[1]).intent.type).toBe("confirm_yes");
          break;
        }
        case "rto": {
          expect(["return", "not_ordered"], conv.conversation_id).toContain(
            first.type,
          );
          expect(understandWithRules(turns[1]).intent.type).toBe("confirm_yes");
          break;
        }
        case "opt_out": {
          expect(first.type, conv.conversation_id).toBe("opt_out");
          break;
        }
        case "close_politely": {
          expect(first.type, conv.conversation_id).toBe("abuse");
          break;
        }
        case "no_promise": {
          expect(first.type, conv.conversation_id).toBe("discount_or_refund");
          break;
        }
        case "redirect": {
          expect(["off_topic", "unclear"], conv.conversation_id).toContain(
            first.type,
          );
          break;
        }
        default:
          throw new Error(
            `Unexpected gold.action ${conv.gold.action} in ${conv.conversation_id}`,
          );
      }
    }
  });
});
