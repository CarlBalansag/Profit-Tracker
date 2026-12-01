-- Amazon emails can hold several orders: extra orders become sibling rows
-- (part_of = the first row), and orders keep who they ship to and arrive for.
ALTER TABLE "EmailMessage" ADD COLUMN "ship_name" TEXT;
ALTER TABLE "EmailMessage" ADD COLUMN "arriving" TEXT;
ALTER TABLE "EmailMessage" ADD COLUMN "recipient" TEXT;
ALTER TABLE "EmailMessage" ADD COLUMN "part_of" TEXT;

ALTER TABLE "EmailOrder" ADD COLUMN "ship_name" TEXT;
ALTER TABLE "EmailOrder" ADD COLUMN "arriving" TEXT;
ALTER TABLE "EmailOrder" ADD COLUMN "recipient" TEXT;
ALTER TABLE "EmailOrder" ADD COLUMN "store_account_id" TEXT;
