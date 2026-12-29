// Which items of a package (same tracking number) a "Change all" would change,
// and why the others stay. Mirrors profit-tracker-api/services/
// trackingStatusChange.js refusalFor, so the confirmation can say it up front;
// the server still decides.
import { displayLabel } from './statusWorkflow';
import { QUICK_STATUS_FIELD, quickStatusOptions } from './statusActions';

export const normalizeTracking = (value) => String(value ?? '').replace(/\s+/g, '').toUpperCase();

const nameOf = (kind, record) => (kind === 'inventory' ? record.product_name : record.inventory?.product_name) || 'Item';

export function skipReason(kind, record, status) {
  const current = record[QUICK_STATUS_FIELD[kind]];
  if (!current) return 'Has no status yet. Set it on its own card first.';
  if (current === status) return 'Already in that status';
  if (kind === 'inventory' && record.cancelled_at) return 'This purchase was cancelled';
  if (kind === 'sale' && ['CANCELLED', 'RETURNED', 'DISPUTED'].includes(current)) return 'Cancelled, returned or disputed. Change it on its own card.';
  if (kind === 'sale' && status === 'PAID' && record.paid_at) return 'Already has a payment recorded';
  const correctable = (record.allowed_actions || []).some((entry) => entry.action === 'correct_status' && !entry.initial);
  if (!correctable) return "Its status can't be changed from here";
  if (!quickStatusOptions(kind, record).includes(status)) {
    return kind === 'sale' && Number(record.restored_qty) > 0
      ? 'Every unit of this sale went back in stock'
      : `This kind of sale has no "${displayLabel(status)}" step`;
  }
  return null;
}

// { change: [record], skip: [{ record, name, reason }] }
export function groupStatusPlan(records, kind, status) {
  const change = [];
  const skip = [];
  for (const record of records) {
    const reason = skipReason(kind, record, status);
    if (reason) skip.push({ record, name: nameOf(kind, record), reason });
    else change.push(record);
  }
  return { change, skip };
}
