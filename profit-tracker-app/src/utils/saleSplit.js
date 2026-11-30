// One sale, several items (Record Sale with more than one item). The buyer
// pays one total, or a price for each item; the sale-wide fees, shipping
// label and tax collected are shared out by each item's share of the price,
// in whole cents, so the pieces always add back up to what was typed.
import { splitByWeight } from './receiptSplit';
import { allocatedCost } from '../../../shared/finance.mjs';

const toCents = (value) => Math.round((Number(value) || 0) * 100);
const qtyOf = (line) => Math.max(1, parseInt(line.quantity, 10) || 1);

// What each line's units cost, the default way to share out one total: an
// item that cost more takes more of the price. When any item has no cost
// recorded, sharing by cost would give it none of the price, so the total is
// shared by units instead.
export function costWeights(lines) {
  const weights = lines.map((line) => allocatedCost(line.item, qtyOf(line)) || 0);
  return weights.every((w) => w > 0) ? weights : lines.map(qtyOf);
}

// Each line's unit price when one total is shared out by cost. A unit price
// is whole cents, so a line of several units can't always take its exact
// share: any cents left over go on a line of one unit when there is one.
// Returns { unitPrices, lineTotals, total } where total is what they add to
// (equal to the typed total unless no line has a single unit).
export function unitPricesFromTotal(total, lines) {
  const shares = splitByWeight(total, costWeights(lines));
  const units = shares.map((share, i) => Math.round((share / qtyOf(lines[i])) * 100));
  const target = toCents(total);
  const sum = () => units.reduce((acc, u, i) => acc + u * qtyOf(lines[i]), 0);
  const single = lines.findIndex((line) => qtyOf(line) === 1);
  if (single >= 0) units[single] = Math.max(0, units[single] + (target - sum()));
  const unitPrices = units.map((u) => u / 100);
  const lineTotals = units.map((u, i) => (u * qtyOf(lines[i])) / 100);
  return { unitPrices, lineTotals, total: sum() / 100 };
}

// Each line's total from its own unit price.
export const lineTotalsFromEach = (lines) => lines.map((line) => (toCents(line.unit_price) * qtyOf(line)) / 100);

// Sale-wide amounts shared out by each line's share of the price.
const SHARED = ['commission_fee', 'sale_shipping', 'sale_tax_collected'];
export function splitSaleAmounts(lineTotals, amounts) {
  return lineTotals.map((_, i) => Object.fromEntries(SHARED.map((key) => [key, splitByWeight(amounts[key], lineTotals)[i]])));
}
