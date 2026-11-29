// One receipt, several items: the receipt-wide amounts (tax, shipping, fees,
// gift card, cashback) are shared out across the items by each item's share
// of the subtotal, in whole cents, so the pieces always add back up to the
// amount on the receipt.

const cents = (value) => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
};

// Split `total` dollars by `weights`. Largest-remainder rounding: every piece
// is within a cent of its exact share and the pieces sum to the total. When
// every weight is zero (all items free), the total is split evenly.
export function splitByWeight(total, weights) {
  const totalCents = cents(total);
  const w = weights.map((x) => Math.max(0, Number(x) || 0));
  if (w.length === 0) return [];
  const sum = w.reduce((a, b) => a + b, 0);
  const shares = sum > 0 ? w.map((x) => x / sum) : w.map(() => 1 / w.length);
  const exact = shares.map((s) => totalCents * s);
  const pieces = exact.map((x) => Math.floor(x));
  let left = totalCents - pieces.reduce((a, b) => a + b, 0);
  // Hand the leftover cents to the largest remainders; ties go to the earlier item.
  const order = exact.map((x, i) => [x - Math.floor(x), i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (let k = 0; left > 0; k = (k + 1) % order.length, left--) pieces[order[k][1]] += 1;
  return pieces.map((c) => c / 100);
}

export const lineSubtotal = (line) => (Number(line.unit_purchase_cost) || 0) * (parseInt(line.qty_purchased, 10) || 0);

const SHARED_AMOUNTS = ['sales_tax', 'shipping_cost_inbound', 'fees', 'gift_card_amount'];

// Each item with its share of the receipt-wide amounts. `receipt` holds the
// amounts as typed for the whole receipt; `cashbackTotal` is the cashback the
// whole receipt earns. The gift card's cost (when entered) is split in
// proportion to the gift card amount each item got.
export function splitReceipt(lines, receipt, cashbackTotal = 0) {
  const weights = lines.map(lineSubtotal);
  const split = Object.fromEntries(SHARED_AMOUNTS.map((key) => [key, splitByWeight(receipt[key], weights)]));
  const hasGiftCost = receipt.gift_card_cost !== '' && receipt.gift_card_cost != null && cents(receipt.gift_card_amount) > 0;
  const giftCost = hasGiftCost ? splitByWeight(receipt.gift_card_cost, split.gift_card_amount) : null;
  const rows = lines.map((line, i) => {
    const out = { ...line };
    for (const key of SHARED_AMOUNTS) out[key] = split[key][i];
    out.gift_card_cost = giftCost ? giftCost[i] : null;
    out.line_cost = Math.round((weights[i] + out.sales_tax + out.shipping_cost_inbound + out.fees - out.gift_card_amount) * 100) / 100;
    return out;
  });
  const cashback = splitByWeight(cashbackTotal, rows.map((r) => r.line_cost));
  return rows.map((r, i) => ({ ...r, cashback_earned: cashback[i] }));
}
