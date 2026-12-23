// What later emails do to records already linked to an order (E5), and the
// purchases made from order emails nobody entered. Every change goes through
// the same status actions and Activity log as a person's change, with Undo.
//   shipped   -> purchase gets its tracking number (Add Tracking); with no
//                number (Amazon) it goes Inbound without one, and a To-Do asks
//   delivered -> purchase marked delivered; blank return-by date filled.
//                Shipped to a cash-out instead (another state than home, or
//                the cash-out sale's own tracking number): the cash-out sale
//                moves to Delivered to Provider and the purchase isn't put
//                On Hand.
//   cancelled / refund -> a To-Do item; cancelling automatically is a
//                 separate switch, off by default (it changes stock)
const { Prisma } = require('@prisma/client');
const statusTransitions = require('../statusTransitions');
const activityLog = require('../activityLog');
const { trackChange } = activityLog;
const { carrierFor, nameMatches, pairCashoutLines, CASHOUTS, lockOrder } = require('./match');
const { markSalesPaid } = require('../markSalesPaid');
const { labelFor } = require('./rules');
const { isDeliveryReverted } = require('../deliveryRevert');
const { stateOf } = require('./sorting');

// Days a store usually allows for returns, when the user hasn't set one on
// the vendor. Used only to fill a blank return-by date.
const RETURN_DAYS = { amazon: 30, walmart: 90, bestbuy: 15, target: 90, apple: 14, costco: 90, samsclub: 90, homedepot: 90, lowes: 90, gamestop: 30, nike: 60 };
const DAY = 86400000;

async function runAction(prisma, userId, row, action, payload, orderId = null) {
  if (!statusTransitions.isActionAllowed(row, 'inventory', action) && !(statusTransitions.SYSTEM_ACTION_FROM.inventory[action] || []).includes(row.receiving_status)) return false;
  await prisma.$transaction(async (tx) => {
    const fresh = await tx.inventory.findFirst({ where: { id: row.id, user_id: userId } });
    if (!fresh) return;
    const wasReverted = isDeliveryReverted('inventory', fresh);
    const result = await statusTransitions.applyTransition(tx, 'inventory', fresh, action, { ...payload, user_id: userId });
    // Only the user's own move lifts the reverted-delivery mark. This move stamps a
    // newer status time, which would lift it, so the mark is stamped again after it.
    if (wasReverted) {
      const changed = result.record?.receiving_status_changed_at;
      const stamp = new Date(Math.max(Date.now(), changed ? new Date(changed).getTime() : 0));
      await tx.inventory.update({ where: { id: fresh.id }, data: { delivery_reverted_at: stamp } });
    }
    await activityLog.logStatus(tx, userId, 'inventory', fresh, result, { source: 'email', extra: orderId ? { email_order_id: orderId } : {} });
  });
  return true;
}

// Every unit already sold (or returned): "Inbound" would be out of date.
const isSoldOut = (row) => Number(row.qty_on_hand) <= 0;

// Saves a tracking number without moving the purchase. Logged, with Undo.
function saveTrackingOnly(tx, userId, row, tracking, orderId) {
  return trackChange(tx, userId, {
    action: 'edit', recordType: 'purchase', source: 'email', recordId: row.id, extra: { email_order_id: orderId },
    refs: async () => ({ inventory: [row.id] }),
  }, () => tx.inventory.update({ where: { id: row.id }, data: { tracking_number: tracking, carrier: row.carrier || carrierFor(tracking) } }));
}

// A cash-out sale that hasn't reached the provider yet.
const CASHOUT_ON_THE_WAY = ['AWAITING_SHIPMENT', 'OUTBOUND'];
const openCashoutSales = (prisma, userId, inventoryIds) => prisma.sales.findMany({
  where: { inventory_id: { in: inventoryIds }, inventory: { user_id: userId }, workflow_type: 'CASHOUT', workflow_status: { in: CASHOUT_ON_THE_WAY } },
});

// Whether a delivered order went to a cash-out rather than to the user.
// Returns null when it came to the user (or nothing says otherwise), else the
// purchase's cash-out sales it reached, which can be none: shipped to another
// state with no cash-out sale recorded yet still isn't On Hand.
//   ship-to in the home state           -> the user's (null)
//   ship-to in another state            -> cash-out (all its open cash-out sales)
//   no ship-to, a cash-out sale has the
//   order's tracking number             -> cash-out (those sales)
function cashoutDelivery(order, homeState, row, sales) {
  const state = stateOf(order.ship_to);
  if (state && homeState && state === homeState) return null;
  const mine = sales.filter((s) => s.inventory_id === row.id);
  if (state && homeState) return mine;
  const sameTracking = mine.filter((s) => s.tracking_number && (order.tracking_numbers || []).includes(s.tracking_number));
  return sameTracking.length ? sameTracking : null;
}

// The cash-out sale's package reached the provider: Add Tracking (if it was
// still Awaiting Shipment) then Delivered to Provider, each in Activity with Undo.
async function deliverToProvider(prisma, userId, sale, tracking, deliveredAt, orderId) {
  return prisma.$transaction(async (tx) => {
    let fresh = await tx.sales.findFirst({ where: { id: sale.id, inventory: { user_id: userId } } });
    if (!fresh || !CASHOUT_ON_THE_WAY.includes(fresh.workflow_status)) return false;
    // The user reverted this delivery: no source puts it back.
    if (isDeliveryReverted('sale', fresh)) return false;
    const log = (before, result) => activityLog.logStatus(tx, userId, 'sale', before, result, { source: 'email', extra: orderId ? { email_order_id: orderId } : {} });
    if (fresh.workflow_status === 'AWAITING_SHIPMENT') {
      const number = fresh.tracking_number || tracking;
      if (!number || !statusTransitions.isActionAllowed(fresh, 'sale', 'add_outbound_tracking')) return false;
      const shipped = await statusTransitions.applyTransition(tx, 'sale', fresh, 'add_outbound_tracking', { tracking_number: number, user_id: userId });
      await log(fresh, shipped);
      fresh = shipped.record;
    }
    const delivered = await statusTransitions.applyTransition(tx, 'sale', fresh, 'mark_delivered', { delivered_at: deliveredAt, user_id: userId });
    await log(fresh, delivered);
    return true;
  });
}

// Only orders whose newest status hasn't been applied yet, picked in the
// database. (Taking a fixed number of orders and checking afterwards left
// newer ones out once a user had more linked orders than that number.) Every
// order handled gets applied_status set, so each run starts where the last
// one stopped.
async function unappliedOrderIds(prisma, userId, { type, matchState = null, status = null, merchants = null, oldestBy = 'last_seen', take }) {
  const rows = await prisma.$queryRaw`
    SELECT id FROM "EmailOrder"
    WHERE user_id = ${userId} AND type = ${type}
      AND applied_status IS DISTINCT FROM status
      ${matchState ? Prisma.sql`AND match_state = ${matchState}` : Prisma.empty}
      ${status ? Prisma.sql`AND status = ${status}` : Prisma.empty}
      ${merchants ? Prisma.sql`AND merchant IN (${Prisma.join(merchants)})` : Prisma.empty}
    ORDER BY ${oldestBy === 'first_seen' ? Prisma.sql`first_seen` : Prisma.sql`last_seen`} ASC NULLS LAST, id
    LIMIT ${take}`;
  return rows.map((r) => r.id);
}

async function fillReturnBy(prisma, userId, rows, order) {
  const blanks = rows.filter((r) => !r.return_by_date);
  if (!blanks.length || !order.last_seen) return;
  await prisma.$transaction((tx) => trackChange(tx, userId, {
    action: 'edit', recordType: 'purchase', source: 'email', recordId: blanks[0].id, extra: { email_order_id: order.id },
    refs: async () => ({ inventory: blanks.map((r) => r.id) }),
  }, async () => {
    for (const r of blanks) {
      const days = r.vendor?.default_return_days ?? RETURN_DAYS[order.merchant];
      if (!days) continue;
      await tx.inventory.update({ where: { id: r.id }, data: { return_by_date: new Date(order.last_seen.getTime() + days * DAY) } });
    }
    return null;
  }));
}

// Applies each linked order's newest status once.
async function applyOrderUpdates(prisma, userId, settings) {
  const orders = await prisma.emailOrder.findMany({
    where: { user_id: userId, id: { in: await unappliedOrderIds(prisma, userId, { type: 'purchase', matchState: 'linked', take: 500 }) } },
    include: { matches: { where: { state: 'linked', record_type: 'purchase' } } },
    orderBy: { last_seen: 'asc' },
  });
  const summary = { tracking: 0, shipped: 0, delivered: 0, toProvider: 0, attention: 0 };
  for (const order of orders) {
    const ids = order.matches.flatMap((m) => m.record_ids);
    const rows = await prisma.inventory.findMany({ where: { id: { in: ids }, user_id: userId }, include: { vendor: { select: { default_return_days: true } } } });
    const tracking = order.tracking_numbers[0];
    try {
      if (settings.updateShipping && ['shipped', 'delivered'].includes(order.status) && tracking) {
        for (const r of rows.filter((x) => ['PRE_ORDER', 'PURCHASED'].includes(x.receiving_status))) {
          // Sold out before the email was read: keep the number, not the move.
          if (isSoldOut(r)) {
            if (!r.tracking_number) {
              await prisma.$transaction((tx) => saveTrackingOnly(tx, userId, r, tracking, order.id));
              summary.tracking += 1;
            }
            continue;
          }
          if (await runAction(prisma, userId, r, 'add_tracking', { tracking_number: r.tracking_number || tracking }, order.id)) summary.tracking += 1;
        }
      }
      // Shipped with no tracking number (Amazon's emails have none): Inbound
      // without one; the To-Do asks for the number. Other stores' shipped
      // emails carry the number, so one without it is left for the next.
      if (settings.updateShipping && order.merchant === 'amazon' && order.status === 'shipped' && !tracking) {
        for (const r of rows.filter((x) => statusTransitions.SYSTEM_ACTION_FROM.inventory.mark_shipped.includes(x.receiving_status) && !isSoldOut(x))) {
          if (await runAction(prisma, userId, r, 'mark_shipped', {}, order.id)) summary.shipped += 1;
        }
      }
      // Delivered to another state with no cash-out sale logged: it may be a
      // cash-out sale the user forgot, or something of theirs. The To-Do asks.
      let deliveredAway = false;
      if (settings.updateShipping && order.status === 'delivered') {
        const fresh = await prisma.inventory.findMany({ where: { id: { in: ids }, user_id: userId } });
        const sales = await openCashoutSales(prisma, userId, fresh.map((r) => r.id));
        for (const r of fresh.filter((x) => statusTransitions.SYSTEM_ACTION_FROM.inventory.mark_delivered.includes(x.receiving_status))) {
          const toCashout = cashoutDelivery(order, settings.homeState, r, sales);
          if (toCashout && !toCashout.length) deliveredAway = true;
          if (toCashout) {
            for (const sale of toCashout) {
              if (await deliverToProvider(prisma, userId, sale, tracking, order.last_seen, order.id)) summary.toProvider += 1;
            }
          } else if (!isDeliveryReverted('inventory', r) && await runAction(prisma, userId, r, 'mark_delivered', { delivered_at: order.last_seen }, order.id)) summary.delivered += 1;
        }
      }
      if (settings.returnReminders && order.status === 'delivered') await fillReturnBy(prisma, userId, rows, order);

      // A cancellation changes stock and money: always a To-Do, never done on its own.
      let attention = null;
      if (order.status === 'cancelled' && rows.some((r) => !r.cancelled_at)) attention = 'cancelled';
      if (['refund', 'return'].includes(order.status)) attention = 'refund';
      if (deliveredAway) attention = 'delivered_away';
      if (attention) summary.attention += 1;
      await prisma.emailOrder.update({ where: { id: order.id }, data: { applied_status: order.status, attention } });
    } catch (err) {
      // A record that changed under us (or a refused action) is left as is.
      console.error(`[email] update for order ${order.id} skipped: ${err?.status || err?.code || 'error'}`);
      await prisma.emailOrder.update({ where: { id: order.id }, data: { applied_status: order.status } });
    }
  }
  return summary;
}

// "Add Tracking Number" on the To-Do: the number goes on every purchase linked
// to the order that has none. Pre-order / Purchased ones go Inbound (Add
// Tracking); Inbound and sold-out ones just get the number. Each is logged with Undo.
async function setOrderTracking(prisma, userId, order, trackingNumber) {
  const tracking = String(trackingNumber || '').trim();
  if (!tracking) throw Object.assign(new Error('Enter a tracking number.'), { status: 400 });
  if (tracking.length > 100) throw Object.assign(new Error('That tracking number is too long.'), { status: 400 });
  const matches = await prisma.emailMatch.findMany({ where: { user_id: userId, order_id: order.id, state: 'linked', record_type: 'purchase' } });
  const ids = matches.flatMap((m) => m.record_ids);
  if (!ids.length) throw Object.assign(new Error('This order is not linked to a purchase.'), { status: 409 });
  return prisma.$transaction(async (tx) => {
    const rows = await tx.inventory.findMany({ where: { id: { in: ids }, user_id: userId, cancelled_at: null, OR: [{ tracking_number: null }, { tracking_number: '' }] } });
    let updated = 0;
    for (const r of rows) {
      const notArrived = ['PRE_ORDER', 'PURCHASED'].includes(r.receiving_status);
      if (notArrived && !isSoldOut(r)) {
        const result = await statusTransitions.applyTransition(tx, 'inventory', r, 'add_tracking', { tracking_number: tracking, user_id: userId });
        await activityLog.logStatus(tx, userId, 'inventory', r, result, { source: 'email', extra: { email_order_id: order.id } });
        updated += 1;
      } else if (notArrived || r.receiving_status === 'INBOUND') {
        await saveTrackingOnly(tx, userId, r, tracking, order.id);
        updated += 1;
      }
    }
    return { updated };
  }, { timeout: 30000, maxWait: 10000 });
}

// Delivery emails used to put cash-out drop-ships On Hand. Within Undo's
// window, each of those is undone (the purchase goes back to how it was) and
// its cash-out sale moves to Delivered to Provider instead, which then waits
// on the Automation page like any other change. The fixed entry and its undo
// go to Done, marked as fixed by the sync. Undone entries aren't found again,
// so this is a no-op once they're all fixed.
async function repairCashoutDeliveries(prisma, userId, settings) {
  if (!settings.updateShipping || !prisma.activityLog) return 0;
  const since = new Date(Date.now() - activityLog.UNDO_WINDOW_DAYS * DAY);
  const entries = await prisma.activityLog.findMany({
    where: {
      user_id: userId, source: 'email', kind: 'status', record_type: 'purchase', undone_at: null,
      created_at: { gte: since }, detail: { path: ['action'], equals: 'mark_delivered' },
    },
    orderBy: { created_at: 'asc' },
    take: 300,
  });
  if (!entries.length) return 0;
  const orderIds = [...new Set(entries.map((e) => e.detail?.email_order_id).filter(Boolean))];
  const orders = new Map((await prisma.emailOrder.findMany({ where: { id: { in: orderIds }, user_id: userId } })).map((o) => [o.id, o]));
  const rows = new Map((await prisma.inventory.findMany({ where: { id: { in: entries.map((e) => e.record_id) }, user_id: userId, receiving_status: 'ON_HAND' } })).map((r) => [r.id, r]));
  const sales = await openCashoutSales(prisma, userId, [...rows.keys()]);
  let fixed = 0;
  for (const entry of entries) {
    const order = orders.get(entry.detail?.email_order_id);
    const row = rows.get(entry.record_id);
    if (!order || !row) continue;
    const toCashout = cashoutDelivery(order, settings.homeState, row, sales);
    if (!toCashout) continue;
    try {
      const { entry: undo } = await activityLog.undoActivity(userId, entry.id, { source: 'email' });
      const stamp = { reviewed_at: new Date(), review_via: 'repair' };
      await prisma.activityLog.update({ where: { id: entry.id }, data: { review_state: 'rejected', ...stamp } });
      if (undo?.id) await prisma.activityLog.update({ where: { id: undo.id }, data: { review_state: 'confirmed', ...stamp } });
      for (const sale of toCashout) {
        await deliverToProvider(prisma, userId, sale, order.tracking_numbers[0], entry.detail?.fields?.received_at?.after || order.last_seen, order.id);
      }
      fixed += 1;
    } catch (err) {
      // Changed by hand since (or otherwise refused): left as it is.
      console.error(`[email] cash-out delivery repair skipped for ${entry.id}: ${err?.status || err?.code || 'error'}`);
    }
  }
  return fixed;
}

// Cash-out receipts (Points4Days): the items were scanned in and the money is
// owed. Each linked sale gets the receipt's tracking number and serials (blank
// fields only), then moves to Waiting for Payment, with Undo.
async function applyCashoutReceipt(prisma, userId, order, saleIds) {
  const sales = await prisma.sales.findMany({
    where: { id: { in: saleIds }, inventory: { user_id: userId } },
    include: { platform: { select: { name: true, type: true } }, inventory: { select: { product_name: true, tracking_number: true } } },
  });
  if (!sales.length) return { received: 0 };
  const label = labelFor(order.merchant);
  const receipt = order.order_number ? `receipt ${order.order_number}` : 'receipt';
  // Every linked sale pays one line; with no lines read, the receipt pays them all.
  const { lines, pairs } = pairCashoutLines(order, sales, { minScore: -Infinity });
  const paysFor = new Map(pairs.map((p) => [p.sale.id, p.line]));

  const edits = sales.map((sale) => {
    const line = paysFor.get(sale.id);
    if (!line) return null;
    const data = {};
    if (!sale.tracking_number && line.tracking) { data.tracking_number = line.tracking; data.carrier = sale.carrier || carrierFor(line.tracking); }
    const serials = (line.serials || []).filter((s) => !String(sale.notes || '').includes(s));
    if (serials.length) data.notes = `${sale.notes ? `${sale.notes}\n` : ''}Serials (${label} ${receipt}): ${serials.join(', ')}`;
    return Object.keys(data).length ? { id: sale.id, data } : null;
  }).filter(Boolean);
  if (edits.length) {
    await prisma.$transaction((tx) => trackChange(tx, userId, {
      action: 'edit', recordType: 'sale', source: 'email', recordId: edits[0].id, extra: { email_order_id: order.id },
      refs: async () => ({ sales: edits.map((e) => e.id) }),
    }, async () => {
      for (const e of edits) await tx.sales.update({ where: { id: e.id }, data: e.data });
      return null;
    }));
  }

  // The receipt means the items were scanned in and the money is owed; the
  // cash-out often pays weeks later. Each sale it covers moves to Waiting for
  // Payment (one Activity entry each, with Undo). Payment comes from a later
  // check email (Points4Days) or the user marking it paid.
  const due = sales.filter((s) => !s.paid_at && paysFor.has(s.id)
    && statusTransitions.SYSTEM_ACTION_FROM.sale.receipt_received.includes(s.workflow_status));
  let received = 0;
  for (const sale of due) {
    await prisma.$transaction(async (tx) => {
      const fresh = await tx.sales.findFirst({ where: { id: sale.id, inventory: { user_id: userId } }, include: { inventory: true } });
      if (!fresh || fresh.paid_at || !statusTransitions.SYSTEM_ACTION_FROM.sale.receipt_received.includes(fresh.workflow_status)) return;
      const result = await statusTransitions.applyTransition(tx, 'sale', fresh, 'receipt_received', { received_at: order.last_seen || new Date(), user_id: userId });
      await activityLog.logStatus(tx, userId, 'sale', fresh, result, { source: 'email', extra: { email_order_id: order.id } });
      received += 1;
    });
  }
  return { received };
}

async function applyCashoutReceipts(prisma, userId, settings) {
  if (!settings.cashoutPayouts) return 0;
  const orders = await prisma.emailOrder.findMany({
    where: { user_id: userId, id: { in: await unappliedOrderIds(prisma, userId, { type: 'sale', matchState: 'linked', status: 'payout', merchants: [...CASHOUTS], take: 200 }) } },
    include: { matches: { where: { state: 'linked', record_type: 'sale' } } },
    orderBy: { last_seen: 'asc' },
  });
  let received = 0;
  for (const order of orders) {
    try {
      received += (await applyCashoutReceipt(prisma, userId, order, order.matches.flatMap((m) => m.record_ids))).received;
    } catch (err) {
      console.error(`[email] cash-out receipt ${order.id} skipped: ${err?.status || err?.code || 'error'}`);
    }
    await prisma.emailOrder.update({ where: { id: order.id }, data: { applied_status: order.status } });
  }
  return received;
}

// Sales whose payments add up to `target` cents: all of them when they do,
// else the fewest, oldest first. Small sets only (a check covers a few weeks).
function salesForAmount(sales, target, { maxSales = 12, maxNodes = 200000, cents = (s) => Math.round(Number(s.paid_amount) * 100) } = {}) {
  const amounts = sales.map(cents);
  if (amounts.reduce((t, a) => t + a, 0) === target) return sales;
  const pool = sales.map((s, i) => ({ s, a: amounts[i] })).slice(-30);
  let best = null;
  let nodes = 0;
  const walk = (start, picked, sum) => {
    if (nodes++ > maxNodes || (best && picked.length >= best.length)) return;
    if (sum === target) { best = [...picked]; return; }
    if (picked.length >= maxSales) return;
    for (let i = start; i < pool.length; i += 1) {
      if (sum + pool[i].a > target) continue;
      picked.push(pool[i].s);
      walk(i + 1, picked, sum + pool[i].a);
      picked.pop();
    }
  };
  walk(0, [], 0);
  return best;
}

// What each sale waiting on a receipt from this cash-out is owed, from the
// receipt lines (the whole receipt when it names no lines). Oldest first.
async function owedFromReceipts(prisma, userId, merchant, before) {
  const receipts = await prisma.emailOrder.findMany({
    where: { user_id: userId, merchant, type: 'sale', status: 'payout', match_state: 'linked', last_seen: { lte: before, gte: new Date(before.getTime() - 180 * DAY) } },
    include: { matches: { where: { state: 'linked', record_type: 'sale' } } },
    orderBy: { last_seen: 'asc' },
    take: 200,
  });
  const owed = [];
  const seen = new Set();
  for (const receipt of receipts) {
    const ids = receipt.matches.flatMap((m) => m.record_ids);
    if (!ids.length) continue;
    const sales = await prisma.sales.findMany({
      where: { id: { in: ids }, inventory: { user_id: userId } },
      include: { platform: { select: { name: true, type: true } }, inventory: { select: { product_name: true, tracking_number: true } } },
    });
    const { lines, pairs } = pairCashoutLines(receipt, sales, { minScore: -Infinity });
    const amountOf = new Map(lines.length
      ? pairs.map((p) => [p.sale.id, Number(p.line.total || 0)])
      : (sales.length === 1 ? [[sales[0].id, Number(receipt.total || 0)]] : []));
    for (const sale of sales) {
      const amount = amountOf.get(sale.id);
      if (seen.has(sale.id) || sale.paid_at || sale.workflow_status !== 'WAITING_FOR_PAYMENT' || !(amount > 0)) continue;
      seen.add(sale.id);
      owed.push({ sale, cents: Math.round(amount * 100), receipt });
    }
  }
  return owed;
}

// Check notices ("... has a check waiting for you for $1,478.25", check 1185):
// the cash-out paid what it owed as a check. The sales whose receipts add up
// to the check are not marked paid on their own: the To-Do asks ("Mark these
// sales paid?", payCheck below). Sales paid to the "<site> balance" before
// receipts stopped meaning paid are only relabelled, so they still move to
// the check by themselves. A recent check is a To-Do to deposit once paid.
const CHECK_TODO_DAYS = 14;
function checkFacts(order) {
  const label = labelFor(order.merchant);
  const number = String(order.order_number || '').replace(/^CHECK\s*/i, '');
  const issued = order.last_seen || order.first_seen || new Date();
  return {
    label, checkName: `${label} check${number ? ` #${number}` : ''}`, issued,
    recent: Date.now() - issued.getTime() <= CHECK_TODO_DAYS * DAY,
    cutoff: new Date(issued.getTime() + DAY),
  };
}

async function applyCashoutCheck(prisma, userId, order) {
  const { label, checkName, recent, cutoff } = checkFacts(order);
  const target = Math.round(Number(order.total || 0) * 100);
  let chosen = [];
  if (target > 0) {
    const owed = (await owedFromReceipts(prisma, userId, order.merchant, cutoff)).map((o) => ({ ...o, kind: 'owed' }));
    const onBalance = (await prisma.sales.findMany({
      where: { inventory: { user_id: userId }, payout_account: `${label} balance`, paid_at: { lte: cutoff }, paid_amount: { not: null } },
      orderBy: { paid_at: 'asc' },
      take: 200,
    })).map((sale) => ({ sale, cents: Math.round(Number(sale.paid_amount) * 100), kind: 'balance' }));
    chosen = salesForAmount([...onBalance, ...owed], target, { cents: (o) => o.cents }) || [];
  }
  const toPay = chosen.filter((o) => o.kind === 'owed');
  const toMove = chosen.filter((o) => o.kind === 'balance').map((o) => o.sale);
  if (toMove.length) {
    await prisma.$transaction((tx) => trackChange(tx, userId, {
      action: 'edit', recordType: 'sale', source: 'email', recordId: toMove[0].id, extra: { email_order_id: order.id },
      refs: async () => ({ sales: toMove.map((s) => s.id) }),
    }, async () => {
      for (const s of toMove) await tx.sales.update({ where: { id: s.id }, data: { payout_account: checkName, paid_reference: `${checkName}, ${s.paid_reference || 'paid to balance'}`.slice(0, 250) } });
      return null;
    }));
    await prisma.emailMatch.create({ data: {
      user_id: userId, order_id: order.id, record_type: 'sale', record_ids: toMove.map((s) => s.id).sort(), score: 100, band: 'high',
      reasons: [{ code: 'check', text: `Paid out ${toMove.length} sale${toMove.length === 1 ? '' : 's'} from your ${label} balance`, points: 100 }],
      state: 'linked', auto: true, decided_at: new Date(),
    } });
  }
  if (toPay.length) {
    // The sales to mark paid, kept as a suggestion for the To-Do.
    await prisma.emailMatch.create({ data: {
      user_id: userId, order_id: order.id, record_type: 'sale', record_ids: toPay.map((o) => o.sale.id).sort(), score: 100, band: 'high',
      reasons: [{ code: 'check', text: `Pays ${toPay.length} sale${toPay.length === 1 ? '' : 's'} from your ${label} receipts`, points: 100 }],
      state: 'suggested', auto: true,
    } });
  }
  await prisma.emailOrder.update({
    where: { id: order.id },
    data: {
      applied_status: order.status,
      match_state: toMove.length && !toPay.length ? 'linked' : 'unmatched',
      attention: toPay.length ? 'check_paid' : recent ? 'deposit_check' : null,
    },
  });
  return { moved: toMove.length, toPay: toPay.length };
}

// The To-Do's "Mark paid" on a check: the suggested sales, if every one is
// still waiting for this check's money, are marked paid to "<site> check #N"
// (one Activity entry with Undo). Then the check is a To-Do to deposit.
async function payCheck(prisma, userId, orderId) {
  const order = await prisma.emailOrder.findFirst({ where: { id: orderId, user_id: userId, type: 'check' } });
  if (!order) throw Object.assign(new Error('Check not found.'), { status: 404 });
  const match = await prisma.emailMatch.findFirst({ where: { user_id: userId, order_id: order.id, state: 'suggested', record_type: 'sale' }, orderBy: { created_at: 'desc' } });
  if (order.attention !== 'check_paid' || !match) throw Object.assign(new Error('This check has nothing left to mark paid.'), { status: 409 });
  const { checkName, recent, cutoff } = checkFacts(order);
  const owed = new Map((await owedFromReceipts(prisma, userId, order.merchant, cutoff)).map((o) => [o.sale.id, o]));
  const paying = match.record_ids.map((id) => owed.get(id));
  if (paying.some((o) => !o)) {
    throw Object.assign(new Error('Some of these sales changed since the check came in (paid or moved). Mark them paid from the sale instead.'), { status: 409 });
  }
  const { activity } = await markSalesPaid({
    client: prisma, userId, saleIds: match.record_ids, source: 'web', extra: { email_order_id: order.id },
    payoutDate: order.last_seen || order.first_seen || new Date(), payoutAmount: (paying.reduce((t, o) => t + o.cents, 0) / 100).toFixed(2),
    payoutAccount: checkName, payoutReference: checkName,
  });
  await prisma.emailMatch.update({ where: { id: match.id }, data: { state: 'linked', decided_at: new Date() } });
  await prisma.emailOrder.update({ where: { id: order.id }, data: { match_state: 'linked', attention: recent ? 'deposit_check' : null } });
  return { paid: match.record_ids.length, activity_id: activity?.id || null };
}

// "Not this" on a check's To-Do: drop the suggestion; a recent check still
// asks to be deposited.
async function declineCheck(prisma, userId, orderId) {
  const order = await prisma.emailOrder.findFirst({ where: { id: orderId, user_id: userId, type: 'check' } });
  if (!order) throw Object.assign(new Error('Check not found.'), { status: 404 });
  await prisma.emailMatch.updateMany({ where: { user_id: userId, order_id: order.id, state: 'suggested' }, data: { state: 'rejected', decided_at: new Date() } });
  await prisma.emailOrder.update({ where: { id: order.id }, data: { attention: checkFacts(order).recent ? 'deposit_check' : null } });
  return { declined: true };
}

async function applyCashoutChecks(prisma, userId, settings) {
  if (!settings.cashoutPayouts) return 0;
  const orders = await prisma.emailOrder.findMany({
    where: { user_id: userId, id: { in: await unappliedOrderIds(prisma, userId, { type: 'check', status: 'check', merchants: [...CASHOUTS], oldestBy: 'first_seen', take: 100 }) } },
    orderBy: { first_seen: 'asc' },
  });
  let moved = 0;
  for (const order of orders) {
    try {
      moved += (await applyCashoutCheck(prisma, userId, order)).moved;
    } catch (err) {
      console.error(`[email] cash-out check ${order.id} skipped: ${err?.status || err?.code || 'error'}`);
      await prisma.emailOrder.update({ where: { id: order.id }, data: { applied_status: order.status } });
    }
  }
  return moved;
}

const money = (v) => (v == null ? 0 : Number(v));
const round2 = (n) => Math.round(n * 100) / 100;

// One purchase per item in the email (or one for the whole order when the
// items couldn't be read). Tax and shipping are shared by item cost.
// The purchases, their link and the order's state are written in one
// transaction, under a lock on the order: a double click, two mailboxes
// syncing at once, or a crash part-way can't add the same order twice.
async function createPurchasesFromOrder(prisma, userId, order, { auto = false } = {}) {
  if (order.type !== 'purchase' || order.total == null || ['cancelled', 'refund'].includes(order.status)) return null;
  const existing = await prisma.emailMatch.findFirst({ where: { order_id: order.id, state: 'linked' } });
  if (existing) return null;
  const vendors = await prisma.platform.findMany({ where: { user_id: userId, type: 'Vendor' }, select: { id: true, name: true } });
  const vendor = vendors.find((v) => nameMatches(order.merchant, v.name) === true) || null;
  const last4 = (String(order.payment_hint || '').match(/(\d{4})$/) || [])[1];
  const card = last4 ? await prisma.paymentMethod.findFirst({ where: { user_id: userId, last4 }, select: { id: true } }) : null;

  const listed = Array.isArray(order.items) ? order.items.filter((i) => i && i.name) : [];
  // Amazon categories ("Supplements") or a list the email says is incomplete
  // ("+1 more item") without prices: one purchase for the whole order, named
  // after what is known, so no single item takes the order's total.
  const partial = listed.some((i) => i.category || i.more) && !listed.filter((i) => !i.more).every((i) => i.total != null);
  const items = partial ? [] : listed;
  const summary = listed.map((i) => (i.quantity > 1 && !i.more ? `${i.quantity} ${i.name}` : i.name)).join(', ');
  const tax = money(order.tax);
  const shipping = money(order.shipping);
  const lines = items.length
    ? items.map((i) => {
      const quantity = Math.max(1, Number(i.quantity) || 1);
      const lineTotal = i.total != null ? Number(i.total) : i.unit_price != null ? Number(i.unit_price) * quantity : null;
      return { name: String(i.name).slice(0, 200), quantity, lineTotal };
    })
    : [{ name: `${labelFor(order.merchant)} order${order.order_number ? ` ${order.order_number}` : ''}${summary ? `: ${summary}` : ''}`.slice(0, 200), quantity: 1, lineTotal: money(order.subtotal ?? order.total) - (order.subtotal != null ? 0 : tax + shipping) }];
  // Lines without a price share what's left of the item cost evenly.
  const itemsCost = money(order.subtotal ?? (money(order.total) - tax - shipping + money(order.discount)));
  const known = lines.reduce((t, l) => t + (l.lineTotal || 0), 0);
  const unknown = lines.filter((l) => l.lineTotal == null);
  for (const l of unknown) l.lineTotal = Math.max(0, (itemsCost - known) / unknown.length);
  const base = lines.reduce((t, l) => t + l.lineTotal, 0) || 1;
  const discount = money(order.discount);

  return prisma.$transaction(async (tx) => {
    await lockOrder(tx, order.id);
    // Checked again now that the lock is held.
    const current = await tx.emailOrder.findFirst({ where: { id: order.id, user_id: userId }, select: { match_state: true, status: true } });
    if (!current || current.match_state === 'linked' || ['cancelled', 'refund'].includes(current.status)) return null;
    if (await tx.emailMatch.findFirst({ where: { order_id: order.id, state: 'linked' } })) return null;
    const { result: created } = await trackChange(tx, userId, {
      action: 'create', recordType: 'purchase', source: 'email', extra: { email_order_id: order.id },
      recordId: (made) => made?.[0]?.id,
      refs: async (_t, made) => ({ inventory: (made || []).map((r) => r.id) }),
    }, async () => {
    const out = [];
    for (const l of lines) {
      const share = l.lineTotal / base;
      const unit = round2((l.lineTotal - discount * share) / l.quantity);
      const lineTax = round2(tax * share);
      const lineShip = round2(shipping * share);
      out.push(await tx.inventory.create({ data: {
        user_id: userId, product_name: l.name, vendor_id: vendor?.id || null, payment_method_id: card?.id || null,
        purchase_date: order.first_seen || new Date(),
        unit_purchase_cost: unit, unit_purchase_cost_decimal: unit, qty_purchased: l.quantity, qty_on_hand: l.quantity,
        sales_tax: lineTax, sales_tax_decimal: lineTax, shipping_cost_inbound: lineShip, shipping_cost_inbound_decimal: lineShip,
        order_number: order.order_number, tracking_number: order.tracking_numbers[0] || null,
        carrier: order.tracking_numbers[0] ? carrierFor(order.tracking_numbers[0]) : null,
        receiving_status: order.tracking_numbers.length ? 'INBOUND' : 'PURCHASED',
        notes: 'Created from an order email',
      } }));
    }
    return out;
    });
    // Suggestions the order had are settled by this link.
    await tx.emailMatch.updateMany({ where: { order_id: order.id, state: 'suggested' }, data: { state: 'rejected', decided_at: new Date() } });
    await tx.emailMatch.create({ data: {
      user_id: userId, order_id: order.id, record_type: 'purchase', record_ids: created.map((r) => r.id).sort(), score: 100, band: 'high',
      reasons: [{ code: 'created', text: auto ? 'Created automatically from the order email' : 'Created from this email', points: 100 }],
      state: 'linked', auto, decided_at: new Date(),
    } });
    await tx.emailOrder.update({ where: { id: order.id }, data: { match_state: 'linked', applied_status: null } });
    return created;
  }, { timeout: 30000, maxWait: 10000 });
}


// A purchase made from an email before its items could be read is named
// "GameStop order 1101…". Once the order's emails name the items (a later
// email, or a reader update), the purchase takes that name, unless the user
// renamed it. One purchase per order only; logged with Undo.
const ownedName = (name, merchant) => String(name || '').startsWith(`${labelFor(merchant)} order`);
async function namePlaceholderPurchases(prisma, userId) {
  // Start from the purchases that still have a placeholder name (few), not
  // from every linked order (which grows without end).
  const placeholders = await prisma.inventory.findMany({
    where: { user_id: userId, notes: 'Created from an order email', product_name: { contains: ' order' } },
    select: { id: true }, orderBy: { created_at: 'desc' }, take: 300,
  });
  if (!placeholders.length) return 0;
  const matches = await prisma.emailMatch.findMany({
    where: { user_id: userId, state: 'linked', record_type: 'purchase', record_ids: { hasSome: placeholders.map((p) => p.id) } },
    include: { order: { select: { id: true, merchant: true, items: true } } },
  });
  let named = 0;
  for (const m of matches) {
    if (!(m.reasons || []).some((r) => r.code === 'created') || m.record_ids.length !== 1) continue;
    const items = (Array.isArray(m.order.items) ? m.order.items : []).filter((i) => i && i.name && !i.category && !i.more);
    if (!items.length) continue;
    const row = await prisma.inventory.findFirst({ where: { id: m.record_ids[0], user_id: userId, notes: 'Created from an order email' }, select: { id: true, product_name: true } });
    if (!row || !ownedName(row.product_name, m.order.merchant)) continue;
    const name = (items.length === 1 ? items[0].name : items.map((i) => (Number(i.quantity) > 1 ? `${i.quantity} ${i.name}` : i.name)).join(', ')).slice(0, 200);
    await prisma.$transaction((tx) => trackChange(tx, userId, {
      action: 'edit', recordType: 'purchase', source: 'email', recordId: row.id, extra: { email_order_id: m.order.id },
      refs: async () => ({ inventory: [row.id] }),
    }, () => tx.inventory.update({ where: { id: row.id }, data: { product_name: name } })));
    named += 1;
  }
  return named;
}

module.exports = { repairCashoutDeliveries, cashoutDelivery, unappliedOrderIds, namePlaceholderPurchases, applyOrderUpdates, setOrderTracking, applyCashoutReceipt, applyCashoutReceipts, applyCashoutChecks, salesForAmount, createPurchasesFromOrder, payCheck, declineCheck, RETURN_DAYS };
