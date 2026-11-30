// Record Sale groups in-stock batches by product: the same product name
// (ignoring case and spaces) is one product, whatever batch it was bought in.
export const productKey = (item) => item.product_name.trim().toLowerCase();

// In-stock items grouped by product, oldest batch first.
export function groupByProduct(items) {
  const groups = [];
  const byKey = new Map();
  for (const item of items) {
    const key = productKey(item);
    let g = byKey.get(key);
    if (!g) { g = { key, name: item.product_name, batches: [] }; byKey.set(key, g); groups.push(g); }
    g.batches.push(item);
  }
  for (const g of groups) g.batches.sort((a, b) => String(a.purchase_date).localeCompare(String(b.purchase_date)));
  return groups;
}
