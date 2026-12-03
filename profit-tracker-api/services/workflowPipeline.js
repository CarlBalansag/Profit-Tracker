// The Dashboard's Status Pipeline, as steps: for everything ("all"), for
// Cash-out and for Marketplace, how many units sit in each step right now, the
// money they hold, and the most recent items in each step, with what each
// item's status can be changed to there. Nothing here writes a record.
//
// Sold units are worth what the buyer pays for them. The "all" view also starts
// with the unsold stock (Pre-order, Purchased, Inbound, On Hand), worth what it
// cost, since that stock isn't tied to Cash-out or Marketplace yet.
const { decimal, keptSaleQuantity, allocatedCost, expectedPayout } = require('./decimalFinance');
const { accountTag } = require('./storeAccounts');
const { owedAmount } = require('./owed');
const {
  SALE_STATUSES_BY_WORKFLOW,
  INVENTORY_RECEIVING_STATUSES,
  LEGACY_TO_RECEIVING_STATUS,
  resolveSaleWorkflow,
  legacyWorkflowStatus,
} = require('./statusTransitions');

// How many items each stage sends. The count and value always cover them all;
// the Dashboard shows the first 20 and the rest behind "Show all".
const ITEMS_PER_STAGE = 100;

// The end of the line: paid. The only step the date range filters.
const DONE_STAGE = 'PAID';

// A payout this many days in Waiting for Payment is late (the Dashboard's
// amber flag uses the same number).
const LATE_PAYOUT_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

// When a sale finished: paid, else when it was moved to Paid, else when it sold.
const completedAt = (sale) => sale.paid_at || sale.workflow_status_changed_at || sale.sale_date || null;

// The steps each view shows, in order. Steps in `optional` show only when
// something is in them (a workflow the user may not use at all).
const VIEWS = {
  all: {
    stock: true,
    sales: ['cashout', 'marketplace'],
    stages: [
      ...INVENTORY_RECEIVING_STATUSES,
      'AWAITING_SHIPMENT', 'AWAITING_HANDOFF', 'OUTBOUND', 'HANDED_OVER',
      'DELIVERED_TO_PROVIDER', 'DELIVERED_TO_AUTHENTICATOR', 'SCANNED_IN',
      'AUTHENTICATING', 'WAITING_FOR_PAYMENT', 'PAID',
    ],
    optional: ['PRE_ORDER', 'AWAITING_HANDOFF', 'HANDED_OVER', 'DELIVERED_TO_AUTHENTICATOR', 'AUTHENTICATING'],
  },
  cashout: {
    sales: ['cashout'],
    stages: SALE_STATUSES_BY_WORKFLOW.CASHOUT,
    optional: [],
  },
  marketplace: {
    sales: ['marketplace'],
    stages: ['AWAITING_SHIPMENT', 'AWAITING_HANDOFF', 'OUTBOUND', 'HANDED_OVER', 'DELIVERED_TO_AUTHENTICATOR', 'AUTHENTICATING', 'WAITING_FOR_PAYMENT', 'PAID'],
    optional: ['AWAITING_HANDOFF', 'HANDED_OVER', 'DELIVERED_TO_AUTHENTICATOR', 'AUTHENTICATING'],
  },
};

// Every sale step on the way to being paid (cancelled, returned and disputed
// are not on the path).
const SALE_STEPS = new Set([...VIEWS.all.stages, ...VIEWS.cashout.stages]);

const money = (d) => d.toDecimalPlaces(2).toNumber();

// Which kind of sale this is: sold to a Cashout platform, or anything else
// (a marketplace, or no platform). The same split the dashboard's
// Cashout/Marketplace filter makes. Not the sale's workflow_type: many older
// cash-out sales carry the standard-marketplace default there.
const kindOf = (sale) => (sale.platform?.type === 'Cashout' ? 'cashout' : 'marketplace');

// The sale's workflow, for placing a row from before the status workflow: its
// own, else its platform's preset, else the one its kind implies.
const workflowOf = (sale) => resolveSaleWorkflow(
  sale.workflow_type || sale.platform?.workflow_preset || (kindOf(sale) === 'cashout' ? 'CASHOUT' : null),
);

// The sale's step: its workflow status, or for a row from before the status
// workflow, the step its legacy status stands for.
const saleStageOf = (sale) => sale.workflow_status || legacyWorkflowStatus(sale.status, workflowOf(sale));

// Unsold stock's step: its receiving status, else what its legacy status
// stands for, else Purchased.
const stockStageOf = (inventory) =>
  inventory.receiving_status || LEGACY_TO_RECEIVING_STATUS[inventory.status] || 'PURCHASED';

function saleEntry(sale, userId) {
  const quantity = keptSaleQuantity(sale);
  if (quantity <= 0) return null;
  const value = decimal(sale.unit_price || 0).times(quantity);
  return {
    stage: saleStageOf(sale),
    quantity,
    value,
    item: {
      id: `sale-${sale.id}`,
      saleId: sale.id,
      inventoryId: sale.inventory_id,
      name: sale.inventory?.product_name || 'Item',
      ...accountTag(sale.inventory, userId),
      party: sale.platform?.name || 'Direct',
      // What the item's status can be changed to on the Dashboard: a cash-out
      // sale gets the cash-out steps even when an older row still carries the
      // marketplace default as its workflow_type.
      kind: kindOf(sale),
      workflow: kindOf(sale) === 'cashout' ? 'CASHOUT' : workflowOf(sale),
      unitPrice: money(decimal(sale.unit_price || 0)),
      // Sold together with other items (they're paid together).
      saleGroupId: sale.sale_group_id || null,
      quantity,
      // Completed: when it was paid. Other steps: since it entered the step.
      since: saleStageOf(sale) === DONE_STAGE ? completedAt(sale) : (sale.workflow_status_changed_at || sale.sale_date || null),
    },
  };
}

function stockEntry(inventory, userId) {
  const quantity = Number(inventory.qty_on_hand) || 0;
  if (quantity <= 0) return null;
  const value = allocatedCost(inventory, quantity);
  return {
    stage: stockStageOf(inventory),
    quantity,
    value,
    item: {
      id: `inventory-${inventory.id}`,
      inventoryId: inventory.id,
      name: inventory.product_name || 'Item',
      ...accountTag(inventory, userId),
      party: inventory.vendor?.name || null,
      kind: 'stock',
      quantity,
      since: inventory.receiving_status_changed_at || inventory.purchase_date || null,
    },
  };
}

// Inside [from, to): either end may be missing (open).
const inRange = (value, from, to) => {
  if (!from && !to) return true;
  if (!value) return false;
  const t = new Date(value).getTime();
  return (!from || t >= new Date(from).getTime()) && (!to || t < new Date(to).getTime());
};

// The money on its way, for the Dashboard's summary cards. Sales count at their
// expected payout (price less fees), since that is what arrives; Inbound is
// stock on its way to you, at cost.
function moneyTotals(sales, stockEntries, now) {
  const blank = () => ({ value: decimal(0), units: 0 });
  const totals = { waitingForPayment: blank(), latePayouts: blank(), owedToYou: blank(), inbound: blank() };
  const add = (key, value, units) => {
    totals[key].value = totals[key].value.plus(value);
    totals[key].units += units;
  };
  const lateBefore = now.getTime() - LATE_PAYOUT_DAYS * DAY_MS;
  for (const sale of sales) {
    const stage = saleStageOf(sale);
    const units = keptSaleQuantity(sale);
    if (units <= 0 || stage === DONE_STAGE || !SALE_STEPS.has(stage)) continue;
    const payout = expectedPayout(sale);
    // Owed to You follows Cash Flow: only what's been taken in, and only
    // what's still to come on a short-paid sale.
    const owed = owedAmount(sale);
    if (owed.gt(0)) add('owedToYou', owed, units);
    if (stage !== 'WAITING_FOR_PAYMENT') continue;
    add('waitingForPayment', payout, units);
    const since = sale.workflow_status_changed_at || sale.sale_date;
    if (since && new Date(since).getTime() <= lateBefore) add('latePayouts', payout, units);
  }
  for (const entry of stockEntries) if (entry.stage === 'INBOUND') add('inbound', entry.value, entry.quantity);
  return Object.fromEntries(Object.entries(totals).map(([key, t]) => [key, { value: money(t.value), units: t.units }]));
}

/**
 * @param sales the dashboard's sales in this mode. Sales still in progress
 *   show whenever they sold; a Completed sale shows only when it finished
 *   inside [completedFrom, completedTo).
 * @param stock unsold inventory for the "all" view's first steps; pass [] when
 *   the dashboard is filtered to Cashout or Marketplace, since stock belongs to
 *   neither yet
 */
function buildWorkflowPipelines(sales = [], stock = [], userId = null, { completedFrom = null, completedTo = null, now = new Date() } = {}) {
  const saleEntries = sales
    .filter((sale) => saleStageOf(sale) !== DONE_STAGE || inRange(completedAt(sale), completedFrom, completedTo))
    .map((sale) => ({ kind: kindOf(sale), entry: saleEntry(sale, userId) })).filter((s) => s.entry);
  const stockEntries = stock.map((inventory) => stockEntry(inventory, userId)).filter(Boolean);

  const result = {};
  for (const [key, view] of Object.entries(VIEWS)) {
    const byStage = new Map(view.stages.map((status) => [status, { status, count: 0, value: decimal(0), items: [] }]));
    const entries = [
      ...(view.stock ? stockEntries : []),
      ...saleEntries.filter((s) => view.sales.includes(s.kind)).map((s) => s.entry),
    ];

    for (const { stage: status, quantity, value, item } of entries) {
      const stage = byStage.get(status);
      if (!stage) continue; // cancelled, returned, disputed: not a step of the path
      stage.count += quantity;
      stage.value = stage.value.plus(value);
      stage.items.push({ ...item, status, value: money(value) });
    }

    const stages = [...byStage.values()]
      .filter((stage) => !view.optional.includes(stage.status) || stage.count > 0)
      .map((stage) => {
        // Completed: newest first. Every other step: the longest waiting first,
        // since those are the ones to chase.
        const newestFirst = stage.status === DONE_STAGE;
        const items = stage.items
          .sort((a, b) => (newestFirst ? -1 : 1) * (new Date(a.since || 0) - new Date(b.since || 0)))
          .slice(0, ITEMS_PER_STAGE);
        return {
          status: stage.status,
          count: stage.count,
          value: money(stage.value),
          itemCount: stage.items.length,
          items,
        };
      });
    const viewSales = sales.filter((sale) => view.sales.includes(kindOf(sale)));
    result[key] = { stages, totals: moneyTotals(viewSales, stockEntries, now) };
  }
  return result;
}

module.exports = { buildWorkflowPipelines, ITEMS_PER_STAGE };
