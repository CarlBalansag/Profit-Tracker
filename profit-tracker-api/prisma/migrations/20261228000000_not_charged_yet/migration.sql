-- Orders the store hasn't charged the card for yet, and the day a late charge
-- posted. Saved purchases stay charged on their purchase date.
ALTER TABLE "Inventory" ADD COLUMN "not_charged_yet" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "card_charged_date" TIMESTAMP(3);
