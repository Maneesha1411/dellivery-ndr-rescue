export type Language = "en" | "hinglish" | "hi" | "ta";

const TAMIL_REGEX = /[\u0B80-\u0BFF]/;
const DEVANAGARI_REGEX = /[\u0900-\u097F]/;

const HINGLISH_WORDS = new Set([
  "aaj",
  "aap",
  "abhi",
  "accha",
  "achha",
  "baar",
  "band",
  "batao",
  "bekaar",
  "bhai",
  "bhaiya",
  "bhej",
  "chahiye",
  "dimaag",
  "dopahar",
  "ek",
  "galat",
  "ghar",
  "haan",
  "hai",
  "hoon",
  "hum",
  "jao",
  "jeeta",
  "kal",
  "kar",
  "karo",
  "karta",
  "kaun",
  "ke",
  "khao",
  "kiya",
  "ko",
  "kya",
  "kyun",
  "lunga",
  "main",
  "maine",
  "mat",
  "mein",
  "nahi",
  "nahin",
  "paas",
  "pagal",
  "parso",
  "pe",
  "sahi",
  "sakta",
  "shaam",
  "subah",
  "tha",
  "theek",
  "toh",
  "tum",
  "wapas",
]);

const TA_CITIES = new Set(["chennai", "coimbatore"]);
const HINGLISH_CITIES = new Set([
  "delhi",
  "new delhi",
  "lucknow",
  "patna",
  "jaipur",
]);

export function isSupportedLanguage(
  value: string | null | undefined,
): value is Language {
  return (
    value === "en" ||
    value === "hinglish" ||
    value === "hi" ||
    value === "ta"
  );
}

/**
 * Detects language (en | hinglish | hi | ta) from a customer message.
 */
export function detectLanguage(text: string): Language {
  if (TAMIL_REGEX.test(text)) {
    return "ta";
  }
  if (DEVANAGARI_REGEX.test(text)) {
    return "hi";
  }

  const words = text.toLowerCase().match(/[a-z]+/g) ?? [];
  for (const word of words) {
    if (HINGLISH_WORDS.has(word)) {
      return "hinglish";
    }
  }

  return "en";
}

/**
 * Determines the opening language from shipment.preferredLanguage (hi, en, ta, hinglish)
 * when present — so explicit "hi" opens in Devanagari Hindi — and falls back to the city
 * rule (Chennai/Coimbatore -> ta, Delhi/Lucknow/Patna/Jaipur -> hinglish, others -> en)
 * only when preferredLanguage is null.
 */
export function openingLanguage(shipment: {
  preferredLanguage?: string | null;
  city?: string | null;
}): Language {
  if (isSupportedLanguage(shipment.preferredLanguage)) {
    return shipment.preferredLanguage;
  }

  const city = shipment.city?.trim().toLowerCase();
  if (city && TA_CITIES.has(city)) {
    return "ta";
  }
  if (city && HINGLISH_CITIES.has(city)) {
    return "hinglish";
  }

  return "en";
}

/**
 * Switches to the detected language after the customer's first reply
 * (unless the reply is a language-neutral command like STOP).
 */
export function resolveReplyLanguage(
  currentLanguage: Language,
  customerMessage: string,
  isFirstCustomerReply: boolean,
): Language {
  if (!isFirstCustomerReply) {
    return currentLanguage;
  }
  if (/^\s*stop\s*$/i.test(customerMessage)) {
    return currentLanguage;
  }
  return detectLanguage(customerMessage);
}
