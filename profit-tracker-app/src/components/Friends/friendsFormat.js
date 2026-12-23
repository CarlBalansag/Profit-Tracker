import { formatMoney, formatWholeMoney } from '../../utils/money';

// Display helpers shared by the Friends screens.

export const DELAY_OPTIONS = [
  [0, 'Right away'],
  [60, 'After 1 hour'],
  [360, 'After 6 hours'],
  [1440, 'After 1 day'],
];

// Months on Friends are UTC calendar months, like Goals on the server.
export const monthShort = (now = new Date()) => now.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' });

const amount = (value) => {
  const n = Math.abs(Number(value) || 0);
  return Number.isInteger(Math.round(n * 100) / 100) ? formatWholeMoney(n) : formatMoney(n);
};
export const money = (value) => `${Number(value) < 0 ? '-' : ''}$${amount(value)}`;
export const signedMoney = (value) => `${Number(value) < 0 ? '-' : '+'}$${amount(value)}`;

// "Maya Chen" -> "Maya", for short buttons and messages.
export const firstName = (name) => String(name || '').trim().split(/\s+/)[0] || name;

export function sharesText(shares, paused) {
  if (paused) return 'Paused';
  const parts = [shares?.buys && 'buys', shares?.sales && 'sales', shares?.profit && 'profit'].filter(Boolean);
  if (!parts.length) return 'Nothing';
  const text = parts.join(', ');
  return text[0].toUpperCase() + text.slice(1);
}

const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
export function activeLabel(iso, now = new Date()) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (sameDay(date, now)) return 'Today';
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(date, yesterday)) return 'Yesterday';
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

// A Feed day heading: "Today", "Yesterday", then "Sun, Dec 20". A buy or
// sale date is the calendar day the person typed, so Today is the viewer's
// own day (an evening in the US is already tomorrow in UTC).
const localKey = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
export function feedDayLabel(key, now = new Date()) {
  if (key === localKey(now)) return 'Today';
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (key === localKey(yesterday)) return 'Yesterday';
  return new Date(`${key}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
}

// A YYYY-MM-DD day from the API, shown as "Dec 18".
export const dayLabel = (key) => new Date(`${key}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
