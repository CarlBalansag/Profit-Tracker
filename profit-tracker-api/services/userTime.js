// "Today" for one person, so a date range, a year or a month starts at their
// midnight and not at midnight UTC (4 PM in Los Angeles on December 31).
//
// Their saved time zone (Settings > Notifications) decides. Without one, the
// date their device sent (?today=) is used, and last the app's default zone.
//
// Only "now" and real timestamps are ever converted. Purchase, sale and
// payment dates are calendar days someone picked, stored at midnight or noon
// UTC: converting one of those would move it to the day before.
const { localNow, isValidTimeZone, DEFAULTS } = require('./notificationRun');

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86400000;
const serverToday = () => new Date().toISOString().slice(0, 10);

// The user's own date, from their device. Anything not a real date within a
// day or so of the server's clock falls back to the server's date, so a bad
// value can't pull items far into the past or future.
function resolveToday(value) {
  const fallback = serverToday();
  if (typeof value !== 'string' || !DATE_RE.test(value)) return fallback;
  const parsed = Date.parse(`${value}T00:00:00Z`);
  if (Number.isNaN(parsed) || new Date(parsed).toISOString().slice(0, 10) !== value) return fallback;
  const drift = Math.abs(parsed - Date.parse(`${fallback}T00:00:00Z`)) / DAY_MS;
  return drift <= 1 ? value : fallback;
}

// A picked calendar day: stored at exactly midnight or noon UTC.
const isCalendarDay = (date) => date.getTime() % (DAY_MS / 2) === 0;

/**
 * { zone, today: 'YYYY-MM-DD', now: noon UTC of that day (safe to read with
 * getUTC*), dayOf(value): the calendar day of a stored date or timestamp }.
 */
async function userTime(client, userId, { deviceToday, now = new Date() } = {}) {
  const saved = await client.notificationSettings.findUnique({ where: { user_id: userId }, select: { timezone: true } });
  const hasZone = isValidTimeZone(saved?.timezone);
  const zone = hasZone ? saved.timezone : DEFAULTS.timezone;
  const dayOf = (value) => {
    const date = new Date(value);
    return isCalendarDay(date) ? date.toISOString().slice(0, 10) : localNow(date, zone).date;
  };
  const today = !hasZone && typeof deviceToday === 'string' && DATE_RE.test(deviceToday)
    ? resolveToday(deviceToday) : localNow(now, zone).date;
  return { zone, today, now: new Date(`${today}T12:00:00.000Z`), dayOf };
}

module.exports = { userTime, resolveToday, isCalendarDay };
