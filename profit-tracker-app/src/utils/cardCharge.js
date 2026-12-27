// The purchase forms' side of "Not charged yet": when the tick box shows, and
// what a save sends. The rules themselves are the server's
// (profit-tracker-api/services/cardCharge.js).

// Pre-order and Purchased, in the vocabulary the forms' status lists use. Every
// later status has shipped, and an order that shipped has been charged.
const PRE_SHIPMENT = new Set(['Pre Order', 'PURCHASED']);

export const isCreditCard = (card) => card?.type === 'Credit';

// Whether the order can still be waiting for its charge.
export const canWaitForCharge = ({ card, status, tracking }) => (
  isCreditCard(card) && PRE_SHIPMENT.has(status || 'PURCHASED') && !String(tracking || '').trim()
);

// The two fields for a save. With `saved` (what the purchase had when it was
// opened) nothing is sent unless it changed, so a charge the app recorded
// meanwhile isn't undone. For the same reason an order that stops waiting with no
// date given leaves the date out: the server uses the day it has, or today.
// `known` is false while the purchase's card can't be told (cards not loaded).
export function chargePayload({ card, canWait, waiting, date, saved = null, known = true }) {
  if (!known) return {};
  const not_charged_yet = Boolean(canWait && waiting);
  const card_charged_date = isCreditCard(card) && !not_charged_yet && date ? date : null;
  if (saved && saved.waiting === not_charged_yet && (saved.date || null) === card_charged_date) return {};
  if (saved?.waiting && !not_charged_yet && !card_charged_date) return { not_charged_yet };
  return { not_charged_yet, card_charged_date };
}
