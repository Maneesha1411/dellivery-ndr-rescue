import { describe, expect, it } from "vitest";
import {
  TEMPLATES,
  formatDate,
  formatSlot,
  getOpeningTemplateKey,
  getOptionsTemplateKey,
  renderTemplate,
  type TemplateKey,
} from "@/lib/agent/templates";
import type { Language } from "@/lib/agent/language";

const LANGUAGES: Language[] = ["en", "hinglish", "hi", "ta"];

const FORBIDDEN_PATTERNS = [
  /\bdiscount\b/i,
  /\brefund\b/i,
  /\bcashback\b/i,
  /\bfree delivery\b/i,
  /\bwaive\b/i,
  /\bpromise\b/i,
  /\bguarantee\b/i,
  /\bchhoot\b/i,
  /\bmuft\b/i,
  /छूट/,
  /रिफंड/,
  /मुफ़्त/,
  /वादा/,
  /தள்ளுபடி/,
  /பணம் திரும்ப/,
  /இலவச/,
  /வாக்குறுதி|உறுதிமொழி/,
];

describe("agent templates", () => {
  it("contains all 4 languages for every template key and never mentions forbidden promise/discount words", () => {
    for (const [key, translations] of Object.entries(TEMPLATES) as Array<
      [TemplateKey, Record<Language, string>]
    >) {
      for (const lang of LANGUAGES) {
        const text = translations[lang];
        expect(text, `${key}.${lang} must be non-empty`).toBeTruthy();

        for (const pattern of FORBIDDEN_PATTERNS) {
          expect(
            pattern.test(text),
            `${key}.${lang} matched forbidden pattern ${pattern}: "${text}"`,
          ).toBe(false);
        }
      }
    }
  });

  it("renders placeholders and reason-specific opening/options keys", () => {
    const openKey = getOpeningTemplateKey("COD_NOT_READY");
    expect(openKey).toBe("opening_COD_NOT_READY");
    expect(
      renderTemplate(openKey, "en", { brand: "Wakefit" }),
    ).toContain("Wakefit");

    const optKey = getOptionsTemplateKey("ADDRESS_ISSUE");
    expect(optKey).toBe("ask_options_ADDRESS_ISSUE");
    expect(
      renderTemplate(optKey, "hinglish", { brand: "Wakefit" }),
    ).toContain("address");

    const confirm = renderTemplate("confirm_reattempt", "hi", {
      brand: "Wakefit",
      date: "2026-12-23",
      slot: formatSlot("evening", "hi"),
    });
    expect(confirm).toContain("Wakefit");
    expect(confirm).toContain("बुधवार, 23 दिसंबर");
    expect(confirm).toContain("शाम");
  });

  it("formats dates in all four languages and renders done_prepaid with and without paymentLink", () => {
    expect(formatDate("2026-12-23", "en")).toBe("Wed, 23 Dec");
    expect(formatDate("2026-12-23", "hinglish")).toBe("Budhvaar, 23 Dec");
    expect(formatDate("2026-12-23", "hi")).toBe("बुधवार, 23 दिसंबर");
    expect(formatDate("2026-12-23", "ta")).toBe("புதன், 23 டிசம்பர்");

    const withLink = renderTemplate("done_prepaid", "en", {
      brand: "Wakefit",
      paymentLink: "https://pay.example.com/123",
    });
    expect(withLink).toContain("Pay here: https://pay.example.com/123");

    const withoutLink = renderTemplate("done_prepaid", "en", {
      brand: "Wakefit",
      paymentLink: null,
    });
    expect(withoutLink).toContain("send your payment link shortly");
    expect(withoutLink).not.toContain("{paymentLink}");
  });

  it("uses Devanagari script for hi and Tamil script for ta across every template key", () => {
    const ALLOWED_LATIN_TOKENS = new Set([
      "STOP",
      "COD",
      "prepaid",
      "opt",
      "out",
      "landmark",
    ]);

    for (const [key, translations] of Object.entries(TEMPLATES) as Array<
      [TemplateKey, Record<Language, string>]
    >) {
      for (const lang of LANGUAGES) {
        expect(translations[lang], `${key}.${lang} missing`).toBeTruthy();
      }

      // hi must contain Devanagari and no unexpected Latin words
      expect(/[\u0900-\u097F]/.test(translations.hi), `${key}.hi Devanagari`).toBe(
        true,
      );
      const hiStripped = translations.hi.replace(/\{[^}]+\}/g, "");
      const hiLatin = hiStripped.match(/[A-Za-z]+/g) ?? [];
      for (const tok of hiLatin) {
        expect(
          ALLOWED_LATIN_TOKENS.has(tok),
          `${key}.hi unexpected Latin token: ${tok}`,
        ).toBe(true);
      }

      // ta must contain Tamil script and no unexpected Latin words
      expect(/[\u0B80-\u0BFF]/.test(translations.ta), `${key}.ta Tamil`).toBe(
        true,
      );
      const taStripped = translations.ta.replace(/\{[^}]+\}/g, "");
      const taLatin = taStripped.match(/[A-Za-z]+/g) ?? [];
      for (const tok of taLatin) {
        expect(
          ALLOWED_LATIN_TOKENS.has(tok),
          `${key}.ta unexpected Latin token: ${tok}`,
        ).toBe(true);
      }
    }
  });
});
