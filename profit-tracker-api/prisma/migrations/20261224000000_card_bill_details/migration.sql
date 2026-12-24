-- More about a statement and its payments. Every column is optional, so saved
-- bills, payments and their Activity entries stay as they are.
ALTER TABLE "CardBill" ADD COLUMN "statement_close_date" TEXT,
ADD COLUMN "notes" TEXT;

ALTER TABLE "CardPayment" ADD COLUMN "paid_from_label" TEXT,
ADD COLUMN "allocation" TEXT;
