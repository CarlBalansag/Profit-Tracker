// Custom date ranges for the Dashboard (and Transactions when opened from it).
// A range is { from, to }: two 'YYYY-MM-DD' days, both included. Days are
// plain calendar days, compared as strings, like the API's UTC day keys.

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isDayKey(value) {
  if (typeof value !== 'string' || !DAY_RE.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

export function isValidRange(range) {
  return Boolean(range) && isDayKey(range.from) && isDayKey(range.to) && range.from <= range.to;
}

const pad = (n) => String(n).padStart(2, '0');
export const dayKey = (y, m, d) => `${y}-${pad(m + 1)}-${pad(d)}`; // m is 0-based

// Today on this device's calendar.
export function todayKey(now = new Date()) {
  return dayKey(now.getFullYear(), now.getMonth(), now.getDate());
}

export function parseDay(key) {
  const [y, m, d] = key.split('-').map(Number);
  return { y, m: m - 1, d };
}

export function addDays(key, n) {
  const { y, m, d } = parseDay(key);
  const date = new Date(Date.UTC(y, m, d + n));
  return dayKey(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// "Nov 3 – Nov 18", "Nov 3" for one day, and the year added when the range
// is not all in this year: "Dec 20, 2025 – Jan 5, 2026".
export function rangeLabel(range, now = new Date()) {
  if (!isValidRange(range)) return 'Custom';
  const a = parseDay(range.from);
  const b = parseDay(range.to);
  const thisYear = now.getFullYear();
  const withYear = a.y !== thisYear || b.y !== thisYear;
  const fmt = (p) => `${MONTHS[p.m]} ${p.d}${withYear ? `, ${p.y}` : ''}`;
  if (range.from === range.to) return fmt(a);
  if (withYear && a.y === b.y) return `${MONTHS[a.m]} ${a.d} – ${fmt(b)}`;
  return `${fmt(a)} – ${fmt(b)}`;
}

// Quick picks in the range picker. Each ends no later than today.
export function quickRanges(now = new Date()) {
  const today = todayKey(now);
  const y = now.getFullYear();
  const m = now.getMonth();
  const lastMonthEnd = new Date(y, m, 0); // day 0 = last day of the month before
  return [
    { key: 'this-month', label: 'This month', range: { from: dayKey(y, m, 1), to: today } },
    {
      key: 'last-month',
      label: 'Last month',
      range: {
        from: dayKey(lastMonthEnd.getFullYear(), lastMonthEnd.getMonth(), 1),
        to: dayKey(lastMonthEnd.getFullYear(), lastMonthEnd.getMonth(), lastMonthEnd.getDate()),
      },
    },
    { key: 'last-90', label: 'Last 90 days', range: { from: addDays(today, -89), to: today } },
    { key: 'last-year', label: 'Last year', range: { from: dayKey(y - 1, 0, 1), to: dayKey(y - 1, 11, 31) } },
  ];
}

// The days shown for one month: blank cells before the 1st so each row is Sun–Sat.
export function monthCells(year, month) {
  const first = new Date(year, month, 1).getDay();
  const days = new Date(year, month + 1, 0).getDate();
  const cells = Array.from({ length: first }, () => null);
  for (let d = 1; d <= days; d += 1) cells.push(dayKey(year, month, d));
  return cells;
}

export const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
