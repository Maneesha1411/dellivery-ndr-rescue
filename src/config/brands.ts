// Production config allows all outcomes unless the client brief specifies a restriction; restrictions are demonstrated in tests.
import { z } from "zod";

export const ALLOWED_OUTCOMES = [
  "reattempt",
  "address",
  "prepaid",
  "rto",
] as const;

export type BrandOutcome = (typeof ALLOWED_OUTCOMES)[number];

export const brandConfigSchema = z.object({
  displayName: z.string().min(1),
  supportContact: z
    .string()
    .min(1)
    .refine(
      (v) => /\.example\b|example\.com\b/i.test(v),
      "supportContact must use an example.com or .example contact",
    ),
  allowedOutcomes: z.array(z.enum(ALLOWED_OUTCOMES)).min(1),
  maxReattemptDays: z.number().int().min(1).max(3).default(3),
  reminderAfterMin: z.number().int().positive().optional(),
  handoffAfterMin: z.number().int().positive().optional(),
});

export type BrandConfig = z.infer<typeof brandConfigSchema>;

const RAW_BRAND_CONFIGS: Record<string, z.input<typeof brandConfigSchema>> = {
  default: {
    displayName: "Dellivery Support",
    supportContact: "Dellivery Care, support@dellivery.example",
    allowedOutcomes: ["reattempt", "address", "prepaid", "rto"],
    maxReattemptDays: 3,
  },
  Bewakoof: {
    displayName: "Bewakoof",
    supportContact: "Bewakoof Care, care@bewakoof.example",
    allowedOutcomes: ["reattempt", "address", "prepaid", "rto"],
    maxReattemptDays: 3,
  },
  "Bombay Shaving Co": {
    displayName: "Bombay Shaving Co",
    supportContact: "Bombay Shaving Co Care, support@bombayshaving.example",
    allowedOutcomes: ["reattempt", "address", "prepaid", "rto"],
    maxReattemptDays: 3,
  },
  "Lenskart Lite": {
    displayName: "Lenskart Lite",
    supportContact: "Lenskart Lite Support, help@lenskartlite.example",
    allowedOutcomes: ["reattempt", "address", "prepaid", "rto"],
    maxReattemptDays: 3,
  },
  Mamaearth: {
    displayName: "Mamaearth",
    supportContact: "Mamaearth Care, care@mamaearth.example",
    allowedOutcomes: ["reattempt", "address", "prepaid", "rto"],
    maxReattemptDays: 3,
  },
  Plum: {
    displayName: "Plum",
    supportContact: "Plum Goodness Care, care@plumgoodness.example",
    allowedOutcomes: ["reattempt", "address", "prepaid", "rto"],
    maxReattemptDays: 3,
  },
  Snitch: {
    displayName: "Snitch",
    supportContact: "Snitch Support, support@snitch.example",
    allowedOutcomes: ["reattempt", "address", "prepaid", "rto"],
    maxReattemptDays: 3,
  },
  "Sugar Cosmetics": {
    displayName: "Sugar Cosmetics",
    supportContact: "Sugar Care, care@sugarcosmetics.example",
    allowedOutcomes: ["reattempt", "address", "prepaid", "rto"],
    maxReattemptDays: 3,
  },
  "The Souled Store": {
    displayName: "The Souled Store",
    supportContact: "Souled Store Care, care@thesouledstore.example",
    allowedOutcomes: ["reattempt", "address", "prepaid", "rto"],
    maxReattemptDays: 3,
  },
  Wakefit: {
    displayName: "Wakefit",
    supportContact: "Wakefit Support, support@wakefit.example",
    allowedOutcomes: ["reattempt", "address", "prepaid", "rto"],
    maxReattemptDays: 3,
  },
  boAt: {
    displayName: "boAt",
    supportContact: "boAt Lifestyle Care, care@boat-lifestyle.example",
    allowedOutcomes: ["reattempt", "address", "prepaid", "rto"],
    maxReattemptDays: 3,
  },
};

export function validateBrandConfigs(
  raw: Record<string, z.input<typeof brandConfigSchema>>,
): Record<string, BrandConfig> {
  if (!raw.default) {
    throw new Error('Invalid brand config for "default" (missing): default entry is required');
  }
  const validated: Record<string, BrandConfig> = {};
  for (const [brandKey, entry] of Object.entries(raw)) {
    const parsed = brandConfigSchema.safeParse(entry);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const field = issue?.path?.length ? issue.path.join(".") : "config";
      throw new Error(
        `Invalid brand config for "${brandKey}" (${field}): ${issue?.message ?? "validation failed"}`,
      );
    }
    validated[brandKey] = parsed.data;
  }
  return validated;
}

export const BRAND_CONFIGS: Record<string, BrandConfig> =
  validateBrandConfigs(RAW_BRAND_CONFIGS);

export function getBrandConfig(brand: string | null | undefined): BrandConfig {
  if (!brand) return BRAND_CONFIGS.default;
  const direct = BRAND_CONFIGS[brand];
  if (direct) return direct;
  const normalized = brand.trim().toLowerCase();
  for (const [key, cfg] of Object.entries(BRAND_CONFIGS)) {
    if (
      key.toLowerCase() === normalized ||
      cfg.displayName.toLowerCase() === normalized
    ) {
      return cfg;
    }
  }
  return BRAND_CONFIGS.default;
}

export function getAllBrandConfigs(): Array<{ key: string; config: BrandConfig }> {
  return Object.entries(BRAND_CONFIGS).map(([key, config]) => ({
    key,
    config,
  }));
}
