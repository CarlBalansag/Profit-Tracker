// The To-Do page: things that need the user's attention, worked out from their
// records on every read. Nothing here writes a record. An item goes away on its
// own once the record behind it changes (tracking added, payout marked paid,
// ...); the only thing stored is what the user did with an item -- snoozed,
// dismissed, or (a card bill) marked paid -- in TodoState, keyed by the item's
// `key`.
//
// Dates are local calendar dates (YYYY-MM-DD). `today` comes from the user's
// device (routes/todos.js), so "due in 2 days" means their days, not UTC's.
const crypto = require('node:crypto');
const { decimal } = require('./money');
const { payoutStatus } = require('./payoutStatus');
const { receivablesSummary, UNPAID_SALE_WHERE } = require('./owed');
const { cashoutName } = require('./cashouts/cashoutName');
const { LEGACY_TO_RECEIVING_STATUS, legacyWorkflowStatus, allowedActions } = require('./statusTransitions');
const { computeCardDashboard } = require('./cardNetToPay');
const { REPEAT_LABEL } = require('./reminders');
const { attentionDetails } = require('./email/attention');
const { listReviewItems } = require('./statusReview');
const { getSettings: getEmailSettings, storesOff } = require('./email/settings');
const { appCommitsPaused } = require('./cashouts/appCommits');
const { isDeliveryReverted } = require('./deliveryRevert');
const { CONNECTION_SELECT } = require('./cashouts/connectionSelect');
const { DEBIT_TYPE } = require('./payoutDefaults');

// How long something may sit before it becomes a to-do, in days.
const THRESHOLDS = {
  ship: 3, // sold, not shipped or handed over
  shipOverdue: 7,
  scanIn: 5, // delivered to the cash-out, not scanned in
  payout: 7, // scanned in / accepted / waiting for payment, not paid
  payoutOverdue: 21, // ...and with no expected date, overdue after this long
  purchaseTracking: 2, // purchased, no tracking number
  purchaseLookback: 60, // older purchases with no tracking or card are left alone
  preOrder: 30,
  aging: 30, // on hand and not listed
  returnWindow: 3, // days before the return-by date
  cardDueAhead: 3,
  cardOverdueShown: 5, // days after a missed due date the item stays up
  statementAhead: 3,
  payDownAhead: 5,
  payDownPct: 30,
  recurringAhead: 3,
  reminderAhead: 3, // a reminder joins the list this many days before it's due
  dealEndAhead: 3, // warn this many days before a cash-out deal ends
  stale: 60, // a sale stuck this long was probably finished; offer to fix its status
  cardInUse: 90, // card setup is only asked for cards used this recently
};

const URGENCY_ORDER = { overdue: 0, today: 1, soon: 2, info: 3 };
const GROUPS = ['reminders', 'cashout', 'cards', 'sales', 'purchases', 'bookkeeping'];
const DELIVERED = 'Delivered';

// ─── Local-date helpers ──────────────────────────────────────────────────────
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function dateStr(value) {
  if (!value) return null;
  if (typeof value === 'string' && DATE_RE.test(value)) return value;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

const toUtc = (str) => {
  const [y, m, d] = str.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
};

// Whole days from a to b (b later = positive).
const daysBetween = (a, b) => Math.round((toUtc(b) - toUtc(a)) / 86400000);

function addDays(str, n) {
  const d = new Date(toUtc(str) + n * 86400000);
  return d.toISOString().slice(0, 10);
}

// The given day of a month, clamped to the month's length.
function dayOfMonth(year, monthIndex, day) {
  const last = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, monthIndex, Math.min(day, last))).toISOString().slice(0, 10);
}

// The next date on or after `today` that falls on `day` of a month, and the
// last one before it.
function monthlyDates(day, today) {
  const [y, m] = today.split('-').map(Number);
  const thisMonth = dayOfMonth(y, m - 1, day);
  if (thisMonth >= today) return { next: thisMonth, previous: dayOfMonth(y, m - 2, day) };
  return { next: dayOfMonth(y, m, day), previous: thisMonth };
}

function shortDate(str) {
  return new Date(toUtc(str)).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
}

const inDays = (n) => (n === 0 ? 'today' : n === 1 ? 'tomorrow' : `in ${n} days`);
const daysAgo = (n) => (n === 0 ? 'today' : n === 1 ? 'yesterday' : `${n} days ago`);
const usd = (value) => `$${decimal(value || 0).toFixed(2)}`;

// ─── Record readers ──────────────────────────────────────────────────────────
// A sale's step, including rows from before the status workflow existed.
function saleStatus(sale) {
  return sale.workflow_status || legacyWorkflowStatus(sale.status, sale.workflow_type) || null;
}

function purchaseStatus(inv) {
  return inv.receiving_status || LEGACY_TO_RECEIVING_STATUS[inv.status] || null;
}

const isCashoutSale = (sale) => sale.platform?.type === 'Cashout';
const productOf = (sale) => sale.inventory?.product_name || 'Item';
// What the sale brings in (price x quantity), shown on its items.
const saleValue = (sale) => decimal(sale.unit_price_decimal ?? sale.unit_price ?? 0).times(sale.quantity || 0).toDecimalPlaces(2).toNumber();
const saleLink = (sale) => ({ kind: 'transaction', inventoryId: sale.inventory_id, saleId: sale.id });
const purchaseLink = (inv) => ({ kind: 'transaction', inventoryId: inv.id, saleId: null });
const deliveredPerCarrier = (info) => Boolean(info && info.trackable !== false && info.status === DELIVERED);

// The sale fields the page needs to run a status action right on the item
// (the same forms as on Statuses), limited to the actions that clear it.
// `wanted` maps an action to its button label. Rows from before the status
// workflow have no stored status, so the action route would refuse them;
// those keep Open only.
function saleRecord(sale, wanted) {
  if (!sale.workflow_status) return null;
  const actions = allowedActions(sale, 'sale')
    .filter((descriptor) => descriptor.action in wanted)
    .map((descriptor) => ({ ...descriptor, secondary: false, label: wanted[descriptor.action] || descriptor.label }));
  if (!actions.length) return null;
  const num = (value) => (value == null ? 0 : decimal(value).toNumber());
  return {
    kind: 'sale',
    id: sale.id,
    quantity: sale.quantity,
    unit_price: num(sale.unit_price_decimal ?? sale.unit_price),
    commission_fee: num(sale.commission_fee_decimal ?? sale.commission_fee),
    sale_shipping: num(sale.sale_shipping_decimal ?? sale.sale_shipping),
    workflow_status: sale.workflow_status,
    workflow_type: sale.workflow_type,
    allowed_actions: actions,
  };
}

// "Lot bought Mar 3 · Costco": tells look-alike sales of the same product
// apart (they come from different purchase lots).
function lotText(inv) {
  const bought = dateStr(inv?.purchase_date);
  if (!bought) return null;
  return `Lot bought ${shortDate(bought)}${inv.vendor?.name ? ` · ${inv.vendor.name}` : ''}`;
}

function item(fields) {
  return {
    due_date: null,
    amount: null,
    link: null,
    actions: ['snooze', 'dismiss'],
    ...fields,
  };
}

// ─── Rules ───────────────────────────────────────────────────────────────────
// How close the commitment's deal is to ending (saved by
// services/cashouts/dealEnds.js): days left, or null when unknown or far off.
function dealEnding(c, today) {
  const end = dateStr(c.deal_expires_at);
  if (!end) return null;
  const left = daysBetween(today, end);
  if (left > THRESHOLDS.dealEndAhead) return null;
  return {
    end,
    left,
    ended: left < 0,
    text: left < 0 ? `deal ended ${shortDate(end)}` : left === 0 ? 'deal ends today' : `deal ends ${inDays(left)}`,
    urgency: left <= 1 ? 'today' : 'soon',
  };
}

function cashoutCommitmentItems(commitments, today) {
  const items = [];
  for (const c of commitments) {
    const sale = c.sale || null;
    const name = sale?.inventory?.product_name || c.item_name || c.deal_name || `Deal item ${c.external_item_id}`;
    const where = c.connection?.display_name || c.connection?.platform?.name || cashoutName(c.connection) || 'the cash-out';
    const qty = `${c.quantity}×`;
    const link = sale ? saleLink(sale) : { kind: 'page', to: '/cashout' };
    const amount = sale ? saleValue(sale) : null;
    const noTracking = !(c.tracking_codes && c.tracking_codes.length) && !c.tracking_submitted_at;

    const ending = dealEnding(c, today);
    // Committing from the app is paused for this cashout (appCommits.js): a
    // purchase still waiting is the user's to commit on the cashout's site.
    if (c.status === 'pending' && appCommitsPaused(c.connection?.provider)) continue;

    if (c.status === 'pending' && ending?.ended) {
      // Logged but never committed, and the deal is over: the units need
      // another home.
      items.push(item({
        key: `deal-closed:${c.id}`,
        type: 'deal_closed_unshipped',
        group: 'cashout',
        urgency: 'today',
        title: 'Deal ended before you committed',
        detail: `${qty} ${name} · ${where} · ${ending.text} · sell, return or commit it elsewhere`,
        amount,
        link,
      }));
    } else if (c.status === 'pending') {
      const hasTracking = Boolean(sale?.tracking_number);
      items.push(item({
        key: `commit-pending:${c.id}`,
        type: 'commit_pending',
        group: 'cashout',
        urgency: c.commit_error ? 'today' : ending ? ending.urgency : 'soon',
        title: c.commit_error ? "Couldn't commit" : hasTracking ? 'Commit to the cash-out' : 'Add tracking to commit',
        detail: `${qty} ${name} · ${where}${ending ? ` · ${ending.text}` : ''}${c.commit_error ? ` · ${c.commit_error}` : ''}`,
        due_date: ending?.end || null,
        amount,
        link,
      }));
    } else if (c.status === 'active' && !sale) {
      items.push(item({
        key: `commit-nosale:${c.id}`,
        type: 'commit_no_purchase',
        group: 'cashout',
        urgency: ending ? (ending.ended ? 'today' : ending.urgency) : 'soon',
        title: 'Committed, no purchase logged',
        detail: `${qty} ${name} · ${where}${ending ? ` · ${ending.text}` : ''}`,
        due_date: ending?.end || null,
        link,
      }));
    } else if (c.status === 'active' && c.tracking_error) {
      items.push(item({
        key: `tracking-failed:${c.id}`,
        type: 'tracking_failed',
        group: 'cashout',
        urgency: 'today',
        title: "Tracking didn't send",
        detail: `${qty} ${name} · ${where} · ${c.tracking_error}`,
        link,
      }));
    } else if (c.status === 'active' && noTracking) {
      items.push(item({
        key: `send-tracking:${c.id}`,
        type: 'send_tracking',
        group: 'cashout',
        urgency: ending ? (ending.ended ? 'today' : ending.urgency) : 'soon',
        title: 'Send tracking',
        detail: `${qty} ${name} · ${where}${ending ? ` · ${ending.text}` : ''}`,
        due_date: ending?.end || null,
        amount,
        link,
      }));
    } else if ((c.status === 'expired' || c.status === 'closed') && noTracking) {
      items.push(item({
        key: `deal-closed:${c.id}`,
        type: 'deal_closed_unshipped',
        group: 'cashout',
        urgency: 'today',
        title: 'Deal closed before you shipped',
        detail: `${qty} ${name} · ${where} · sell, return or commit it elsewhere`,
        link,
      }));
    }
  }
  return items;
}

function connectionItems(connections) {
  return connections
    .filter((conn) => conn.status === 'attention_needed')
    .map((conn) => item({
      key: `reconnect:${conn.id}`,
      type: 'reconnect_cashout',
      group: 'cashout',
      urgency: 'today',
      title: `Reconnect ${conn.display_name || conn.platform?.name || cashoutName(conn)}`,
      detail: conn.last_error || 'The cash-out stopped accepting this connection.',
      link: { kind: 'page', to: '/cashout' },
    }));
}

// Received items from LA / Points4Days that need a look: one item per receipt
// (rows with no receipt go by tracking number), re-scored live with the same
// matcher the move uses, so fixing the sale clears it before the next read.
// A wrong scanned price gets its own item; anything else asks for a check,
// including a row the cash-out voided after its sale already moved. Item
// names are shown, never compared.
const receivedName = (entry, sales) => shortItemName(sales.get(entry.saleId)?.inventory?.product_name || entry.row.item || 'an item');

function receivedItems(received) {
  if (!received || (!received.rows.length && !received.voided.length)) return [];
  const { groupByTracking, scoreBox } = require('./cashouts/receivedSync');
  const { trackingKey } = require('./cashouts/receivedMatch');
  const { rows, voided, seedIds, unitsByKey, sales, names } = received;

  const flagged = [];
  const byConn = new Map();
  for (const row of rows) {
    if (!byConn.has(row.connection_id)) byConn.set(row.connection_id, []);
    byConn.get(row.connection_id).push(row);
  }
  for (const connRows of byConn.values()) {
    for (const group of groupByTracking(connRows, unitsByKey)) {
      const { units, outcomes } = scoreBox(group, unitsByKey);
      for (const row of group.rows) {
        const o = outcomes.get(row.id);
        if (!seedIds.has(row.id) || o.match_state === 'matched') continue;
        flagged.push({ row, units, saleId: o.sale_id, score: o.score, problem: o.problem, checks: o.checks });
      }
    }
  }
  for (const row of voided) flagged.push({ row, units: [], saleId: row.sale_id, score: row.score, problem: row.problem, checks: null, voided: true });

  const byKey = new Map();
  for (const entry of flagged) {
    const ref = entry.row.receipt_id || (entry.row.tracking_numbers || []).map(trackingKey).find(Boolean) || entry.row.line_id;
    const key = `received:${entry.row.connection_id}:${ref}`;
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push(entry);
  }

  const items = [];
  for (const [key, entries] of byKey) {
    const where = names.get(entries[0].row.connection_id) || 'The cash-out';
    const linked = entries.find((e) => e.saleId && sales.has(e.saleId));
    const link = linked ? saleLink(sales.get(linked.saleId)) : { kind: 'page', to: '/add-sale' };
    const wrongPrice = entries.find((e) => e.checks && e.checks.tracking && !e.checks.price);
    if (wrongPrice) {
      const own = wrongPrice.units.find((u) => u.saleIds.includes(wrongPrice.saleId));
      const prices = [...new Set((own ? [own] : wrongPrice.units).flatMap((u) => u.lines.map((l) => l.price)).filter((p) => p != null))]
        .sort((a, b) => a - b).map(usd);
      const scanned = wrongPrice.row.unit_price == null ? 'with no price' : `at ${usd(wrongPrice.row.unit_price)}`;
      const priceLink = wrongPrice.saleId && sales.has(wrongPrice.saleId) ? saleLink(sales.get(wrongPrice.saleId)) : link;
      items.push(item({
        key, type: 'cashout_wrong_price', group: 'cashout', urgency: 'soon',
        title: 'Wrong price scanned',
        detail: `${where} scanned the ${receivedName(wrongPrice, sales)} ${scanned}, your sale says ${prices.join(' or ')}. Check with them.`,
        link: priceLink,
      }));
      continue;
    }
    const live = entries.filter((e) => !e.voided);
    const label = `${receivedName(entries[0], sales)}${entries.length > 1 ? ` + ${entries.length - 1} more` : ''}`;
    let detail;
    if (live.length) {
      const worst = live.reduce((a, b) => ((b.score ?? 0) < (a.score ?? 0) ? b : a));
      detail = `${where} received ${label} · ${worst.score ?? 0} of 5 checks · ${worst.problem || 'Check the scan.'}`;
    } else {
      detail = `${where} received ${label} · ${entries[0].problem || 'Voided.'} Your sale already moved to Waiting for Payment.`;
    }
    items.push(item({
      key, type: 'cashout_received_check', group: 'cashout', urgency: 'soon',
      title: 'Check a received item',
      detail,
      link,
    }));
  }
  return items;
}

// Received rows that may need a To-Do (not baseline, not matched when last
// read, or voided after their sale moved), the rest of their boxes and their
// candidate sales, for receivedItems().
async function loadReceived(prisma, userId) {
  if (!prisma.cashoutReceivedItem) return null;
  const seeds = await prisma.cashoutReceivedItem.findMany({
    where: { user_id: userId, baseline: false, OR: [{ void: false, match_state: { not: 'matched' } }, { void: true, sale_id: { not: null } }] },
  });
  if (!seeds.length) return null;
  // A voided row asks only when this check moved its sale (and the user hasn't undone it).
  const voidSaleIds = [...new Set(seeds.filter((r) => r.void).map((r) => r.sale_id))];
  const moved = voidSaleIds.length
    ? new Set((await prisma.activityLog.findMany({
      where: { user_id: userId, source: 'cashout', record_type: 'sale', record_id: { in: voidSaleIds }, undone_at: null },
      select: { record_id: true },
    })).map((e) => e.record_id))
    : new Set();
  const voided = seeds.filter((r) => r.void && moved.has(r.sale_id));
  const live = seeds.filter((r) => !r.void);
  if (!live.length && !voided.length) return null;

  const { loadReceivedBoxes } = require('./cashouts/receivedSync');
  const { rows, unitsByKey } = live.length ? await loadReceivedBoxes(userId, live, prisma) : { rows: [], unitsByKey: new Map() };
  const saleIds = [...new Set([
    ...[...unitsByKey.values()].flat().flatMap((u) => u.saleIds),
    ...voided.map((r) => r.sale_id),
  ])];
  const [saleRows, names] = await Promise.all([
    saleIds.length ? prisma.sales.findMany({
      where: { id: { in: saleIds }, inventory: { user_id: userId } },
      select: { id: true, inventory_id: true, inventory: { select: { product_name: true } } },
    }) : [],
    cashoutNamesFor(prisma, userId, [...live, ...voided].map((r) => r.connection_id)),
  ]);
  return { rows, voided, seedIds: new Set(live.map((r) => r.id)), unitsByKey, sales: new Map(saleRows.map((s) => [s.id, s])), names };
}

// Email: orders waiting for a yes/no on their match, and mailboxes whose
// password stopped working. The review item's key follows the newest order,
// so a dismissed reminder comes back when new orders arrive.
const STORE_LABEL = { amazon: 'Amazon', walmart: 'Walmart', bestbuy: 'Best Buy', target: 'Target', apple: 'Apple', costco: 'Costco', samsclub: "Sam's Club", homedepot: 'Home Depot', lowes: "Lowe's", gamestop: 'GameStop', nike: 'Nike', ebay: 'eBay', stockx: 'StockX', goat: 'GOAT', paypal: 'PayPal', points4days: 'Points4Days', pirateship: 'Pirate Ship', homedepot: 'Home Depot' };
const storeLabel = (key) => STORE_LABEL[key] || String(key || '').replace(/^custom:/, '');
const CASHOUT_STORES = new Set(['points4days']);
// "CHECK 1185" -> "check #1185 "; "211338" -> "#211338 " (with its space).
const orderRef = (n) => (!n ? '' : /^CHECK\s/i.test(n) ? `#${String(n).replace(/^CHECK\s*/i, '')} ` : `#${n} `);
const REVIEW_ITEMS = 15;

// Settings > Email with the tab of Orders from email that holds the order.
const emailOrdersLink = (state) => ({ kind: 'page', to: '/settings', state: { tab: 'email', emailOrders: state } });

// Store titles run long ("Amazon - Echo Spot (2024 release), Smart alarm clock
// with vibrant sound and Alexa - Black"): the name before the first comma
// (40 characters at most), without a leading "Amazon - ", plus a closing
// variant like " - Black" or ", Black" so colors stay apart.
function shortItemName(name) {
  let text = String(name || '').trim().replace(/^amazon\s+-\s+/i, '');
  const variant = ((text.match(/(?:\s-\s|,\s*)([^,-]{1,24})$/) || [])[1] || '').trim();
  const comma = text.indexOf(',');
  if (comma > 0) text = text.slice(0, comma).trim();
  if (variant && text.endsWith(variant)) return text.length > 60 ? `${text.slice(0, 57).trimEnd()}…` : text;
  if (text.length > 40) text = `${text.slice(0, 39).trimEnd()}…`;
  return variant ? `${text} - ${variant}` : text;
}
// "2× Echo Spot (2024 release) - Black, Echo Spot (2024 release) - Glacier White":
// repeats added up, in the order they came.
function shortItems(items) {
  const counts = new Map();
  for (const i of items || []) {
    if (!i || !i.name) continue;
    const name = shortItemName(i.name);
    const qty = Number(i.quantity) > 0 && !i.more ? Number(i.quantity) : 1;
    counts.set(name, (counts.get(name) || 0) + qty);
  }
  return [...counts].map(([name, qty]) => (qty > 1 ? `${qty}× ${name}` : name)).join(', ');
}

function emailItems(review, accounts, extra = {}) {
  const out = [];
  for (const o of extra.attention || []) {
    // What the app's window for this note shows (EmailAttentionModal).
    const records = o.records || [];
    const note = (store) => ({
      actions: ['handled', 'snooze', 'dismiss'],
      email_attention: {
        order_id: o.id, kind: o.attention, store, order_number: o.order_number || null,
        date: o.last_seen || null, records,
      },
    });
    const page = emailOrdersLink(o.match_state || 'linked');
    if (o.attention === 'check_paid') {
      const label = o.merchant === 'points4days' ? 'Points4Days' : storeLabel(o.merchant);
      const number = String(o.order_number || '').replace(/^CHECK\s*/i, '');
      const names = records.map((r) => (r.quantity > 1 ? `${r.quantity} × ${r.name}` : r.name)).join(', ');
      out.push(item({
        key: `email-check_paid:${o.id}`, type: 'email_check_paid', group: 'cashout', urgency: 'soon',
        title: `Mark ${records.length === 1 ? 'this sale' : `these ${records.length} sales`} paid from ${label} check${number ? ` #${number}` : ''}?`,
        detail: names ? `${names} · Their receipts add up to the check.` : 'Their receipts add up to the check.',
        amount: o.total != null ? Number(o.total) : null,
        email_check: { order_id: o.id },
        link: records.length === 1 ? { kind: 'transaction', inventoryId: records[0].inventory_id, saleId: records[0].id } : page,
      }));
      continue;
    }
    if (o.attention === 'deposit_check') {
      const label = o.merchant === 'points4days' ? 'Points4Days' : storeLabel(o.merchant);
      const number = String(o.order_number || '').replace(/^CHECK\s*/i, '');
      out.push(item({
        key: `email-deposit_check:${o.id}`, type: 'email_deposit_check', group: 'cashout', urgency: 'soon',
        title: `Deposit your ${label} check${number ? ` #${number}` : ''}`,
        detail: `Print it from ${label} when you're ready to deposit. It can only be printed once.`,
        amount: o.total != null ? Number(o.total) : null,
        link: page,
        ...note(label),
      }));
      continue;
    }
    const names = records.map((r) => (r.quantity > 1 ? `${r.quantity} × ${r.name}` : r.name)).join(', ');
    if (o.attention === 'delivered_away') {
      const to = [o.ship_name, o.ship_to].filter(Boolean).join(' - ');
      out.push(item({
        key: `email-delivered_away:${o.id}`, type: 'email_delivered_away', group: 'purchases', urgency: 'soon',
        title: `${storeLabel(o.merchant)} delivered${to ? ` to ${to}` : ' out of state'}`,
        detail: [names || null, o.order_number ? `Order #${o.order_number}` : null, 'No cash-out sale is logged. Log the sale if it went to a cash-out, or mark it received if it’s yours.'].filter(Boolean).join(' · '),
        lot: o.order_number ? `${storeLabel(o.merchant)} order ${o.order_number}` : null,
        amount: o.total != null ? Number(o.total) : null,
        link: records.length === 1 ? { kind: 'transaction', inventoryId: records[0].id, saleId: null } : page,
        ...note(storeLabel(o.merchant)),
      }));
      continue;
    }
    const what = o.attention === 'cancelled' ? 'cancelled' : 'refunded or returned';
    const many = records.length > 1;
    const step = o.attention === 'cancelled'
      ? `Cancel the purchase${many ? 's' : ''} too, or change ${many ? 'their quantities' : 'its quantity'}.`
      : 'Record the refund on the purchase.';
    out.push(item({
      key: `email-${o.attention}:${o.id}`, type: `email_${o.attention}`, group: 'purchases', urgency: 'soon',
      title: `${storeLabel(o.merchant)} order${o.order_number ? ` ${o.order_number}` : ''} was ${what}`,
      detail: names ? `${names} · ${step}` : 'Not linked to a purchase any more. Mark it done.',
      // Told apart by order number where several fold into one row.
      lot: o.order_number ? `${storeLabel(o.merchant)} order ${o.order_number}` : null,
      amount: o.total != null ? Number(o.total) : null,
      link: records.length === 1 ? { kind: 'transaction', inventoryId: records[0].id, saleId: null } : page,
      ...note(storeLabel(o.merchant)),
    }));
  }
  for (const m of extra.taxForms || []) {
    out.push(item({
      key: `email-taxform:${m.id}`, type: 'email_tax_form', group: 'bookkeeping', urgency: 'soon',
      title: `Tax form from ${storeLabel(m.merchant)}`,
      detail: 'Enter its numbers on Schedule C (1099-K forms).',
      link: { kind: 'page', to: '/schedule-c' },
    }));
  }
  // Automatic changes to confirm are an optional card on the To-Do page
  // (GET /api/automation/review), not an item: they don't count toward
  // the sidebar badge.
  // Each email order waiting for a yes or no on its best match, answered right
  // on the To-Do (Yes, link / Not this). Past the first few, one item sums up the rest.
  const listed = review.orders || [];
  for (const o of listed) {
    const match = o.match;
    const what = { purchase: 'purchase', sale: 'sale', expense: 'expense' }[match.record_type] || 'record';
    const records = match.names.length > 1 ? `Your ${match.names.length} ${what}s: ${match.names.join(', ')}` : `Your ${what}: ${match.names[0] || what}`;
    const reasons = (match.reasons || []).filter((r) => r.points > 0 || r.code === 'already_paid').slice(0, 3).map((r) => r.text);
    out.push(item({
      key: `email-review:${o.id}:${match.id}`, type: 'email_review',
      group: match.record_type === 'expense' ? 'bookkeeping' : match.record_type === 'sale' && CASHOUT_STORES.has(o.merchant) ? 'cashout' : 'purchases',
      urgency: 'info',
      title: `Is this ${storeLabel(o.merchant)} ${o.type === 'check' ? 'check' : o.type === 'sale' ? 'email' : o.type === 'receipt' ? 'receipt' : 'order'} ${orderRef(o.order_number)}your ${what}?`.replace(/\s+/g, ' '),
      detail: [records, ...reasons].join(' · '),
      amount: o.total != null ? Number(o.total) : null,
      email_match: { id: match.id, order_id: o.id },
      link: emailOrdersLink('review'),
    }));
  }
  // Receipts from stores the user keeps as expenses (a rule in Settings >
  // Email): Add expense / Skip on the To-Do. Never added on their own.
  for (const o of extra.toAddExpense || []) {
    out.push(item({
      key: `email-add-expense:${o.id}`, type: 'email_add_expense', group: 'bookkeeping', urgency: 'info',
      title: `Add this ${storeLabel(o.merchant)} receipt as an expense?`,
      detail: [o.order_number ? `Receipt ${o.order_number}` : null, 'You keep this store as an expense.'].filter(Boolean).join(' · '),
      amount: o.total != null ? Number(o.total) : null,
      email_order: { id: o.id, kind: 'expense' },
      link: emailOrdersLink('unmatched'),
    }));
  }
  // Store orders with no matching purchase that look like resale or are
  // unclear: Add purchase / Personal right on the To-Do (last 30 days).
  for (const o of extra.toAdd || []) {
    if (o.merchant === 'amazon') {
      const counts = (Array.isArray(o.items) ? o.items : []).filter((i) => i && i.name && !i.more)
        .map((i) => (Number(i.quantity) > 0 ? `${i.quantity} ${i.name}` : i.name)).join(', ');
      const to = [o.ship_name, o.ship_to].filter(Boolean).join(' - ');
      // "10 Electronics · Amz One · Order #…" (headline), then where it goes
      // on its own line. The price shows as the amount.
      const ref = o.order_number ? `Order #${o.order_number}` : 'Amazon order';
      out.push(item({
        key: `email-add:${o.id}`, type: 'email_add_purchase', fold_key: 'amazon_add', group: 'purchases', urgency: 'info',
        title: 'New Amazon Purchase',
        ref,
        headline: [counts || null, o.account_name, ref].filter(Boolean).join(' · '),
        detail: o.cashout_name ? `Ships to cash-out ${o.cashout_name}${to ? ` (${to})` : ''}` : to ? `Ships to ${to}` : '',
        amount: o.total != null ? Number(o.total) : null,
        email_order: { id: o.id, kind: 'purchase', merchant: 'amazon', cashout_connection_id: o.cashout_connection_id || null },
        link: emailOrdersLink('unmatched'),
      }));
      continue;
    }
    // Other stores fold with their own store, never under New Amazon Purchase.
    const what = shortItems(Array.isArray(o.items) ? o.items : []);
    out.push(item({
      key: `email-add:${o.id}`, type: 'email_add_purchase', fold_key: `store_add:${o.merchant}`, group: 'purchases', urgency: 'info',
      title: `Add this ${storeLabel(o.merchant)} order as a purchase?`,
      detail: [what || (o.order_number ? `Order #${o.order_number}` : 'No items listed'), o.leaning_reason].filter(Boolean).join(' · '),
      amount: o.total != null ? Number(o.total) : null,
      email_order: { id: o.id, kind: 'purchase' },
      link: emailOrdersLink('unmatched'),
    }));
  }
  // Amazon said it shipped but gave no tracking number: ask for it (cash-out
  // orders, or all Amazon orders with the setting). The email only says
  // "10 Electronics", so the logged purchases' names are shown instead.
  for (const o of extra.toTrack || []) {
    const counts = (Array.isArray(o.items) ? o.items : []).filter((i) => i && i.name && !i.more)
      .map((i) => (Number(i.quantity) > 0 ? `${i.quantity} ${i.name}` : i.name)).join(', ');
    const what = o.purchases || counts || null;
    const to = [o.ship_name, o.ship_to].filter(Boolean).join(' - ');
    const where = o.cashout_name ? `Ships to cash-out ${o.cashout_name}${to ? ` (${to})` : ''}` : to ? `Ships to ${to}` : null;
    const ref = o.order_number ? `Order #${o.order_number}` : 'Amazon order';
    out.push(item({
      key: `email-tracking:${o.id}`, type: 'email_add_tracking', fold_key: 'amazon_track', group: 'purchases', urgency: 'soon',
      title: 'Amazon Shipped · Add Tracking Number',
      ref,
      headline: [what, o.account_name, ref].filter(Boolean).join(' · '),
      detail: [where, o.arriving ? `arriving ${o.arriving}` : null].filter(Boolean).join(' · '),
      amount: null,
      email_tracking: {
        order_id: o.id, order_number: o.order_number || null, account: o.account_name || null, items: what,
        ship_to: to || null, cashout: o.cashout_name || null, arriving: o.arriving || null,
      },
      link: emailOrdersLink('linked'),
    }));
  }
  if (review.count > listed.length) {
    const rest = review.count - listed.length;
    out.push(item({
      key: listed.length ? `email-review-rest:${review.newestId}` : `email-review:${review.newestId}`, type: 'email_review', group: 'purchases', urgency: 'info',
      title: `${rest} ${listed.length ? 'more ' : ''}${rest === 1 ? 'order' : 'orders'} from email to check`,
      detail: 'Say yes or no to the record each one looks like.',
      link: emailOrdersLink('review'),
    }));
  }
  for (const a of accounts.filter((x) => x.status === 'error')) {
    out.push(item({
      key: `email-reconnect:${a.id}`, type: 'email_reconnect', group: 'purchases', urgency: 'today',
      title: `Reconnect ${a.email_address}`,
      detail: a.last_error || 'The mail server stopped accepting the saved password.',
      link: { kind: 'page', to: '/settings', state: { tab: 'email' } },
    }));
  }
  return out;
}

// Items sold together in one sale (Record Sale with several items) need the
// same thing done once, not once per item: their to-dos of the same kind
// become one, "Echo Dot + 18 more", with the amounts added up. Only Add
// tracking stays as a button on it (it goes on every item of the sale); the
// rest open the sale.
function mergeSaleGroups(items) {
  const out = [];
  const byKey = new Map();
  for (const it of items) {
    const { _saleGroup: group, _lead: lead, _name: name, ...clean } = it;
    if (!group) { out.push(clean); continue; }
    const key = `${clean.type}|${group}`;
    const held = byKey.get(key);
    if (!held) {
      const entry = { item: clean, lead, name, count: 1 };
      byKey.set(key, entry);
      out.push(entry);
      continue;
    }
    held.count += 1;
    if (clean.amount != null) held.item.amount = Math.round(((held.item.amount || 0) + clean.amount) * 100) / 100;
    if (clean.due_date && (!held.item.due_date || clean.due_date < held.item.due_date)) held.item.due_date = clean.due_date;
  }
  return out.map((entry) => {
    if (!entry.item) return entry;
    const { item: merged, count, lead, name } = entry;
    if (count === 1) return merged;
    const whole = { ...merged, detail: merged.detail.replace(lead, `${name} + ${count - 1} more`), lot: null };
    const tracking = merged.record?.allowed_actions?.filter((a) => a.action === 'add_outbound_tracking') || [];
    whole.record = tracking.length ? { ...merged.record, allowed_actions: tracking } : null;
    if (!whole.record) delete whole.record;
    return whole;
  });
}

function saleItems(sales, today) {
  const items = [];
  for (const sale of sales) {
    if (sale.voided_at || sale.cancelled_at) continue;
    const startAt = items.length;
    try {
    const status = saleStatus(sale);
    const cashout = isCashoutSale(sale);
    const group = cashout ? 'cashout' : 'sales';
    const name = productOf(sale);
    const where = sale.platform?.name || (cashout ? 'the cash-out' : 'no platform');
    const since = dateStr(sale.workflow_status_changed_at) || dateStr(sale.sale_date);
    const age = since ? daysBetween(since, today) : 0;
    const qty = sale.quantity > 1 ? `${sale.quantity}× ` : '';
    const link = saleLink(sale);

    // Not shipped. A cash-out sale with a commitment is covered by the
    // commitment's own item (send tracking / add tracking to commit).
    if ((status === 'AWAITING_SHIPMENT' || status === 'AWAITING_HANDOFF') && !sale.cashout_commitment && age >= THRESHOLDS.ship) {
      const handoff = status === 'AWAITING_HANDOFF';
      // Months later it almost surely went out; offer to set the real step.
      const stale = age >= THRESHOLDS.stale;
      items.push(item({
        key: `ship:${sale.id}`,
        type: 'ship',
        group,
        urgency: age >= THRESHOLDS.shipOverdue ? 'overdue' : 'soon',
        title: handoff ? 'Hand it off' : 'Ship it',
        detail: `${qty}${name} · sold on ${where} ${daysAgo(age)}${stale ? ' · already done? Fix its status' : ''}`,
        amount: saleValue(sale),
        lot: lotText(sale.inventory),
        stale,
        record: saleRecord(sale, {
          add_outbound_tracking: 'Add tracking',
          mark_handed_over: 'Handed over',
          ...(stale ? { correct_status: 'Fix status' } : {}),
        }),
        link,
      }));
    }

    if (status === 'OUTBOUND' && deliveredPerCarrier(sale.tracking_info) && !isDeliveryReverted('sale', sale)) {
      items.push(item({
        key: `sale-delivered:${sale.id}`,
        type: 'sale_delivered',
        group,
        urgency: 'soon',
        title: 'Delivered, update the status',
        detail: `${qty}${name} · ${where}`,
        amount: saleValue(sale),
        link,
      }));
    }

    if (cashout && status === 'DELIVERED_TO_PROVIDER' && age >= THRESHOLDS.scanIn) {
      items.push(item({
        key: `scan-in:${sale.id}`,
        type: 'not_scanned_in',
        group,
        urgency: 'soon',
        title: 'Not scanned in yet',
        detail: `${qty}${name} · at ${where} for ${age} days`,
        amount: saleValue(sale),
        lot: lotText(sale.inventory),
        record: saleRecord(sale, { mark_scanned_in: 'Scanned in' }),
        link,
      }));
    }

    // Payout late: past the expected payout date, past this buyer's usual
    // payout time, or simply waiting a week.
    const paid = payoutStatus(sale);
    if (paid === 'unpaid' && ['WAITING_FOR_PAYMENT', 'SCANNED_IN', 'HANDED_OVER'].includes(status)) {
      const payoutDate = dateStr(sale.payout_date);
      const avgDays = sale.buyer?.avg_days_to_payout;
      const saleDay = dateStr(sale.sale_date);
      const expected = payoutDate || (avgDays && saleDay ? addDays(saleDay, avgDays) : null);
      const late = expected ? expected < today : age >= THRESHOLDS.payout;
      if (late) {
        items.push(item({
          key: `payout:${sale.id}`,
          type: 'payout_late',
          group,
          // A known payout date that's passed is overdue at once; otherwise
          // it becomes overdue once nothing has moved for three weeks.
          urgency: expected || age >= THRESHOLDS.payoutOverdue ? 'overdue' : 'soon',
          title: cashout ? 'Cash-out payment late' : 'Payout late',
          detail: `${qty}${name} · ${where} · ${expected ? `expected ${shortDate(expected)}` : `no change in ${age} days`}${saleDay ? ` · sold ${shortDate(saleDay)}` : ''}`,
          due_date: expected,
          amount: saleValue(sale),
          lot: lotText(sale.inventory),
          record: saleRecord(sale, { mark_paid: 'Mark paid' }),
          link,
          // "Until paid": hide it while you wait on the payer; it clears for
          // good once the sale is marked paid.
          actions: ['until_paid', 'snooze', 'dismiss'],
        }));
      }
    }

    if (paid === 'partial') {
      items.push(item({
        key: `short-paid:${sale.id}`,
        type: 'short_paid',
        group,
        urgency: 'soon',
        title: `Short-paid ${usd(sale.payout_short_amount)}`,
        detail: `${qty}${name} · ${where}`,
        amount: decimal(sale.payout_short_amount).toDecimalPlaces(2).toNumber(),
        link,
      }));
    }

    if (status === 'RETURN_IN_PROGRESS') {
      items.push(item({
        key: `return:${sale.id}`,
        type: 'open_return',
        group,
        urgency: 'soon',
        title: 'Open return',
        detail: `${qty}${name} · ${where}`,
        link,
      }));
    }

    if (status === 'DISPUTED') {
      items.push(item({
        key: `dispute:${sale.id}`,
        type: 'open_dispute',
        group,
        urgency: 'today',
        title: 'Open dispute',
        detail: `${qty}${name} · ${where}`,
        link,
      }));
    }
    } finally {
      // This sale's to-dos carry its sale group, to be merged below.
      if (sale.sale_group_id) {
        for (const it of items.slice(startAt)) Object.assign(it, { _saleGroup: sale.sale_group_id, _lead: `${sale.quantity > 1 ? `${sale.quantity}× ` : ''}${productOf(sale)}`, _name: productOf(sale) });
      }
    }
  }
  return mergeSaleGroups(items);
}

function purchaseItems(inventories, today, skipTracking = new Set()) {
  const items = [];
  for (const inv of inventories) {
    if (inv.cancelled_at) continue;
    const status = purchaseStatus(inv);
    const bought = dateStr(inv.purchase_date);
    const age = bought ? daysBetween(bought, today) : 0;
    const onHand = (inv.qty_on_hand || 0) > 0;
    const qty = inv.qty_on_hand > 1 ? `${inv.qty_on_hand}× ` : '';
    const name = inv.product_name;
    const store = inv.vendor?.name ? ` · ${inv.vendor.name}` : '';
    const link = purchaseLink(inv);
    const recent = age <= THRESHOLDS.purchaseLookback;

    if (onHand && (status === 'PURCHASED' || status === 'INBOUND') && deliveredPerCarrier(inv.tracking_info) && !isDeliveryReverted('inventory', inv)) {
      items.push(item({
        key: `received:${inv.id}`, type: 'mark_received', group: 'purchases', urgency: 'soon',
        title: 'Delivered, mark it received', detail: `${qty}${name}${store}`, link,
      }));
    } else if (onHand && recent && (status === 'PURCHASED' || status === 'INBOUND') && !inv.tracking_number && !skipTracking.has(inv.id) && age >= THRESHOLDS.purchaseTracking) {
      items.push(item({
        key: `purchase-tracking:${inv.id}`, type: 'purchase_tracking', group: 'purchases', urgency: 'info',
        title: 'Add tracking', detail: `${qty}${name}${store} · bought ${daysAgo(age)}`, link,
      }));
    }

    if (status === 'PRE_ORDER' && age >= THRESHOLDS.preOrder) {
      items.push(item({
        key: `pre-order:${inv.id}`, type: 'pre_order', group: 'purchases', urgency: 'info',
        title: 'Pre-order check', detail: `${name}${store} · ordered ${age} days ago`, link,
      }));
    }

    const returnBy = dateStr(inv.return_by_date);
    if (onHand && returnBy) {
      const left = daysBetween(today, returnBy);
      if (left >= 0 && left <= THRESHOLDS.returnWindow) {
        items.push(item({
          key: `return-window:${inv.id}:${returnBy}`, type: 'return_window', group: 'purchases',
          urgency: left <= 1 ? 'today' : 'soon',
          title: `Return window closes ${inDays(left)}`,
          detail: `${inv.qty_on_hand} unsold · ${name}${store}`,
          due_date: returnBy, link,
        }));
      }
    }

    if (onHand && status === 'ON_HAND' && !inv.is_listed) {
      const since = dateStr(inv.received_date) || dateStr(inv.received_at) || bought;
      const held = since ? daysBetween(since, today) : 0;
      if (held >= THRESHOLDS.aging) {
        const unitCost = inv.unit_purchase_cost_decimal ?? inv.unit_purchase_cost ?? 0;
        items.push(item({
          key: `aging:${inv.id}`, type: 'aging_stock', group: 'purchases', urgency: 'info',
          title: `Sitting ${held} days, not listed`, detail: `${qty}${name}`,
          amount: decimal(unitCost).times(inv.qty_on_hand).toDecimalPlaces(2).toNumber(),
          actions: ['hold', 'snooze', 'dismiss'],
          link,
        }));
      }
    }

    if (!inv.payment_method_id && recent) {
      items.push(item({
        key: `missing-card:${inv.id}`, type: 'missing_card', group: 'cards', urgency: 'info',
        title: 'Purchase missing its card', detail: `${name}${store} · bought ${daysAgo(age)}`, link,
      }));
    }
  }
  return items;
}

// One item for every card that's missing its bill dates, and only cards used
// for a purchase lately: a card sitting in a drawer shouldn't nag. The key
// changes with the set of cards, so dismissing it doesn't hide a card that
// joins later.
function cardSetupItem(cards, inventories, today) {
  const since = addDays(today, -THRESHOLDS.cardInUse);
  const used = new Set(inventories
    .filter((inv) => inv.payment_method_id && (dateStr(inv.purchase_date) || '') >= since)
    .map((inv) => inv.payment_method_id));
  const unfinished = cards
    .filter((card) => card.type === 'Credit' && used.has(card.id) && (!card.due_day || !card.statement_close_day))
    .sort((a, b) => a.name.localeCompare(b.name));
  if (!unfinished.length) return [];
  const ids = unfinished.map((card) => card.id).sort().join(',');
  const hash = crypto.createHash('sha1').update(ids).digest('hex').slice(0, 12);
  const names = unfinished.map((card) => card.name);
  const listed = names.length > 3 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', ');
  return [item({
    key: `card-setup:${hash}`, type: 'card_setup', group: 'cards', urgency: 'info',
    title: unfinished.length === 1 ? `Finish card setup: ${names[0]}` : `Finish setup on ${unfinished.length} cards`,
    detail: `${listed} · add the due day and statement close day so bill reminders work`,
    link: { kind: 'page', to: '/settings', state: { tab: 'datasetup', view: 'Payment Methods' } },
  })];
}

// "$51.50 left of $92.50": what is still owed on a bill whose balance is known.
const leftText = (bill) => {
  if (!bill || bill.remaining_due <= 0) return '';
  return ` · ${usd(bill.remaining_due)} left${bill.amount_paid > 0 ? ` of ${usd(bill.statement_balance)}` : ' to pay'}`;
};

// amounts: To-Do key -> what is known about that bill (cardBills.openAmounts).
function cardItems(cards, today, spendByCard, amounts = new Map()) {
  const items = [];
  for (const card of cards) {
    if (card.type !== 'Credit') continue;
    const label = card.last4 ? `${card.name} ••${card.last4}` : card.name;
    const link = { kind: 'page', to: '/creditcard' };
    // One bill to pay, or one that was due a few days ago and was never marked
    // paid. Marking it paid clears it for good.
    const dueItem = (date) => {
      const key = `card-due:${card.id}:${date}`;
      const { statement_end: _end, ...bill } = amounts.get(key) || {};
      const known = Object.keys(bill).length ? { bill } : {};
      const ahead = daysBetween(today, date);
      items.push(item({
        key, group: 'cards', ...known,
        ...(ahead >= 0 ? {
          type: 'card_due', urgency: ahead <= 1 ? 'today' : 'soon',
          title: `Pay ${label}`, detail: `Due ${inDays(ahead)} · ${shortDate(date)}${leftText(known.bill)}`,
        } : {
          type: 'card_overdue', urgency: 'overdue',
          title: `${label} was due ${daysAgo(-ahead)}`, detail: `Due ${shortDate(date)}${leftText(known.bill)} · mark it paid if you already paid it`,
        }),
        due_date: date, link, actions: ['mark_paid', 'snooze', 'dismiss'],
      }));
    };

    if (card.due_day) {
      const { next, previous } = monthlyDates(card.due_day, today);
      const ahead = daysBetween(today, next);
      const behind = daysBetween(previous, today);
      const usual = ahead <= THRESHOLDS.cardDueAhead ? next : behind <= THRESHOLDS.cardOverdueShown ? previous : null;
      // Saved bills with money left on another date: the due day changed since.
      // A statement saved that way isn't asked for again on its new date.
      const prefix = `card-due:${card.id}:`;
      const saved = [...amounts].filter(([key]) => key.startsWith(prefix)).map(([key, bill]) => ({ due: key.slice(prefix.length), ...bill }));
      const elsewhere = saved.filter((b) => b.due !== next && b.due !== previous);
      const again = usual && !amounts.has(prefix + usual)
        && elsewhere.some((b) => b.statement_end === require('./cardBills').statementCycle(card, usual).end);
      for (const b of elsewhere) {
        if (b.remaining_due > 0 && b.due <= addDays(today, THRESHOLDS.cardDueAhead) && b.due >= addDays(today, -THRESHOLDS.cardOverdueShown)) dueItem(b.due);
      }
      if (usual && !again) dueItem(usual);
    }

    if (card.statement_close_day) {
      const { next } = monthlyDates(card.statement_close_day, today);
      const ahead = daysBetween(today, next);
      const spend = spendByCard.get(card.id);
      const limit = Number(card.credit_limit) || 0;
      const pct = limit > 0 && spend > 0 ? (spend / limit) * 100 : 0;
      if (ahead <= THRESHOLDS.payDownAhead && pct > THRESHOLDS.payDownPct) {
        items.push(item({
          key: `card-paydown:${card.id}:${next}`, type: 'card_pay_down', group: 'cards', urgency: 'soon',
          title: `Pay down ${label} before the statement`,
          detail: `${Math.round(pct)}% of the limit in tracked spend · closes ${inDays(ahead)}`,
          due_date: next, link,
        }));
      } else if (ahead <= THRESHOLDS.statementAhead) {
        items.push(item({
          key: `card-close:${card.id}:${next}`, type: 'statement_closes', group: 'cards', urgency: 'info',
          title: `${label} statement closes ${inDays(ahead)}`, detail: shortDate(next),
          due_date: next, link,
        }));
      }
    }
  }
  return items;
}

// The first occurrence of a recurring expense on or after `today`, or null.
function nextRecurringDate(rec, today) {
  const start = dateStr(rec.start_date);
  if (!start) return null;
  const end = dateStr(rec.end_date);
  let cursor = start;
  const anchor = Number(start.slice(8, 10));
  for (let guard = 0; guard < 1000 && cursor < today; guard += 1) {
    if (rec.frequency === 'weekly') cursor = addDays(cursor, 7);
    else if (rec.frequency === 'biweekly') cursor = addDays(cursor, 14);
    else {
      const [y, m] = cursor.split('-').map(Number);
      cursor = dayOfMonth(y, m, anchor);
    }
  }
  if (cursor < today || (end && cursor > end)) return null;
  return cursor;
}

function recurringItems(recurring, today) {
  const items = [];
  for (const rec of recurring) {
    if (!rec.active) continue;
    const next = nextRecurringDate(rec, today);
    if (!next) continue;
    const ahead = daysBetween(today, next);
    if (ahead > THRESHOLDS.recurringAhead) continue;
    items.push(item({
      key: `recurring:${rec.id}:${next}`, type: 'recurring_expense', group: 'bookkeeping', urgency: 'info',
      title: `Coming up: ${rec.name}`, detail: `${usd(rec.amount_decimal ?? rec.amount)} ${inDays(ahead)} · ${shortDate(next)}`,
      due_date: next, amount: decimal(rec.amount_decimal ?? rec.amount).toDecimalPlaces(2).toNumber(),
      link: { kind: 'page', to: '/expenses' }, actions: ['dismiss'],
    }));
  }
  return items;
}

// "3:30 PM" from "15:30".
function clockTime(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

function reminderItems(reminders, today) {
  const items = [];
  for (const rem of reminders) {
    if (rem.done_at || !rem.due_date) continue;
    const ahead = daysBetween(today, rem.due_date);
    if (ahead > THRESHOLDS.reminderAhead) continue;
    const when = ahead < 0 ? `Was due ${daysAgo(-ahead)}` : `Due ${inDays(ahead)}`;
    const card = rem.payment_method ? (rem.payment_method.last4 ? `${rem.payment_method.name} ••${rem.payment_method.last4}` : rem.payment_method.name) : null;
    const detail = [
      `${when}${rem.due_time ? ` at ${clockTime(rem.due_time)}` : ''}`,
      REPEAT_LABEL[rem.repeat],
      card,
      rem.notes,
    ].filter(Boolean).join(' · ');
    items.push(item({
      key: `reminder:${rem.id}:${rem.due_date}`,
      type: 'reminder',
      group: 'reminders',
      urgency: ahead < 0 ? 'overdue' : ahead === 0 ? 'today' : 'soon',
      title: rem.title,
      detail,
      due_date: rem.due_date,
      link: card ? { kind: 'page', to: '/creditcard' } : null,
      actions: ['complete', 'snooze', 'edit'],
      reminder: {
        id: rem.id, title: rem.title, notes: rem.notes, due_date: rem.due_date, due_time: rem.due_time,
        repeat: rem.repeat, payment_method_id: rem.payment_method_id,
      },
    }));
  }
  return items;
}

// A card bill coming due while payouts are still out: say how much is out,
// since that's money the user may be counting on to pay it.
function notePayoutsOnCardBills(items) {
  const late = items.filter((entry) => entry.type === 'payout_late');
  const out = late.reduce((sum, entry) => sum.plus(entry.amount || 0), decimal(0));
  if (!late.length || out.lte(0)) return items;
  const note = ` · ${usd(out)} in late payouts not in yet (${late.length})`;
  return items.map((entry) => ((entry.type === 'card_due' || entry.type === 'card_overdue')
    ? { ...entry, detail: `${entry.detail}${note}`, payouts_out: out.toDecimalPlaces(2).toNumber() }
    : entry));
}

// ─── Putting it together ─────────────────────────────────────────────────────
// Past paid sales with no "Paid to" on a marketplace or cash-out that now has
// a debit card set for its payouts: one quiet item per place, answered with
// Fill all or Look at each (routes/todos.js /paid-to). Sales the user
// skipped there (TodoState "paid-to-skip:<sale id>") aren't asked again.
const PAID_TO_SKIP = 'paid-to-skip:';
function paidToItems(paidTo) {
  return (paidTo || []).map(({ platform, card, count }) => item({
    key: `paid-to:${platform.id}`, type: 'paid_to', group: 'bookkeeping', urgency: 'info', count,
    title: `Fill "Paid to" on ${count} past ${platform.name} ${count === 1 ? 'sale' : 'sales'}`,
    detail: `→ ${card.name} · paid with no Paid to. Fill all, or look at each if some went elsewhere.`,
    link: { kind: 'page', to: '/settings', state: { tab: 'datasetup', view: platform.type === 'Cashout' ? 'Cashouts' : 'Marketplaces' } },
    paid_to: { platform_id: platform.id, card_id: card.id },
    actions: ['fill_all', 'review', 'dismiss'],
  }));
}

// The blank paid sales of one place, less the skipped ones.
async function blankPaidSales(prisma, userId, platformId, select = { id: true, sale_group_id: true }) {
  const [sales, skips] = await Promise.all([
    prisma.sales.findMany({ where: { platform_id: platformId, inventory: { user_id: userId }, paid_at: { not: null }, payout_account: null }, select }),
    prisma.todoState.findMany({ where: { user_id: userId, key: { startsWith: PAID_TO_SKIP } }, select: { key: true } }),
  ]);
  const skipped = new Set(skips.map((k) => k.key.slice(PAID_TO_SKIP.length)));
  return sales.filter((sale) => !skipped.has(sale.id));
}

// A few queries in all, however many places have a card.
async function loadPaidTo(prisma, userId) {
  const platforms = await prisma.platform.findMany({
    where: { user_id: userId, payout_payment_method_id: { not: null }, type: { in: ['Marketplace', 'Cashout'] } },
    select: { id: true, name: true, type: true, payout_payment_method_id: true },
  });
  if (!platforms.length) return [];
  const cards = await prisma.paymentMethod.findMany({
    where: { id: { in: platforms.map((p) => p.payout_payment_method_id) }, user_id: userId, type: DEBIT_TYPE },
    select: { id: true, name: true },
  });
  const cardOf = new Map(cards.map((c) => [c.id, c]));
  const withCard = platforms.filter((p) => cardOf.has(p.payout_payment_method_id));
  if (!withCard.length) return [];
  const [sales, skips] = await Promise.all([
    prisma.sales.findMany({
      where: { platform_id: { in: withCard.map((p) => p.id) }, inventory: { user_id: userId }, paid_at: { not: null }, payout_account: null },
      select: { id: true, platform_id: true, sale_group_id: true },
    }),
    prisma.todoState.findMany({ where: { user_id: userId, key: { startsWith: PAID_TO_SKIP } }, select: { key: true } }),
  ]);
  const skipped = new Set(skips.map((k) => k.key.slice(PAID_TO_SKIP.length)));
  const out = [];
  for (const platform of withCard) {
    // Items sold together are one sale.
    const keys = new Set(sales.filter((s) => s.platform_id === platform.id && !skipped.has(s.id)).map((s) => s.sale_group_id || s.id));
    if (keys.size) out.push({ platform, card: cardOf.get(platform.payout_payment_method_id), count: keys.size });
  }
  return out;
}

function buildTodos(data, today) {
  const items = notePayoutsOnCardBills([
    ...cashoutCommitmentItems(data.commitments || [], today),
    ...connectionItems(data.connections || []),
    ...receivedItems(data.received),
    ...paidToItems(data.paidTo),
    ...saleItems(data.sales || [], today),
    ...purchaseItems(data.inventories || [], today, data.skipTracking),
    ...cardSetupItem(data.cards || [], data.inventories || [], today),
    ...cardItems(data.cards || [], today, data.spendByCard || new Map(), data.cardAmounts),
    ...recurringItems(data.recurring || [], today),
    ...reminderItems(data.reminders || [], today),
    ...emailItems(data.emailReview || { count: 0 }, data.emailAccounts || [], { ...(data.emailExtra || {}), today }),
    ...(data.statusReview || []),
  ]);
  return items.sort((a, b) =>
    URGENCY_ORDER[a.urgency] - URGENCY_ORDER[b.urgency]
    || (a.due_date || '9999').localeCompare(b.due_date || '9999')
    || (b.amount || 0) - (a.amount || 0)
    || a.title.localeCompare(b.title));
}

// Money owed now, late or not, added up by who owes it: "TradePost: $5,414.60
// from 2 sales, oldest 14 days". Biggest first. Only sales the buyer has taken
// in (services/owed.js, the same rule as Cash Flow's Owed to you): ones still
// on the way are left out and counted in waitingPaymentsSummary. Not a to-do
// (nothing to do until it's late), so snoozes don't touch it.
function waitingPayments(receivables, today) {
  return receivables.payers.filter((payer) => payer.owed_now_count > 0).map((payer) => {
    let oldest = 0;
    let overdueSales = 0;
    let overdueTotal = decimal(0);
    let shortSales = 0;
    for (const { sale, amount, owed_now: owedNow } of payer.sales) {
      if (!owedNow) continue;
      // The payer did pay, just short: owed, but not a payment that is late.
      if (payoutStatus(sale) === 'partial') { shortSales += 1; continue; }
      const since = dateStr(sale.workflow_status_changed_at) || dateStr(sale.sale_date);
      const days = since ? daysBetween(since, today) : 0;
      oldest = Math.max(oldest, days);
      // Owed three weeks or more with nothing moving: the payer may have
      // stopped paying.
      if (days >= THRESHOLDS.payoutOverdue) {
        overdueSales += 1;
        overdueTotal = overdueTotal.plus(amount);
      }
    }
    return {
      platform_id: payer.platform_id,
      name: payer.platform?.name || 'No platform',
      cashout: payer.platform?.type === 'Cashout',
      total: payer.owed_now,
      sales: payer.owed_now_count,
      oldest_days: oldest,
      overdue_sales: overdueSales,
      overdue_total: overdueTotal.toDecimalPlaces(2).toNumber(),
      ...(shortSales ? { short_paid_sales: shortSales } : {}),
    };
  }).sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
}

// How waiting_payments relates to everything still unpaid, so its total never
// looks like it contradicts Cash Flow or the MCP money tools.
const waitingPaymentsSummary = (receivables) => ({
  filter_applied: 'Only sales the buyer or cash-out has already taken in (handed over, scanned in, waiting for payment) or paid short. Sales not shipped or not taken in yet are in on_the_way_total.',
  filtered_total: receivables.owed_now,
  filtered_sale_count: receivables.owed_now_count,
  on_the_way_total: receivables.on_the_way,
  on_the_way_sale_count: receivables.on_the_way_count,
  all_unpaid_total: receivables.total,
  all_unpaid_sale_count: receivables.sale_count,
});

// Hidden: dismissed, done, waiting until paid, or snoozed until a day after
// today.
function isHidden(state, today) {
  if (!state) return false;
  if (state.state === 'snoozed') return Boolean(state.until && state.until > today);
  return state.state === 'dismissed' || state.state === 'done' || state.state === 'waiting';
}

// Sale statuses that count as moving a sale along (not the first step, not
// an exception like a return).
const MOVED_ON = ['OUTBOUND', 'HANDED_OVER', 'DELIVERED_TO_AUTHENTICATOR', 'AUTHENTICATING', 'DELIVERED_TO_PROVIDER', 'SCANNED_IN', 'WAITING_FOR_PAYMENT', 'PAID'];

// What got done in the last 7 days (today included), from the records
// themselves: payouts that came in, sales whose status moved on, and card
// bills marked paid here. Fixing a record is how most to-dos clear, so this
// is the honest measure of progress.
function clearedThisWeek(sales, states, today) {
  const start = addDays(today, -6);
  const inWeek = (value) => {
    const day = dateStr(value);
    return Boolean(day && day >= start && day <= today);
  };
  let paidCount = 0;
  let paidTotal = decimal(0);
  let moved = 0;
  for (const sale of sales) {
    if (sale.voided_at || sale.cancelled_at) continue;
    if (sale.paid_at && inWeek(sale.paid_at)) {
      paidCount += 1;
      paidTotal = paidTotal.plus(sale.paid_amount != null ? decimal(sale.paid_amount) : saleValue(sale));
    }
    if (inWeek(sale.workflow_status_changed_at) && MOVED_ON.includes(saleStatus(sale))) moved += 1;
  }
  const billsPaid = states.filter((s) => s.state === 'done' && s.key.startsWith('card-due:') && inWeek(s.updated_at)).length;
  return {
    since: start,
    payouts: paidCount,
    paid_total: paidTotal.toDecimalPlaces(2).toNumber(),
    sales_moved: moved,
    bills_paid: billsPaid,
  };
}

// The names of the records each email order to check looks like (user's own only).
async function reviewOrders(prisma, userId, orders) {
  const withMatch = orders.filter((o) => o.matches?.[0]);
  const ids = (type) => withMatch.filter((o) => o.matches[0].record_type === type).flatMap((o) => o.matches[0].record_ids);
  const [purchases, sales, expenses] = await Promise.all([
    ids('purchase').length ? prisma.inventory.findMany({ where: { user_id: userId, id: { in: ids('purchase') } }, select: { id: true, product_name: true } }) : [],
    ids('sale').length ? prisma.sales.findMany({ where: { inventory: { user_id: userId }, id: { in: ids('sale') } }, select: { id: true, inventory: { select: { product_name: true } } } }) : [],
    ids('expense').length ? prisma.expense.findMany({ where: { user_id: userId, id: { in: ids('expense') } }, select: { id: true, name: true } }) : [],
  ]);
  const name = new Map([...purchases.map((r) => [r.id, r.product_name]), ...sales.map((r) => [r.id, r.inventory?.product_name]), ...expenses.map((r) => [r.id, r.name])]);
  return withMatch.map(({ matches, ...o }) => {
    const m = matches[0];
    return { ...o, match: { id: m.id, record_type: m.record_type, reasons: m.reasons, names: m.record_ids.map((id) => name.get(id)).filter(Boolean) } };
  }).filter((o) => o.match.names.length);
}

// Linked Amazon orders that shipped with no tracking number on any of their
// purchases, and that should ask for one (see trackingTodos).
async function ordersToTrack(prisma, userId) {
  if (!prisma.emailOrder) return [];
  const settings = await getEmailSettings(prisma, userId);
  // Amazon turned off (it starts off): no tracking To-Dos from its emails either.
  if (storesOff(settings).includes('amazon')) return [];
  const { trackingTodos } = settings;
  // Only orders that still need a number count toward the cap (some live
  // purchase, none with tracking), so tracked ones can't crowd them out.
  const cashoutOnly = trackingTodos !== 'all';
  const wanted = (await prisma.$queryRaw`
    SELECT o.id FROM "EmailOrder" o
    WHERE o.user_id = ${userId} AND o.merchant = 'amazon' AND o.type = 'purchase' AND o.status = 'shipped' AND o.match_state = 'linked'
      AND (${cashoutOnly} = false OR o.cashout_connection_id IS NOT NULL)
      AND EXISTS (
        SELECT 1 FROM "EmailMatch" m JOIN "Inventory" i ON i.id = ANY(m.record_ids)
        WHERE m.order_id = o.id AND m.state = 'linked' AND m.record_type = 'purchase' AND i.user_id = ${userId} AND i.cancelled_at IS NULL)
      AND NOT EXISTS (
        SELECT 1 FROM "EmailMatch" m JOIN "Inventory" i ON i.id = ANY(m.record_ids)
        WHERE m.order_id = o.id AND m.state = 'linked' AND m.record_type = 'purchase' AND i.user_id = ${userId} AND i.cancelled_at IS NULL
          AND COALESCE(i.tracking_number, '') <> '')
    ORDER BY o.last_seen DESC, o.id ASC
    LIMIT 30`).map((r) => r.id);
  if (!wanted.length) return [];
  const orders = await prisma.emailOrder.findMany({
    where: { user_id: userId, id: { in: wanted } },
    orderBy: [{ last_seen: 'desc' }, { id: 'asc' }],
    select: {
      id: true, order_number: true, items: true, ship_name: true, ship_to: true, arriving: true, store_account_id: true, cashout_connection_id: true,
      matches: { where: { state: 'linked', record_type: 'purchase' }, select: { record_ids: true } },
    },
  });
  if (!orders.length) return [];
  const ids = [...new Set(orders.flatMap((o) => o.matches.flatMap((m) => m.record_ids)))];
  const [rows, accounts, cashoutNames] = await Promise.all([
    ids.length ? prisma.inventory.findMany({ where: { user_id: userId, id: { in: ids } }, select: { id: true, tracking_number: true, cancelled_at: true, product_name: true, qty_purchased: true } }) : [],
    prisma.account.findMany({ where: { user_id: userId, id: { in: orders.map((o) => o.store_account_id).filter(Boolean) } }, select: { id: true, name: true } }),
    cashoutNamesFor(prisma, userId, orders.map((o) => o.cashout_connection_id)),
  ]);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const names = new Map(accounts.map((a) => [a.id, a.name]));
  return orders.map(({ matches, ...o }) => ({ ...o, rows: matches.flatMap((m) => m.record_ids).map((id) => byId.get(id)).filter(Boolean) }))
    .filter((o) => { const live = o.rows.filter((r) => !r.cancelled_at); return live.length > 0 && !live.some((r) => r.tracking_number); })
    .map(({ rows, store_account_id, cashout_connection_id, ...o }) => ({
      ...o,
      trackedIds: rows.map((r) => r.id),
      account_name: names.get(store_account_id) || null,
      cashout_name: cashoutNames.get(cashout_connection_id) || null,
      // What was logged ("10× Echo Spot (2024 Release) - Black"): the email never names it.
      purchases: shortItems(rows.filter((r) => !r.cancelled_at).map((r) => ({ name: r.product_name, quantity: r.qty_purchased }))) || null,
    }));
}

// A cash-out connection's name for the To-Do: the user's own name for it, or
// the service's short name ("LA", "Points4Days"), never the code "la".
async function cashoutNamesFor(prisma, userId, ids) {
  const wanted = [...new Set(ids.filter(Boolean))];
  if (!wanted.length) return new Map();
  const { ADAPTERS } = require('./cashouts/registry');
  const conns = await prisma.cashoutConnection.findMany({ where: { user_id: userId, id: { in: wanted } }, select: { id: true, display_name: true, provider: true } });
  return new Map(conns.map((c) => [c.id, c.display_name || ADAPTERS?.[c.provider]?.name || String(c.provider || '').toUpperCase()]));
}

async function loadTodoData(prisma, userId, today) {
  const lookback = new Date(toUtc(addDays(today, -365)));
  // Orders from a store that is off (only Amazon can be on for now) don't ask anything.
  const offStores = prisma.emailOrder ? storesOff(await getEmailSettings(prisma, userId)) : [];
  // (An order always has a merchant; the user's own senders are "custom:…" and stay.)
  const storeOn = offStores.length ? { merchant: { notIn: offStores } } : {};
  const [commitments, connections, sales, inventories, cards, recurring, reminders, emailReviewCount, emailReviewOrders, emailAccounts, emailAttention, emailTaxForms, emailToAdd, emailToTrack] = await Promise.all([
    prisma.cashoutCommitment.findMany({
      where: { user_id: userId, status: { in: ['pending', 'active', 'expired', 'closed'] } },
      include: {
        connection: { select: CONNECTION_SELECT },
        sale: { include: { inventory: true } },
      },
    }),
    prisma.cashoutConnection.findMany({ where: { user_id: userId }, select: CONNECTION_SELECT }),
    prisma.sales.findMany({
      where: { inventory: { user_id: userId }, sale_date: { gte: lookback } },
      include: { inventory: { include: { vendor: true } }, platform: true, buyer: true, cashout_commitment: true },
    }),
    prisma.inventory.findMany({
      where: { user_id: userId, OR: [{ qty_on_hand: { gt: 0 } }, { purchase_date: { gte: lookback } }] },
      include: { vendor: true },
    }),
    prisma.paymentMethod.findMany({ where: { user_id: userId, type: 'Credit' } }),
    prisma.recurringExpense.findMany({ where: { user_id: userId, active: true } }),
    prisma.reminder.findMany({
      where: { user_id: userId, done_at: null, due_date: { lte: addDays(today, THRESHOLDS.reminderAhead) } },
      include: { payment_method: { select: { name: true, last4: true } } },
    }),
    prisma.emailOrder ? prisma.emailOrder.count({ where: { user_id: userId, match_state: 'review', ...storeOn } }) : 0,
    prisma.emailOrder ? prisma.emailOrder.findMany({
      where: { user_id: userId, match_state: 'review', ...storeOn }, orderBy: { last_seen: 'desc' }, take: REVIEW_ITEMS,
      select: { id: true, merchant: true, order_number: true, type: true, total: true, matches: { where: { state: 'suggested' }, orderBy: { score: 'desc' }, take: 1 } },
    }) : [],
    prisma.emailAccount ? prisma.emailAccount.findMany({ where: { user_id: userId }, select: { id: true, email_address: true, status: true, last_error: true } }) : [],
    prisma.emailOrder ? prisma.emailOrder.findMany({ where: { user_id: userId, attention: { not: null } }, select: { id: true, merchant: true, order_number: true, attention: true, total: true, last_seen: true, match_state: true, ship_name: true, ship_to: true }, orderBy: [{ last_seen: 'desc' }, { id: 'asc' }], take: 50 }) : [],
    prisma.emailMessage ? prisma.emailMessage.findMany({ where: { user_id: userId, kind: 'tax_form', sent_at: { gte: lookback } }, select: { id: true, merchant: true }, take: 20 }) : [],
    prisma.emailOrder ? prisma.emailOrder.findMany({
      where: { user_id: userId, type: 'purchase', match_state: 'unmatched', leaning: { in: ['resale', 'cashout', 'ask', 'kept'] }, status: { notIn: ['cancelled', 'refund', 'return'] }, first_seen: { gte: new Date(Date.now() - 30 * 86400000) }, ...storeOn },
      orderBy: { first_seen: 'desc' }, take: 15,
      select: { id: true, merchant: true, order_number: true, total: true, items: true, leaning_reason: true, ship_name: true, ship_to: true, store_account_id: true, cashout_connection_id: true },
    }) : [],
    ordersToTrack(prisma, userId),
  ]);

  // Tracked spend this month, only needed when a card's statement is close.
  const spendByCard = new Map();
  const needsSpend = cards.some((card) => card.credit_limit && card.statement_close_day
    && daysBetween(today, monthlyDates(card.statement_close_day, today).next) <= THRESHOLDS.payDownAhead);
  if (needsSpend) {
    const dashboard = await computeCardDashboard(prisma, userId, today.slice(0, 7));
    for (const card of dashboard.cards) spendByCard.set(card.id, card.totalSpend);
  }

  // Receipts from stores kept as expenses (a "create_expense" rule) that
  // aren't recorded yet: each asks on the To-Do.
  const expenseStores = prisma.emailMerchantRule
    ? (await prisma.emailMerchantRule.findMany({ where: { user_id: userId, action: 'create_expense' }, select: { merchant: true } })).map((r) => r.merchant)
    : [];
  const emailToAddExpense = expenseStores.length ? await prisma.emailOrder.findMany({
    where: { user_id: userId, type: 'receipt', match_state: 'unmatched', merchant: { in: expenseStores }, total: { gt: 0 }, status: { notIn: ['cancelled', 'refund', 'return'] },
      OR: [{ leaning: null }, { leaning: { not: 'declined' } }], first_seen: { gte: new Date(Date.now() - 30 * 86400000) } },
    orderBy: { first_seen: 'desc' }, take: 15,
    select: { id: true, merchant: true, order_number: true, total: true },
  }) : [];

  // Amazon orders to add also name their store account and the cash-out they ship to.
  const addList = emailToAdd || [];
  const addAccountIds = [...new Set(addList.map((o) => o.store_account_id).filter(Boolean))];
  const addConnIds = [...new Set(addList.map((o) => o.cashout_connection_id).filter(Boolean))];
  const [addAccounts, addConnName] = await Promise.all([
    addAccountIds.length ? prisma.account.findMany({ where: { user_id: userId, id: { in: addAccountIds } }, select: { id: true, name: true } }) : [],
    cashoutNamesFor(prisma, userId, addConnIds),
  ]);
  const addAccountName = new Map(addAccounts.map((a) => [a.id, a.name]));
  const toAdd = addList.map((o) => ({ ...o, account_name: addAccountName.get(o.store_account_id) || null, cashout_name: addConnName.get(o.cashout_connection_id) || null }));

  // What each order the user has to act on is linked to; ones already dealt
  // with (purchase cancelled, refund recorded) are left out.
  const details = await attentionDetails(prisma, userId, emailAttention || []);
  const attention = (emailAttention || [])
    .filter((o) => !details.get(o.id)?.settled)
    .map((o) => ({ ...o, records: details.get(o.id)?.records || [] }));

  // The generic "Add tracking" item leaves out purchases the email To-Do already
  // asks about, and Inbound ones with no number that are linked to an Amazon
  // email order (the email setting decides whether those ask at all).
  const skipTracking = new Set((emailToTrack || []).flatMap((o) => o.trackedIds));
  const bareInbound = prisma.emailMatch ? inventories.filter((r) => r.receiving_status === 'INBOUND' && !r.tracking_number && !r.cancelled_at).map((r) => r.id) : [];
  if (bareInbound.length) {
    const linked = await prisma.emailMatch.findMany({
      where: { user_id: userId, state: 'linked', record_type: 'purchase', record_ids: { hasSome: bareInbound }, order: { merchant: 'amazon' } },
      select: { record_ids: true },
    });
    for (const id of linked.flatMap((m) => m.record_ids)) skipTracking.add(id);
  }

  // Still-unpaid sales from before the year loaded above: they owe money too.
  const olderUnpaid = await prisma.sales.findMany({
    where: { inventory: { user_id: userId }, sale_date: { lt: lookback }, ...UNPAID_SALE_WHERE },
    include: { platform: true },
  });

  // Records the old status dropdown marked without doing the real work.
  const statusReview = await listReviewItems(prisma, userId);
  const received = await loadReceived(prisma, userId);
  const paidTo = await loadPaidTo(prisma, userId);
  // Required here: cardBills.js reads the date rules from this file.
  const cardAmounts = prisma.cardBill && cards.length
    ? await require('./cardBills').openAmounts(prisma, userId, addDays(today, -THRESHOLDS.cardOverdueShown), cards) : new Map();

  return { cardAmounts, commitments, connections, sales, olderUnpaid, inventories, cards, recurring, reminders, spendByCard, skipTracking, statusReview, received, paidTo,
    emailReview: { count: emailReviewCount || 0, newestId: emailReviewOrders?.[0]?.id || null, orders: await reviewOrders(prisma, userId, emailReviewOrders || []) }, emailAccounts: emailAccounts || [],
    emailExtra: { attention, taxForms: emailTaxForms || [], toAdd, toTrack: emailToTrack || [], toAddExpense: emailToAddExpense } };
}

async function listTodos(prisma, userId, today) {
  const [data, states] = await Promise.all([
    loadTodoData(prisma, userId, today),
    prisma.todoState.findMany({ where: { user_id: userId } }),
  ]);
  const byKey = new Map(states.map((s) => [s.key, s]));
  const all = buildTodos(data, today);
  const items = [];
  const hiddenItems = [];
  for (const entry of all) {
    const state = byKey.get(entry.key);
    if (isHidden(state, today)) hiddenItems.push({ ...entry, state: state.state, until: state.until });
    else items.push(entry);
  }
  const counts = { total: items.length, urgent: items.filter((entry) => entry.urgency === 'overdue' || entry.urgency === 'today').length };
  for (const group of GROUPS) counts[group] = items.filter((entry) => entry.group === group).length;
  const receivables = receivablesSummary([...(data.sales || []), ...(data.olderUnpaid || [])]);
  // Hidden items still in play (the record still needs it), so the page can
  // offer "Bring back". A card bill marked paid is done, not listed.
  return {
    today,
    items,
    counts,
    hidden: hiddenItems.length,
    hidden_items: hiddenItems.filter((entry) => entry.state !== 'done'),
    waiting_payments: waitingPayments(receivables, today),
    waiting_payments_summary: waitingPaymentsSummary(receivables),
    cleared_week: clearedThisWeek(data.sales || [], states, today),
  };
}

module.exports = {
  blankPaidSales,
  PAID_TO_SKIP,
  THRESHOLDS,
  GROUPS,
  buildTodos,
  listTodos,
  isHidden,
  clearedThisWeek,
  // exported for tests
  emailItems,
  monthlyDates,
  nextRecurringDate,
  daysBetween,
};
