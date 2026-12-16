// The Automation page: every change the app made on its own (Activity entries
// whose source is email, cashout, carrier, recurring or catalog), each with
// To check / Done (confirm) and a Revert. Reverting runs the same rules
// wherever it starts: the Automation page, the Activity page's Undo, or the
// assistant's undo_activity (undoOrRevert).
const prisma = require('../prisma');
const { AUTO_SOURCES, undoActivity, toJson } = require('./activityLog');
const { rejectEntry } = require('./email/review');

const requestError = (status, message) => Object.assign(new Error(message), { status });

const OPEN = { source: { in: AUTO_SOURCES }, review_state: null, undone_at: null };

async function toConfirmCount(userId) {
  return prisma.activityLog.count({ where: { user_id: userId, ...OPEN } });
}

// One id is its own check mark; several at once come from "All look right".
async function confirmEntries(userId, ids) {
  const { count } = await prisma.activityLog.updateMany({
    where: { user_id: userId, id: { in: ids }, ...OPEN },
    data: { review_state: 'confirmed', reviewed_at: new Date(), review_via: ids.length > 1 ? 'all' : 'one' },
  });
  return count;
}

const isAuto = (entry) => AUTO_SOURCES.includes(entry.source);
const iso = (d) => (d ? new Date(d).toISOString() : null);

// Takes back one automatic change. Email entries keep their own rules (the
// order is unlinked or set aside); everything else is a plain Undo, which also
// marks a reverted delivery. The entry leaves To check either way.
async function revertEntry(userId, entryId, { by = 'web' } = {}) {
  const entry = await prisma.activityLog.findFirst({ where: { id: entryId, user_id: userId, source: { in: AUTO_SOURCES } } });
  if (!entry) throw requestError(404, 'This change was not found.');

  if (entry.source === 'email') {
    await rejectEntry(userId, entryId, { by });
    const [original, undoEntries] = await Promise.all([
      prisma.activityLog.findUnique({ where: { id: entryId } }),
      prisma.activityLog.findMany({ where: { user_id: userId, reverts_id: entryId }, orderBy: { created_at: 'desc' }, take: 1 }),
    ]);
    const now = new Date();
    return { undone: toJson(original, now), entry: undoEntries[0] ? toJson(undoEntries[0], now) : null };
  }

  if (entry.kind === 'event') throw requestError(409, 'Nothing to revert: this one only reports a problem.');
  const result = await undoActivity(userId, entryId, { source: by });
  await prisma.activityLog.updateMany({
    where: { id: entryId, user_id: userId },
    data: { review_state: 'rejected', reviewed_at: new Date() },
  });
  return { ...result, undone: { ...result.undone, review_state: 'rejected', reviewed_at: new Date() } };
}

// Undo for any entry: automatic ones follow the Revert rules, the rest are a
// plain undo.
async function undoOrRevert(userId, entryId, { source = 'web' } = {}) {
  const entry = await prisma.activityLog.findUnique({ where: { id: entryId } });
  if (entry && entry.user_id === userId && isAuto(entry)) return revertEntry(userId, entryId, { by: source });
  return undoActivity(userId, entryId, { source });
}

// When each automatic job last ran (ISO strings), for the status line.
async function lastRuns(userId) {
  const newest = async (model, where, field) => {
    const rows = await prisma[model].findMany({ where: { user_id: userId, ...where }, orderBy: { [field]: 'desc' }, take: 1 });
    return rows[0]?.[field] ?? null;
  };
  const [email, cashout, run] = await Promise.all([
    newest('emailAccount', { status: { not: 'disconnected' }, last_synced_at: { not: null } }, 'last_synced_at'),
    newest('cashoutConnection', { last_synced_at: { not: null } }, 'last_synced_at'),
    prisma.notificationSent.findMany({ where: { user_id: userId, key: { startsWith: 'tracking-run:' } }, orderBy: { sent_at: 'desc' }, take: 1 }),
  ]);
  const carrier = run.find((r) => String(r.key).startsWith('tracking-run:'));
  return { email: iso(email), cashout: iso(cashout), carrier: iso(carrier?.sent_at) };
}

module.exports = { toConfirmCount, confirmEntries, revertEntry, undoOrRevert, lastRuns };
