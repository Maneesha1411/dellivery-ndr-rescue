import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  detectLanguage,
  openingLanguage,
  resolveReplyLanguage,
  type Language,
} from "@/lib/agent/language";
import { mask, redactingLogger } from "@/lib/agent/pii";

interface SampleConversation {
  conversation_id: string;
  language: Language;
  city: string;
  customer_turns: string[];
}

describe("language detection and selection", () => {
  it("detects every language in data/sample_conversations.jsonl correctly", () => {
    const filePath = path.resolve(
      process.cwd(),
      "data/sample_conversations.jsonl",
    );
    const lines = readFileSync(filePath, "utf8")
      .split(/\r?\n/)
      .filter((line) => line.trim().length > 0);

    expect(lines.length).toBe(300);

    for (const line of lines) {
      const conv = JSON.parse(line) as SampleConversation;
      if (conv.customer_turns.length === 0) continue;

      const firstTurn = conv.customer_turns[0];
      if (/^\s*stop\s*$/i.test(firstTurn)) continue;

      const detected = detectLanguage(firstTurn);
      expect(
        detected,
        `${conv.conversation_id} ("${firstTurn}") expected ${conv.language}, got ${detected}`,
      ).toBe(conv.language);
    }
  });

  it("picks openingLanguage from preferredLanguage or city and switches on first reply", () => {
    expect(openingLanguage({ preferredLanguage: "hi", city: "Chennai" })).toBe(
      "hi",
    );
    expect(openingLanguage({ preferredLanguage: null, city: "Chennai" })).toBe(
      "ta",
    );
    expect(
      openingLanguage({ preferredLanguage: null, city: "Coimbatore" }),
    ).toBe("ta");
    expect(openingLanguage({ preferredLanguage: null, city: "Delhi" })).toBe(
      "hinglish",
    );
    expect(openingLanguage({ preferredLanguage: null, city: "Lucknow" })).toBe(
      "hinglish",
    );
    expect(openingLanguage({ preferredLanguage: null, city: "Patna" })).toBe(
      "hinglish",
    );
    expect(openingLanguage({ preferredLanguage: null, city: "Jaipur" })).toBe(
      "hinglish",
    );
    expect(openingLanguage({ preferredLanguage: null, city: "Mumbai" })).toBe(
      "en",
    );

    expect(
      resolveReplyLanguage("en", "Main ghar pe nahi tha, kal bhej do", true),
    ).toBe("hinglish");
    expect(resolveReplyLanguage("ta", "STOP", true)).toBe("ta");
    expect(resolveReplyLanguage("hinglish", "Okay thanks", false)).toBe(
      "hinglish",
    );
  });
});

describe("pii masking and redactingLogger", () => {
  it("masks phone numbers, customer name, house/flat/plot numbers and keeps pincode as [PINCODE]", () => {
    const known = {
      name: "Rohan Sharma",
      phone: "+91 9876543210",
      addressLine1: "Flat 302, Shanti Apartments, Sector 21",
      landmark: "SBI ATM",
    };

    const raw =
      "Hi Rohan Sharma, my number is 9876543210 and alt 9123456789. Deliver to Flat 302, Shanti Apartments, Sector 21 near SBI ATM, pincode 560038. Also Plot 9, Lane 4 or B-17 works.";
    const masked = mask(raw, known);

    expect(masked).not.toMatch(/\d{10}/);
    expect(masked.toLowerCase()).not.toContain("rohan");
    expect(masked.toLowerCase()).not.toContain("sharma");
    expect(masked).not.toContain("Shanti Apartments");
    expect(masked).toContain("[PHONE]");
    expect(masked).toContain("[NAME]");
    expect(masked).toContain("[ADDRESS]");
    expect(masked).toContain("[PINCODE]");
    expect(masked).not.toContain("560038");
  });

  it("masks Indian phone formats (+91, 91, 0, spaces, dashes) without masking pincodes or AWBs", () => {
    const cases = [
      "Call +91 98765 43210",
      "Call 91-98765-43210",
      "Call 98765-43210",
      "Call 09876543210",
      "Call 0 98765 43210",
    ];
    for (const input of cases) {
      const masked = mask(input);
      expect(masked).toBe("Call [PHONE]");
    }

    const withAwbAndPincode =
      "AWB DLVFC73100000 and DLV9876543210: call +91 98765 43210, pin 400013";
    const maskedMixed = mask(withAwbAndPincode);
    expect(maskedMixed).toBe(
      "AWB DLVFC73100000 and DLV9876543210: call [PHONE], pin [PINCODE]",
    );
  });

  it("redacts sensitive fields in redactingLogger", () => {
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
    redactingLogger.info("Processing 9876543210", {
      apiKey: "secret-key",
      phone: "9876543210",
      note: "Call 9876543210 at 400013",
    });

    expect(infoSpy).toHaveBeenCalledTimes(1);
    const [loggedMsg, loggedMeta] = infoSpy.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ];
    expect(loggedMsg).toBe("Processing [PHONE]");
    expect(loggedMeta.apiKey).toBe("[REDACTED]");
    expect(loggedMeta.phone).toBe("[REDACTED]");
    expect(loggedMeta.note).toBe("Call [PHONE] at [PINCODE]");
    infoSpy.mockRestore();
  });
});
