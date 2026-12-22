-- The second tracking number of a box that changes carrier on the way.
ALTER TABLE "Sales" ADD COLUMN "handoff_tracking_numbers" TEXT[] DEFAULT ARRAY[]::TEXT[];
