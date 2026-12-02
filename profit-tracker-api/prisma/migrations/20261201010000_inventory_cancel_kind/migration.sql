-- How a purchase cancel was settled: 'not_charged' (left out of every money
-- total and stock) or 'refunded' (charged, then refunded; its refund rows net
-- it). Existing cancels from the Cancel action are settled here: one with a
-- store refund was charged, one without was not. Either way a cancel holds no
-- stock. A cancel that a sale still holds units of (anything not voided,
-- cancelled or returned -- a disputed sale can be won and count again) is left
-- NULL for the owner's review list.
ALTER TABLE "Inventory" ADD COLUMN "cancel_kind" TEXT;

UPDATE "Inventory" i SET "cancel_kind" = 'refunded', "qty_on_hand" = 0
WHERE i."cancelled_at" IS NOT NULL
  AND EXISTS (SELECT 1 FROM "Refund" r WHERE r."inventory_id" = i."id")
  AND NOT EXISTS (
    SELECT 1 FROM "Sales" s
    WHERE s."inventory_id" = i."id"
      AND s."voided_at" IS NULL
      AND s."quantity" - COALESCE(s."refunded_qty", 0) - COALESCE(s."restored_qty", 0) > 0
      AND UPPER(COALESCE(s."status", '')) NOT IN ('CANCELLED', 'RETURNED')
      AND UPPER(COALESCE(s."workflow_status", '')) NOT IN ('CANCELLED', 'RETURNED')
  );

UPDATE "Inventory" i SET "cancel_kind" = 'not_charged', "qty_on_hand" = 0
WHERE i."cancelled_at" IS NOT NULL
  AND i."cancel_kind" IS NULL
  AND NOT EXISTS (SELECT 1 FROM "Refund" r WHERE r."inventory_id" = i."id")
  AND NOT EXISTS (
    SELECT 1 FROM "Sales" s
    WHERE s."inventory_id" = i."id"
      AND s."voided_at" IS NULL
      AND s."quantity" - COALESCE(s."refunded_qty", 0) - COALESCE(s."restored_qty", 0) > 0
      AND UPPER(COALESCE(s."status", '')) NOT IN ('CANCELLED', 'RETURNED')
      AND UPPER(COALESCE(s."workflow_status", '')) NOT IN ('CANCELLED', 'RETURNED')
  );
