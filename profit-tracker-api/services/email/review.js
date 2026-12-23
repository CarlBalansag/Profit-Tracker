// The email part of the Automation page's review (services/automation.js
// handles every source: To check count, Done, and Revert, which calls this for
// email entries).
//   reject   "No": the change is taken back (Undo), and the order is unlinked
//            or set aside so the next sync doesn't do it again.
// Emails themselves are never touched.
const prisma = require('../../prisma');
const { undoActivity, UNDO_WINDOW_DAYS } = require('../activityLog');
const { isRealizedSale, keptQuantity, heldSaleQuantity } = require('../decimalFinance');

const requestError = (status, message) => Object.assign(new Error(message), { status });

// The email order an automatic change came from: tagged on the entry, the
// order itself (links, set-asides), or the order linked to the record it changed.
async function orderIdFor(userId, entry) {
  const d = entry.detail || {};
  if (d.email_order_id) return d.email_order_id;
  if (entry.record_type === 'email_link' || entry.record_type === 'email_sort') return entry.record_id;
  const ids = [entry.record_id, ...(d.rows || []).map((r) => r.id)].filter(Boolean);
  const match = await prisma.emailMatch.findFirst({ where: { user_id: userId, state: 'linked', record_ids: { hasSome: ids } }, orderBy: { decided_at: 'desc' } });
  return match?.order_id || null;
}

const isCreate = (entry) => entry.kind === 'change' && entry.detail?.action === 'create';

// Unlinks an order and keeps it from being linked or added again on its own.
async function unlink(userId, orderId, { declined }) {
  await prisma.$transaction([
    prisma.emailMatch.updateMany({ where: { user_id: userId, order_id: orderId, state: { in: ['linked', 'suggested'] } }, data: { state: 'rejected', decided_at: new Date() } }),
    prisma.emailOrder.updateMany({
      where: { id: orderId, user_id: userId },
      data: { match_state: 'unmatched', applied_status: null, ...(declined ? { leaning: 'declined', leaning_reason: 'You said no to the automatic one' } : {}) },
    }),
  ]);
}

const TABLE = { inventory: 'inventory', sales: 'sales' };
async function undoIfOpen(userId, entry, by = 'web') {
  if (entry.kind === 'event' || entry.undone_at) return;
  await undoActivity(userId, entry.id, { source: by });
  // Undo leaves the carrier alone (tracking refreshes rewrite it), so the
  // carrier that came with a tracking number the email added goes with it.
  const rows = (entry.detail?.rows || []).filter((r) => TABLE[r.model] && r.fields?.tracking_number && !r.fields.tracking_number.before);
  for (const r of rows) {
    const owner = r.model === 'sales' ? { inventory: { user_id: userId } } : { user_id: userId };
    await prisma[TABLE[r.model]].updateMany({ where: { id: r.id, tracking_number: null, ...owner }, data: { carrier: null } });
  }
  if (entry.kind === 'status' && entry.detail?.fields?.tracking_number && !entry.detail.fields.tracking_number.before) {
    await prisma.inventory.updateMany({ where: { id: entry.record_id, user_id: userId, tracking_number: null }, data: { carrier: null } });
  }
}

// The link and everything the email did through it (the fill is logged just
// before the link), newest first; other open link entries of the order go too.
async function takeBackLink(userId, orderId, entryId, by = 'web') {
  const related = await prisma.activityLog.findMany({ where: { user_id: userId, source: 'email', undone_at: null }, orderBy: { created_at: 'desc' }, take: 500 });
  for (const other of related) {
    if (other.id === entryId || isCreate(other)) continue;
    if (other.kind === 'event') {
      if (other.record_type === 'email_link' && other.record_id === orderId && !other.review_state) {
        await prisma.activityLog.update({ where: { id: other.id }, data: { review_state: 'rejected', reviewed_at: new Date() } });
      }
      continue;
    }
    if ((other.detail || {}).email_order_id !== orderId) continue;
    await undoIfOpen(userId, other, by);
    await prisma.activityLog.update({ where: { id: other.id }, data: { review_state: 'rejected', reviewed_at: new Date() } });
  }
  await unlink(userId, orderId, { declined: false });
}

// `by` is who is taking it back ('web', or 'assistant' from the MCP undo).
async function rejectEntry(userId, entryId, { by = 'web' } = {}) {
  const entry = await prisma.activityLog.findFirst({ where: { id: entryId, user_id: userId, source: 'email' } });
  if (!entry) throw requestError(404, 'This change was not found.');
  if (entry.review_state === 'rejected') throw requestError(409, 'You already said no to this one.');
  if (entry.undone_at) throw requestError(409, 'This was already undone.');
  if (entry.kind !== 'event' && Date.now() - new Date(entry.created_at).getTime() > UNDO_WINDOW_DAYS * 86400000) {
    throw requestError(409, `Only the last ${UNDO_WINDOW_DAYS} days can be taken back.`);
  }
  const orderId = await orderIdFor(userId, entry);

  if (entry.record_type === 'email_sort' && entry.detail?.action === 'restored') {
    // "Moved from Personal" because the user logged it -> it's personal after
    // all: the link that came with it is taken back and the order set aside again.
    if (orderId) {
      await takeBackLink(userId, orderId, entry.id, by);
      await prisma.emailOrder.updateMany({ where: { id: orderId, user_id: userId }, data: { match_state: 'dismissed' } });
    }
  } else if (entry.record_type === 'email_sort') {
    // Set aside as personal -> it's business after all.
    await prisma.emailOrder.updateMany({ where: { id: entry.record_id, user_id: userId, match_state: 'dismissed' }, data: { match_state: 'unmatched', leaning: 'kept', leaning_reason: "You said it's business" } });
  } else if (entry.record_type === 'email_link') {
    if (orderId) await takeBackLink(userId, orderId, entry.id, by);
  } else {
    await undoIfOpen(userId, entry, by);
    // A record made from the email: never made again on its own.
    if (isCreate(entry) && orderId) await unlink(userId, orderId, { declined: true });
  }
  await prisma.activityLog.update({ where: { id: entry.id }, data: { review_state: 'rejected', reviewed_at: new Date() } });
  return { rejected: true };
}

module.exports = { rejectEntry, orderIdFor };

// ─── Where a change came from: the email itself, and the store's order page ──
// Gmail opens one message from its Message-ID (search rfc822msgid:), in the
// right account when several are signed in (authuser). Other providers have no
// such link, so only the subject is shown.
const { SENDERS } = require('./config');

const storeLabel = (merchant) => SENDERS.find((s) => s.key === merchant)?.label || String(merchant || '').replace(/^custom:/, '');
function emailUrl(account, messageId) {
  if (!account || !messageId || account.preset !== 'gmail') return null;
  const id = messageId.replace(/^<|>$/g, '');
  return `https://mail.google.com/mail/?authuser=${encodeURIComponent(account.email_address)}#search/rfc822msgid%3A${encodeURIComponent(id)}`;
}
// Order pages whose address is the order number (others have no such page).
// Not Amazon: its order page opens in whichever account is signed in, which
// is often not the one that placed the order.
const ORDER_PAGES = {
  walmart: (n) => /^\d{7}-?\d{8}$/.test(n) && `https://www.walmart.com/orders/${n.replace('-', '')}`,
  target: (n) => /^\d{12,15}$/.test(n) && `https://www.target.com/orders/${n}`,
};
const storeOrderUrl = (merchant, n) => (n && ORDER_PAGES[merchant] ? ORDER_PAGES[merchant](n) || null : null);

// Which of the order's emails a change most likely came from.
const SHIPPING_KINDS = ['shipped', 'delivered', 'pickup'];
const FIRST_KINDS = ['order', 'receipt', 'payout', 'sale', 'check'];
function pickEmail(entry, emails) {
  const d = entry.detail || {};
  const fields = { ...(d.fields || {}), ...Object.assign({}, ...(d.rows || []).map((r) => r.fields || {})) };
  const shipping = entry.kind === 'status' || fields.tracking_number || fields.return_by_date;
  const prefer = shipping ? SHIPPING_KINDS : FIRST_KINDS;
  return emails.find((m) => prefer.includes(m.kind)) || emails[0] || null;
}

// A purchase made from an email with no item name ("GameStop order 1101…"):
// names of the user's own past purchases from the same store at the same
// unit price, most used first, so one tap can name it.
const isPlaceholder = (name, store) => String(name || '').startsWith(`${store} order`);
async function nameHints(userId, row, store) {
  const unit = Number(row.unit_purchase_cost);
  if (!store || !Number.isFinite(unit) || unit <= 0) return [];
  const past = await prisma.inventory.findMany({
    where: {
      user_id: userId, id: { not: row.id }, vendor: { name: { equals: store, mode: 'insensitive' } },
      unit_purchase_cost: { gte: unit - 0.01, lte: unit + 0.01 },
      NOT: { product_name: { startsWith: `${store} order` } },
    },
    select: { product_name: true, purchase_date: true },
    orderBy: { purchase_date: 'desc' },
    take: 200,
  });
  const byName = new Map();
  for (const p of past) {
    const key = p.product_name.trim().toLowerCase();
    const hit = byName.get(key) || { name: p.product_name.trim(), times: 0, last_date: p.purchase_date };
    hit.times += 1;
    byName.set(key, hit);
  }
  return [...byName.values()].sort((a, b) => b.times - a.times || b.last_date - a.last_date).slice(0, 3);
}

// The purchase a "made from email" change created (one row only), for naming.
const createdPurchaseId = (entry) => {
  const d = entry.detail || {};
  if (entry.record_type !== 'purchase' || d.action !== 'create') return null;
  const rows = (d.rows || []).filter((r) => r.model === 'inventory' && r.op === 'create');
  return rows.length === 1 ? rows[0].id : null;
};

// Names the purchase an automatic change made (Use this name). Logged as the
// user's edit, with Undo.
async function namePurchase(userId, entryId, name) {
  const { trackChange } = require('../activityLog');
  const entry = await prisma.activityLog.findFirst({ where: { id: entryId, user_id: userId, source: 'email' } });
  const id = entry && createdPurchaseId(entry);
  if (!id) throw requestError(404, 'This change has no purchase to name.');
  const row = await prisma.inventory.findFirst({ where: { id, user_id: userId }, select: { id: true } });
  if (!row) throw requestError(404, 'This purchase no longer exists.');
  await prisma.$transaction((tx) => trackChange(tx, userId, {
    action: 'edit', recordType: 'purchase', source: 'web', recordId: id,
    refs: async () => ({ inventory: [id] }),
  }, () => tx.inventory.update({ where: { id }, data: { product_name: name } })));
  return { id, product_name: name };
}

// Adds `email_source` to each Automation entry: { store, order_number,
// store_url, email: { subject, sent_at, url }, emails }, and for a purchase
// made from an email, `purchase`: { id, name, placeholder, hints }.
async function attachSources(userId, entries) {
  const withPurchases = await attachPurchases(userId, entries);
  const withRecords = await attachRecords(userId, withPurchases);
  return attachEmails(userId, withRecords);
}

// The record a change touched, as it is now, for the Details window (shown as
// the whole form, with the fields the change wrote highlighted):
// `record`: { purchase: {...}, sale: {...} | null }. A link points at the
// record its order is linked to.
const num = (exact, plain) => (exact != null ? Number(exact) : plain != null ? Number(plain) : null);
// Where the purchase stands today: units its sales hold, out of those kept
// (the app's purchaseSoldState).
function soldFields(row) {
  const sold = (row.sales || []).filter(isRealizedSale).reduce((n, s) => n + Math.max(0, heldSaleQuantity(s)), 0);
  return { sold_qty: sold, kept_qty: Math.max(keptQuantity(row), sold), cancelled: Boolean(row.cancelled_at) };
}
function purchaseFields(row) {
  return {
    ...soldFields(row),
    id: row.id, product_name: row.product_name, category: row.category, store: row.vendor?.name || null,
    unit_purchase_cost: num(row.unit_purchase_cost_decimal, row.unit_purchase_cost), qty_purchased: row.qty_purchased,
    sales_tax: num(row.sales_tax_decimal, row.sales_tax), shipping_cost_inbound: num(row.shipping_cost_inbound_decimal, row.shipping_cost_inbound),
    fees: num(row.fees_decimal, row.fees), purchase_date: row.purchase_date, return_by_date: row.return_by_date ?? null,
    receiving_status: row.receiving_status ?? null, order_number: row.order_number ?? null, tracking_number: row.tracking_number ?? null,
  };
}
function saleFields(row) {
  return {
    id: row.id, platform: row.platform?.name || null, unit_price: num(row.unit_price_decimal, row.unit_price), quantity: row.quantity,
    commission_fee: num(row.commission_fee_decimal, row.commission_fee), sale_shipping: num(row.sale_shipping_decimal, row.sale_shipping),
    sale_date: row.sale_date, payout_date: row.payout_date, workflow_status: row.workflow_status ?? null, tracking_number: row.tracking_number ?? null,
    paid_at: row.paid_at, paid_amount: row.paid_amount != null ? Number(row.paid_amount) : null, payout_account: row.payout_account ?? null,
    paid_reference: row.paid_reference ?? null, notes: row.notes ?? null,
  };
}
async function attachRecords(userId, entries) {
  const wants = new Map();
  for (const entry of entries) {
    const d = entry.detail || {};
    let sale = entry.record_type === 'sale' ? entry.record_id : null;
    let purchase = entry.record_type === 'purchase' ? entry.record_id : null;
    if (entry.record_type === 'email_link' && entry.record_id) {
      const match = await prisma.emailMatch.findFirst({ where: { user_id: userId, order_id: entry.record_id, state: 'linked' }, orderBy: { decided_at: 'desc' } }).catch(() => null);
      if (match?.record_type === 'sale') sale = match.record_ids[0] || null;
      if (match?.record_type === 'purchase') purchase = match.record_ids[0] || null;
    }
    for (const row of d.rows || []) {
      if (row.model === 'sales' && !sale) sale = row.id;
      if (row.model === 'inventory' && !purchase) purchase = row.id;
    }
    if (sale || purchase) wants.set(entry.id, { sale, purchase });
  }
  if (!wants.size) return entries;
  const saleIds = [...new Set([...wants.values()].map((w) => w.sale).filter(Boolean))];
  const sales = saleIds.length ? await prisma.sales.findMany({ where: { id: { in: saleIds }, inventory: { user_id: userId } }, select: { id: true, inventory_id: true } }) : [];
  const saleInventory = new Map(sales.map((s) => [s.id, s.inventory_id]));
  const inventoryIds = [...new Set([...wants.values()].map((w) => w.purchase || saleInventory.get(w.sale)).filter(Boolean))];
  const rows = await prisma.inventory.findMany({
    where: { id: { in: inventoryIds }, user_id: userId },
    include: { vendor: { select: { name: true } }, sales: { include: { platform: { select: { name: true } } } } },
  });
  const byId = new Map(rows.map((r) => [r.id, r]));
  return entries.map((entry) => {
    const want = wants.get(entry.id);
    const row = want && byId.get(want.purchase || saleInventory.get(want.sale));
    if (!row) return entry;
    const sale = want.sale ? row.sales.find((s) => s.id === want.sale) : null;
    return { ...entry, record: { purchase: purchaseFields(row), sale: sale ? saleFields(sale) : null } };
  });
}

async function attachPurchases(userId, entries) {
  const ids = entries.map(createdPurchaseId).filter(Boolean);
  if (!ids.length) return entries;
  const rows = await prisma.inventory.findMany({ where: { id: { in: ids }, user_id: userId }, select: { id: true, product_name: true, unit_purchase_cost: true, vendor: { select: { name: true } } } });
  const byId = new Map(rows.map((r) => [r.id, r]));
  const out = [];
  for (const entry of entries) {
    const row = byId.get(createdPurchaseId(entry));
    if (!row) { out.push(entry); continue; }
    const store = row.vendor?.name || String(entry.detail?.product_name || '').replace(/ order.*$/, '');
    const placeholder = isPlaceholder(row.product_name, store);
    out.push({ ...entry, purchase: { id: row.id, name: row.product_name, placeholder, hints: placeholder ? await nameHints(userId, row, store) : [] } });
  }
  return out;
}

async function attachEmails(userId, entries) {
  const orderIds = new Map();
  for (const entry of entries) orderIds.set(entry.id, await orderIdFor(userId, entry).catch(() => null));
  const ids = [...new Set([...orderIds.values()].filter(Boolean))];
  if (!ids.length) return entries;
  const orders = await prisma.emailOrder.findMany({
    where: { id: { in: ids }, user_id: userId },
    select: {
      id: true, merchant: true, order_number: true,
      messages: { select: { subject: true, sent_at: true, kind: true, message_id: true, account: { select: { preset: true, email_address: true } } }, orderBy: { sent_at: 'asc' }, take: 20 },
    },
  });
  const byId = new Map(orders.map((o) => [o.id, o]));
  return entries.map((entry) => {
    const order = byId.get(orderIds.get(entry.id));
    if (!order) return entry;
    const best = pickEmail(entry, order.messages);
    const email = (m) => ({ subject: m.subject, sent_at: m.sent_at, kind: m.kind, url: emailUrl(m.account, m.message_id) });
    return {
      ...entry,
      email_source: {
        store: storeLabel(order.merchant), order_number: order.order_number,
        store_url: storeOrderUrl(order.merchant, order.order_number),
        email: best ? email(best) : null,
        emails: order.messages.map(email),
      },
    };
  });
}

module.exports.attachSources = attachSources;
module.exports.attachRecords = attachRecords;
module.exports.namePurchase = namePurchase;
module.exports.emailUrl = emailUrl;
module.exports.storeOrderUrl = storeOrderUrl;
