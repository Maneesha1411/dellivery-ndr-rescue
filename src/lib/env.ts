import { z } from "zod";

export const envSchema = z.object({
  DATABASE_URL: z.string().min(1),
  DIRECT_URL: z.string().min(1),
  TMS_BASE_URL: z.string().url().default("https://d2fx6o52qv8n2b.cloudfront.net"),
  TMS_API_KEY: z.string().min(1),
  GEMINI_API_KEY: z.string().min(1),
  LLM_MODEL: z.string().min(1).default("gemini-2.5-flash"),
  LLM_FALLBACK_MODEL: z.string().min(1).default("gemini-flash-lite-latest"),
  EVAL_HOOKS_ENABLED: z
    .string()
    .default("false")
    .transform((v) => v.toLowerCase() === "true"),
  CRON_SECRET: z.string().min(1),
  OPS_USERNAME: z.string().min(1),
  OPS_PASSWORD: z.string().min(1),
  INR_PER_USD: z.coerce.number().positive(),
  ENCRYPTION_KEY: z
    .string()
    .min(1)
    .refine((val) => Buffer.from(val, "base64").length === 32),
  REMINDER_AFTER_MIN: z.coerce.number().int().positive().default(30),
  HANDOFF_AFTER_MIN: z.coerce.number().int().positive().default(120),
  TICK_BUDGET_MS: z.coerce.number().int().positive().default(60000),
  GO_LIVE_AT: z
    .string()
    .optional()
    .transform((val) => {
      const trimmed = val?.trim();
      return trimmed ? trimmed : undefined;
    })
    .refine((val) => val === undefined || !Number.isNaN(Date.parse(val)), {
      message: "must be a valid date/timestamp",
    }),
});

export type Env = z.infer<typeof envSchema>;

/**
 * Validates environment variables with Zod and logs/throws only missing or invalid variable NAMES.
 */
export function validateEnv(
  source: Record<string, string | undefined> = process.env,
): Env {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const details = Array.from(
      new Set(
        parsed.error.issues.map((issue) => {
          const name = String(issue.path[0]);
          return name === "GO_LIVE_AT"
            ? `${name} (${issue.message})`
            : name;
        }),
      ),
    );
    const message = `Missing or invalid environment variables: ${details.join(", ")}`;
    console.error(message);
    throw new Error(message);
  }
  return parsed.data;
}

let cachedEnv: Env | undefined;

export function getEnv(): Env {
  if (!cachedEnv) {
    cachedEnv = validateEnv();
  }
  return cachedEnv;
}
