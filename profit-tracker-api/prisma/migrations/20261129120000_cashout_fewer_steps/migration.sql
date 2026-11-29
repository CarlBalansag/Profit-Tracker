-- Cash-out sales lose two steps: Waiting for Scan-In and Accepted.
-- Waiting for Scan-In goes back to Delivered to Provider (not scanned yet);
-- Accepted becomes Scanned In (scanned, but no receipt yet: a receipt is
-- what moves a cash-out sale to Waiting for Payment now).
UPDATE "Sales" SET "workflow_status" = 'DELIVERED_TO_PROVIDER' WHERE "workflow_status" = 'WAITING_FOR_SCAN_IN';
UPDATE "Sales" SET "workflow_status" = 'SCANNED_IN' WHERE "workflow_status" = 'ACCEPTED';
