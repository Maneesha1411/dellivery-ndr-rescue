export interface KnownPiiValues {
  name?: string | null;
  phone?: string | null;
  addressLine1?: string | null;
  landmark?: string | null;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const PHONE_REGEX =
  /(?<![A-Za-z0-9])(?:(?:\+?91[\s-]*|0[\s-]*)?[6-9](?:[\s-]?\d){9}|\d{10})(?![A-Za-z0-9])/g;
const PINCODE_REGEX = /\b[1-9]\d{5}\b/g;
const UNIT_CODE_REGEX = /\b[A-Z]-\d{1,4}\b/g;
const ADDRESS_PHRASE_REGEX =
  /\b(?:Flat|House|Plot|H\.?\s*No\.?|Door\s*No\.?|Room|Apt|Apartment|Bldg|Building|Floor|Block|Sector|Phase|Lane|Road|Rd|Street|St|Cross|Main|Nagar|Colony|Vihar|Enclave|Extension|Extn)\s*(?:No\.?\s*)?[-:#]?\s*[A-Za-z0-9/-]{1,12}(?:\s*,\s*[A-Za-z0-9\s-]{2,30})?/gi;

/**
 * Masks PII (phones, names, house/flat/plot numbers, full addresses) while
 * replacing 6-digit pincodes with [PINCODE].
 */
export function mask(text: string, knownValues?: KnownPiiValues): string {
  let result = text;

  // 1. Mask known phone
  if (knownValues?.phone) {
    const raw = knownValues.phone.trim();
    if (raw.length > 0) {
      result = result.replace(new RegExp(escapeRegExp(raw), "gi"), "[PHONE]");
    }
    const digits = raw.replace(/\D/g, "");
    if (digits.length >= 10) {
      const last10 = digits.slice(-10);
      result = result.replace(
        new RegExp(escapeRegExp(last10), "g"),
        "[PHONE]",
      );
    }
  }

  // 2. Mask known address line1 and landmark
  for (const addr of [knownValues?.addressLine1, knownValues?.landmark]) {
    const trimmed = addr?.trim();
    if (trimmed && trimmed.length >= 3) {
      result = result.replace(
        new RegExp(escapeRegExp(trimmed), "gi"),
        "[ADDRESS]",
      );
    }
  }

  // 3. Mask known customer name (full name and >=3-char parts)
  if (knownValues?.name) {
    const fullName = knownValues.name.trim();
    if (fullName.length >= 2) {
      result = result.replace(
        new RegExp(escapeRegExp(fullName), "gi"),
        "[NAME]",
      );
      const parts = fullName.split(/\s+/).filter((p) => p.length >= 3);
      for (const part of parts) {
        result = result.replace(
          new RegExp(`\\b${escapeRegExp(part)}\\b`, "gi"),
          "[NAME]",
        );
      }
    }
  }

  // 4. Mask pattern-based 10-digit phone numbers
  result = result.replace(PHONE_REGEX, "[PHONE]");

  // 5. Mask 6-digit pincodes as [PINCODE]
  result = result.replace(PINCODE_REGEX, "[PINCODE]");

  // 6. Mask house/flat/plot numbers and address phrases
  result = result.replace(ADDRESS_PHRASE_REGEX, "[ADDRESS]");
  result = result.replace(UNIT_CODE_REGEX, "[ADDRESS]");

  return result;
}

const SENSITIVE_KEY_REGEX =
  /^(?:apikey|api_key|authorization|token|secret|password|phone|customername|customer_name|address|addressline1|line1|landmark|encryptedkey)$/i;

function redactValue(value: unknown, key?: string): unknown {
  if (key && SENSITIVE_KEY_REGEX.test(key)) {
    return "[REDACTED]";
  }
  if (typeof value === "string") {
    return mask(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item));
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = redactValue(v, k);
    }
    return out;
  }
  return value;
}

export const redactingLogger = {
  info(message: string, meta?: unknown): void {
    if (meta !== undefined) {
      console.info(mask(message), redactValue(meta));
    } else {
      console.info(mask(message));
    }
  },
  warn(message: string, meta?: unknown): void {
    if (meta !== undefined) {
      console.warn(mask(message), redactValue(meta));
    } else {
      console.warn(mask(message));
    }
  },
  error(message: string, meta?: unknown): void {
    if (meta !== undefined) {
      console.error(mask(message), redactValue(meta));
    } else {
      console.error(mask(message));
    }
  },
};
