ALTER TABLE "Sales" ADD COLUMN "extra_tracking_numbers" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "Sales" ADD COLUMN "extra_tracking_info" JSONB;
