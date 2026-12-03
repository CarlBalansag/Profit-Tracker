-- Sibling rows of a multi-order email are looked up by part_of on every resync.
CREATE INDEX "EmailMessage_part_of_idx" ON "EmailMessage"("part_of");
