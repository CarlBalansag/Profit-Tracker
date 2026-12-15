// Shares a total out by weights in whole cents, so the pieces always add back
// up to the total: largest-remainder rounding, ties to the earlier piece, an
// even split when every weight is zero. The same rule as the app's
// src/utils/receiptSplit.js, used where the API splits a receipt or a sale.
function splitByWeight(total, weights) {
  const n = Number(total);
  const totalCents = Number.isFinite(n) ? Math.round(n * 100) : 0;
  const w = weights.map((x) => Math.max(0, Number(x) || 0));
  if (w.length === 0) return [];
  const sum = w.reduce((a, b) => a + b, 0);
  const shares = sum > 0 ? w.map((x) => x / sum) : w.map(() => 1 / w.length);
  const exact = shares.map((s) => totalCents * s);
  const pieces = exact.map((x) => Math.floor(x));
  let left = totalCents - pieces.reduce((a, b) => a + b, 0);
  const order = exact.map((x, i) => [x - Math.floor(x), i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (let k = 0; left > 0; k = (k + 1) % order.length, left -= 1) pieces[order[k][1]] += 1;
  return pieces.map((c) => c / 100);
}

module.exports = { splitByWeight };
