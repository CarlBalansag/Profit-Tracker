'use strict';

// The noon carrier check. Once a day, from 12:00 in each user's time zone (and
// before 21:00), every package still on its way is looked up with its carrier:
// sales in OUTBOUND, and purchases with a tracking number in PRE_ORDER,
// PURCHASED or INBOUND. Delivered ones move (logged in Activity with source
// 'carrier'), and a carrier problem becomes a log-only entry.
//
// It piggybacks on the 5-minute notification run, which only starts it
// (startDailyTracking) and does not wait. A run that runs out of time is
// continued by the next call: packages already looked up since noon today are
// skipped.
const prisma = require('../prisma');
const activityLog = require('./activityLog');
const { detectCarrier, refreshTracking, refreshSharedTracking, refreshExtraBoxes, LIVE_CARRIERS } = require('./tracking');
const { localNow, isValidTimeZone, DEFAULTS } = require('./notificationRun');

const START = '12:00';
const STOP = '21:00';
const STALE_DAYS = 60;
const PAUSE_MS = 60 * 60 * 1000;
const RUN_BUDGET_MS = 3 * 60 * 1000;
const ON_THE_WAY = ['PRE_ORDER', 'PURCHASED', 'INBOUND'];
const SKIP_REASONS = ['restricted', 'unrecognized'];

// carrier -> when its pause ends (ms). Memory only: a restart forgets it,
// the carrier simply answers 429 again.
const pausedUntil = new Map();
let current = null;
// In memory like the pauses (a restart only costs one repeat): numbers whose
// lookup failed today, users finished for the day, status rows written, and
// each user's time zone (kept up to an hour).
const failedToday = new Set();
const finished = new Map();
const claimed = new Map();
const zones = new Map();
// userId -> { date, until }: a user whose packages were held back by a carrier
// pause is not read again before the earliest pause ends.
const heldUntil = new Map();
const ZONE_KEEP_MS = 60 * 60 * 1000;

const timeOf = (value) => (value ? new Date(value).getTime() : NaN);

// The record's time on its current status, else when it was bought/sold.
const sinceOf = (row) => timeOf(row.kind === 'sale'
  ? (row.workflow_status_changed_at || row.sale_date)
  : (row.receiving_status_changed_at || row.purchase_date));

function lookedUpToday(row, local, timezone) {
  if (!row.tracking_info?.checkedAt) return false;
  const checked = localNow(new Date(row.tracking_info.checkedAt), timezone);
  return checked.date === local.date && checked.time >= START;
}

const carrierReady = (carrier, clients) => Boolean(carrier && clients[carrier] && clients[carrier].isConfigured());

/**
 * The packages to look up for one user, oldest check first. `stats.skipped`
 * (when given) counts the tracking numbers left out and why they were not
 * looked up (old, restricted/unrecognized, already done today, no keys).
 */
async function packagesFor(prismaClient, userId, { local, timezone, clients = LIVE_CARRIERS, now = new Date(), stats = {} } = {}) {
  const [purchases, sales] = await Promise.all([
    prismaClient.inventory.findMany({
      where: { user_id: userId, cancelled_at: null, receiving_status: { in: ON_THE_WAY }, tracking_number: { not: null } },
      select: { id: true, product_name: true, tracking_number: true, receiving_status_changed_at: true, purchase_date: true, tracking_info: true },
    }),
    prismaClient.sales.findMany({
      where: { workflow_status: 'OUTBOUND', cancelled_at: null, inventory: { user_id: userId } },
      select: {
        id: true, tracking_number: true, workflow_status_changed_at: true, sale_date: true, tracking_info: true,
        extra_tracking_numbers: true, extra_tracking_info: true, handoff_tracking_numbers: true, inventory: { select: { product_name: true } },
      },
    }),
  ]);
  const rows = [
    ...purchases.map((row) => ({ ...row, kind: 'purchase' })),
    ...sales.map((row) => ({ ...row, kind: 'sale', product_name: row.inventory?.product_name ?? null })),
  ].filter((row) => String(row.tracking_number || '').trim());

  const groups = new Map();
  for (const row of rows) {
    const key = row.tracking_number;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }

  const staleBefore = now.getTime() - STALE_DAYS * 86400000;
  const packages = [];
  for (const [trackingNumber, group] of groups) {
    const live = group.filter((row) => !(sinceOf(row) < staleBefore));
    // A box that changes carrier can still be followed by its second number
    // when the first carrier can't be asked.
    const second = live.map((row) => ({ number: row.handoff_tracking_numbers?.[0], info: row.extra_tracking_info || {} })).find((h) => h.number);
    const secondReady = Boolean(second) && carrierReady(detectCarrier(second.number), clients)
      && !(second.info[second.number]?.trackable === false && SKIP_REASONS.includes(second.info[second.number].reason));
    const firstRefused = live.every((row) => row.tracking_info?.trackable === false && SKIP_REASONS.includes(row.tracking_info.reason));
    const skip = !live.length
      || live.every((row) => lookedUpToday(row, local, timezone))
      || ((firstRefused || !carrierReady(detectCarrier(trackingNumber), clients)) && !secondReady);
    if (skip) {
      stats.skipped = (stats.skipped || 0) + 1;
      continue;
    }
    const target = live.find((row) => row.kind === 'sale') || live[0];
    packages.push({
      trackingNumber,
      extrasSale: live.find((row) => row.kind === 'sale' && (row.extra_tracking_numbers || []).length) || null,
      target: { recordType: target.kind, recordId: target.id, name: target.product_name ?? null, previousStatus: target.tracking_info?.status ?? null, previousHandoffStatus: second?.info[second.number]?.status ?? null },
      secondReady,
      // Its last answer, when the first carrier refused this number for good.
      refusedInfo: firstRefused ? live[0].tracking_info : null,
      checkedAt: Math.min(...live.map((row) => timeOf(row.tracking_info?.checkedAt) || 0)),
    });
  }
  return packages.sort((a, b) => a.checkedAt - b.checkedAt);
}

const isPaused = (carrier, nowMs) => (pausedUntil.get(carrier) || 0) > nowMs;
function pause(carrier, nowMs, retryAfterSeconds) {
  const until = nowMs + Math.max(PAUSE_MS, (Number(retryAfterSeconds) || 0) * 1000);
  pausedUntil.set(carrier, until);
  console.warn(`[tracking-daily] ${carrier} is rate limited, paused until ${new Date(until).toISOString()}`);
}

// One package held back by a pause: counted in the totals, and its carrier
// remembered so the user is not read again before the pause ends.
function hold(totals, held, carrier) {
  totals.paused += 1;
  totals.paused_by_carrier[carrier] = (totals.paused_by_carrier[carrier] || 0) + 1;
  held.add(carrier);
}

// A status row says "the check ran", so it needs at least one carrier that can answer.
const anyCarrierConfigured = (clients) => Object.values(clients).some((client) => client && client.isConfigured());

async function claimStatusRow(prismaClient, userId, date) {
  try {
    await prismaClient.notificationSent.create({ data: { user_id: userId, key: `tracking-run:${date}` } });
  } catch (err) {
    if (err.code !== 'P2002') throw err;
  }
}

async function zoneFor(prismaClient, userId, nowMs) {
  const cached = zones.get(userId);
  if (cached && cached.until > nowMs) return cached.timezone;
  const settings = await prismaClient.notificationSettings.findUnique({ where: { user_id: userId } });
  const timezone = isValidTimeZone(settings?.timezone) ? settings.timezone : DEFAULTS.timezone;
  zones.set(userId, { timezone, until: nowMs + ZONE_KEEP_MS });
  return timezone;
}

// Keeps only today's entries of a date-keyed memory (userId -> date, or a set of
// "user|date|number" keys), so it can't grow forever.
const failKey = (userId, date, trackingNumber) => `${userId}|${date}|${trackingNumber}`;
function forgetOldFailures(date) {
  for (const key of failedToday) if (key.split('|')[1] !== date) failedToday.delete(key);
}

async function checkUser({ prismaClient, userId, now, clients, outOfTime, totals }) {
  const timezone = await zoneFor(prismaClient, userId, now.getTime());
  const local = localNow(now, timezone);
  if (local.time < START || local.time >= STOP) return;
  if (finished.get(userId) === local.date) return;
  const holding = heldUntil.get(userId);
  if (holding && holding.date === local.date && holding.until > now.getTime()) return;
  if (claimed.get(userId) !== local.date && anyCarrierConfigured(clients)) {
    await claimStatusRow(prismaClient, userId, local.date);
    claimed.set(userId, local.date);
  }
  const stats = {};
  const found = await packagesFor(prismaClient, userId, { local, timezone, clients, now, stats });
  const packages = found.filter((pkg) => !failedToday.has(failKey(userId, local.date, pkg.trackingNumber)));
  totals.skipped += (stats.skipped || 0) + found.length - packages.length;
  if (packages.length) totals.users += 1;
  const held = new Set();

  for (const pkg of packages) {
    if (outOfTime()) return;
    try {
      await checkPackage({ prismaClient, userId, pkg, now, clients, totals, local, held });
    } catch (err) {
      console.error(`[tracking-daily] package check failed for user ${userId}:`, err.message);
    }
  }
  // Nothing left for today unless a carrier pause held something back.
  if (!held.size) {
    heldUntil.delete(userId);
    finished.set(userId, local.date);
    forgetOldFailures(local.date);
  } else {
    heldUntil.set(userId, { date: local.date, until: Math.min(...[...held].map((carrier) => pausedUntil.get(carrier) || 0)) });
  }
  for (const [id, entry] of heldUntil) if (entry.date !== local.date) heldUntil.delete(id);
}

async function checkPackage({ prismaClient, userId, pkg, now, clients, totals, local, held }) {
  const nowMs = now.getTime();
  const { trackingNumber, extrasSale, target, secondReady, refusedInfo } = pkg;
  // The second carrier of a box never holds the package back: when it asked us
  // to slow down, the first carrier's answer still counts today.
  const handoff = {
    skip: (name) => Boolean(name) && isPaused(name, nowMs),
    onLimited: (info) => pause(info.carrier, nowMs, info.retryAfterSeconds),
  };
  const carrier = detectCarrier(trackingNumber);
  const boxCarriers = (extrasSale?.extra_tracking_numbers || []).map(detectCarrier);
  // A number the first carrier refused isn't asked again, so its pause doesn't count.
  const asked = [refusedInfo ? null : carrier, ...boxCarriers];
  const pausedOne = asked.find((name) => name && isPaused(name, nowMs));
  if (pausedOne) {
    hold(totals, held, pausedOne);
    return;
  }

  // Boxes first, so the sale only moves when every box has arrived.
  if (extrasSale) {
    const boxes = await refreshExtraBoxes(prismaClient, userId, extrasSale, clients, { auto: true, ...handoff });
    totals.looked_up += extrasSale.extra_tracking_numbers.length;
    for (const n of extrasSale.extra_tracking_numbers) {
      const info = boxes[n];
      if (info?.reason === 'rate_limited') pause(info.carrier, nowMs, info.retryAfterSeconds);
    }
    const nowPaused = asked.find((name) => name && isPaused(name, nowMs));
    if (nowPaused) {
      hold(totals, held, nowPaused);
      return;
    }
  }

  const result = refusedInfo || await refreshTracking(trackingNumber, clients);
  if (!refusedInfo) totals.looked_up += 1;
  if (result.reason === 'rate_limited') {
    pause(carrier, nowMs, result.retryAfterSeconds);
    hold(totals, held, carrier);
    return;
  }
  if (result.reason === 'error') failedToday.add(failKey(userId, local.date, trackingNumber));
  // The second carrier is still asked when the first one can't answer.
  if (['error', 'not_configured'].includes(result.reason) && !secondReady) return;

  const trackingInfo = { ...result, checkedAt: now.toISOString() };
  const done = await refreshSharedTracking({ prisma: prismaClient, userId, trackingNumber, clients, source: 'carrier', trackingInfo, ...handoff });
  totals.delivered += done.advanced.length;

  const firstProblem = trackingInfo.trackable && trackingInfo.status === 'Exception' && target.previousStatus !== 'Exception';
  const second = done.handoff_info;
  const secondProblem = second?.trackable && second.status === 'Exception' && target.previousHandoffStatus !== 'Exception';
  if (firstProblem || secondProblem) {
    const info = firstProblem ? trackingInfo : second;
    await activityLog.logEvent(prismaClient, userId, {
      recordType: target.recordType,
      recordId: target.recordId,
      action: 'carrier_problem',
      name: target.name,
      source: 'carrier',
      detail: { reason: { kind: 'carrier', carrier: info.carrier, tracking_number: firstProblem ? trackingNumber : done.handoff_number, carrier_status: 'Exception' } },
    });
    totals.problems += 1;
  }
}

async function runDailyTracking({ prisma: prismaClient = prisma, now = new Date(), clients = LIVE_CARRIERS, budgetMs = RUN_BUDGET_MS } = {}) {
  const startedAt = Date.now();
  const outOfTime = () => Date.now() - startedAt >= budgetMs;
  const totals = { users: 0, looked_up: 0, delivered: 0, problems: 0, skipped: 0, paused: 0, paused_by_carrier: {} };
  const users = await prismaClient.user.findMany({ select: { id: true } });
  for (const { id: userId } of users) {
    if (outOfTime()) break;
    try {
      await checkUser({ prismaClient, userId, now, clients, outOfTime, totals });
    } catch (err) {
      console.error(`[tracking-daily] check failed for user ${userId}:`, err.message);
    }
  }
  return totals;
}

// One run at a time. The run carries on after the caller has its answer.
function startDailyTracking(deps = {}) {
  if (current) return { status: 'running' };
  current = runDailyTracking(deps)
    .then((totals) => {
      // One line a run, only when something happened; counts only (no numbers, names or emails).
      if (totals.looked_up || totals.delivered || totals.problems || totals.paused) {
        console.log(`[tracking-daily] ${JSON.stringify(totals)}`);
      }
    })
    .catch((err) => console.error('[tracking-daily] run failed:', err.message))
    .finally(() => { current = null; });
  return { status: 'started' };
}

// Tests: wait for the run in flight, if any.
const idle = () => current || Promise.resolve();

// Tests: forget the running flag and the carrier pauses.
function resetDailyTracking() {
  current = null;
  pausedUntil.clear();
  failedToday.clear();
  finished.clear();
  claimed.clear();
  zones.clear();
  heldUntil.clear();
}

module.exports = {
  START, STOP, STALE_DAYS, PAUSE_MS, RUN_BUDGET_MS,
  packagesFor, runDailyTracking, startDailyTracking, resetDailyTracking, idle,
};
