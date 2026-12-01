// A purchase the user logs links the Amazon email order with the same order
// number right away, and pulls it back from Personal if it had been set aside.
// Backed up by relinkLogged in each sync, for purchases logged some other way.
// Amazon only (other stores keep the usual matching), and only when the user
// lets sure matches link (linkMatches); otherwise it is a suggestion.
const { logEvent } = require('../activityLog');
const { SENDERS } = require('./config');
const { getSettings } = require('./settings');
const { assignStoreAccounts } = require('./storeAccount');
const { normOrder, lockOrder, lockPurchases, linkedElsewhere, retireSuggestions, scorePurchases, fillBlanks, logAutoLink } = require('./match');

const OPEN = ['unmatched', 'review', 'dismissed'];
const DAY = 86400000;
const labelFor = (merchant) => SENDERS.find((s) => s.key === merchant)?.label || String(merchant || '').replace(/^custom:/, '');

async function logRestore(prisma, userId, order) {
  await logEvent(prisma, userId, {
    recordType: 'email_sort', recordId: order.id, action: 'restored', source: 'email',
    name: 'Moved from Personal: you logged this order',
    detail: { reason: 'You logged this order', store: labelFor(order.merchant), order_number: order.order_number || null },
  }).catch((err) => console.error('[email] could not log a restore:', err?.code || err?.message));
}

async function linkOrderToRows(prisma, userId, orderId, rowIds, { linkMatches = true } = {}) {
  // The order's store account first: a set-aside order isn't matched again in
  // a sync, so an account added since then is picked up here before the check.
  await assignStoreAccounts(prisma, userId, [orderId]).catch((err) => console.error('[email] store account assignment skipped:', err?.code || err?.message));
  const result = await prisma.$transaction(async (tx) => {
    await lockOrder(tx, orderId);
    // Then the purchases (sorted), so a matcher linking one of them to another
    // order can't run at the same time; linkedElsewhere is checked after.
    await lockPurchases(tx, rowIds);
    const order = await tx.emailOrder.findFirst({ where: { id: orderId, user_id: userId } });
    if (!order) return null;
    // An order already linked takes more purchases logged for it later.
    const adding = order.match_state === 'linked';
    if (!adding && !OPEN.includes(order.match_state)) return null;
    const taken = await linkedElsewhere(tx, userId, orderId, 'purchase', rowIds);
    if (adding) {
      const mine = await tx.emailMatch.findMany({ where: { order_id: orderId, state: 'linked', record_type: 'purchase', record_ids: { hasSome: rowIds } }, select: { record_ids: true } });
      for (const id of mine.flatMap((m) => m.record_ids)) taken.add(id);
    }
    const free = rowIds.filter((id) => !taken.has(id));
    if (!free.length) return null;
    const rows = await tx.inventory.findMany({
      where: { id: { in: free }, user_id: userId, status: { notIn: ['VOID'] } },
      include: { vendor: { select: { name: true } }, payment_method: { select: { last4: true } } },
    });
    if (!rows.length) return null;
    const ids = rows.map((r) => r.id).sort();
    const scored = scorePurchases(order, rows);
    const conflict = scored.reasons.some((r) => r.code === 'account_conflict');
    if (adding) {
      // Same order number; the account must agree (or one side has none),
      // the user lets matches link, and the user never said no to these rows.
      if (conflict || !linkMatches) return null;
      if (await tx.emailMatch.findFirst({ where: { order_id: orderId, record_type: 'purchase', record_ids: { equals: ids } } })) return null;
      const match = await tx.emailMatch.create({ data: {
        user_id: userId, order_id: orderId, record_type: 'purchase', record_ids: ids,
        state: 'linked', score: 100, band: 'high', reasons: [{ code: 'logged', text: 'You logged this order', points: 100 }], decided_at: new Date(),
      } });
      // The order's status (shipped, delivered) reaches the new purchases on the next sync.
      await tx.emailOrder.update({ where: { id: orderId }, data: { applied_status: null } });
      await retireSuggestions(tx, userId, orderId, 'purchase', ids);
      return { order, match };
    }
    if (conflict || !linkMatches) {
      // Another store account placed this order, or the user links matches
      // themselves: the user decides. Suggested once per (order, purchases):
      // if one exists in any state, nothing more.
      const had = await tx.emailMatch.findFirst({ where: { order_id: orderId, record_type: 'purchase', record_ids: { equals: ids } } });
      if (had) return { conflict: true };
      await tx.emailMatch.create({ data: { user_id: userId, order_id: orderId, record_type: 'purchase', record_ids: ids, score: scored.score, band: scored.score >= 70 ? 'high' : 'medium', reasons: scored.reasons } });
      await tx.emailOrder.update({ where: { id: orderId }, data: { match_state: 'review' } });
      return { conflict: true, moved: order.match_state === 'dismissed', order };
    }
    const had = await tx.emailMatch.findFirst({ where: { order_id: orderId, record_type: 'purchase', record_ids: { equals: ids } } });
    // The user said no to this link (Automation page or review): never made again on its own.
    if (had?.state === 'rejected') return null;
    await tx.emailMatch.updateMany({ where: { order_id: orderId, state: 'suggested' }, data: { state: 'rejected', decided_at: new Date() } });
    const reasons = [{ code: 'logged', text: 'You logged this order', points: 100 }];
    const linked = { state: 'linked', score: 100, band: 'high', reasons, decided_at: new Date() };
    const match = had
      ? await tx.emailMatch.update({ where: { id: had.id }, data: linked })
      : await tx.emailMatch.create({ data: { user_id: userId, order_id: orderId, record_type: 'purchase', record_ids: ids, ...linked } });
    await tx.emailOrder.update({ where: { id: orderId }, data: { match_state: 'linked' } });
    await retireSuggestions(tx, userId, orderId, 'purchase', ids);
    return { order, match };
  });
  if (result?.moved) await logRestore(prisma, userId, result.order);
  if (!result || result.conflict) return null;
  const { order, match } = result;
  await fillBlanks(prisma, userId, order, match).catch((err) => console.error('[email] could not fill a logged order:', err?.code || err?.message));
  // Shown on the Automation page like an automatic link, so the user can say No.
  await logAutoLink(prisma, userId, { ...match, order });
  if (order.match_state === 'dismissed') await logRestore(prisma, userId, order);
  return { restored: order.match_state === 'dismissed' };
}

// The user's open or linked Amazon purchase orders whose number equals one of `keys` (normalized
// letters and digits), exactly, in one query: no cap, and "111 1234567 1234567"
// and "111-1234567-1234567" are the same number. Returns Map key -> orders.
async function openOrdersByNumber(prisma, userId, keys) {
  const found = new Map();
  if (!keys.length) return found;
  const ids = (await prisma.$queryRaw`
    SELECT id FROM "EmailOrder"
    WHERE user_id = ${userId} AND merchant = 'amazon' AND type = 'purchase' AND match_state IN ('unmatched', 'review', 'dismissed', 'linked')
      AND order_number IS NOT NULL
      AND regexp_replace(upper(order_number), '[^A-Z0-9]', '', 'g') = ANY(${keys}::text[])`).map((r) => r.id);
  if (!ids.length) return found;
  const orders = await prisma.emailOrder.findMany({ where: { id: { in: ids } }, orderBy: { last_seen: 'desc' } });
  for (const o of orders) {
    const key = normOrder(o.order_number);
    found.set(key, [...(found.get(key) || []), o]);
  }
  return found;
}

// ids: purchase rows just logged (or found without a link).
async function linkLoggedPurchases(prisma, userId, inventoryIds) {
  const out = { linked: 0, restored: 0 };
  if (!inventoryIds?.length) return out;
  const { linkMatches } = await getSettings(prisma, userId);
  const rows = await prisma.inventory.findMany({
    where: { id: { in: inventoryIds }, user_id: userId, status: { notIn: ['VOID'] }, order_number: { not: null } },
    select: { id: true, order_number: true },
  });
  const groups = new Map();
  for (const r of rows) {
    const key = normOrder(r.order_number);
    if (key) groups.set(key, [...(groups.get(key) || []), r]);
  }
  // Candidate orders for every group, loaded once.
  const byNumber = await openOrdersByNumber(prisma, userId, [...groups.keys()]);
  for (const [key, group] of groups) {
    const left = group.map((r) => r.id);
    for (const order of byNumber.get(key) || []) {
      const done = await linkOrderToRows(prisma, userId, order.id, left, { linkMatches });
      if (done) {
        out.linked += 1;
        if (done.restored) out.restored += 1;
        break; // purchases belong to one order
      }
    }
  }
  return out;
}

// Backup: purchases from the last 60 days with an order number and no link.
async function relinkLogged(prisma, userId) {
  const rows = await prisma.inventory.findMany({
    where: { user_id: userId, status: { notIn: ['VOID'] }, order_number: { not: null }, purchase_date: { gte: new Date(Date.now() - 60 * DAY) } },
    select: { id: true }, orderBy: { purchase_date: 'desc' }, take: 500,
  });
  if (!rows.length) return 0;
  const ids = rows.map((r) => r.id);
  const linked = await prisma.emailMatch.findMany({ where: { user_id: userId, state: 'linked', record_type: 'purchase', record_ids: { hasSome: ids } }, select: { record_ids: true } });
  const have = new Set(linked.flatMap((m) => m.record_ids));
  const open = ids.filter((id) => !have.has(id));
  return (await linkLoggedPurchases(prisma, userId, open)).linked;
}

module.exports = { linkLoggedPurchases, relinkLogged };
