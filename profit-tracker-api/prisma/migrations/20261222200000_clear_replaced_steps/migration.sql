-- Automatic steps still waiting in To check whose purchase or sale has since
-- moved to another status go to Done, as new ones now do on their own
-- (services/activityLog.js settleReplacedSteps). No purchase or sale changes.
UPDATE "ActivityLog" a
SET "review_state" = 'confirmed', "reviewed_at" = NOW() AT TIME ZONE 'UTC', "review_via" = 'replaced'
FROM "Inventory" i
WHERE a."record_type" = 'purchase' AND i."id" = a."record_id" AND i."user_id" = a."user_id"
  AND a."kind" = 'status' AND a."source" IN ('email', 'cashout', 'carrier', 'recurring', 'catalog')
  AND a."review_state" IS NULL AND a."undone_at" IS NULL
  AND i."receiving_status" <> a."detail"->>'to';

UPDATE "ActivityLog" a
SET "review_state" = 'confirmed', "reviewed_at" = NOW() AT TIME ZONE 'UTC', "review_via" = 'replaced'
FROM "Sales" s JOIN "Inventory" i ON i."id" = s."inventory_id"
WHERE a."record_type" = 'sale' AND s."id" = a."record_id" AND i."user_id" = a."user_id"
  AND a."kind" = 'status' AND a."source" IN ('email', 'cashout', 'carrier', 'recurring', 'catalog')
  AND a."review_state" IS NULL AND a."undone_at" IS NULL
  AND s."workflow_status" <> a."detail"->>'to';
