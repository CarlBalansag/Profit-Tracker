-- "You reverted this delivery": set when an automatic delivered move is undone,
-- so no automatic source (carrier check, email sync, To-Do) redoes it.
ALTER TABLE "Inventory" ADD COLUMN "delivery_reverted_at" TIMESTAMP(3),
ADD COLUMN "delivery_reverted_tracking" TEXT;

ALTER TABLE "Sales" ADD COLUMN "delivery_reverted_at" TIMESTAMP(3),
ADD COLUMN "delivery_reverted_tracking" TEXT;
