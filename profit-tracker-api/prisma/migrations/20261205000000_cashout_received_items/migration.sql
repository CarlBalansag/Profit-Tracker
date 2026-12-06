-- Rows read from a cashout site's received-items table, matched to sales.
-- One row per (connection, site line).
CREATE TABLE "CashoutReceivedItem" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "connection_id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "line_id" TEXT NOT NULL,
    "receipt_id" TEXT,
    "created_on" TIMESTAMP(3),
    "item" TEXT,
    "qty" INTEGER NOT NULL,
    "unit_price" DECIMAL(19,2),
    "commission" DECIMAL(19,2),
    "status" TEXT,
    "verified" BOOLEAN NOT NULL DEFAULT false,
    "void" BOOLEAN NOT NULL DEFAULT false,
    "paid" BOOLEAN NOT NULL DEFAULT false,
    "tracking_numbers" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "sale_id" TEXT,
    "match_state" TEXT NOT NULL DEFAULT 'unmatched',
    "problem" TEXT,
    "score" INTEGER,
    "baseline" BOOLEAN NOT NULL DEFAULT false,
    "first_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CashoutReceivedItem_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "CashoutReceivedItem_connection_id_line_id_key" ON "CashoutReceivedItem"("connection_id", "line_id");
CREATE INDEX "CashoutReceivedItem_user_id_match_state_idx" ON "CashoutReceivedItem"("user_id", "match_state");
CREATE INDEX "CashoutReceivedItem_sale_id_idx" ON "CashoutReceivedItem"("sale_id");

ALTER TABLE "CashoutReceivedItem" ADD CONSTRAINT "CashoutReceivedItem_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CashoutReceivedItem" ADD CONSTRAINT "CashoutReceivedItem_connection_id_fkey" FOREIGN KEY ("connection_id") REFERENCES "CashoutConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CashoutReceivedItem" ADD CONSTRAINT "CashoutReceivedItem_sale_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "Sales"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- When the received-items table was last read for a connection, and why it last failed.
ALTER TABLE "CashoutConnection" ADD COLUMN "received_checked_at" TIMESTAMP(3);
ALTER TABLE "CashoutConnection" ADD COLUMN "received_last_error" TEXT;
