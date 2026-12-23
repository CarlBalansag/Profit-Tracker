-- Expenses: where it was bought and the store's order number.
ALTER TABLE "Expense" ADD COLUMN "vendor" TEXT,
ADD COLUMN "order_number" TEXT;

-- Commitments: what the deal and item were, kept after the deal ends.
ALTER TABLE "CashoutCommitment" ADD COLUMN "deal_name" TEXT,
ADD COLUMN "item_name" TEXT,
ADD COLUMN "item_upc" TEXT,
ADD COLUMN "item_model" TEXT,
ADD COLUMN "item_sku" TEXT,
ADD COLUMN "deal_notes" TEXT,
ADD COLUMN "item_asin" TEXT,
ADD COLUMN "unit_payout" DECIMAL(19,2);

-- Commitments made before this: the deal's name from the saved deal prices
-- (kept 90 days, so this is the last chance for some), and the item's name and
-- payout from the purchase and sale logged for it.
UPDATE "CashoutCommitment" c SET "deal_name" = (
  SELECT s."item_name" FROM "CashoutDealSnapshot" s
  WHERE s."user_id" = c."user_id" AND s."connection_id" = c."connection_id" AND s."external_deal_id" = c."external_deal_id"
  ORDER BY s."captured_at" DESC LIMIT 1
);
UPDATE "CashoutCommitment" c SET
  "item_name" = i."product_name",
  "unit_payout" = COALESCE(s."unit_price_decimal", ROUND(s."unit_price"::numeric, 2))
FROM "Sales" s JOIN "Inventory" i ON i."id" = s."inventory_id"
WHERE s."id" = c."sale_id";
-- A commitment with no purchase: named after another one for the same item.
UPDATE "CashoutCommitment" c SET "item_name" = o."item_name"
FROM (
  SELECT DISTINCT ON ("connection_id", "external_deal_id", "external_item_id")
    "connection_id", "external_deal_id", "external_item_id", "item_name"
  FROM "CashoutCommitment" WHERE "item_name" IS NOT NULL
  ORDER BY "connection_id", "external_deal_id", "external_item_id", "created_at" DESC
) o
WHERE c."item_name" IS NULL AND o."connection_id" = c."connection_id"
  AND o."external_deal_id" = c."external_deal_id" AND o."external_item_id" = c."external_item_id";

-- Expense categories saved as a label or another spelling become their code
-- (services/expenseCategories.js). Anything else is left as it is.
CREATE FUNCTION pg_temp.expense_category(value TEXT) RETURNS TEXT AS $$
  SELECT CASE regexp_replace(lower(value), '[^a-z0-9]+', '', 'g')
    WHEN 'creditcardfee' THEN 'CREDIT_CARD_FEE'
    WHEN 'membership' THEN 'MEMBERSHIP'
    WHEN 'shippingsupplies' THEN 'SHIPPING_SUPPLIES'
    WHEN 'software' THEN 'SOFTWARE'
    WHEN 'softwaretools' THEN 'SOFTWARE'
    WHEN 'proxy' THEN 'PROXY'
    WHEN 'proxies' THEN 'PROXY'
    WHEN 'proxyservice' THEN 'PROXY'
    WHEN 'proxyservices' THEN 'PROXY'
    WHEN 'other' THEN 'OTHER'
    WHEN 'platformfee' THEN 'PLATFORM_FEE'
    WHEN 'fee' THEN 'PLATFORM_FEE'
    WHEN 'fees' THEN 'PLATFORM_FEE'
    WHEN 'shipping' THEN 'SHIPPING'
    ELSE value
  END
$$ LANGUAGE SQL IMMUTABLE;
UPDATE "Expense" SET "category" = pg_temp.expense_category("category") WHERE "category" IS DISTINCT FROM pg_temp.expense_category("category");
UPDATE "RecurringExpense" SET "category" = pg_temp.expense_category("category") WHERE "category" IS DISTINCT FROM pg_temp.expense_category("category");
UPDATE "EmailMerchantRule" SET "category" = pg_temp.expense_category("category") WHERE "category" IS DISTINCT FROM pg_temp.expense_category("category");
