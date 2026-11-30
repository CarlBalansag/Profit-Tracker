-- Items sold together in one deal share a sale group.
ALTER TABLE "Sales" ADD COLUMN "sale_group_id" TEXT;
CREATE INDEX "Sales_sale_group_id_idx" ON "Sales"("sale_group_id");
