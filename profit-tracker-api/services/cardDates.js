// Calendar dates for card statements and bills, as 'YYYY-MM-DD' strings.
const DAY_MS = 86400000;

function addDays(day, n) {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
}

// Whole days from a to b (b later = positive).
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);

// The given day of a month, clamped to the month's length.
function dayOfMonth(year, monthIndex, day) {
  const last = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, monthIndex, Math.min(day, last))).toISOString().slice(0, 10);
}

// The next date on or after `today` that falls on `day` of a month, and the
// last one before it.
function monthlyDates(day, today) {
  const [y, m] = today.split('-').map(Number);
  const thisMonth = dayOfMonth(y, m - 1, day);
  if (thisMonth >= today) return { next: thisMonth, previous: dayOfMonth(y, m - 2, day) };
  return { next: dayOfMonth(y, m, day), previous: thisMonth };
}

module.exports = { addDays, daysBetween, dayOfMonth, monthlyDates };
