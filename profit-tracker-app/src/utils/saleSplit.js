// One sale, several items (Record Sale). Each product in the sale has its
// units and a price each; its units come out of its batches oldest first, and
// every batch used becomes its own sale row. The sale-wide fees, shipping
// label and tax collected are shared out by each row's share of the price, in
// whole cents, so the pieces always add back up to what was typed.
import { splitByWeight } from './receiptSplit';

const toCents = (value) => Math.round((Number(value) || 0) * 100);
const qtyOf = (line) => Math.max(1, parseInt(line.quantity, 10) || 1);

// `qty` units taken from `batches` in order (oldest first), as
// [{ item, quantity }]: only the batches actually used.
export function takeFromBatches(batches, qty) {
  const out = [];
  let left = qty;
  for (const item of batches) {
    if (left <= 0) break;
    const take = Math.min(left, Number(item.qty_on_hand) || 0);
    if (take > 0) out.push({ item, quantity: take });
    left -= take;
  }
  return out;
}

// Each line's total from its own unit price.
export const lineTotalsFromEach = (lines) => lines.map((line) => (toCents(line.unit_price) * qtyOf(line)) / 100);

// Sale-wide amounts shared out by each line's share of the price.
const SHARED = ['commission_fee', 'sale_shipping', 'sale_tax_collected'];
export function splitSaleAmounts(lineTotals, amounts) {
  return lineTotals.map((_, i) => Object.fromEntries(SHARED.map((key) => [key, splitByWeight(amounts[key], lineTotals)[i]])));
}
