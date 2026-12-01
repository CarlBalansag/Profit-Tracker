-- An Amazon order shipped to a cash-out name remembers which cash-out.
ALTER TABLE "EmailOrder" ADD COLUMN "cashout_connection_id" TEXT;
