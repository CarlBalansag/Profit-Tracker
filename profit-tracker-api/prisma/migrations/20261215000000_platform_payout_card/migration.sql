-- The debit card a marketplace's or cash-out's payouts land on ("Paid to").
ALTER TABLE "Platform" ADD COLUMN "payout_payment_method_id" TEXT;

ALTER TABLE "Platform" ADD CONSTRAINT "Platform_payout_payment_method_id_fkey" FOREIGN KEY ("payout_payment_method_id") REFERENCES "PaymentMethod"("id") ON DELETE SET NULL ON UPDATE CASCADE;
