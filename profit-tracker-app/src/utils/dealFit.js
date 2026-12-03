// Which of a cash-out's deals an order's price fits. An Amazon order email has
// a total and a quantity but never names the item, so the retail price is the
// clue: unit price x quantity should land on the order total (exact, to the
// cent), or within 10% of it (sales tax).
const EXACT_MARGIN = 0.02;
const CLOSE_RATIO = 0.1;
const FIT_RANK = { exact: 0, close: 1 };

const retailOf = (deal, item) => {
  const own = Number(item?.retail);
  return own > 0 ? own : Number(deal.retail) || 0;
};

function fitOf(retail, total, qty) {
  if (!(retail > 0) || !(total > 0) || !(qty > 0)) return null;
  const off = Math.abs(retail * qty - total);
  if (off <= EXACT_MARGIN) return 'exact';
  return off <= total * CLOSE_RATIO ? 'close' : null;
}

export function rankDeals(deals, { total = null, qty = null, query = '' } = {}) {
  const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
  const totalNum = total === null || total === '' ? null : Number(total);
  const qtyNum = qty === null || qty === '' ? null : Number(qty);
  const unit = totalNum > 0 && qtyNum > 0 ? totalNum / qtyNum : null;
  const rows = [];
  for (const deal of deals || []) {
    const items = deal.items?.length ? deal.items : [null];
    for (const item of items) {
      const fit = fitOf(retailOf(deal, item), totalNum, qtyNum);
      if (words.length) {
        const text = `${deal.name || ''} ${item?.name || ''}`.toLowerCase();
        if (!words.every((w) => text.includes(w))) continue;
      } else if (!fit) continue;
      rows.push({ deal, item, fit, unit });
    }
  }
  const label = (r) => `${r.deal.name || ''} ${r.item?.name || ''}`;
  rows.sort((a, b) => {
    const fa = a.fit ? FIT_RANK[a.fit] : 2;
    const fb = b.fit ? FIT_RANK[b.fit] : 2;
    if (fa !== fb) return fa - fb;
    if (words.length === 0 && a.fit) {
      const da = Math.abs(retailOf(a.deal, a.item) * qtyNum - totalNum);
      const db = Math.abs(retailOf(b.deal, b.item) * qtyNum - totalNum);
      if (da !== db) return da - db;
    }
    return label(a).localeCompare(label(b));
  });
  return rows.slice(0, words.length ? 20 : 8);
}
