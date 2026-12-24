const cloudinary = require('cloudinary').v2;
const prisma = require('../prisma');
const { occurrences } = require('./reminders');

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
});

function toDateStr(value) {
  if (!value) return null;
  return new Date(value).toISOString().slice(0, 10);
}

// A day of a month as a local Date; a day past the month's end (31 in
// February) is its last day.
function dayInMonth(year, month, day) {
  return new Date(year, month, Math.min(day, new Date(year, month + 1, 0).getDate()));
}

function escapeIcs(value) {
  if (!value) return '';
  return String(value).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
}

// YYYYMMDD of a YYYY-MM-DD date plus n days.
function addIcsDays(date, n) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10).replace(/-/g, '');
}

function getCalendarFeedUrl(token) {
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
  if (!cloudName || !token) return null;
  return `https://res.cloudinary.com/${cloudName}/raw/upload/profittracker/calendar-feeds/${token}.ics`;
}

async function buildCalendarFeed(userId) {
  const [manualEvents, inventories, sales, creditPurchases, reminders] = await Promise.all([
    prisma.calendarEvent.findMany({ where: { user_id: userId }, orderBy: { date: 'asc' } }),
    prisma.inventory.findMany({
      where: { user_id: userId, purchase_date: { gte: new Date(new Date().getFullYear() - 1, 0, 1) } },
      select: { id: true, product_name: true, purchase_date: true },
    }),
    prisma.sales.findMany({
      where: { inventory: { user_id: userId }, sale_date: { gte: new Date(new Date().getFullYear() - 1, 0, 1) } },
      select: { id: true, sale_date: true, payout_date: true, inventory: { select: { product_name: true } } },
    }),
    prisma.inventory.findMany({
      where: { user_id: userId, payment_method: { type: 'Credit' } },
      select: {
        id: true, product_name: true, purchase_date: true, qty_purchased: true, unit_purchase_cost: true,
        sales_tax: true, shipping_cost_inbound: true, payment_method: { select: { due_day: true } },
      },
    }),
    prisma.reminder.findMany({ where: { user_id: userId, done_at: null } }),
  ]);

  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//ProfitTracker//Reselling Calendar//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH'];
  const addEvent = (id, date, summary, description = '') => {
    if (!date) return;
    const start = date.replace(/-/g, '');
    const endDate = new Date(`${date}T00:00:00Z`);
    endDate.setUTCDate(endDate.getUTCDate() + 1);
    lines.push('BEGIN:VEVENT', `UID:${id}@profittracker`, `DTSTART;VALUE=DATE:${start}`, `DTEND;VALUE=DATE:${endDate.toISOString().slice(0, 10).replace(/-/g, '')}`, `SUMMARY:${escapeIcs(summary)}`);
    if (description) lines.push(`DESCRIPTION:${escapeIcs(description)}`);
    lines.push('END:VEVENT');
  };

  // A reminder, with an alert: at its time, or 9 AM on the day when it has no
  // time. Local "floating" times, so the phone shows them in its own zone.
  // (Some calendar apps, Google Calendar among them, drop alerts from
  // subscribed feeds; the event itself still shows.)
  const addReminder = (rem, date) => {
    const uid = `reminder_${rem.id}_${date}@profittracker`;
    const day = date.replace(/-/g, '');
    lines.push('BEGIN:VEVENT', `UID:${uid}`);
    if (rem.due_time) {
      const [h, m] = rem.due_time.split(':').map(Number);
      const end = h * 60 + m + 30;
      const endDay = end >= 24 * 60 ? addIcsDays(date, 1) : day;
      const endTime = `${String(Math.floor((end % 1440) / 60)).padStart(2, '0')}${String(end % 60).padStart(2, '0')}00`;
      lines.push(`DTSTART:${day}T${rem.due_time.replace(':', '')}00`, `DTEND:${endDay}T${endTime}`);
    } else {
      lines.push(`DTSTART;VALUE=DATE:${day}`, `DTEND;VALUE=DATE:${addIcsDays(date, 1)}`);
    }
    lines.push(`SUMMARY:${escapeIcs(`Reminder: ${rem.title}`)}`);
    if (rem.notes) lines.push(`DESCRIPTION:${escapeIcs(rem.notes)}`);
    lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${escapeIcs(rem.title)}`, `TRIGGER:${rem.due_time ? 'PT0M' : 'PT9H'}`, 'END:VALARM', 'END:VEVENT');
  };

  manualEvents.forEach((event) => addEvent(event.id, event.date, event.title, event.notes));
  const feedStart = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
  const feedEnd = new Date(Date.now() + 366 * 86400000).toISOString().slice(0, 10);
  reminders.forEach((rem) => occurrences(rem, feedStart, feedEnd).forEach((date) => addReminder(rem, date)));
  inventories.forEach((item) => addEvent(`purchase_${item.id}`, toDateStr(item.purchase_date), `Purchase: ${item.product_name}`));
  sales.forEach((sale) => {
    addEvent(`sale_${sale.id}`, toDateStr(sale.sale_date), `Sale: ${sale.inventory.product_name}`);
    addEvent(`payout_${sale.id}`, toDateStr(sale.payout_date), `Payout: ${sale.inventory.product_name}`);
  });
  creditPurchases.forEach((item) => {
    const purchase = new Date(item.purchase_date);
    const dueDate = item.payment_method?.due_day
      ? dayInMonth(purchase.getFullYear() + (purchase.getMonth() + 1 > 11 ? 1 : 0), (purchase.getMonth() + 1) % 12, item.payment_method.due_day)
      : new Date(purchase.getTime() + 30 * 24 * 60 * 60 * 1000);
    const amount = (item.unit_purchase_cost * item.qty_purchased) + (item.sales_tax || 0) + (item.shipping_cost_inbound || 0);
    addEvent(`cc_due_${item.id}`, toDateStr(dueDate), `CC Due: ${item.product_name} ($${amount.toFixed(2)})`);
  });

  // Tax deadlines (Schedule C users): dates and titles only.
  const { userTaxDeadlines } = require('./taxDeadlines');
  (await userTaxDeadlines(userId)).forEach((d) => addEvent(d.id, d.date, d.title, d.notes));

  lines.push('END:VCALENDAR');
  return lines.join('\r\n');
}

async function publishCalendarFeed(userId, token) {
  const calendarToken = token || (await prisma.user.findUnique({ where: { id: userId }, select: { calendar_token: true } }))?.calendar_token;
  if (!calendarToken) return null;

  try {
    const body = await buildCalendarFeed(userId);
    await cloudinary.uploader.upload(`data:text/calendar;base64,${Buffer.from(body).toString('base64')}`, {
      resource_type: 'raw',
      public_id: `profittracker/calendar-feeds/${calendarToken}.ics`,
      overwrite: true,
      invalidate: true,
    });
    return getCalendarFeedUrl(calendarToken);
  } catch (error) {
    console.error('[calendar-feed] publish failed:', error.message);
    return null;
  }
}

// After a save: publish the feed in the background so the save's answer
// doesn't wait on rebuilding it and uploading it. Saves close together
// (a receipt, then Log another) share one publish, run QUEUE_DELAY_MS after
// the last one. A publish never runs twice at once for one person: a save
// made while one runs queues one more, so the feed ends up current.
const QUEUE_DELAY_MS = 1500;
const queued = new Map(); // userId -> { timer, running, again }

function queueCalendarFeed(userId) {
  if (!userId) return;
  const entry = queued.get(userId) || { timer: null, running: false, again: false };
  queued.set(userId, entry);
  if (entry.running) { entry.again = true; return; }
  clearTimeout(entry.timer);
  entry.timer = setTimeout(async () => {
    entry.timer = null;
    entry.running = true;
    try {
      await publishCalendarFeed(userId);
    } catch (error) {
      console.error('[calendar-feed] queued publish failed:', error?.message);
    }
    entry.running = false;
    if (entry.again) {
      entry.again = false;
      queueCalendarFeed(userId);
    } else {
      queued.delete(userId);
    }
  }, QUEUE_DELAY_MS);
  // A queued publish never keeps the process (or a test run) alive.
  entry.timer.unref?.();
}

module.exports = { dayInMonth, buildCalendarFeed, getCalendarFeedUrl, publishCalendarFeed, queueCalendarFeed };
