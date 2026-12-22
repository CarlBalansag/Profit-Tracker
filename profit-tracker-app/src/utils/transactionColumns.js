// The Transactions table's columns, which of them show by default, and how a
// saved choice (visible columns, column order) is read back.

export const ALL_COLUMNS = [
  { key: 'date',          label: 'Date' },
  { key: 'product',       label: 'Product' },
  { key: 'vendor',        label: 'Store' },
  { key: 'account',       label: 'Store Account' },
  { key: 'orderNumber',   label: 'Order #' },
  { key: 'platform',      label: 'Place Sold' },
  { key: 'buyer',         label: 'Buyer' },
  { key: 'qty',           label: 'Qty' },
  { key: 'unitCost',      label: 'Unit Cost' },
  { key: 'cost',          label: 'Cost' },
  { key: 'retail',        label: 'Unit Price' },
  { key: 'sale',          label: 'Sale' },
  { key: 'commission',    label: 'Fees' },
  { key: 'shipOut',       label: 'Ship-out Cost' },
  { key: 'taxCollected',  label: 'Tax Collected' },
  { key: 'refunded',      label: 'Refunded' },
  { key: 'profit',        label: 'Profit' },
  { key: 'cashback',      label: 'Cashback' },
  { key: 'payment',       label: 'Payment' },
  { key: 'status',        label: 'Status' },
  { key: 'payoutDate',    label: 'Payout Date' },
  { key: 'paid',          label: 'Paid' },
  { key: 'payoutAccount', label: 'Payout Account' },
  { key: 'tax',           label: 'Tax' },
  { key: 'shipping',      label: 'Shipping' },
  { key: 'category',      label: 'Category' },
  { key: 'tracking',      label: 'Tracking' },
  { key: 'notes',         label: 'Notes' },
];

// Shown until someone changes them. Everything else is off by default so Sale
// and Profit fit on screen, and stays in the Columns menu.
const DEFAULT_ON = ['date', 'product', 'vendor', 'qty', 'cost', 'sale', 'profit', 'status'];
export const DEFAULT_COLS = Object.fromEntries(ALL_COLUMNS.map(c => [c.key, DEFAULT_ON.includes(c.key)]));

// The card on a phone always shows these, so turning them on adds nothing there.
export const CARD_BUILT_IN = ['date', 'product', 'vendor', 'platform', 'status', 'cost', 'sale', 'commission', 'cashback', 'profit'];

export const VISIBLE_KEY = 'txn_visible_cols';
export const ORDER_KEY = 'txn_col_order';
// Every visit used to save the all-on default, so a saved all-on set means nobody chose it.
// This marker lets someone who really wants every column keep them after the first load.
export const COLS_MIGRATED_KEY = 'txn_visible_cols_v2';

// The original 17 columns: a choice saved before the others existed only knew these.
const FIRST_COLUMNS = ['date', 'product', 'vendor', 'platform', 'qty', 'cost', 'sale', 'commission', 'profit', 'cashback', 'payment', 'status', 'retail', 'tax', 'shipping', 'category', 'tracking'];

const readJson = (storage, key) => {
  try {
    const raw = storage?.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
};

// Which columns show. A saved choice keeps its picks; a column it never knew
// about takes its default (off for every new column).
export function loadVisibleCols(storage) {
  const saved = readJson(storage, VISIBLE_KEY);
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return { ...DEFAULT_COLS };
  const isOldDefault = !storage.getItem(COLS_MIGRATED_KEY) && FIRST_COLUMNS.every(k => saved[k] !== false);
  if (isOldDefault) return { ...DEFAULT_COLS };
  return Object.fromEntries(ALL_COLUMNS.map(c => [c.key, typeof saved[c.key] === 'boolean' ? saved[c.key] : DEFAULT_COLS[c.key]]));
}

// The column order. A saved order keeps its own arrangement; a column it never
// knew about goes in after the column that comes before it in the full list,
// and a column that no longer exists drops out.
export function mergeColumnOrder(saved) {
  const known = new Set(ALL_COLUMNS.map(c => c.key));
  const order = Array.isArray(saved) ? [...new Set(saved.filter(k => known.has(k)))] : [];
  if (!order.length) return ALL_COLUMNS.map(c => c.key);
  ALL_COLUMNS.forEach((col, i) => {
    if (order.includes(col.key)) return;
    let at = 0;
    for (let j = i - 1; j >= 0; j--) {
      const before = order.indexOf(ALL_COLUMNS[j].key);
      if (before !== -1) { at = before + 1; break; }
    }
    order.splice(at, 0, col.key);
  });
  return order;
}

export function loadColumnOrder(storage) {
  return mergeColumnOrder(readJson(storage, ORDER_KEY));
}

// The tracking number a row is about: what the purchase came in under on a
// buy row, what the sale went out under on a sale row.
export function rowTrackingNumbers(row) {
  if (!row.isSale) return row.tracking_number ? [row.tracking_number] : [];
  return [row.saleTracking, ...(row.extraSaleTracking || []), ...(row.handoffTracking || [])].filter(Boolean);
}
