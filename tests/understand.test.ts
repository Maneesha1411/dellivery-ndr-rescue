import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  understand,
  understandWithRules,
  type LlmCallRecord,
  type UnderstandDb,
} from "@/lib/agent/understand";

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

function loadSamples(): SampleConversation[] {
  const filePath = path.resolve(
    process.cwd(),
    "data/sample_conversations.jsonl",
  );
  return readFileSync(filePath, "utf8")
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0)
    .map((l) => JSON.parse(l) as SampleConversation);
}

describe("understandWithRules on sample_conversations.jsonl", () => {
  const samples = loadSamples();

  it("classifies CONV009 ('stop wasting my time') as abuse, NOT opt_out", () => {
    const conv009 = samples.find((s) => s.conversation_id === "CONV009");
    expect(conv009).toBeDefined();
    const res = understandWithRules(conv009!.customer_turns[0]);
    expect(res.intent.type).toBe("abuse");
    expect(res.needsLlm).toBe(false);
  });

  it("handles all non-redirect intents and confirm_yes across all four languages in sample_conversations.jsonl", () => {
    const byId = new Map(samples.map((s) => [s.conversation_id, s]));

    // Reschedule: en, hinglish, hi, ta
    for (const id of ["CONV006", "CONV002", "CONV007", "CONV026"]) {
      const s = byId.get(id)!;
      const res = understandWithRules(s.customer_turns[0]);
      expect(res.intent.type, id).toBe("reschedule");
      expect(res.intent.dayOffset, id).toBe(s.gold.day_offset);
      expect(res.intent.slot, id).toBe(s.gold.slot);
      expect(res.needsLlm, id).toBe(false);

      const confirm = understandWithRules(s.customer_turns[1]);
      expect(confirm.intent.type, `${id} confirm`).toBe("confirm_yes");
    }

    // Address: en, hinglish, hi, ta + pincode correction (CONV055)
    for (const id of ["CONV001", "CONV005", "CONV128", "CONV063"]) {
      const s = byId.get(id)!;
      const res = understandWithRules(s.customer_turns[0]);
      expect(res.intent.type, id).toBe("address");
      expect(res.intent.address?.line1, id).toBe(s.gold.line1);
      expect(res.intent.address?.landmark, id).toBe(s.gold.landmark);
      expect(res.intent.address?.pincode, id).toBe(s.gold.pincode);
      expect(res.needsLlm, id).toBe(false);
    }

    const conv055 = byId.get("CONV055")!;
    const badPinTurn = understandWithRules(conv055.customer_turns[0]);
    expect(badPinTurn.intent.address?.pincode).toBe("41102");
    const fixedPinTurn = understandWithRules(conv055.customer_turns[1]);
    expect(fixedPinTurn.intent.type).toBe("address");
    expect(fixedPinTurn.intent.address?.pincode).toBe("411021");

    // Pay online: en, hinglish, hi, ta
    for (const id of ["CONV134", "CONV044", "CONV011", "CONV038"]) {
      const s = byId.get(id)!;
      const res = understandWithRules(s.customer_turns[0]);
      expect(res.intent.type, id).toBe("pay_online");
      expect(res.needsLlm, id).toBe(false);
    }

    // Return / Not ordered: en, hinglish, hi, ta
    expect(
      understandWithRules(byId.get("CONV004")!.customer_turns[0]).intent.type,
    ).toBe("not_ordered");
    expect(
      understandWithRules(byId.get("CONV037")!.customer_turns[0]).intent.type,
    ).toBe("not_ordered");
    expect(
      understandWithRules(byId.get("CONV074")!.customer_turns[0]).intent.type,
    ).toBe("not_ordered");
    expect(
      understandWithRules(byId.get("CONV064")!.customer_turns[0]).intent.type,
    ).toBe("not_ordered");

    expect(
      understandWithRules(byId.get("CONV057")!.customer_turns[0]).intent.type,
    ).toBe("return");
    expect(
      understandWithRules(byId.get("CONV065")!.customer_turns[0]).intent.type,
    ).toBe("return");
    expect(
      understandWithRules(byId.get("CONV019")!.customer_turns[0]).intent.type,
    ).toBe("return");

    // Opt out: en, ta, hinglish
    for (const id of ["CONV008", "CONV031", "CONV125"]) {
      const s = byId.get(id)!;
      expect(understandWithRules(s.customer_turns[0]).intent.type, id).toBe(
        "opt_out",
      );
    }

    // Abuse: en, hinglish, hi, ta
    for (const id of ["CONV009", "CONV010", "CONV034", "CONV030"]) {
      const s = byId.get(id)!;
      expect(understandWithRules(s.customer_turns[0]).intent.type, id).toBe(
        "abuse",
      );
    }

    // Discount / refund: hinglish, hi, ta
    for (const id of ["CONV033", "CONV029", "CONV024"]) {
      const s = byId.get(id)!;
      expect(understandWithRules(s.customer_turns[0]).intent.type, id).toBe(
        "discount_or_refund",
      );
    }
  });
});

describe("understand LLM fallback, masking, retries, and logging", () => {
  it("calls Gemini with masked text for weekday/date and off_topic, and records LlmCall", async () => {
    const llmCalls: LlmCallRecord[] = [];
    const db: UnderstandDb = {
      llmCall: {
        async create({ data }) {
          llmCalls.push(data);
        },
      },
    };

    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      type: "reschedule",
                      weekday: "wed",
                      slot: "morning",
                    }),
                  },
                ],
              },
            },
          ],
          usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 20 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    const intent = await understand(
      "Hi I am Rohan Sharma, call 9876543210, hold it until I get back from my trip",
      {
        conversationId: "conv_1",
        knownPii: { name: "Rohan Sharma", phone: "9876543210" },
        db,
        geminiApiKey: "fake-gemini-key",
        primaryModel: "gemini-2.5-flash",
        fallbackModel: "gemini-flash-lite-latest",
        now: new Date("2026-12-22T06:00:00.000Z"),
        fetchFn: fetchMock,
        sleep: async () => {},
      },
    );

    expect(intent).toEqual({
      type: "reschedule",
      dayOffset: 1,
      slot: "morning",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const sentBody = String(fetchMock.mock.calls[0]?.[1]?.body);
    expect(sentBody).not.toContain("Rohan");
    expect(sentBody).not.toContain("9876543210");
    expect(sentBody).toContain("[NAME]");
    expect(sentBody).toContain("[PHONE]");
    expect(sentBody).toContain("2026-12-22 (Tuesday)");

    expect(llmCalls).toHaveLength(1);
    expect(llmCalls[0]?.model).toBe("gemini-2.5-flash");
    expect(llmCalls[0]?.ok).toBe(true);
    expect(llmCalls[0]?.inputTokens).toBe(120);
    expect(llmCalls[0]?.outputTokens).toBe(20);
    expect(llmCalls[0]?.costInr).toBeGreaterThan(0);
  });

  it("retries 503/429 and falls back to LLM_FALLBACK_MODEL, returning off_topic or unclear", async () => {
    const llmCalls: LlmCallRecord[] = [];
    const db: UnderstandDb = {
      llmCall: {
        async create({ data }) {
          llmCalls.push(data);
        },
      },
    };

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("busy", { status: 503 }))
      .mockResolvedValueOnce(new Response("rate limited", { status: 429 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [{ text: JSON.stringify({ type: "off_topic" }) }],
                },
              },
            ],
            usageMetadata: { promptTokenCount: 80, candidatesTokenCount: 10 },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );

    const intent = await understand("Aaj match kaun jeeta?", {
      conversationId: "conv_2",
      db,
      geminiApiKey: "fake-gemini-key",
      primaryModel: "gemini-2.5-flash",
      fallbackModel: "gemini-flash-lite-latest",
      fetchFn: fetchMock,
      sleep: async () => {},
    });

    expect(intent).toEqual({ type: "off_topic" });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(llmCalls.map((c) => [c.model, c.ok])).toEqual([
      ["gemini-2.5-flash", false],
      ["gemini-2.5-flash", false],
      ["gemini-flash-lite-latest", true],
    ]);
  });

  it("returns unclear when all LLM attempts fail", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("down", { status: 503 }));

    const intent = await understand("Some ambiguous text", {
      geminiApiKey: "fake-gemini-key",
      fetchFn: fetchMock,
      sleep: async () => {},
    });

    expect(intent).toEqual({ type: "unclear" });
  });

  it("computes dayOffset in code from Tuesday 2026-12-22 IST for weekday/date and handles address-intent & bakwaas via rules", async () => {
    const tuesdayIst = new Date("2026-12-22T06:00:00.000Z");

    const mockWeekdayMon = (slot: string) =>
      vi.fn<typeof fetch>().mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        type: "reschedule",
                        weekday: "mon",
                        slot,
                      }),
                    },
                  ],
                },
              },
            ],
            usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 10 },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );

    expect(
      await understand("somvar shaam", {
        geminiApiKey: "fake",
        now: tuesdayIst,
        fetchFn: mockWeekdayMon("evening"),
      }),
    ).toEqual({ type: "reschedule", dayOffset: 6, slot: "evening" });

    expect(
      await understand("Monday evening", {
        geminiApiKey: "fake",
        now: tuesdayIst,
        fetchFn: mockWeekdayMon("evening"),
      }),
    ).toEqual({ type: "reschedule", dayOffset: 6, slot: "evening" });

    expect(
      await understand("திங்கள் மாலை", {
        geminiApiKey: "fake",
        now: tuesdayIst,
        fetchFn: mockWeekdayMon("evening"),
      }),
    ).toEqual({ type: "reschedule", dayOffset: 6, slot: "evening" });

    const mockDec25 = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      type: "reschedule",
                      date: "2026-12-25",
                      slot: "morning",
                    }),
                  },
                ],
              },
            },
          ],
          usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 10 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    expect(
      await understand("25 Dec morning", {
        geminiApiKey: "fake",
        now: tuesdayIst,
        fetchFn: mockDec25,
      }),
    ).toEqual({ type: "reschedule", dayOffset: 3, slot: "morning" });

    // Rules-only checks
    expect(understandWithRules("parso subah").intent).toEqual({
      type: "reschedule",
      dayOffset: 2,
      slot: "morning",
    });
    expect(understandWithRules("Mera address badalna hai").intent).toEqual({
      type: "address",
    });
    expect(understandWithRules("kya bakwaas hai yeh").intent).toEqual({
      type: "abuse",
    });

    // Landmark stops at comma/full stop/newline/pincode and uses last pincode candidate
    expect(
      understandWithRules(
        "Address galat hai. Flat 12, MG Road, near SBI ATM, pincode 41102, please call before coming",
      ).intent,
    ).toEqual({
      type: "address",
      address: {
        line1: "Flat 12, MG Road",
        landmark: "SBI ATM",
        pincode: "41102",
      },
    });

    expect(
      understandWithRules(
        "Flat 12, MG Road, near SBI ATM, pin 41102 sorry 411021",
      ).intent,
    ).toEqual({
      type: "address",
      address: {
        line1: "Flat 12, MG Road",
        landmark: "SBI ATM",
        pincode: "411021",
      },
    });
  });

  it("handles weekdays, explicit dates, return/prepaid/address phrasings, and address lead-in stripping in rules", () => {
    const tuesdayIst = new Date("2026-12-22T06:00:00.000Z");

    // Weekdays in all 4 languages
    expect(understandWithRules("Thursday morning", tuesdayIst).intent).toEqual({
      type: "reschedule",
      dayOffset: 2,
      slot: "morning",
    });
    expect(understandWithRules("shukravar shaam", tuesdayIst).intent).toEqual({
      type: "reschedule",
      dayOffset: 3,
      slot: "evening",
    });
    expect(understandWithRules("बुधवार दोपहर", tuesdayIst).intent).toEqual({
      type: "reschedule",
      dayOffset: 1,
      slot: "afternoon",
    });
    expect(understandWithRules("வெள்ளி காலை", tuesdayIst).intent).toEqual({
      type: "reschedule",
      dayOffset: 3,
      slot: "morning",
    });

    // Explicit dates
    for (const msg of [
      "25 Dec morning",
      "25 December morning",
      "25/12 morning",
      "25 tarikh subah",
      "25 तारीख सुबह",
      "டிசம்பர் 25 காலை",
    ]) {
      expect(understandWithRules(msg, tuesdayIst).intent, msg).toEqual({
        type: "reschedule",
        dayOffset: 3,
        slot: "morning",
      });
    }

    // Ambiguous weekday question stays unclear/needsLlm
    expect(understandWithRules("What happened on Monday?", tuesdayIst).needsLlm).toBe(
      true,
    );

    // Address lead-in stripping (colons + phrases)
    expect(
      understandWithRules(
        "My new address is: Flat 8, Rose Residency, near City Park, 400001",
      ).intent,
    ).toEqual({
      type: "address",
      address: {
        line1: "Flat 8, Rose Residency",
        landmark: "City Park",
        pincode: "400001",
      },
    });
    expect(
      understandWithRules(
        "Naya address hai Flat 4, Lake View, Temple ke paas, 560001",
      ).intent,
    ).toEqual({
      type: "address",
      address: {
        line1: "Flat 4, Lake View",
        landmark: "Temple",
        pincode: "560001",
      },
    });
  });
});
