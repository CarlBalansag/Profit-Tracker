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

// --- The last 30 days ---------------------------------------------------------

// The viewer's own calendar day, sent to the API as `today`.
export const todayKey = (now = new Date()) => localKey(now);

const monthName = (key) => new Date(`${key}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' });
const dayNumber = (key) => Number(key.slice(8, 10));
const monthNumber = (key) => Number(key.slice(5, 7));

// "Nov 23–29", or "Nov 30–Dec 6" across a month.
function rangeLabel(from, to) {
  if (from === to) return dayLabel(from);
  return monthName(from) === monthName(to)
    ? `${monthName(from)} ${dayNumber(from)}–${dayNumber(to)}`
    : `${monthName(from)} ${dayNumber(from)}–${monthName(to)} ${dayNumber(to)}`;
}

// The 30 days in weeks from the oldest day: 7, 7, 7, 7 and the last 2. Each
// has a long label, a short one ("Nov 23") and a tiny one ("11/23").
export function weeksOf(days) {
  const weeks = [];
  for (let i = 0; i < days.length; i += 7) {
    const chunk = days.slice(i, i + 7);
    const from = chunk[0];
    const to = chunk[chunk.length - 1];
    weeks.push({ from, to, days: chunk, label: rangeLabel(from, to), short: dayLabel(from), tiny: `${monthNumber(from)}/${dayNumber(from)}` });
  }
  return weeks;
}

// A friend's line colour (1–8, from the server), as a theme token.
export const friendColor = (index) => `var(--dp-friend-${((Math.max(1, Number(index) || 1) - 1) % 8) + 1})`;

export const runningTotals = (values) => {
  let total = 0;
  return values.map((v) => {
    total = Math.round((total + (Number(v) || 0)) * 100) / 100;
    return total;
  });
};
