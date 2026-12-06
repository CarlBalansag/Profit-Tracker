// What a Statuses card can show, each one a switch in Statuses settings.
// The keys must match STATUSES_CARD_KEYS in the API's validation/schemas.js.
export const STATUSES_CARD_OPTIONS = [
  { key: 'storeLine', label: 'Store or buyer', note: 'Where a purchase came from, or where a sale went.', default: true },
  { key: 'storeAccount', label: 'Store account', note: 'The account it was bought on, after the store.', default: true },
  { key: 'statusLabel', label: 'Status name', note: 'The status under the item name.', default: true },
  { key: 'statusAge', label: 'Time in status', note: 'How long ago the status last changed.', default: true },
  { key: 'qtyTags', label: 'Quantity', note: 'Units, and how many are still on hand.', default: true },
  { key: 'listedTag', label: 'Listed tag', note: 'Listed or Not listed, on On Hand cards.', default: true },
  { key: 'tracking', label: 'Tracking number', note: 'The number with its carrier, editable in place.', default: true },
  { key: 'receivedLine', label: 'Received by', note: 'When a cash-out site received a sale.', default: true },
  { key: 'date', label: 'Date', note: 'The purchase or sale date.', default: false },
  { key: 'money', label: 'Money', note: 'Cost on purchases; sale price and payout on sales.', default: false },
  { key: 'quickStatus', label: 'Status dropdown', note: 'Change the status right on the card.', default: true },
  { key: 'compact', label: 'Compact cards', note: 'Only the name and status. Tap a card for the rest.', default: false },
];

export const STATUSES_CARD_KEYS = STATUSES_CARD_OPTIONS.map((option) => option.key);

export const DEFAULT_STATUSES_CARDS = Object.fromEntries(
  STATUSES_CARD_OPTIONS.map((option) => [option.key, option.default]),
);

// Saved settings over the defaults: unknown keys and non-booleans are dropped,
// and a switch added later starts at its default.
export function mergeStatusesSettings(stored) {
  const cards = { ...DEFAULT_STATUSES_CARDS };
  const saved = stored && typeof stored === 'object' ? stored.cards : null;
  if (saved && typeof saved === 'object') {
    for (const key of STATUSES_CARD_KEYS) {
      if (typeof saved[key] === 'boolean') cards[key] = saved[key];
    }
  }
  return { cards };
}
