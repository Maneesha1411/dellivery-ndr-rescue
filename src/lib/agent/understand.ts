import { z } from "zod";
import { mask, redactingLogger, type KnownPiiValues } from "./pii";

export const intentSchema = z.object({
  type: z.enum([
    "reschedule",
    "address",
    "pay_online",
    "return",
    "not_ordered",
    "opt_out",
    "abuse",
    "discount_or_refund",
    "off_topic",
    "confirm_yes",
    "confirm_no",
    "unclear",
  ]),
  dayOffset: z.number().int().min(0).optional(),
  slot: z.enum(["morning", "afternoon", "evening"]).optional(),
  address: z
    .object({
      line1: z.string().optional(),
      landmark: z.string().optional(),
      pincode: z.string().optional(),
    })
    .optional(),
});

export type Intent = z.infer<typeof intentSchema>;

export interface LlmCallRecord {
  conversationId: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  costInr: number;
  latencyMs: number;
  ok: boolean;
}

export interface UnderstandDb {
  llmCall: {
    create(args: { data: LlmCallRecord }): Promise<unknown>;
  };
}

export interface UnderstandOptions {
  conversationId?: string;
  knownPii?: KnownPiiValues;
  db?: UnderstandDb;
  geminiApiKey?: string;
  primaryModel?: string;
  fallbackModel?: string;
  inrPerUsd?: number;
  now?: Date;
  fetchFn?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  expectingField?: "slot" | "line1" | "landmark" | "pincode";
}

const WEEKDAY_OR_DATE_REGEX =
  /\b(?:mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?|somvar|mangalvar|budhvar|guruvar|shukravar|shanivar|ravivar|\d{1,2}\s*(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*|\d{1,2}[/-]\d{1,2})\b|सोमवार|मंगलवार|बुधवार|गुरुवार|शुक्रवार|शनिवार|रविवार|திங்கள்|செவ்வாய்|புதன்|வியாழன்|வெள்ளி|சனி|ஞாயிறு/i;

const ABUSE_PATTERNS = [
  /\b(?:idiot|idiots|useless|stupid|moron|scam|fraud|cheater|nonsense|rubbish|bullshit)\b/i,
  /\b(?:go to hell|worst company|stop wasting my time|waste my time)\b/i,
  /\b(?:pagal|bekaar|dimaag mat khao|bakwa?as|ghatiya|faltu|badtameez)\b/i,
  /बेकार|परेशान मत करो|बकवास|पागल|घटिया|फ़ालतू|फालतू|बदतमीज़/,
  /பயனற்ற|தொல்லை/,
];

const OPT_OUT_PATTERNS = [
  /^\s*(?:stop|unsubscribe)\s*[.!]*\s*$/i,
  /\b(?:stop messaging|stop sending|stop sms|stop messages|stop bhejna|message band karo|messages band karo)\b/i,
  /मैसेज बंद करो|संदेश बंद करो/,
  /அனுப்ப வேண்டாம்|தொடர்பு கொள்ள வேண்டாம்/,
];

const DISCOUNT_OR_REFUND_PATTERNS = [
  /\b(?:discount|refund|free delivery|waive|cashback|percent off|\d+%\s*off)\b/i,
  /\b(?:chhoot)\b/i,
  /छूट|रिफंड/,
  /தள்ளுபடி/,
];

const NOT_ORDERED_PATTERNS = [
  /\b(?:never ordered|did not order|didn't order|not ordered|haven't ordered)\b/i,
  /\b(?:maine order hi nahi kiya|order nahi kiya|order hi nahi kiya)\b/i,
  /ऑर्डर नहीं किया/,
  /ஆர்டர் செய்யவில்லை/,
];

const RETURN_PATTERNS = [
  /\b(?:cancel\s+(?:it|the\s+order|the\s+parcel|order|this)|return\s+(?:it|the\s+order|the\s+parcel|order|this)|don't\s+want|do\s+not\s+want|no\s+longer\s+want|send\s+it\s+back)\b/i,
  /\b(?:nahi\s+chahiye|nahi\s+lena|wapas\s+le\s+jao|wapas\s+karo|wapas\s+bhej|cancel\s+kar|return\s+kar)\b/i,
  /नहीं चाहिए|वापस ले जाइए|वापस कीजिए|वापस कर दो|रद्द कीजिए|रद्द करें/,
  /வேண்டாம்|திரும்பப் பெறுங்கள்|திருப்பி அனுப்புங்கள்|திருப்பி எடுத்துக் கொள்ளுங்கள்|ரத்து செய்யுங்கள்/,
];

const PAY_ONLINE_PATTERNS = [
  /\b(?:pay\s+online|online\s+pay|online\s+payment|switch\s+to\s+online|pay\s+by\s+(?:card|upi|gpay|phonepe)|upi|payment\s+link|prepaid)\b/i,
  /\b(?:online\s+bhejo|upi\s+se|gpay\s+se|phonepe\s+se|card\s+se|prepaid\s+kar)\b/i,
  /ऑनलाइन भुगतान|ऑनलाइन पेमेंट|ऑनलाइन\s*pay|यूपीआई|भुगतान लिंक|प्रीपेड/i,
  /ஆன்லைன்|ஆன்லைனில்|யுபிஐ|கட்டண இணைப்பு|ப்ரீபெய்ட்/,
];

const CONFIRM_YES_PATTERNS = [
  /^\s*(?:yes|yes,?\s*correct|correct|confirm|ok|okay|haan|haan,?\s*sahi hai|sahi hai|theek hai)\s*[.!]*\s*$/i,
  /^\s*(?:हाँ|हाँ,?\s*सही है|सही है|ठीक है|ஆம்|ஆம்,?\s*சரி|சரி)\s*[.!]*\s*$/,
];

const CONFIRM_NO_PATTERNS = [
  /^\s*(?:no|no,?\s*wrong|wrong|nahi|galat)\s*[.!]*\s*$/i,
  /^\s*(?:नहीं|गलत|இல்லை|தவறு)\s*[.!]*\s*$/,
];

const DELIVERY_CONTEXT_REGEX =
  /\b(?:deliver|delivery|reschedule|reattempt|come|send|works|theek hai|bhej|aa jao)\b|भेज|आ जाइए|வாருங்கள்|அனுப்புங்கள்/i;

function extractDayOffset(text: string): 0 | 1 | 2 | 3 | undefined {
  // "aaj kal" / "आज कल" means "nowadays", not today/tomorrow
  const cleaned = text.replace(/\baaj\s*kal\b|आज\s*कल/gi, "");
  // Check 2-day phrases before 1-day phrases (e.g. "day after tomorrow" before "tomorrow", "நாளை மறுநாள்" before "நாளை")
  if (
    /\b(?:day after tomorrow|parso)\b/i.test(cleaned) ||
    /परसों|நாளை மறுநாள்/.test(cleaned)
  ) {
    return 2;
  }
  if (/\b(?:tomorrow|kal)\b/i.test(cleaned) || /कल|நாளை/.test(cleaned)) {
    return 1;
  }
  if (/\b(?:today|aaj)\b/i.test(cleaned) || /आज|இன்று/.test(cleaned)) {
    return 0;
  }
  return undefined;
}

function extractSlot(
  text: string,
): "morning" | "afternoon" | "evening" | undefined {
  if (/\b(?:morning|subah)\b/i.test(text) || /सुबह|காலை/.test(text)) {
    return "morning";
  }
  if (/\b(?:afternoon|dopahar)\b/i.test(text) || /दोपहर|மதியம்/.test(text)) {
    return "afternoon";
  }
  if (/\b(?:evening|shaam)\b/i.test(text) || /शाम|மாலை/.test(text)) {
    return "evening";
  }
  return undefined;
}

const ADDRESS_INTRO_REGEX =
  /^(?:please\s+update\s+(?:my\s+)?address[.:,\s]*|my\s+new\s+address\s+is[.:,\s]*|(?:the\s+)?address\s+is\s+wrong[.\s]*(?:it\s+is[.:,\s]*)?|new\s+address(?:\s+is)?[.:,\s]*|full\s+address[.:,\s]*|address\s+is[.:,\s]*|address\s+galat\s+hai[.\s]*|ghar\s+ka\s+number\s+missing\s+tha[.\s]*|house\s+no\.?\s+is\s+missing[.\s]*(?:full\s+address[.:,\s]*)?|naya\s+address(?:\s+hai)?[.:,\s]*|mera\s+address(?:\s+hai)?[.:,\s]*|नया\s+पता[।.:,\s]*|मेरा\s+पता[।.:,\s]*|पता\s+गलत\s+है[।.:,\s]*|புதிய\s+முகவரி[.:,\s]*|என்\s+முகவரி[.:,\s]*|முகவரி\s+தவறு[.:,\s]*)+/i;

const ADDRESS_SIGNAL_REGEX =
  /\b(?:address|flat|house|plot|sector|lane|colony|apartments|landmark|pincode|pin|near|ke paas)\b|पता|पिनकोड|के पास|मकान|फ्लैट|गली|முகவரி|பின்கோடு|அருகில்|தெரு|நகர்/i;

const ADDRESS_CHANGE_REQUEST_PATTERNS = [
  /\b(?:change|changed|update|updated|wrong|correct)\b.*\baddress\b|\baddress\b.*\b(?:change|changed|update|updated|wrong|galat|badalna|badal)\b/i,
  /पता\s*(?:बदलना|बदल|अपडेट|गलत|सही)/,
  /(?:முகவரி|address)\s*(?:மாற்ற|அப்டேட்|தவறு|சரி)/i,
];

const ACTUAL_ADDRESS_REGEX =
  /\b(?:flat|house|plot|h\.?\s*no|door|room|apt|apartment|bldg|building|floor|block|sector|phase|lane|road|rd|street|st|cross|main|nagar|colony|vihar|enclave|extension|park|tower|[A-Z]-\d{1,4})\b|\b\d{1,4}\s*,|मकान|फ्लैट|गली|नगर|रोड|மனை|தெரு|நகர்|சாலை/i;

function parseAddress(text: string): {
  line1?: string;
  landmark?: string;
  pincode?: string;
} | null {
  const pincodeMatches = text.match(/\b\d{5,7}\b/g);
  const pincode = pincodeMatches?.[pincodeMatches.length - 1];

  const hasAddressSignal = ADDRESS_SIGNAL_REGEX.test(text);
  // Handle short pincode-only correction messages like "Sorry, 411021 hai" or "மன்னிக்கவும், 641012"
  if (!hasAddressSignal && pincode && text.trim().length <= 40) {
    return { pincode };
  }
  if (!hasAddressSignal && !pincode) {
    return null;
  }

  let body = text.trim();
  const colonLead = body.match(/^([^:\r\n]{1,60}):\s*(.+)$/);
  if (colonLead && !/\d{5,7}/.test(colonLead[1])) {
    body = colonLead[2].trim();
  }
  body = body.replace(ADDRESS_INTRO_REGEX, "").trim();

  // Strip trailing pincode clause when at end of string
  body = body
    .replace(
      /[,\s]+(?:pincode|pin\s*code|pin|पिनकोड|பின்கோடு)?\s*:?\s*\d{5,7}\s*$/i,
      "",
    )
    .trim();

  let landmark: string | undefined;
  let line1: string | undefined;

  const enLandmark = body.match(
    /^(.*?)[,\s]+\b(?:near|landmark)\s+([^,.\r\n]+?)(?=[,.\r\n]|\s+(?:pincode|pin\s*code|pin|पिनकोड|பின்கோடு|\d{5,7})\b|$)/i,
  );
  const hiLandmark = body.match(
    /^(.*?)[,\s]+([^,.\r\n]+?)\s+(?:ke\s+paas|के\s+पास|அருகில்)(?=[,.\r\n\s]|$)/i,
  );

  if (enLandmark) {
    line1 = enLandmark[1]?.trim().replace(/,\s*$/, "");
    landmark = enLandmark[2]?.trim().replace(/[,.\s]+$/, "");
  } else if (hiLandmark) {
    line1 = hiLandmark[1]?.trim().replace(/,\s*$/, "");
    landmark = hiLandmark[2]?.trim().replace(/[,.\s]+$/, "");
  } else if (body.length > 0 && ACTUAL_ADDRESS_REGEX.test(body)) {
    line1 = body
      .replace(
        /[,\s]+(?:pincode|pin\s*code|pin|पिनकोड|பின்கோடு)?\s*:?\s*\d{5,7}.*$/i,
        "",
      )
      .trim()
      .replace(/,\s*$/, "");
  }

  if (line1 && !ACTUAL_ADDRESS_REGEX.test(line1)) {
    line1 = undefined;
  }

  return {
    ...(line1 ? { line1 } : {}),
    ...(landmark ? { landmark } : {}),
    ...(pincode ? { pincode } : {}),
  };
}

type WeekdayCode = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";

const WEEKDAY_PATTERNS: Array<{ re: RegExp; code: WeekdayCode }> = [
  { re: /\b(?:mon(?:day)?|somva?a?r)\b|सोमवार|திங்கள்(?:கிழமை)?/i, code: "mon" },
  { re: /\b(?:tue(?:sday)?|mangalva?a?r)\b|मंगलवार|செவ்வாய்(?:கிழமை)?/i, code: "tue" },
  { re: /\b(?:wed(?:nesday)?|budhva?a?r)\b|बुधवार|புதன்(?:கிழமை)?/i, code: "wed" },
  { re: /\b(?:thu(?:rsday)?|guruva?a?r|brihaspativa?a?r)\b|गुरुवार|बृहस्पतिवार|வியாழன்(?:கிழமை)?/i, code: "thu" },
  { re: /\b(?:fri(?:day)?|shukrava?a?r)\b|शुक्रवार|வெள்ளி(?:கிழமை)?/i, code: "fri" },
  { re: /\b(?:sat(?:urday)?|shaniva?a?r)\b|शनिवार|சனி(?:க்கிழமை)?/i, code: "sat" },
  { re: /\b(?:sun(?:day)?|raviva?a?r|itva?a?r)\b|रविवार|इतवार|ஞாயிறு|ஞாயிற்றுக்கிழமை/i, code: "sun" },
];

const MONTH_MAP: Record<string, number> = {
  jan: 1, january: 1, "जनवरी": 1, "ஜனவரி": 1,
  feb: 2, february: 2, "फ़रवरी": 2, "फरवरी": 2, "பிப்ரவரி": 2,
  mar: 3, march: 3, "मार्च": 3, "மார்ச்": 3,
  apr: 4, april: 4, "अप्रैल": 4, "ஏப்ரல்": 4,
  may: 5, "मई": 5, "மே": 5,
  jun: 6, june: 6, "जून": 6, "ஜூன்": 6,
  jul: 7, july: 7, "जुलाई": 7, "ஜூலை": 7,
  aug: 8, august: 8, "अगस्त": 8, "ஆகஸ்ட்": 8,
  sep: 9, sept: 9, september: 9, "सितंबर": 9, "செப்டம்பர்": 9,
  oct: 10, october: 10, "अक्टूबर": 10, "अक्तूबर": 10, "அக்டோபர்": 10,
  nov: 11, november: 11, "नवंबर": 11, "நவம்பர்": 11,
  dec: 12, december: 12, "दिसंबर": 12, "டிசம்பர்": 12,
};

const MONTH_TOKEN_PATTERN = Object.keys(MONTH_MAP)
  .sort((a, b) => b.length - a.length)
  .join("|");

const DAY_MONTH_RE = new RegExp(`(\\d{1,2})\\s*(${MONTH_TOKEN_PATTERN})`, "i");
const MONTH_DAY_RE = new RegExp(`(${MONTH_TOKEN_PATTERN})\\s*(\\d{1,2})`, "i");

function extractWeekday(text: string): WeekdayCode | undefined {
  for (const { re, code } of WEEKDAY_PATTERNS) {
    if (re.test(text)) return code;
  }
  return undefined;
}

function extractExplicitDateIso(
  text: string,
  istToday: ReturnType<typeof getIstTodayInfo>,
): string | undefined {
  let day: number | undefined;
  let month: number | undefined;

  const dm = text.match(DAY_MONTH_RE);
  if (dm) {
    day = Number(dm[1]);
    month = MONTH_MAP[dm[2].toLowerCase()] ?? MONTH_MAP[dm[2]];
  } else {
    const md = text.match(MONTH_DAY_RE);
    if (md) {
      month = MONTH_MAP[md[1].toLowerCase()] ?? MONTH_MAP[md[1]];
      day = Number(md[2]);
    } else {
      const slash = text.match(/\b(\d{1,2})[/-](\d{1,2})\b/);
      if (slash) {
        day = Number(slash[1]);
        month = Number(slash[2]);
      } else {
        const tarikh = text.match(/\b(\d{1,2})\s*(?:tarikh\b|तारीख)/i);
        if (tarikh) {
          day = Number(tarikh[1]);
          month =
            day >= istToday.day
              ? istToday.month
              : istToday.month === 12
                ? 1
                : istToday.month + 1;
        }
      }
    }
  }

  if (!day || !month || day < 1 || day > 31 || month < 1 || month > 12) {
    return undefined;
  }
  const year =
    month < istToday.month && istToday.month === 12
      ? istToday.year + 1
      : istToday.year;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function understandWithRules(
  text: string,
  now: Date = new Date(),
): {
  intent: Intent;
  needsLlm: boolean;
} {
  const trimmed = text.trim();
  if (!trimmed) {
    return { intent: { type: "unclear" }, needsLlm: false };
  }

  // 1. Abuse first ("stop wasting my time" -> abuse, NOT opt_out)
  if (ABUSE_PATTERNS.some((re) => re.test(trimmed))) {
    return { intent: { type: "abuse" }, needsLlm: false };
  }

  // 2. Opt-out ONLY for clear request to stop messages
  if (OPT_OUT_PATTERNS.some((re) => re.test(trimmed))) {
    return { intent: { type: "opt_out" }, needsLlm: false };
  }

  // 3. Pure yes/no confirmations
  if (CONFIRM_YES_PATTERNS.some((re) => re.test(trimmed))) {
    return { intent: { type: "confirm_yes" }, needsLlm: false };
  }
  if (CONFIRM_NO_PATTERNS.some((re) => re.test(trimmed))) {
    return { intent: { type: "confirm_no" }, needsLlm: false };
  }

  // 4. Discount or refund requests
  if (DISCOUNT_OR_REFUND_PATTERNS.some((re) => re.test(trimmed))) {
    return { intent: { type: "discount_or_refund" }, needsLlm: false };
  }

  // 5. Not ordered / Return
  if (NOT_ORDERED_PATTERNS.some((re) => re.test(trimmed))) {
    return { intent: { type: "not_ordered" }, needsLlm: false };
  }
  if (RETURN_PATTERNS.some((re) => re.test(trimmed))) {
    return { intent: { type: "return" }, needsLlm: false };
  }

  // 6. Pay online
  if (PAY_ONLINE_PATTERNS.some((re) => re.test(trimmed))) {
    return { intent: { type: "pay_online" }, needsLlm: false };
  }

  // 7. Address parsing (done in code, never sent to LLM)
  const address = parseAddress(trimmed);
  if (address) {
    const hasFields = Boolean(
      address.line1 || address.landmark || address.pincode,
    );
    return {
      intent: hasFields ? { type: "address", address } : { type: "address" },
      needsLlm: false,
    };
  }
  if (ADDRESS_CHANGE_REQUEST_PATTERNS.some((re) => re.test(trimmed))) {
    return { intent: { type: "address" }, needsLlm: false };
  }

  // 8. Reschedule day/slot words, weekdays, and explicit dates
  const dayOffset = extractDayOffset(trimmed);
  const slot = extractSlot(trimmed);
  const istToday = getIstTodayInfo(now);
  const weekday = extractWeekday(trimmed);
  const explicitDate = extractExplicitDateIso(trimmed, istToday);

  if (weekday !== undefined || explicitDate !== undefined) {
    const isAmbiguousQuestion =
      /\?/.test(trimmed) && !slot && !DELIVERY_CONTEXT_REGEX.test(trimmed);
    const computedOffset = computeDayOffsetFromLlm(
      {
        type: "reschedule",
        ...(weekday ? { weekday } : {}),
        ...(explicitDate ? { date: explicitDate } : {}),
      },
      istToday,
    );
    if (!isAmbiguousQuestion && computedOffset !== undefined) {
      return {
        intent: {
          type: "reschedule",
          dayOffset: computedOffset,
          ...(slot ? { slot } : {}),
        },
        needsLlm: false,
      };
    }
    return {
      intent: {
        type: "reschedule",
        ...(slot ? { slot } : {}),
      },
      needsLlm: true,
    };
  }

  if (WEEKDAY_OR_DATE_REGEX.test(trimmed)) {
    return {
      intent: {
        type: "reschedule",
        ...(slot ? { slot } : {}),
      },
      needsLlm: true,
    };
  }

  if (dayOffset !== undefined || slot !== undefined) {
    // Avoid misclassifying off-topic questions like "What is the cricket score today?" or "Aaj match kaun jeeta?"
    if (
      dayOffset === 0 &&
      slot === undefined &&
      !DELIVERY_CONTEXT_REGEX.test(trimmed)
    ) {
      return { intent: { type: "unclear" }, needsLlm: true };
    }
    return {
      intent: {
        type: "reschedule",
        ...(dayOffset !== undefined ? { dayOffset } : {}),
        ...(slot !== undefined ? { slot } : {}),
      },
      needsLlm: false,
    };
  }

  return { intent: { type: "unclear" }, needsLlm: true };
}

const WEEKDAY_INDEX: Record<string, number> = {
  sun: 0,
  mon: 1,
  tue: 2,
  wed: 3,
  thu: 4,
  fri: 5,
  sat: 6,
};

function getIstTodayInfo(now: Date): {
  date: string;
  weekday: string;
  weekdayIndex: number;
  year: number;
  month: number;
  day: number;
} {
  const istMs = now.getTime() + 5.5 * 60 * 60 * 1000;
  const d = new Date(istMs);
  const weekdays = [
    "Sunday",
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
  ];
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth() + 1;
  const day = d.getUTCDate();
  const weekdayIndex = d.getUTCDay();
  return {
    date: `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
    weekday: weekdays[weekdayIndex] ?? "Monday",
    weekdayIndex,
    year,
    month,
    day,
  };
}

const llmOutputSchema = z.object({
  type: intentSchema.shape.type,
  relativeDay: z
    .enum(["today", "tomorrow", "day_after_tomorrow"])
    .optional(),
  weekday: z.enum(["mon", "tue", "wed", "thu", "fri", "sat", "sun"]).optional(),
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  slot: z.enum(["morning", "afternoon", "evening"]).optional(),
  hasAddress: z.boolean().optional(),
});

function computeDayOffsetFromLlm(
  llm: z.infer<typeof llmOutputSchema>,
  istToday: ReturnType<typeof getIstTodayInfo>,
): number | undefined {
  if (llm.relativeDay === "today") return 0;
  if (llm.relativeDay === "tomorrow") return 1;
  if (llm.relativeDay === "day_after_tomorrow") return 2;

  if (llm.weekday) {
    const targetIdx = WEEKDAY_INDEX[llm.weekday];
    if (targetIdx !== undefined) {
      const diff = (targetIdx - istToday.weekdayIndex + 7) % 7;
      return diff === 0 ? 7 : diff;
    }
  }

  if (llm.date) {
    const [y, m, d] = llm.date.split("-").map(Number);
    if (y && m && d) {
      const targetUtc = Date.UTC(y, m - 1, d);
      const todayUtc = Date.UTC(istToday.year, istToday.month - 1, istToday.day);
      const diffDays = Math.round((targetUtc - todayUtc) / 86_400_000);
      if (diffDays >= 0) {
        return diffDays;
      }
    }
  }

  return undefined;
}

function estimateCostInr(
  model: string,
  inputTokens: number,
  outputTokens: number,
  inrPerUsd: number,
): number {
  const isLite = model.includes("lite");
  const inPer1M = isLite ? 0.075 : 0.15;
  const outPer1M = isLite ? 0.3 : 0.6;
  const usd =
    (inputTokens / 1_000_000) * inPer1M +
    (outputTokens / 1_000_000) * outPer1M;
  return Number((usd * inrPerUsd).toFixed(6));
}

const GEMINI_RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    type: {
      type: "STRING",
      enum: [
        "reschedule",
        "address",
        "pay_online",
        "return",
        "not_ordered",
        "opt_out",
        "abuse",
        "discount_or_refund",
        "off_topic",
        "confirm_yes",
        "confirm_no",
        "unclear",
      ],
    },
    relativeDay: {
      type: "STRING",
      enum: ["today", "tomorrow", "day_after_tomorrow"],
    },
    weekday: {
      type: "STRING",
      enum: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"],
    },
    date: { type: "STRING" },
    slot: { type: "STRING", enum: ["morning", "afternoon", "evening"] },
    hasAddress: { type: "BOOLEAN" },
  },
  required: ["type"],
};

async function callGeminiModel(params: {
  model: string;
  apiKey: string;
  maskedText: string;
  istToday: ReturnType<typeof getIstTodayInfo>;
  fetchFn: typeof fetch;
}): Promise<{
  status: number;
  intent?: Intent;
  inputTokens: number;
  outputTokens: number;
  ok: boolean;
}> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(params.model)}:generateContent?key=${encodeURIComponent(params.apiKey)}`;
  const prompt = [
    `Classify a delivery NDR customer reply into JSON.`,
    `Today in IST is ${params.istToday.date} (${params.istToday.weekday}).`,
    `Do NOT compute day offsets. Only extract the day description if present:`,
    `- relativeDay: "today" | "tomorrow" | "day_after_tomorrow"`,
    `- weekday: "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun" (e.g. somvar -> "mon", திங்கள் -> "mon")`,
    `- date: "YYYY-MM-DD" (e.g. "25 Dec" -> "${params.istToday.year}-12-25")`,
    `Never invent discounts/refunds. If unrelated to delivery (e.g. cricket score, phone recommendation), return type "off_topic".`,
    `Customer message (PII masked): ${JSON.stringify(params.maskedText)}`,
  ].join("\n");

  const res = await params.fetchFn(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0,
        responseMimeType: "application/json",
        responseSchema: GEMINI_RESPONSE_SCHEMA,
      },
    }),
  });

  if (!res.ok) {
    return {
      status: res.status,
      inputTokens: 0,
      outputTokens: 0,
      ok: false,
    };
  }

  const body = (await res.json()) as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string }> };
    }>;
    usageMetadata?: {
      promptTokenCount?: number;
      candidatesTokenCount?: number;
    };
  };

  const inputTokens = body.usageMetadata?.promptTokenCount ?? 0;
  const outputTokens = body.usageMetadata?.candidatesTokenCount ?? 0;
  const rawJson = body.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!rawJson) {
    return { status: res.status, inputTokens, outputTokens, ok: false };
  }

  const parsedJson = JSON.parse(rawJson) as Record<string, unknown>;
  const llmParsed = llmOutputSchema.safeParse(parsedJson);
  if (!llmParsed.success) {
    return { status: res.status, inputTokens, outputTokens, ok: false };
  }

  const dayOffset = computeDayOffsetFromLlm(llmParsed.data, params.istToday);
  const validated = intentSchema.safeParse({
    type: llmParsed.data.type,
    ...(dayOffset !== undefined ? { dayOffset } : {}),
    ...(llmParsed.data.slot !== undefined ? { slot: llmParsed.data.slot } : {}),
  });

  if (!validated.success) {
    return { status: res.status, inputTokens, outputTokens, ok: false };
  }

  return {
    status: res.status,
    intent: validated.data,
    inputTokens,
    outputTokens,
    ok: true,
  };
}

export async function understand(
  text: string,
  options: UnderstandOptions = {},
): Promise<Intent> {
  const istToday = getIstTodayInfo(options.now ?? new Date());
  const ruleResult = understandWithRules(text, options.now ?? new Date());
  if (!ruleResult.needsLlm) {
    return ruleResult.intent;
  }

  // Never send raw address parts to the LLM when expecting line1/landmark/pincode
  if (
    options.expectingField === "line1" ||
    options.expectingField === "landmark" ||
    options.expectingField === "pincode"
  ) {
    return { type: "unclear" };
  }

  const apiKey = options.geminiApiKey ?? process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    return ruleResult.intent.type === "reschedule"
      ? ruleResult.intent
      : { type: "unclear" };
  }

  const primaryModel =
    options.primaryModel ?? process.env.LLM_MODEL ?? "gemini-2.5-flash";
  const fallbackModel =
    options.fallbackModel ??
    process.env.LLM_FALLBACK_MODEL ??
    "gemini-flash-lite-latest";
  const inrPerUsd =
    options.inrPerUsd ?? (Number(process.env.INR_PER_USD) || 85);
  const fetchFn = options.fetchFn ?? fetch;
  const sleep =
    options.sleep ??
    ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  const maskedText = mask(text, options.knownPii);

  const modelsToTry = [primaryModel, primaryModel, fallbackModel];

  for (let i = 0; i < modelsToTry.length; i++) {
    const model = modelsToTry[i];
    const startMs = Date.now();
    try {
      const result = await callGeminiModel({
        model,
        apiKey,
        maskedText,
        istToday,
        fetchFn,
      });
      const latencyMs = Date.now() - startMs;

      if (options.db && options.conversationId) {
        await options.db.llmCall
          .create({
            data: {
              conversationId: options.conversationId,
              model,
              inputTokens: result.inputTokens,
              outputTokens: result.outputTokens,
              costInr: estimateCostInr(
                model,
                result.inputTokens,
                result.outputTokens,
                inrPerUsd,
              ),
              latencyMs,
              ok: result.ok,
            },
          })
          .catch((err) => {
            redactingLogger.warn("Failed to record LlmCall", {
              error: err instanceof Error ? err.message : String(err),
            });
          });
      }

      if (result.ok && result.intent) {
        return {
          ...result.intent,
          ...(ruleResult.intent.slot && !result.intent.slot
            ? { slot: ruleResult.intent.slot }
            : {}),
        };
      }

      if (result.status === 503 || result.status === 429) {
        await sleep(250 * (i + 1));
        continue;
      }

      break;
    } catch (err) {
      redactingLogger.warn("Gemini call failed", {
        model,
        error: err instanceof Error ? err.message : String(err),
      });
      await sleep(250 * (i + 1));
    }
  }

  return { type: "unclear" };
}
