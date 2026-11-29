-- Goals of many types, each with one target and its own dates or a repeat.
ALTER TABLE "Goal"
  ADD COLUMN "name" TEXT,
  ADD COLUMN "target" DECIMAL(19,2),
  ADD COLUMN "repeat" TEXT,
  ADD COLUMN "start_date" TIMESTAMP(3),
  ADD COLUMN "end_date" TIMESTAMP(3),
  ADD COLUMN "payment_method_id" TEXT,
  ADD COLUMN "include_expenses" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "reward" TEXT,
  ADD COLUMN "reward_value" DECIMAL(19,2),
  ADD COLUMN "stock_days" INTEGER,
  ADD COLUMN "manual_progress" DECIMAL(19,2),
  ADD COLUMN "updated_at" TIMESTAMP(3);

CREATE INDEX "Goal_payment_method_id_idx" ON "Goal"("payment_method_id");

ALTER TABLE "Goal" ADD CONSTRAINT "Goal_payment_method_id_fkey"
  FOREIGN KEY ("payment_method_id") REFERENCES "PaymentMethod"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Every goal so far had up to three targets (7 days, 30 days, year to date).
-- Each target becomes its own repeating goal: 7 days -> weekly, 30 days ->
-- monthly, year to date -> yearly. The existing row keeps the monthly target
-- (or, without one, the weekly, else the yearly); the others are new rows.
-- unitsSold targets only have the Float column, so fall back to it.

-- Weekly copies, for goals that also have a monthly target.
INSERT INTO "Goal" ("id", "user_id", "metric", "target", "repeat", "active", "created_at")
SELECT gen_random_uuid()::text, "user_id", "metric",
       COALESCE("target_7d_decimal", "target_7d"::numeric), 'week', "active", "created_at"
FROM "Goal"
WHERE "target" IS NULL AND "repeat" IS NULL
  AND "target_7d" IS NOT NULL AND "target_30d" IS NOT NULL;

-- Yearly copies, for goals that also have a weekly or monthly target.
INSERT INTO "Goal" ("id", "user_id", "metric", "target", "repeat", "active", "created_at")
SELECT gen_random_uuid()::text, "user_id", "metric",
       COALESCE("target_ytd_decimal", "target_ytd"::numeric), 'year', "active", "created_at"
FROM "Goal"
WHERE "target" IS NULL AND "repeat" IS NULL
  AND "target_ytd" IS NOT NULL AND ("target_30d" IS NOT NULL OR "target_7d" IS NOT NULL);

-- The original rows (the copies above already have a target).
UPDATE "Goal" SET
  "target" = CASE
    WHEN "target_30d" IS NOT NULL THEN COALESCE("target_30d_decimal", "target_30d"::numeric)
    WHEN "target_7d" IS NOT NULL THEN COALESCE("target_7d_decimal", "target_7d"::numeric)
    ELSE COALESCE("target_ytd_decimal", "target_ytd"::numeric)
  END,
  "repeat" = CASE
    WHEN "target_30d" IS NOT NULL THEN 'month'
    WHEN "target_7d" IS NOT NULL THEN 'week'
    WHEN "target_ytd" IS NOT NULL THEN 'year'
    ELSE 'month'
  END
WHERE "target" IS NULL AND "repeat" IS NULL;
