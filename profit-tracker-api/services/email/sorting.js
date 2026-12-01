// Sorts store orders that match no purchase: cashout (an Amazon order shipped
// to a cash-out's name: add it, like resale), resale (add it), personal (set
// aside as Not business), or ask (a To-Do asks). Each gets a reason the user
// can read. Rules, in order:
//   1. Amazon, ship-to name in the user's cash-out names   -> cashout
//   2. Amazon, ship-to name in the user's personal names   -> personal
//   3. The user's own word list ("Purina", "cat food"),
//      matched in item names and Amazon categories         -> personal
//   4. An item the user has bought before (their purchases) -> resale
//   5. 2 or more of one item                                -> resale
//   6. Anything else                                        -> ask
// "kept" (the user said it's business) and "declined" (the user said no to
// the purchase made automatically) are never changed. Cancelled and
// refunded orders aren't sorted.
const { logEvent } = require('../activityLog');
const { itemOverlap } = require('./match');
const { SENDERS } = require('./config');

const SKIP = new Set(['cancelled', 'refund', 'return']);
const labelFor = (merchant) => SENDERS.find((s) => s.key === merchant)?.label || String(merchant || '').replace(/^custom:/, '');
const stateOf = (shipTo) => (String(shipTo || '').match(/,\s*([A-Z]{2})$/) || [])[1] || null;
// A keyword matches the ship-to name when they are equal, or the name starts
// with it and the next character is not a letter (case and edge spaces don't
// count): "Sam" matches "Sam4521", "XYZ" matches "XYZ #1234", but "Sa" does
// not match "Sam4521" and "CSG" does not match "CSGO Fan".
const matches = (shipName, name) => {
  const n = String(name || '').trim().toLowerCase();
  const ship = String(shipName || '').trim().toLowerCase();
  if (!n || !ship.startsWith(n)) return false;
  return ship.length === n.length || !/\p{L}/u.test(ship[n.length]);
};
// Of the keywords that match, the longest wins ("CSG2" over "CSG").
const longest = (shipName, list, key = (e) => e) => list
  .filter((e) => matches(shipName, key(e)))
  .reduce((best, e) => (!best || String(key(e)).trim().length > String(key(best)).trim().length ? e : best), null);

function sortOrder(order, { personalWords = [], personalNames = [], cashoutNames = [], cashoutLabels = {}, pastNames = [] }) {
  const items = Array.isArray(order.items) ? order.items.filter((i) => i && i.name) : [];
  const named = items.filter((i) => !i.category && !i.more);
  if (order.merchant === 'amazon' && order.ship_name) {
    const cash = longest(order.ship_name, cashoutNames, (e) => e.name);
    if (cash) {
      const label = cashoutLabels[cash.connectionId];
      return { leaning: 'cashout', cashoutConnectionId: cash.connectionId, reason: `Ships to ${order.ship_name}${label ? ` (${label})` : ''}` };
    }
    if (longest(order.ship_name, personalNames)) return { leaning: 'personal', reason: `Ships to ${order.ship_name}` };
  }
  // Item names and category names ("Pet Supplies").
  const text = items.map((i) => i.name).join(' ').toLowerCase();
  const word = personalWords.find((w) => w && text.includes(String(w).toLowerCase()));
  if (word) return { leaning: 'personal', reason: `Has "${word}"` };
  const seen = named.find((i) => pastNames.some((name) => itemOverlap([i], [name]) >= 0.6));
  if (seen) return { leaning: 'resale', reason: 'You\'ve bought this before' };
  if (named.some((i) => Number(i.quantity) >= 2)) {
    const most = Math.max(...named.map((i) => Number(i.quantity) || 1));
    return { leaning: 'resale', reason: `${most} of the same item` };
  }
  return { leaning: 'ask', reason: null };
}

async function sortOrders(prisma, userId, settings) {
  const orders = await prisma.emailOrder.findMany({
    where: { user_id: userId, type: 'purchase', match_state: 'unmatched', OR: [{ leaning: null }, { leaning: { notIn: ['kept', 'declined'] } }] },
    // Newest first, so new orders are always sorted however many older ones wait.
    orderBy: { last_seen: { sort: 'desc', nulls: 'last' } },
    take: 300,
  });
  const due = orders.filter((o) => !SKIP.has(o.status));
  if (!due.length) return { resale: 0, cashout: 0, personal: 0, ask: 0 };
  const past = await prisma.inventory.findMany({ where: { user_id: userId }, select: { product_name: true }, orderBy: { purchase_date: 'desc' }, take: 2000 });
  const connections = await prisma.cashoutConnection.findMany({ where: { user_id: userId }, select: { id: true, display_name: true } });
  const options = {
    personalWords: Array.isArray(settings.personalWords) ? settings.personalWords : [],
    personalNames: Array.isArray(settings.personalNames) ? settings.personalNames : [],
    cashoutNames: Array.isArray(settings.cashoutNames) ? settings.cashoutNames : [],
    cashoutLabels: Object.fromEntries(connections.filter((c) => c.display_name).map((c) => [c.id, c.display_name])),
    pastNames: past.map((p) => p.product_name).filter(Boolean),
  };
  const summary = { resale: 0, cashout: 0, personal: 0, ask: 0 };
  for (const order of due) {
    const { leaning, reason, cashoutConnectionId = null } = sortOrder(order, options);
    summary[leaning] += 1;
    if (leaning === order.leaning && reason === order.leaning_reason && cashoutConnectionId === (order.cashout_connection_id ?? null)) continue;
    if (leaning === 'personal') {
      await prisma.emailOrder.update({ where: { id: order.id }, data: { leaning, leaning_reason: reason, cashout_connection_id: null, match_state: 'dismissed' } });
      // Shown on the Automation page; "Not business" in Settings > Email brings it back.
      await logEvent(prisma, userId, {
        recordType: 'email_sort', recordId: order.id, action: 'personal', source: 'email',
        name: `${labelFor(order.merchant)} order${order.order_number ? ` ${order.order_number}` : ''}`,
        detail: { reason, total: order.total != null ? String(order.total) : null, items: (order.items || []).map((i) => i.name).slice(0, 5) },
      }).catch(() => {});
    } else {
      await prisma.emailOrder.update({ where: { id: order.id }, data: { leaning, leaning_reason: reason, cashout_connection_id: cashoutConnectionId } });
    }
  }
  return summary;
}

module.exports = { sortOrders, sortOrder, stateOf };
