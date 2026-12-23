-- Card bills: what a statement said, per card and due date.
CREATE TABLE "CardBill" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "payment_method_id" TEXT NOT NULL,
    "due_date" TEXT NOT NULL,
    "statement_balance" DECIMAL(19,2),
    "minimum_due" DECIMAL(19,2),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CardBill_pkey" PRIMARY KEY ("id")
);

-- Payments made to a card, towards the bill due on due_date.
CREATE TABLE "CardPayment" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "payment_method_id" TEXT NOT NULL,
    "due_date" TEXT NOT NULL,
    "amount" DECIMAL(19,2) NOT NULL,
    "date" TEXT NOT NULL,
    "paid_from_id" TEXT,
    "external_id" TEXT,
    "notes" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CardPayment_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "CardBill_user_id_idx" ON "CardBill"("user_id");
CREATE UNIQUE INDEX "CardBill_payment_method_id_due_date_key" ON "CardBill"("payment_method_id", "due_date");
CREATE INDEX "CardPayment_payment_method_id_due_date_idx" ON "CardPayment"("payment_method_id", "due_date");
CREATE INDEX "CardPayment_paid_from_id_idx" ON "CardPayment"("paid_from_id");
CREATE UNIQUE INDEX "CardPayment_user_id_external_id_key" ON "CardPayment"("user_id", "external_id");

ALTER TABLE "CardBill" ADD CONSTRAINT "CardBill_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CardBill" ADD CONSTRAINT "CardBill_payment_method_id_fkey" FOREIGN KEY ("payment_method_id") REFERENCES "PaymentMethod"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CardPayment" ADD CONSTRAINT "CardPayment_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CardPayment" ADD CONSTRAINT "CardPayment_payment_method_id_fkey" FOREIGN KEY ("payment_method_id") REFERENCES "PaymentMethod"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CardPayment" ADD CONSTRAINT "CardPayment_paid_from_id_fkey" FOREIGN KEY ("paid_from_id") REFERENCES "PaymentMethod"("id") ON DELETE SET NULL ON UPDATE CASCADE;
