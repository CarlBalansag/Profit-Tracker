// Orders from email the user has to act on: the store cancelled or refunded an
// order whose purchase is still on the books, or a check waits to be deposited
// (EmailOrder.attention). This adds the purchases each one is linked to, and
// works out which are already dealt with, so they clear on their own.
const { allowedActions } = require('../statusTransitions');

// What an order's status asks for. Used to bring a handled note back (Undo).
const ATTENTION_FOR_STATUS = { cancelled: 'cancelled', refund: 'refund', return: 'refund', check: 'deposit_check', delivered: 'delivered_away' };
// Statuses a purchase is still on its way in.
const ON_THE_WAY = new Set(['PRE_ORDER', 'PURCHASED', 'INBOUND']);

// Cancelled: every linked purchase is cancelled. Refunded: the same, or a
// refund was recorded on one of them since the store's email. A note with no
// linked purchase left stays until the user marks it done.
// Delivered elsewhere: each purchase got a sale, or was marked received.
function isSettled(order, records, refunds, soldIds = new Set()) {
  if (order.attention === 'check_paid') return records.length > 0 && records.every((r) => r.paid);
  if (order.attention === 'delivered_away') return records.length > 0 && records.every((r) => r.cancelled_at || soldIds.has(r.id) || !ON_THE_WAY.has(r.receiving_status));
  if (order.attention === 'deposit_check' || !records.length) return false;
  if (records.every((r) => r.cancelled_at)) return true;
  if (order.attention !== 'refund' || !order.last_seen) return false;
  const ids = new Set(records.map((r) => r.id));
  const day = order.last_seen.toISOString().slice(0, 10);
  return refunds.some((r) => ids.has(r.inventory_id)
    && (r.created_at >= order.last_seen || r.date.toISOString().slice(0, 10) >= day));
}

// `orders` carry id, attention and last_seen. Returns a Map from order id to
// { settled, records }, records being the user's own purchases only.
async function attentionDetails(prisma, userId, orders) {
  const open = orders.filter((o) => o.attention);
  const out = new Map();
  if (!open.length) return out;
  const matches = await prisma.emailMatch.findMany({
    where: { user_id: userId, order_id: { in: open.map((o) => o.id) }, state: 'linked', record_type: 'purchase' },
    select: { order_id: true, record_ids: true },
  });
  const ids = [...new Set(matches.flatMap((m) => m.record_ids))];
  const [purchases, refunds, sold] = ids.length ? await Promise.all([
    prisma.inventory.findMany({ where: { user_id: userId, id: { in: ids } } }),
    prisma.refund.findMany({ where: { user_id: userId, inventory_id: { in: ids }, sale_id: null }, select: { inventory_id: true, date: true, created_at: true } }),
    open.some((o) => o.attention === 'delivered_away')
      ? prisma.sales.findMany({ where: { inventory_id: { in: ids }, inventory: { user_id: userId } }, select: { inventory_id: true } })
      : [],
  ]) : [[], [], []];
  const soldIds = new Set(sold.map((s) => s.inventory_id));
  const byId = new Map(purchases.map((p) => [p.id, p]));
  // A check that pays sales waiting on their receipts: the sales it would mark paid.
  const checks = open.filter((o) => o.attention === 'check_paid');
  const suggested = checks.length ? await prisma.emailMatch.findMany({
    where: { user_id: userId, order_id: { in: checks.map((o) => o.id) }, state: 'suggested', record_type: 'sale' },
    select: { order_id: true, record_ids: true },
  }) : [];
  const saleIds = [...new Set(suggested.flatMap((m) => m.record_ids))];
  const sales = saleIds.length ? await prisma.sales.findMany({
    where: { id: { in: saleIds }, inventory: { user_id: userId } },
    include: { inventory: { select: { product_name: true } } },
  }) : [];
  const saleById = new Map(sales.map((s) => [s.id, s]));
  for (const order of checks) {
    const records = [...new Set(suggested.filter((m) => m.order_id === order.id).flatMap((m) => m.record_ids))]
      .map((id) => saleById.get(id)).filter(Boolean)
      .map((s) => ({ id: s.id, inventory_id: s.inventory_id, name: s.inventory?.product_name || 'Sale', quantity: s.quantity, paid: Boolean(s.paid_at) }));
    out.set(order.id, { settled: isSettled(order, records), records });
  }
  for (const order of open) {
    if (order.attention === 'check_paid') continue;
    const linked = [...new Set(matches.filter((m) => m.order_id === order.id).flatMap((m) => m.record_ids))]
      .map((id) => byId.get(id)).filter(Boolean);
    out.set(order.id, {
      settled: isSettled(order, linked, refunds, soldIds),
      records: linked.map((p) => ({
        id: p.id,
        name: p.product_name,
        quantity: p.qty_purchased,
        amount: Number(p.unit_purchase_cost_decimal ?? p.unit_purchase_cost) * p.qty_purchased,
        date: p.purchase_date,
        cancelled: Boolean(p.cancelled_at),
        // The Cancel step, when the purchase's status still allows it.
        cancel: order.attention === 'cancelled' && !p.cancelled_at
          ? allowedActions(p, 'inventory').find((a) => a.action === 'cancel') || null
          : null,
      })),
    });
  }
  return out;
}

module.exports = { ATTENTION_FOR_STATUS, attentionDetails };
