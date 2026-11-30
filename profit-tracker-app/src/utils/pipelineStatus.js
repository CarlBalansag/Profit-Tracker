// What a Dashboard pipeline item's status can be changed to, and the names.
import { INVENTORY_RECEIVING_STATUSES, SALE_STATUSES_BY_WORKFLOW, DEFAULT_SALE_WORKFLOW, displayLabel } from '../data/statusWorkflow';

// The pipeline calls Paid "Completed", like its last step.
export const pickerLabel = (status) => (status === 'PAID' ? 'Completed' : displayLabel(status));

// Sold steps an unsold item can be moved to: either one opens Record Sale
// with the item already picked, since a sale needs its price and buyer.
export const SELL_STEPS = ['AWAITING_SHIPMENT', 'PAID'];

// What an item in the pipeline can be moved to: unsold stock to the other
// stock steps (or sold, through Record Sale); a sale to the steps of its own
// cash-out or marketplace path. Cancelled, returned and disputed aren't
// offered: they put stock back, which has its own form on Statuses.
export function pickerOptions(item) {
  if (item.kind === 'stock') return [...INVENTORY_RECEIVING_STATUSES, ...SELL_STEPS];
  return SALE_STATUSES_BY_WORKFLOW[item.workflow] || SALE_STATUSES_BY_WORKFLOW[DEFAULT_SALE_WORKFLOW];
}

