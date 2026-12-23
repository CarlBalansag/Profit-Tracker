// Friends: what one person (the viewer) may see of another (the owner).
//
// This is the only code that reads another user's records. It reads them live
// and builds every object it returns field by field from the allowlist below,
// so nothing private (notes, order or tracking numbers, receipts, cards,
// accounts, buyers, payouts, email) can reach a follower. Rules, in order:
//   1. The viewer must follow the owner, and the owner must not have blocked
//      the viewer. Otherwise the answer is null ("not found").
//   2. Paused: name and username only.
//   3. Buys: counting purchases only. A buy logged less than the owner's
//      delay ago is hidden from lists and counts, and so is any sale of it.
//   4. Sales: realized sales only.
//   5. Profit only when both Sales and Profit are shared, worked out the way
//      Goals and the Dashboard do (saleEconomics, Decimal).
// Months and weeks are UTC, from goalWindow. Lists cover the last 60 days.
const {
  Decimal, decimal, isRealizedSale, COUNTING_PURCHASE_WHERE, saleEconomics, effectiveCashbackRate, heldSaleQuantity,
} = require('./decimalFinance');
const { withExactFields, MAPPINGS } = require('./decimalRead');
const { goalWindow, salesIn } = require('./goalProgress');

const DEFAULT_SETTINGS = Object.freeze({ default_buys: true, default_sales: true, default_profit: false, buy_delay_minutes: 0, paused: false });
const DELAY_CHOICES = Object.freeze([0, 60, 360, 1440]);
const PAGE_SIZE = 50;
const LIST_DAYS = 60;
const DAY = 24 * 60 * 60 * 1000;
const SALE_BATCH = 100;

const dayKey = (date) => new Date(date).toISOString().slice(0, 10);
const cents = (value) => decimal(value || 0).toDecimalPlaces(2).toNumber();
const iso = (date) => (date ? new Date(date).toISOString() : null);

function settingsFrom(row) {
  if (!row) return { ...DEFAULT_SETTINGS };
  return {
    default_buys: row.default_buys,
    default_sales: row.default_sales,
    default_profit: row.default_profit,
    buy_delay_minutes: row.buy_delay_minutes,
    paused: row.paused,
  };
}

async function loadSettings(db, userId) {
  return settingsFrom(await db.friendSettings.findUnique({ where: { user_id: userId } }));
}

// The follow that lets viewer see owner, or null.
async function accessFor(db, viewerId, ownerId) {
  if (!viewerId || !ownerId || viewerId === ownerId) return null;
  const [follow, block] = await Promise.all([
    db.follow.findUnique({ where: { follower_id_followee_id: { follower_id: viewerId, followee_id: ownerId } } }),
    db.followBlock.findUnique({ where: { blocker_id_blocked_id: { blocker_id: ownerId, blocked_id: viewerId } } }),
  ]);
  if (!follow || block) return null;
  return follow;
}

function effectiveShares(follow, settings) {
  if (settings.paused) return { buys: false, sales: false, profit: false };
  return {
    buys: Boolean(follow.share_buys),
    sales: Boolean(follow.share_sales),
    profit: Boolean(follow.share_profit && follow.share_sales),
  };
}

const delayCutoff = (settings, now) => new Date(now.getTime() - (settings.buy_delay_minutes || 0) * 60 * 1000);

const exactSale = (sale) => {
  const result = withExactFields(sale, MAPPINGS.sales);
  if (result.inventory) {
    result.inventory = withExactFields(result.inventory, MAPPINGS.inventory);
    if (result.inventory.payment_method) result.inventory.payment_method = withExactFields(result.inventory.payment_method, MAPPINGS.paymentMethod);
  }
  return result;
};

const saleProfit = (sale) => {
  const e = saleEconomics(sale.inventory, sale, effectiveCashbackRate(sale.inventory));
  return { revenue: e.revenue, cost: e.cost, profit: e.revenue.minus(e.cost).plus(e.cashback) };
};

// --- Lists -----------------------------------------------------------------

const encodeCursor = (date, id) => Buffer.from(JSON.stringify({ t: new Date(date).toISOString(), id })).toString('base64url');
function decodeCursor(cursor) {
  if (!cursor) return null;
  try {
    const { t, id } = JSON.parse(Buffer.from(String(cursor), 'base64url').toString('utf8'));
    const date = new Date(t);
    if (typeof id !== 'string' || Number.isNaN(date.getTime())) return null;
    return { date, id };
  } catch {
    return null;
  }
}
const afterCursor = (field, cursor) => (cursor
  ? [{ OR: [{ [field]: { lt: cursor.date } }, { [field]: cursor.date, id: { lt: cursor.id } }] }]
  : []);

function buyItem(row) {
  const inv = withExactFields(row, MAPPINGS.inventory);
  const unit = decimal(inv.unit_purchase_cost || 0);
  return {
    id: inv.id,
    kind: 'buy',
    product_name: inv.product_name,
    quantity: inv.qty_purchased,
    unit_price: cents(unit),
    total: cents(unit.times(inv.qty_purchased || 0)),
    where: inv.vendor?.name ?? null,
    date: dayKey(inv.purchase_date),
    logged_at: iso(inv.created_at),
  };
}

function saleItem(sale, showProfit) {
  const unit = decimal(sale.unit_price || 0);
  return {
    id: sale.id,
    kind: 'sale',
    product_name: sale.inventory?.product_name ?? '',
    quantity: sale.quantity,
    unit_price: cents(unit),
    total: cents(unit.times(sale.quantity || 0)),
    where: sale.platform?.name ?? null,
    date: dayKey(sale.sale_date),
    profit: showProfit ? cents(saleProfit(sale).profit) : null,
  };
}

const BUY_SELECT = Object.freeze({
  id: true, product_name: true, qty_purchased: true, unit_purchase_cost: true, unit_purchase_cost_decimal: true,
  purchase_date: true, created_at: true, vendor: { select: { name: true } },
});
const SALE_INCLUDE = Object.freeze({ inventory: { include: { payment_method: true, vendor: true } }, platform: true });

async function buyPage(db, ownerId, settings, now, cursor) {
  const rows = await db.inventory.findMany({
    where: {
      user_id: ownerId,
      purchase_date: { gte: new Date(now.getTime() - LIST_DAYS * DAY) },
      created_at: { lte: delayCutoff(settings, now) },
      AND: [COUNTING_PURCHASE_WHERE, ...afterCursor('purchase_date', cursor)],
    },
    orderBy: [{ purchase_date: 'desc' }, { id: 'desc' }],
    take: PAGE_SIZE + 1,
    select: BUY_SELECT,
  });
  const page = rows.slice(0, PAGE_SIZE);
  const last = page[page.length - 1];
  return { items: page.map(buyItem), next_cursor: rows.length > PAGE_SIZE ? encodeCursor(last.purchase_date, last.id) : null };
}

// Realized sales are filtered after reading, so read in batches until a full
// page (plus one, to know there is more) is found or the window runs out.
async function salePage(db, ownerId, settings, now, cursor, showProfit) {
  const found = [];
  let from = cursor;
  for (;;) {
    const rows = await db.sales.findMany({
      where: {
        inventory: { user_id: ownerId, created_at: { lte: delayCutoff(settings, now) } },
        sale_date: { gte: new Date(now.getTime() - LIST_DAYS * DAY) },
        AND: afterCursor('sale_date', from),
      },
      orderBy: [{ sale_date: 'desc' }, { id: 'desc' }],
      take: SALE_BATCH,
      include: SALE_INCLUDE,
    });
    for (const row of rows) if (isRealizedSale(row)) found.push(exactSale(row));
    if (found.length > PAGE_SIZE || rows.length < SALE_BATCH) break;
    const last = rows[rows.length - 1];
    from = { date: last.sale_date, id: last.id };
  }
  const page = found.slice(0, PAGE_SIZE);
  const last = page[page.length - 1];
  return {
    items: page.map((sale) => saleItem(sale, showProfit)),
    next_cursor: found.length > PAGE_SIZE ? encodeCursor(last.sale_date, last.id) : null,
  };
}

async function itemsFor(db, viewerId, ownerId, { type = 'buys', cursor = null, now = new Date() } = {}) {
  const follow = await accessFor(db, viewerId, ownerId);
  if (!follow) return null;
  const settings = await loadSettings(db, ownerId);
  const shares = effectiveShares(follow, settings);
  const after = decodeCursor(cursor);
  if (type === 'sales') return shares.sales ? salePage(db, ownerId, settings, now, after, shares.profit) : { items: [], next_cursor: null };
  return shares.buys ? buyPage(db, ownerId, settings, now, after) : { items: [], next_cursor: null };
}

// --- Feed: everyone the viewer follows, in one list ---------------------------

// The people the viewer follows who haven't blocked them, with what each one
// shares (a paused person shares nothing). Three reads however many people.
async function visibleFollows(db, viewerId) {
  if (!viewerId) return [];
  const follows = await db.follow.findMany({
    where: { follower_id: viewerId },
    include: { followee: { select: { id: true, handle: true, display_name: true } } },
  });
  const ownerIds = follows.map((f) => f.followee_id);
  if (!ownerIds.length) return [];
  const [blocks, rows] = await Promise.all([
    db.followBlock.findMany({ where: { blocker_id: { in: ownerIds }, blocked_id: viewerId }, select: { blocker_id: true } }),
    db.friendSettings.findMany({ where: { user_id: { in: ownerIds } } }),
  ]);
  const blocked = new Set(blocks.map((b) => b.blocker_id));
  const settingsBy = new Map(rows.map((row) => [row.user_id, settingsFrom(row)]));
  return follows
    .filter((f) => f.followee && !blocked.has(f.followee_id))
    .map((f) => {
      const settings = settingsBy.get(f.followee_id) || settingsFrom(null);
      return {
        owner: { id: f.followee.id, handle: f.followee.handle, display_name: f.followee.display_name },
        settings,
        shares: effectiveShares(f, settings),
      };
    });
}

const personOf = (p) => ({ handle: p.owner.handle, display_name: p.owner.display_name });
// Prisma passes `contains` to ILIKE as is, so %, _ and \ in what someone
// types would act as wildcards. Escaped, they match themselves.
const like = (text) => ({ contains: text.replace(/[\\%_]/g, (c) => `\\${c}`), mode: 'insensitive' });
// Each person's own records, minus what their buy delay still hides.
const ownRecords = (people, now) => people.map((p) => ({ user_id: p.owner.id, created_at: { lte: delayCutoff(p.settings, now) } }));
const newestFirst = (a, b) => (b.at - a.at) || (a.item.id < b.item.id ? 1 : a.item.id > b.item.id ? -1 : 0);

async function feedBuys(db, people, { since, now, after, text }) {
  const byId = new Map(people.map((p) => [p.owner.id, p]));
  const rows = await db.inventory.findMany({
    where: {
      purchase_date: { gte: since },
      AND: [
        COUNTING_PURCHASE_WHERE,
        { OR: ownRecords(people, now) },
        ...afterCursor('purchase_date', after),
        ...(text ? [{ OR: [{ product_name: like(text) }, { vendor: { name: like(text) } }] }] : []),
      ],
    },
    orderBy: [{ purchase_date: 'desc' }, { id: 'desc' }],
    take: PAGE_SIZE + 1,
    select: { ...BUY_SELECT, user_id: true },
  });
  return rows.map((row) => ({ at: new Date(row.purchase_date), item: { ...buyItem(row), person: personOf(byId.get(row.user_id)) } }));
}

// Like salePage: realized sales are picked out after reading, in batches.
async function feedSales(db, people, { since, now, after, text }) {
  const byId = new Map(people.map((p) => [p.owner.id, p]));
  const found = [];
  let from = after;
  for (;;) {
    const rows = await db.sales.findMany({
      where: {
        sale_date: { gte: since },
        inventory: { OR: ownRecords(people, now) },
        AND: [
          ...afterCursor('sale_date', from),
          ...(text ? [{ OR: [{ inventory: { product_name: like(text) } }, { platform: { name: like(text) } }] }] : []),
        ],
      },
      orderBy: [{ sale_date: 'desc' }, { id: 'desc' }],
      take: SALE_BATCH,
      include: SALE_INCLUDE,
    });
    for (const row of rows) if (isRealizedSale(row)) found.push(exactSale(row));
    if (found.length > PAGE_SIZE || rows.length < SALE_BATCH) break;
    const last = rows[rows.length - 1];
    from = { date: last.sale_date, id: last.id };
  }
  return found.slice(0, PAGE_SIZE + 1).map((sale) => {
    const p = byId.get(sale.inventory.user_id);
    return { at: new Date(sale.sale_date), item: { ...saleItem(sale, p.shares.profit), person: personOf(p) } };
  });
}

// Every buy and sale the viewer may see, from everyone they follow, newest
// first. Each person's own rules apply exactly as on their page; the cursor
// is the same (time, id) marker the person page uses.
async function feedFor(db, viewerId, { type = 'all', handle = null, q = null, cursor = null, now = new Date() } = {}) {
  let people = await visibleFollows(db, viewerId);
  if (handle) {
    const wanted = String(handle).trim().toLowerCase();
    people = people.filter((p) => p.owner.handle === wanted);
  }
  const buyers = type === 'sales' ? [] : people.filter((p) => p.shares.buys);
  const sellers = type === 'buys' ? [] : people.filter((p) => p.shares.sales);
  if (!buyers.length && !sellers.length) return { items: [], next_cursor: null };
  const options = { since: new Date(now.getTime() - LIST_DAYS * DAY), now, after: decodeCursor(cursor), text: q ? String(q).trim() : '' };
  const [buys, sales] = await Promise.all([
    buyers.length ? feedBuys(db, buyers, options) : [],
    sellers.length ? feedSales(db, sellers, options) : [],
  ]);
  const merged = [...buys, ...sales].sort(newestFirst);
  const page = merged.slice(0, PAGE_SIZE);
  const last = page[page.length - 1];
  return {
    items: page.map((entry) => entry.item),
    next_cursor: merged.length > PAGE_SIZE ? encodeCursor(last.at, last.item.id) : null,
  };
}

// --- Summary ---------------------------------------------------------------

const inWindow = (date, w) => date >= w.from && date < w.toExclusive;

// Profit, ROI and units sold of realized sales, the way Goals and the
// Dashboard count them. The person page and the Board both use this.
function profitOf(sales) {
  let profit = new Decimal(0);
  let cost = new Decimal(0);
  let units = 0;
  for (const sale of sales) {
    const e = saleProfit(sale);
    profit = profit.plus(e.profit);
    cost = cost.plus(e.cost);
    units += heldSaleQuantity(sale);
  }
  return {
    profit: cents(profit),
    roi: cost.greaterThan(0) ? profit.div(cost).times(100).toDecimalPlaces(1).toNumber() : 0,
    units,
  };
}

async function summaryFor(db, viewerId, ownerId, now = new Date()) {
  const follow = await accessFor(db, viewerId, ownerId);
  if (!follow) return null;
  const [owner, settings, back] = await Promise.all([
    db.user.findUnique({ where: { id: ownerId }, select: { id: true, handle: true, display_name: true } }),
    loadSettings(db, ownerId),
    db.follow.findUnique({ where: { follower_id_followee_id: { follower_id: ownerId, followee_id: viewerId } }, select: { id: true } }),
  ]);
  if (!owner) return null;
  const shares = effectiveShares(follow, settings);
  const summary = {
    user_id: owner.id,
    handle: owner.handle,
    display_name: owner.display_name,
    follows_you: Boolean(back),
    paused: settings.paused,
    shares,
    month: { buys: null, sales: null, profit: null, roi: null },
    week: { units_bought: null, units_sold: null },
    last_active_at: null,
  };
  if (!shares.buys && !shares.sales) return summary;

  const today = dayKey(now);
  const month = goalWindow({ repeat: 'month' }, today);
  const week = goalWindow({ repeat: 'week' }, today);
  const from = new Date(Math.min(month.from, week.from));
  const toExclusive = new Date(Math.max(month.toExclusive, week.toExclusive));
  const cutoff = delayCutoff(settings, now);
  let lastActive = null;
  const seen = (date) => { if (date && (!lastActive || date > lastActive)) lastActive = new Date(date); };

  if (shares.buys) {
    const buys = await db.inventory.findMany({
      where: { user_id: ownerId, purchase_date: { gte: from, lt: toExclusive }, created_at: { lte: cutoff }, AND: [COUNTING_PURCHASE_WHERE] },
      select: { qty_purchased: true, purchase_date: true },
    });
    summary.month.buys = buys.filter((b) => inWindow(b.purchase_date, month)).reduce((n, b) => n + (b.qty_purchased || 0), 0);
    summary.week.units_bought = buys.filter((b) => inWindow(b.purchase_date, week)).reduce((n, b) => n + (b.qty_purchased || 0), 0);
    const latest = await db.inventory.findFirst({
      where: { user_id: ownerId, created_at: { lte: cutoff }, AND: [COUNTING_PURCHASE_WHERE] },
      orderBy: { created_at: 'desc' },
      select: { created_at: true },
    });
    seen(latest?.created_at);
  }

  if (shares.sales) {
    const sales = (await salesIn(db, ownerId, from, toExclusive)).filter((s) => new Date(s.inventory.created_at) <= cutoff);
    const monthly = profitOf(sales.filter((s) => inWindow(s.sale_date, month)));
    summary.month.sales = monthly.units;
    summary.week.units_sold = sales.filter((s) => inWindow(s.sale_date, week)).reduce((n, s) => n + heldSaleQuantity(s), 0);
    if (shares.profit) {
      summary.month.profit = monthly.profit;
      summary.month.roi = monthly.roi;
    }
    const recent = await db.sales.findMany({
      where: { inventory: { user_id: ownerId, created_at: { lte: cutoff } } },
      orderBy: { sale_date: 'desc' },
      take: 20,
      select: { sale_date: true, status: true, workflow_status: true },
    });
    seen(recent.find(isRealizedSale)?.sale_date);
  }

  summary.last_active_at = iso(lastActive);
  return summary;
}

// --- Board: profit ranking ------------------------------------------------

const byName = (a, b) => String(a.display_name || '').localeCompare(String(b.display_name || ''));
const boardRow = (person, you, totals) => ({ ...person, you, profit: totals.profit, roi: totals.roi, units_sold: totals.units });

// Realized sales in [from, toExclusive) for several people at once, by
// owner: one query however many people, with the same rows salesIn reads.
async function salesByOwner(db, ownerIds, from, toExclusive) {
  const rows = await db.sales.findMany({
    where: { inventory: { user_id: { in: ownerIds } }, sale_date: { gte: from, lt: toExclusive } },
    include: SALE_INCLUDE,
  });
  const byOwner = new Map(ownerIds.map((id) => [id, []]));
  for (const row of rows) {
    const sale = exactSale(row);
    if (isRealizedSale(sale)) byOwner.get(sale.inventory.user_id)?.push(sale);
  }
  return byOwner;
}

// The viewer and everyone they follow who shares profit with them, ranked
// by profit for the UTC week (from Monday), month or year. People who don't
// share profit (or are paused) are named in not_ranked; nobody's cost is
// returned. With nobody to rank, there are no rows (not the viewer alone).
async function boardFor(db, viewerId, period = 'month', now = new Date()) {
  const { from, toExclusive } = goalWindow({ repeat: period }, dayKey(now));
  const people = await visibleFollows(db, viewerId);
  const ranked = people.filter((p) => p.shares.profit);
  const notRanked = people.filter((p) => !p.shares.profit).map(personOf).sort(byName);
  if (!ranked.length) return { period, rows: [], not_ranked: notRanked };
  const [me, sales] = await Promise.all([
    db.user.findUnique({ where: { id: viewerId }, select: { handle: true, display_name: true } }),
    salesByOwner(db, [viewerId, ...ranked.map((p) => p.owner.id)], from, toExclusive),
  ]);
  // Each person's buy delay hides their fresh buys' sales here too; your own
  // row is yours, so nothing of it is hidden.
  const theirs = ranked.map((p) => {
    const cutoff = delayCutoff(p.settings, now);
    const shown = sales.get(p.owner.id).filter((s) => new Date(s.inventory.created_at) <= cutoff);
    return boardRow(personOf(p), false, profitOf(shown));
  });
  const rows = [boardRow({ handle: me?.handle ?? null, display_name: me?.display_name ?? null }, true, profitOf(sales.get(viewerId))), ...theirs]
    .sort((a, b) => (b.profit - a.profit) || byName(a, b));
  return { period, rows, not_ranked: notRanked };
}

module.exports = {
  DEFAULT_SETTINGS, DELAY_CHOICES, PAGE_SIZE, LIST_DAYS,
  loadSettings, accessFor, effectiveShares, summaryFor, itemsFor, visibleFollows, feedFor, boardFor,
};
