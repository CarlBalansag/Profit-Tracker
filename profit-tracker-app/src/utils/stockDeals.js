// Inventory > My cash-outs and Other cash-outs: the items in stock that a
// cash-out is taking, with what each pays and the profit against the item's
// cost. Matching is by name (shared/stockMatch.mjs); see that file for how
// sure each level is.
import { matchName, prepareCandidate } from '../../../shared/stockMatch.mjs';
import { roundCents } from '../../../shared/finance.mjs';
import { isOfferOpen } from './cashoutDeals';

// "Not this" choices, per device: `${product name}::${offer id}`.
const HIDDEN_KEY = 'inventory-stock-match-hidden';
export const hiddenKey = (productName, offerId) => `${productName}::${offerId}`;
export function loadHidden(storage = globalThis.localStorage) {
  try {
    const list = JSON.parse(storage?.getItem(HIDDEN_KEY) || '[]');
    return new Set(Array.isArray(list) ? list : []);
  } catch {
    return new Set();
  }
}
export function saveHidden(set, storage = globalThis.localStorage) {
  try { storage?.setItem(HIDDEN_KEY, JSON.stringify([...set].slice(-500))); } catch { /* storage full or blocked */ }
}

const number = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);

// Whether a connected cash-out's deal still takes units, in words.
export function dealState(deal) {
  if (deal.capacity?.full) return 'Full';
  if (!isOfferOpen(deal)) return 'Closed';
  if (deal.capacity?.locked) return 'Locked';
  return 'Open';
}

// One candidate per deal item, from GET /api/cashouts/deals' results.
export function cashoutCandidates(results = []) {
  const out = [];
  for (const res of results || []) {
    const connection = res.connection || {};
    const cashout = connection.displayName || String(connection.provider || 'Cash-out').toUpperCase();
    for (const deal of Array.isArray(res.deals) ? res.deals : []) {
      const items = Array.isArray(deal.items) && deal.items.length ? deal.items : [{ id: null, name: deal.name }];
      for (const item of items) {
        out.push({
          id: `${connection.id}:${deal.id}`,
          deal,
          item,
          cashout,
          connectionId: connection.id,
          payout: number(item.payout) > 0 ? Number(item.payout) : number(deal.payout),
          prepared: prepareCandidate({ names: [item.name, deal.name], ids: [...(item.upcs || []), item.sku].filter(Boolean) }),
        });
      }
    }
  }
  return out;
}

// Profit per unit and for every unit in stock, and the return on what a unit
// cost (ROI %, one decimal).
const profitOf = (payout, unitCost, qty) => {
  if (payout === null || unitCost === null) return { profit: null, totalProfit: null, roi: null };
  const profit = roundCents(payout - unitCost);
  return {
    profit,
    totalProfit: roundCents(profit * qty),
    roi: unitCost > 0 ? Math.round((profit / unitCost) * 1000) / 10 : null,
  };
};

const unitCostOf = (group) => (group.totalQty > 0 ? group.totalCost / group.totalQty : null);

// Sorted best first: highest total profit an item's best open offer gives.
const byBestTotal = (a, b) => (b.best ?? -Infinity) - (a.best ?? -Infinity) || a.name.localeCompare(b.name);

// My cash-outs: every in-stock product (Inventory page groups: product_name,
// totalQty, totalCost) with the connected cash-out deals taking it.
export function matchStockToDeals(groups, candidates, hidden = new Set()) {
  const rows = [];
  for (const group of groups) {
    const unitCost = unitCostOf(group);
    const perDeal = new Map();
    for (const m of matchName(group.product_name, candidates)) {
      const c = m.candidate;
      if (hidden.has(hiddenKey(group.product_name, c.id)) || perDeal.has(c.id)) continue;
      perDeal.set(c.id, {
        id: c.id,
        cashout: c.cashout,
        dealName: c.deal.name,
        itemName: c.item.name || c.deal.name,
        dealUrl: c.deal.dealUrl || null,
        payout: c.payout,
        retail: number(c.item.retail) ?? number(c.deal.retail),
        state: dealState(c.deal),
        expiresAt: c.deal.expiresAt || null,
        capacity: c.deal.capacity || null,
        level: m.level,
        how: m.how,
        ...profitOf(c.payout, unitCost, group.totalQty),
      });
    }
    const offers = [...perDeal.values()].sort((a, b) => (b.state === 'Open') - (a.state === 'Open') || (b.payout ?? 0) - (a.payout ?? 0));
    if (!offers.length) continue;
    const open = offers.filter((o) => o.state === 'Open' && o.totalProfit !== null);
    const best = open.length ? Math.max(...open.map((o) => o.totalProfit)) : null;
    // The open deal paying the most is marked, when more than one deal is listed.
    const bestOffer = offers.length > 1 && open.length ? open.find((o) => o.totalProfit === best) : null;
    for (const offer of offers) {
      offer.isBest = offer === bestOffer;
      // Payout against the deal's listed retail price (above retail is positive).
      offer.overRetail = offer.retail > 0 && offer.payout !== null ? roundCents(offer.payout - offer.retail) : null;
    }
    rows.push({
      name: group.product_name,
      qty: group.totalQty,
      unitCost,
      totalCost: unitCost === null ? null : roundCents(group.totalCost),
      daysHeld: Number.isFinite(group.oldestDays) ? group.oldestDays : null,
      offers,
      best,
      bestRoi: best === null ? null : open.find((o) => o.totalProfit === best).roi,
    });
  }
  return rows.sort(byBestTotal);
}

// The numbers above the My cash-outs list: how many products and units are on
// an open deal, what they cost, and the profit if each went to its best open
// deal.
export function stockDealsSummary(rows) {
  const onOpen = rows.filter((row) => row.best !== null);
  const sum = (list, pick) => roundCents(list.reduce((total, row) => total + (pick(row) || 0), 0));
  return {
    products: onOpen.length,
    units: onOpen.reduce((total, row) => total + row.qty, 0),
    cost: sum(onOpen, (row) => row.totalCost),
    profit: sum(onOpen, (row) => row.best),
    closedOnly: rows.length - onOpen.length,
  };
}

// Other cash-outs: the server's matches (GET /api/cashouts/market/stock) for
// the in-stock products, with profit per group offer.
export function matchStockToMarket(groups, data, hidden = new Set()) {
  const byName = new Map((data?.items || []).map((item) => [item.product_name, item.matches || []]));
  const names = data?.groupNames || {};
  const connected = new Set(data?.connectedGroups || []);
  const rows = [];
  for (const group of groups) {
    const unitCost = unitCostOf(group);
    const products = (byName.get(group.product_name) || [])
      .filter((p) => !hidden.has(hiddenKey(group.product_name, p.id)))
      .map((p) => ({
        id: p.id,
        title: p.title,
        upc: p.upc || null,
        model: p.model || null,
        retail: number(p.retail),
        level: p.level,
        how: p.how,
        offers: (p.offers || []).map((o) => ({
          ...o,
          name: names[o.group] || o.group,
          connected: connected.has(o.group),
          ...profitOf(number(o.payout), unitCost, group.totalQty),
        })),
      }));
    if (!products.length) continue;
    const open = products.flatMap((p) => p.offers).filter((o) => o.available && o.totalProfit !== null);
    rows.push({ name: group.product_name, qty: group.totalQty, unitCost, products, best: open.length ? Math.max(...open.map((o) => o.totalProfit)) : null });
  }
  return rows.sort(byBestTotal);
}

// "Updated 12 min ago" for a board or sync time.
export function agoLabel(iso, now = Date.now()) {
  const t = iso ? new Date(iso).getTime() : NaN;
  if (!Number.isFinite(t)) return null;
  const min = Math.max(0, Math.round((now - t) / 60000));
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}
