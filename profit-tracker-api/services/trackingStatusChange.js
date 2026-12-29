// Change the status of every item in one package (items sharing a tracking
// number) in one go, from the Statuses and Shipping pages.
//
// It is the per-item "Change status" (correct_status) applied to several
// records, nothing more: each record goes through statusTransitions.
// applyTransition exactly as a single change does, so the same rules decide
// what is allowed. Prices, fees and profit are never touched -- correct_status
// only writes the status (and the legacy status column it mirrors).
//
//   - The caller sends the ids it showed as one package. Every id must be the
//     signed-in user's and must carry that tracking number (as its main number
//     or one of a sale's extra boxes), compared upper-cased with spaces removed.
//   - Items that can't take the status (already in it, no status yet, a
//     cancelled purchase, a sale whose kind of sale has no such step, a fully
//     returned sale) are skipped and reported, never forced.
//   - Everything else changes in one transaction: all or none. A record that
//     changed under us (409) rolls the whole batch back.
//   - One Activity entry with one Undo for the whole batch (trackChange).

const { z } = require('zod');
const statusTransitions = require('./statusTransitions');
const activityLog = require('./activityLog');

const MAX_ITEMS = 200;

const normalizeTracking = (value) => String(value ?? '').replace(/\s+/g, '').toUpperCase();

const KINDS = {
  inventory: { model: 'inventory', field: 'receiving_status', recordType: 'purchase', noun: 'purchase' },
  sale: { model: 'sales', field: 'workflow_status', recordType: 'sale', noun: 'sale' },
};

// Statuses that move money or stock come from their own actions (Cancel,
// Report Return, Report Dispute), never from a status list.
const ACTION_STATUSES = ['CANCELLED', 'RETURNED', 'DISPUTED'];

const knownStatuses = (kind) => (kind === 'inventory'
  ? statusTransitions.INVENTORY_RECEIVING_STATUSES
  : [...new Set([
    ...Object.values(statusTransitions.SALE_STATUSES_BY_WORKFLOW).flat(),
    ...statusTransitions.SALE_EXCEPTION_STATUSES,
  ])].filter((status) => !ACTION_STATUSES.includes(status)));

const bodySchema = z.object({
  tracking_number: z.string().trim().min(1, 'Tracking number is required').max(200),
  ids: z.array(z.string().uuid()).min(1, 'Pick at least one item').max(MAX_ITEMS),
  status: z.string().trim().min(1, 'Status is required').max(60),
  // Paid only: the one payout that covers the package.
  paid_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Payment date must be YYYY-MM-DD').optional(),
  amount: z.string().regex(/^\d{1,10}(\.\d{1,2})?$/, 'Payment amount must be a dollar amount').optional(),
  reference: z.string().trim().max(200).nullish(),
}).strict();

const requestError = (status, message) => Object.assign(new Error(message), { status });

const sharesTracking = (record, key) => normalizeTracking(record.tracking_number) === key
  || [...(record.extra_tracking_numbers || []), ...(record.handoff_tracking_numbers || [])].some((number) => normalizeTracking(number) === key);

const productNameOf = (kind, record) => (kind === 'inventory'
  ? record.product_name
  : record.inventory?.product_name) || 'Item';

// Why this record can't take `status`, or null when it can. Mirrors what the
// per-item dropdown offers; applyTransition still re-checks everything.
function refusalFor(kind, record, status) {
  const { field } = KINDS[kind];
  const current = record[field];
  if (!current) return 'Has no status yet. Set it on its own card first.';
  if (current === status) return 'Already in that status';
  if (kind === 'inventory' && record.cancelled_at) return 'This purchase was cancelled';
  // Moving a sale out of Cancelled/Returned/Disputed counts it as revenue
  // again: a deliberate one-item change, never a side effect of a package.
  if (kind === 'sale' && ACTION_STATUSES.includes(current)) return 'Cancelled, returned or disputed. Change it on its own card.';
  const correct = statusTransitions.allowedActions(record, kind)
    .find((entry) => entry.action === 'correct_status' && !entry.initial);
  if (!correct) return "Its status can't be changed from here";
  if (kind === 'sale') {
    if (status === 'PAID' && record.paid_at) return 'Already has a payment recorded';
    const workflow = statusTransitions.SALE_STATUSES_BY_WORKFLOW[record.workflow_type]
      || statusTransitions.SALE_STATUSES_BY_WORKFLOW[statusTransitions.DEFAULT_SALE_WORKFLOW];
    if (![...workflow, ...statusTransitions.SALE_EXCEPTION_STATUSES].includes(status)) {
      return `This kind of sale has no "${statusTransitions.displayLabel(status)}" step`;
    }
    if (statusTransitions.reopensRestoredSale(record, { workflow_status: status })) {
      return statusTransitions.REOPEN_REFUSED_MESSAGE;
    }
  }
  return null;
}

async function loadRecords(db, kind, userId, ids) {
  if (kind === 'inventory') {
    return db.inventory.findMany({ where: { id: { in: ids }, user_id: userId } });
  }
  return db.sales.findMany({ where: { id: { in: ids }, inventory: { user_id: userId } }, include: { inventory: true } });
}

// The package's records, split into the ones that can take `status` and the
// ones that stay, with why.
async function sortRecords(db, { kind, userId, ids, key, status }) {
  const records = await loadRecords(db, kind, userId, ids);
  if (records.length !== ids.length) throw requestError(404, 'Not found or access denied');
  const byId = new Map(records.map((record) => [record.id, record]));
  const ordered = ids.map((id) => byId.get(id));
  const stray = ordered.find((record) => !sharesTracking(record, key));
  if (stray) throw requestError(400, `"${productNameOf(kind, stray)}" doesn't have this tracking number`);

  const skipped = [];
  const toChange = [];
  for (const record of ordered) {
    const reason = refusalFor(kind, record, status);
    if (reason) skipped.push({ id: record.id, product_name: productNameOf(kind, record), reason });
    else toChange.push(record);
  }
  return { toChange, skipped };
}

// Paid is a payment, not only a status: one payout, with its day and amount,
// covers the package (markSalesPaid splits it and re-checks every sale).
async function payPackage(prisma, { userId, ids, key, body, source }) {
  if (!body.paid_date || !body.amount) throw requestError(400, statusTransitions.PAID_NEEDS_PAYMENT_MESSAGE);
  const { toChange, skipped } = await sortRecords(prisma, { kind: 'sale', userId, ids, key, status: 'PAID' });
  // The amount was worked out for the sales on screen. If one of them can't be
  // paid any more, the rest must not be given its share.
  if (skipped.length) throw requestError(409, `"${skipped[0].product_name}" can't be marked paid: ${skipped[0].reason}. Nothing was saved. Reload and try again.`);
  const changed = toChange.map((record) => record.id);
  // Required here: markSalesPaid isn't needed for any other status.
  const { activity } = await require('./markSalesPaid').markSalesPaid({
    client: prisma,
    userId,
    saleIds: changed,
    payoutDate: new Date(`${body.paid_date}T12:00:00.000Z`),
    payoutAmount: body.amount,
    payoutReference: body.reference || null,
    source,
    fromAnyStep: true,
    extra: { bulk_status: { tracking_number: body.tracking_number, status: 'PAID', count: changed.length } },
  });
  return { changed, skipped, activity };
}

/**
 * Applies `status` to every record in `ids` that can take it.
 * Returns { changed: [ids], skipped: [{ id, product_name, reason }], activity }.
 */
async function changeStatusByTracking(prisma, { kind, userId, body, source = 'web' }) {
  if (!KINDS[kind]) throw requestError(400, 'Unknown record kind');
  const parsed = bodySchema.safeParse(body || {});
  if (!parsed.success) throw requestError(400, parsed.error.issues[0]?.message || 'Invalid request');
  const { tracking_number, status } = parsed.data;
  const ids = [...new Set(parsed.data.ids)];
  const key = normalizeTracking(tracking_number);
  if (!key) throw requestError(400, 'Tracking number is required');
  if (ACTION_STATUSES.includes(status.toUpperCase())) {
    throw requestError(400, 'Cancelled, Returned and Disputed come from their own actions, one item at a time');
  }
  if (!knownStatuses(kind).includes(status)) throw requestError(400, 'A valid status is required');

  if (kind === 'sale' && status === 'PAID') return payPackage(prisma, { userId, ids, key, body: parsed.data, source });

  const { model, field, recordType } = KINDS[kind];

  return prisma.$transaction(async (tx) => {
    // Read inside the transaction so the decisions and the writes see the same rows.
    const { toChange, skipped } = await sortRecords(tx, { kind, userId, ids, key, status });
    if (!toChange.length) return { changed: [], skipped, activity: null };

    const names = [...new Set(toChange.map((record) => productNameOf(kind, record)))];
    const changedIds = toChange.map((record) => record.id);
    const { activity } = await activityLog.trackChange(tx, userId, {
      action: 'edit',
      recordType,
      recordId: changedIds[0],
      productName: names.length === 1 ? names[0] : `${toChange.length} items`,
      source,
      extra: { bulk_status: { tracking_number: tracking_number.trim(), status, count: toChange.length } },
      refs: async () => ({ [model]: changedIds }),
    }, async () => {
      for (const record of toChange) {
        const payload = { [field]: status, user_id: userId };
        try {
          await statusTransitions.applyTransition(tx, kind, record, 'correct_status', payload);
        } catch (err) {
          // A record that changed while saving: all or none, so the batch stops.
          if (err.status === 409) {
            throw requestError(409, `"${productNameOf(kind, record)}" changed while saving. Reload and try again.`);
          }
          throw err;
        }
      }
    });
    return { changed: changedIds, skipped, activity };
  }, { timeout: 30000, maxWait: 10000 });
}

module.exports = { changeStatusByTracking, normalizeTracking, refusalFor, MAX_ITEMS };
