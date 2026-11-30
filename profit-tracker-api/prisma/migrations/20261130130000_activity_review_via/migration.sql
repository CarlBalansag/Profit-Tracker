-- How an automatic email change was marked as looking right: 'one' (its own
-- check mark), 'all' (the "All look right" button), 'link' (the user linked
-- the order themselves), 'repair' (a later sync fixed it).
ALTER TABLE "ActivityLog" ADD COLUMN "review_via" TEXT;

-- Past confirmations: several stamped at the same moment came from "All look
-- right"; one on its own was its own check mark.
UPDATE "ActivityLog" a
SET "review_via" = CASE WHEN g.n > 1 THEN 'all' ELSE 'one' END
FROM (
  SELECT "user_id", "reviewed_at", COUNT(*) AS n
  FROM "ActivityLog"
  WHERE "review_state" = 'confirmed' AND "reviewed_at" IS NOT NULL
  GROUP BY "user_id", "reviewed_at"
) g
WHERE a."review_state" = 'confirmed' AND a."user_id" = g."user_id" AND a."reviewed_at" = g."reviewed_at";
