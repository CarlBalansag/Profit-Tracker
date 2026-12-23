// The Details window shows the record an automatic change touched as the
// whole Add Transaction form, read-only: the sections it didn't touch greyed
// out, the fields it wrote highlighted. This file says which fields go in which
// section, and works out what a change wrote from its Activity snapshot.
import { formatMoney } from './money';
import { displayLabel } from '../data/statusWorkflow';

// [key, label, type, wide]
export const PURCHASE_SECTIONS = [
  { id: 'product', title: 'Product information', fields: [['product_name', 'Product name', 'text', true], ['category', 'Category', 'text']] },
  { id: 'details', title: 'Purchase details', fields: [
    ['unit_purchase_cost', 'Unit price', 'money'], ['qty_purchased', 'Quantity', 'int'], ['purchase_date', 'Date', 'date'],
    ['sales_tax', 'Tax', 'money'], ['shipping_cost_inbound', 'Shipping cost', 'money'], ['fees', 'Fees', 'money'], ['return_by_date', 'Return by', 'date'],
  ] },
  { id: 'location', title: 'Purchase location', fields: [
    ['store', 'Store', 'text'], ['receiving_status', 'Status', 'status'], ['order_number', 'Order number', 'text'], ['tracking_number', 'Tracking number', 'text'],
  ] },
];
export const SALE_SECTIONS = [
  { id: 'sale', title: 'Sale details', fields: [
    ['platform', 'Sold on', 'text'], ['unit_price', 'Sale price (per unit)', 'money'], ['quantity', 'Quantity sold', 'int'],
    ['commission_fee', 'Sale fees', 'money'], ['sale_shipping', 'Sale shipping', 'money'], ['sale_date', 'Sale date', 'date'],
  ] },
  { id: 'payment', title: 'Shipping and payment', fields: [
    ['workflow_status', 'Status', 'status'], ['tracking_number', 'Tracking number', 'text'], ['paid_at', 'Paid on', 'date'],
    ['paid_amount', 'Paid', 'money'], ['payout_account', 'Paid to', 'text'], ['paid_reference', 'Reference', 'text'],
  ] },
  { id: 'notes', title: 'Notes', fields: [['notes', 'Notes', 'long', true]] },
];

const blank = (v) => v === null || v === undefined || v === '';

export function formatValue(type, value) {
  if (blank(value)) return null;
  if (type === 'money') return Number.isFinite(Number(value)) ? `$${formatMoney(Number(value))}` : String(value);
  if (type === 'date') {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? String(value) : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  }
  if (type === 'status') return displayLabel(value);
  return String(value);
}

// What the change wrote: { purchase: { key: { before, after } }, sale: {...} },
// or allNew for a record the email created.
export function writtenFields(entry) {
  const d = entry.detail || {};
  const out = { purchase: {}, sale: {}, allNew: null };
  if (entry.kind === 'status') {
    const side = entry.record_type === 'sale' ? 'sale' : 'purchase';
    const statusKey = side === 'sale' ? 'workflow_status' : 'receiving_status';
    if (d.from !== d.to) out[side][statusKey] = { before: d.from ?? null, after: d.to ?? null };
    for (const [key, f] of Object.entries(d.fields || {})) out[side][key] = f;
    return out;
  }
  for (const row of d.rows || []) {
    const side = row.model === 'sales' ? 'sale' : row.model === 'inventory' ? 'purchase' : null;
    if (!side) continue;
    if (row.op === 'create') { out.allNew = side; continue; }
    for (const [key, f] of Object.entries(row.fields || {})) out[side][key] = f;
  }
  return out;
}

// Where the record is today, whatever step this change was:
// "On Hand, 1 of 2 sold", or a sale's own status. '' when it isn't known.
export function currentStatusText(entry) {
  const { purchase, sale } = entry.record || {};
  if (sale) return displayLabel(sale.workflow_status);
  if (!purchase) return '';
  if (purchase.cancelled) return 'Cancelled';
  const { sold_qty: sold, kept_qty: kept } = purchase;
  return [displayLabel(purchase.receiving_status), sold > 0 ? `${sold} of ${kept} sold` : ''].filter(Boolean).join(', ');
}

// True when there's a purchase or sale to draw for this change.
export function hasRecordForm(entry) {
  if (entry.record) return true;
  const w = writtenFields(entry);
  return Boolean(w.allNew) || Object.keys(w.purchase).length > 0 || Object.keys(w.sale).length > 0;
}
