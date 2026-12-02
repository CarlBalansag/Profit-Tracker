// To-Do questions about records the old status dropdown marked Cancelled,
// Returned or Disputed without doing the real work: no refund recorded, units
// never put back, or a sale still left out of the totals after it moved on.
// Nothing changes until the user picks an answer; each answer is one change in
// Activity, so it can be undone. "Leave as is" just hides the item (TodoState).
const { isAwaitingCancelReview, isRealizedSale } = require('./decimalFinance');
const statusTransitions = require('./statusTransitions');
const { cancelPurchase } = require('./cancelPurchase');
const activityLog = require('./activityLog');

const requestError = (status, message) => Object.assign(new Error(message), { status });
const EXCEPTIONS = ['CANCELLED', 'RETURNED', 'DISPUTED'];
const upper = (value) => String(value ?? '').toUpperCase();
const LABEL = { CANCELLED: 'Cancelled', RETURNED: 'Returned', DISPUTED: 'Disputed' };

const CHOICES = {
  'review-cancel': [{ id: 'not_charged', label: "Wasn't charged" }, { id: 'charged', label: 'Charged, then refunded' }],
  'review-returned': [{ id: 'record_refund', label: 'Record the refund' }, { id: 'not_returned', label: "It wasn't returned" }],
  'review-disputed': [{ id: 'clear', label: 'Clear it' }],
  'review-sale-units': [{ id: 'put_back', label: 'Put back in stock' }, { id: 'leave', label: 'Leave as is' }],
  'review-sale-count': [{ id: 'count_again', label: 'It counts' }, { id: 'really_excluded', label: 'It was really excluded' }],
};
const PURCHASE_KINDS = ['review-cancel', 'review-returned', 'review-disputed'];

// Which question a purchase needs, or null.
function purchaseKind(inv) {
  if (!inv || inv.cancel_kind) return null;
  if (isAwaitingCancelReview(inv)) return 'review-cancel';
  if (upper(inv.status) === 'RETURNED' && !(inv.refunds || []).length) return 'review-returned';
  if (upper(inv.status) === 'DISPUTED') return 'review-disputed';
  return null;
}

// The exception a sale is marked with, from either status column.
const saleException = (sale) => (EXCEPTIONS.includes(sale.workflow_status) ? sale.workflow_status
  : EXCEPTIONS.includes(upper(sale.status)) ? upper(sale.status) : null);

// Which question a sale needs, or null.
function saleKind(sale) {
  if (!sale) return null;
  const legacy = upper(sale.status);
  if (EXCEPTIONS.includes(legacy) && sale.workflow_status && !statusTransitions.SALE_EXCEPTION_STATUSES.includes(sale.workflow_status)) {
    return 'review-sale-count';
  }
  const marked = saleException(sale);
  if ((marked === 'CANCELLED' || marked === 'RETURNED') && !((sale.restored_qty || 0) > 0)
    && statusTransitions.unitsHeld(sale) > 0 && !sale.cancelled_at && !sale.voided_at) {
    return 'review-sale-units';
  }
  return null;
}

// The old status for a purchase that wasn't really returned or disputed,
// matching where it is.
const purchaseStatusFor = (inv) => ({ ON_HAND: 'On Hand', PRE_ORDER: 'Pre Order' }[inv.receiving_status] || 'PURCHASED');

const purchaseLink = (inv) => ({ kind: 'transaction', inventoryId: inv.id, saleId: null });
const saleLink = (sale) => ({ kind: 'transaction', inventoryId: sale.inventory_id, saleId: sale.id });
const units = (n) => `${n} unit${n === 1 ? '' : 's'}`;

function purchaseItem(inv, kind) {
  const name = inv.product_name || 'Untitled item';
  const liveSale = (inv.sales || []).some((s) => isRealizedSale(s) && statusTransitions.unitsHeld(s) > 0);
  const text = {
    'review-cancel': ['Cancelled order: were you charged?',
      `${name} · marked Cancelled but never settled. Not charged leaves it out of every total; charged records the refund.${liveSale ? ' Cancel its sale first.' : ''}`],
    'review-returned': ['Returned to the store?', `${name} · marked Returned, but no refund is recorded`],
    'review-disputed': ['Purchase marked Disputed', `${name} · a purchase can't be disputed here; this clears the label`],
  }[kind];
  return { kind, title: text[0], detail: text[1], link: purchaseLink(inv) };
}

function saleItem(sale, kind) {
  const name = sale.inventory?.product_name || 'Untitled item';
  if (kind === 'review-sale-units') {
    const held = statusTransitions.unitsHeld(sale);
    return {
      kind,
      title: `Put ${units(held)} back in stock?`,
      detail: `${name} · sale marked ${LABEL[saleException(sale)]}, but its ${units(held)} never went back in stock`,
      link: saleLink(sale),
    };
  }
  return {
    kind,
    title: 'Does this sale count?',
    detail: `${name} · its step moved on, but it's still marked ${LABEL[upper(sale.status)]} and left out of your totals`,
    link: saleLink(sale),
  };
}

const toTodo = (id, entry) => ({
  key: `${entry.kind}:${id}`,
  type: 'status_review',
  group: 'bookkeeping',
  urgency: 'soon',
  title: entry.title,
  detail: entry.detail,
  due_date: null,
  amount: null,
  link: entry.link,
  choices: CHOICES[entry.kind],
  actions: ['snooze', 'dismiss'],
});

async function listReviewItems(prisma, userId) {
  const [inventories, sales] = await Promise.all([
    prisma.inventory.findMany({
      where: {
        user_id: userId,
        cancel_kind: null,
        OR: [
          { cancelled_at: { not: null } },
          { status: { in: [...EXCEPTIONS, 'Cancelled', 'Returned', 'Disputed'] } },
          { receiving_status: 'CANCELLED' },
        ],
      },
      include: { refunds: { select: { id: true } }, sales: true },
    }),
    prisma.sales.findMany({
      where: {
        inventory: { user_id: userId },
        OR: [{ workflow_status: { in: EXCEPTIONS } }, { status: { in: [...EXCEPTIONS, 'Cancelled', 'Returned', 'Disputed'] } }],
      },
      include: { inventory: true },
    }),
  ]);
  const items = [];
  for (const inv of inventories) {
    const kind = purchaseKind(inv);
    if (kind) items.push(toTodo(inv.id, purchaseItem(inv, kind)));
  }
  for (const sale of sales) {
    const kind = saleKind(sale);
    if (kind) items.push(toTodo(sale.id, saleItem(sale, kind)));
  }
  return items;
}

// ─── Answers ────────────────────────────────────────────────────────────────

async function loadFor(prisma, userId, kind, id) {
  if (PURCHASE_KINDS.includes(kind)) {
    const inv = await prisma.inventory.findUnique({ where: { id }, include: { refunds: { select: { id: true } } } });
    if (!inv || inv.user_id !== userId) throw requestError(404, 'Not found or access denied');
    return { record: inv, current: purchaseKind(inv) };
  }
  const sale = await prisma.sales.findUnique({ where: { id }, include: { inventory: true } });
  if (!sale || sale.inventory?.user_id !== userId) throw requestError(404, 'Not found or access denied');
  return { record: sale, current: saleKind(sale) };
}

// The record-changing answers, each inside one transaction and one Activity
// entry. Guarded on the values the question was worked out from.
const ANSWERS = {
  not_charged: (tx, userId, inv) => cancelPurchase(tx, userId, inv, { charged: false, review: true }),
  charged: (tx, userId, inv) => cancelPurchase(tx, userId, inv, { charged: true, review: true }),
  not_returned: (tx, userId, inv) => resetPurchaseStatus(tx, userId, inv),
  clear: (tx, userId, inv) => resetPurchaseStatus(tx, userId, inv),
  put_back: (tx, userId, sale) => putBack(tx, userId, sale),
  count_again: (tx, userId, sale) => saleChange(tx, userId, sale,
    statusTransitions.leaveExceptionPatch(sale, sale.workflow_status)),
  really_excluded: (tx, userId, sale) => saleChange(tx, userId, sale,
    { workflow_status: upper(sale.status), workflow_status_changed_at: new Date() }),
};

const sorted = () => requestError(409, 'Already sorted out');

function resetPurchaseStatus(tx, userId, inv) {
  return activityLog.trackChange(tx, userId, {
    action: 'edit', recordType: 'purchase', recordId: inv.id, refs: async () => ({ inventory: [inv.id] }),
  }, async () => {
    const claim = await tx.inventory.updateMany({
      where: { id: inv.id, user_id: userId, status: inv.status, cancel_kind: null },
      data: { status: purchaseStatusFor(inv) },
    });
    if (claim.count !== 1) throw sorted();
  });
}

function saleChange(tx, userId, sale, data) {
  return activityLog.trackChange(tx, userId, {
    action: 'edit', recordType: 'sale', recordId: sale.id, refs: async () => ({ sales: [sale.id] }),
  }, async () => {
    const claim = await tx.sales.updateMany({
      where: { id: sale.id, status: sale.status, workflow_status: sale.workflow_status ?? null, inventory: { user_id: userId } },
      data,
    });
    if (claim.count !== 1) throw sorted();
  });
}

function putBack(tx, userId, sale) {
  const held = statusTransitions.unitsHeld(sale);
  const marked = saleException(sale);
  const now = new Date();
  return activityLog.trackChange(tx, userId, {
    action: 'edit', recordType: 'sale', recordId: sale.id,
    refs: async () => ({ inventory: [sale.inventory_id], sales: [sale.id] }),
  }, async () => {
    // Inventory before sale: the same lock order as routes/sales.js.
    const stock = await tx.inventory.updateMany({
      where: { id: sale.inventory_id, user_id: userId },
      data: { qty_on_hand: { increment: held } },
    });
    if (stock.count !== 1) throw requestError(404, 'Purchase not found or access denied');
    const claim = await tx.sales.updateMany({
      where: {
        id: sale.id, quantity: sale.quantity, refunded_qty: sale.refunded_qty || 0, status: sale.status,
        workflow_status: sale.workflow_status ?? null, inventory: { user_id: userId },
      },
      data: {
        restored_qty: (sale.restored_qty || 0) + held,
        workflow_status: marked,
        status: marked,
        [marked === 'CANCELLED' ? 'cancelled_at' : 'returned_at']: now,
      },
    });
    if (claim.count !== 1) throw sorted();
  });
}

/**
 * Answers one review question. Returns { activity_id } and, for "Record the
 * refund", { open: 'refund_form' } (the app opens the refund form; nothing is
 * written here). 409 "Already sorted out" when the record no longer needs it.
 */
async function resolveReviewItem(prisma, userId, key, choice) {
  const [kind, id] = String(key).split(':');
  if (!CHOICES[kind] || !id) throw requestError(404, 'Not a review item');
  const { record, current } = await loadFor(prisma, userId, kind, id);
  if (current !== kind) throw sorted();
  if (!CHOICES[kind].some((c) => c.id === choice)) throw requestError(400, 'Pick one of the answers shown');

  if (choice === 'record_refund') return { open: 'refund_form', activity_id: null };
  if (choice === 'leave') {
    await prisma.todoState.upsert({
      where: { user_id_key: { user_id: userId, key } },
      create: { user_id: userId, key, state: 'dismissed', until: null },
      update: { state: 'dismissed', until: null },
    });
    return { activity_id: null };
  }
  const { activity } = await prisma.$transaction((tx) => ANSWERS[choice](tx, userId, record));
  return { activity_id: activity?.id ?? null };
}

module.exports = { listReviewItems, resolveReviewItem, purchaseKind, saleKind, CHOICES };
