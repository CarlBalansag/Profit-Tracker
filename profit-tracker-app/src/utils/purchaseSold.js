import { isRealizedSale, keptQuantity, heldSaleQuantity } from '../../../shared/finance.mjs';

// How much of a purchase has been sold, worked out from its sales and stock
// count rather than stored, so it corrects itself when a sale is undone,
// cancelled or returned. The stored purchase status only says whether the
// purchase arrived; this answers "is any of it sold?".
//
// Returns null when nothing is sold (including a purchase whose units all went
// back to the store), else { sold, of, soldOut }: units its sales still hold
// out of stock, units kept after store returns, and whether none are left.
export function purchaseSoldState(inventory = {}) {
  const sold = (inventory.sales || [])
    .filter(isRealizedSale)
    .reduce((n, sale) => n + Math.max(0, heldSaleQuantity(sale)), 0);
  if (sold <= 0) return null;
  const of = Math.max(keptQuantity(inventory), sold);
  return { sold, of, soldOut: (Number(inventory.qty_on_hand) || 0) <= 0 };
}

// A purchase's own status is its arrival status (Pre-order, Purchased,
// Inbound, On Hand), the one Statuses uses. Rows from before that existed
// fall back to the old status column.
export const purchaseArrivalStatus = (inventory = {}) => inventory.receiving_status || inventory.status || 'PURCHASED';

// The same status in the old vocabulary the edit form's status list uses.
const ARRIVAL_TO_EDIT = { PRE_ORDER: 'Pre Order', PURCHASED: 'PURCHASED', INBOUND: 'SHIPPED_IN', ON_HAND: 'On Hand' };
export const purchaseEditStatus = (inventory = {}) => ARRIVAL_TO_EDIT[inventory.receiving_status] || inventory.status || 'PURCHASED';

// Compares statuses across both vocabularies ('On Hand' = ON_HAND,
// SHIPPED_IN = INBOUND), for the status filter.
export const statusKey = (status) => {
  const key = String(status || '').trim().toUpperCase().replace(/[\s-]+/g, '_');
  return key === 'SHIPPED_IN' ? 'INBOUND' : key;
};

// A sale's status is its step on Statuses (workflow_status); sales from
// before that existed fall back to the old status column.
export const saleShownStatus = (sale = {}) => sale.workflow_status || sale.status || 'SOLD';

// The status a purchase row shows: SOLD once nothing is left, else its own.
export const purchaseDisplayStatus = (inventory = {}, stored) => (
  purchaseSoldState(inventory)?.soldOut ? 'SOLD' : stored
);

// "2 of 6 sold" for a partly sold purchase; '' otherwise.
export function partlySoldText(inventory = {}) {
  const state = purchaseSoldState(inventory);
  return state && !state.soldOut ? `${state.sold} of ${state.of} sold` : '';
}
