-- Ensure rate_limit_buckets.tokens stores fractional token counts (DOUBLE PRECISION)
ALTER TABLE "rate_limit_buckets"
  ALTER COLUMN "tokens" TYPE DOUBLE PRECISION USING "tokens"::DOUBLE PRECISION;
