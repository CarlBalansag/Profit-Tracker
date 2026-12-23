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
// Everything covers the last 30 days (friendsStats.windowFor): the numbers,
// the lists and the feed. The sums themselves live in friendsStats.js.
const {
  Decimal, decimal, isRealizedSale, COUNTING_PURCHASE_WHERE, saleEconomics, effectiveCashbackRate, heldSaleQuantity,
} = require('./decimalFinance');
const { withExactFields, MAPPINGS } = require('./decimalRead');
const {
  cents, windowFor, summarize, latestOf, mostBought, lastActive, colorsFor, rankRows, trendLines, buyingItems,
  dailySeries, placeTotals, topProducts, bestFlips, bothBought,
} = require('./friendsStats');

const DEFAULT_SETTINGS = Object.freeze({ default_buys: true, default_sales: true, default_profit: false, buy_delay_minutes: 0, paused: false });
const DELAY_CHOICES = Object.freeze([0, 60, 360, 1440]);
const PAGE_SIZE = 50;
const SALE_BATCH = 100;

const dayKey = (date) => new Date(date).toISOString().slice(0, 10);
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

async function buyPage(db, ownerId, settings, now, since, cursor) {
  const rows = await db.inventory.findMany({
    where: {
      user_id: ownerId,
      purchase_date: { gte: since },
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
async function salePage(db, ownerId, settings, now, since, cursor, showProfit) {
  const found = [];
  let from = cursor;
  for (;;) {
    const rows = await db.sales.findMany({
      where: {
        inventory: { user_id: ownerId, created_at: { lte: delayCutoff(settings, now) } },
        sale_date: { gte: since },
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

// `since` is the first moment listed: the 30-day window's start.
async function itemsFor(db, viewerId, ownerId, { type = 'buys', cursor = null, now = new Date(), since = windowFor(null, now).start } = {}) {
  const follow = await accessFor(db, viewerId, ownerId);
  if (!follow) return null;
  const settings = await loadSettings(db, ownerId);
  const shares = effectiveShares(follow, settings);
  const after = decodeCursor(cursor);
  if (type === 'sales') return shares.sales ? salePage(db, ownerId, settings, now, since, after, shares.profit) : { items: [], next_cursor: null };
  return shares.buys ? buyPage(db, ownerId, settings, now, since, after) : { items: [], next_cursor: null };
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
        since: iso(f.created_at),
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
async function feedFor(db, viewerId, { type = 'all', handle = null, q = null, cursor = null, now = new Date(), since = windowFor(null, now).start } = {}) {
  let people = await visibleFollows(db, viewerId);
  if (handle) {
    const wanted = String(handle).trim().toLowerCase();
    people = people.filter((p) => p.owner.handle === wanted);
  }
  const buyers = type === 'sales' ? [] : people.filter((p) => p.shares.buys);
  const sellers = type === 'buys' ? [] : people.filter((p) => p.shares.sales);
  if (!buyers.length && !sellers.length) return { items: [], next_cursor: null };
  const options = { since, now, after: decodeCursor(cursor), text: q ? String(q).trim() : '' };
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

// --- The last 30 days, for everyone at once --------------------------------

const BUY_ROW_SELECT = Object.freeze({ ...BUY_SELECT, user_id: true });

// A buy as friendsStats adds it up (BuyRow): money stays Decimal.
function buyRow(row) {
  const inv = withExactFields(row, MAPPINGS.inventory);
  const units = inv.qty_purchased || 0;
  return {
    owner_id: inv.user_id,
    id: inv.id,
    product_name: inv.product_name,
    units,
    total: decimal(inv.unit_purchase_cost || 0).times(units),
    store: inv.vendor?.name ?? null,
    date: dayKey(inv.purchase_date),
    logged_at: new Date(inv.created_at),
  };
}

// A realized sale (SaleRow): units kept, its sale total and its profit.
// Sales have no time of their own, so the sale day stands in for it.
function saleRow(sale) {
  const unit = decimal(sale.unit_price || 0);
  const units = heldSaleQuantity(sale);
  const e = saleProfit(sale);
  return {
    owner_id: sale.inventory.user_id,
    id: sale.id,
    product_name: sale.inventory?.product_name ?? '',
    units,
    unit_price: unit,
    total: unit.times(units),
    where: sale.platform?.name ?? null,
    date: dayKey(sale.sale_date),
    at: new Date(sale.sale_date),
    profit: e.profit,
    cost: e.cost,
  };
}

// The window's buys of everyone who shares buys and sales of everyone who
// shares sales: two queries however many people. Each person's buy delay
// hides their fresh buys and those buys' sales. `people` are visibleFollows
// entries (or selfPerson).
async function windowRows(db, people, win, now) {
  const buyers = people.filter((p) => p.shares.buys);
  const sellers = people.filter((p) => p.shares.sales);
  const [buys, sales] = await Promise.all([
    buyers.length ? db.inventory.findMany({
      where: {
        purchase_date: { gte: win.start, lt: win.end },
        AND: [COUNTING_PURCHASE_WHERE, { OR: ownRecords(buyers, now) }],
      },
      select: BUY_ROW_SELECT,
    }) : [],
    sellers.length ? db.sales.findMany({
      where: { sale_date: { gte: win.start, lt: win.end }, inventory: { OR: ownRecords(sellers, now) } },
      include: SALE_INCLUDE,
    }) : [],
  ]);
  return {
    buys: buys.map(buyRow),
    sales: sales.filter(isRealizedSale).map((row) => saleRow(exactSale(row))),
  };
}

// Your own records, as a "person": everything, with no delay.
const selfPerson = (viewerId) => ({
  owner: { id: viewerId },
  settings: DEFAULT_SETTINGS,
  shares: { buys: true, sales: true, profit: true },
});

const byOwner = (rows) => {
  const map = new Map();
  for (const row of rows) {
    if (!map.has(row.owner_id)) map.set(row.owner_id, []);
    map.get(row.owner_id).push(row);
  }
  return map;
};
const byName = (a, b) => String(a.display_name || '').localeCompare(String(b.display_name || ''));
const addUp = (rows, pick) => rows.reduce((sum, row) => (pick(row) === null ? sum : sum.plus(pick(row))), new Decimal(0));

// The Friends page: one row per person you follow (who hasn't blocked you),
// with their last 30 days as they share it, and the tiles' totals.
async function peopleFor(db, viewerId, win, now = new Date()) {
  const [people, followers] = await Promise.all([
    visibleFollows(db, viewerId),
    db.follow.findMany({ where: { followee_id: viewerId }, select: { follower_id: true } }),
  ]);
  const { buys, sales } = await windowRows(db, people, win, now);
  const buysBy = byOwner(buys);
  const salesBy = byOwner(sales);
  const followsYou = new Set(followers.map((f) => f.follower_id));
  const colors = colorsFor(people.map((p) => ({ owner_id: p.owner.id, display_name: p.owner.display_name })));
  const rows = people.map((p) => {
    const theirBuys = p.shares.buys ? (buysBy.get(p.owner.id) || []) : [];
    const theirSales = p.shares.sales ? (salesBy.get(p.owner.id) || []) : [];
    return {
      user_id: p.owner.id,
      handle: p.owner.handle,
      display_name: p.owner.display_name,
      follows_you: followsYou.has(p.owner.id),
      paused: p.settings.paused,
      shares: p.shares,
      since: p.since,
      color: colors.get(p.owner.id),
      stats: summarize(theirBuys, theirSales, p.shares),
      latest: latestOf(theirBuys, theirSales),
      most_bought: mostBought(theirBuys),
      last_active_at: lastActive(theirBuys, theirSales),
    };
  }).sort(byName);
  return {
    people: rows,
    totals: {
      following: rows.length,
      followers: followers.length,
      units_bought: addUp(rows, (r) => r.stats.units_bought).toNumber(),
      units_sold: addUp(rows, (r) => r.stats.units_sold).toNumber(),
      profit: cents(addUp(rows, (r) => r.stats.profit)),
      sharing_profit: rows.filter((r) => r.shares.profit).length,
    },
  };
}

// The top of a person page: who they are, what they share, since when you
// follow them and when they were last active in the window. Null when you
// may not see them (no follow, or they blocked you).
// `activity: false` (a later page of the list, which only needs the access
// check) skips the 30-day read and the colour. `preview: true` (you, as one
// of your followers sees you) never reads that follower's follow list: the
// colour would hint at who they follow, so it's 7, the colour for you.
const YOU_COLOR = 7;
async function personHeader(db, viewerId, ownerId, win, now = new Date(), { activity = true, preview = false } = {}) {
  const follow = await accessFor(db, viewerId, ownerId);
  if (!follow) return null;
  const [owner, settings, back, following] = await Promise.all([
    db.user.findUnique({ where: { id: ownerId }, select: { id: true, handle: true, display_name: true } }),
    loadSettings(db, ownerId),
    db.follow.findUnique({ where: { follower_id_followee_id: { follower_id: ownerId, followee_id: viewerId } }, select: { id: true } }),
    activity && !preview ? visibleFollows(db, viewerId) : [],
  ]);
  if (!owner) return null;
  const shares = effectiveShares(follow, settings);
  const { buys, sales } = activity ? await windowRows(db, [{ owner: { id: ownerId }, settings, shares }], win, now) : { buys: [], sales: [] };
  const colors = colorsFor(following.map((p) => ({ owner_id: p.owner.id, display_name: p.owner.display_name })));
  return {
    user_id: owner.id,
    handle: owner.handle,
    display_name: owner.display_name,
    follows_you: Boolean(back),
    paused: settings.paused,
    shares,
    since: iso(follow.created_at),
    color: preview ? YOU_COLOR : (colors.get(owner.id) || 1),
    last_active_at: lastActive(buys, sales),
  };
}

// --- Board: ranking, the profit trend and what friends are buying ----------

const entryOf = (p, colors) => ({
  owner_id: p.owner.id,
  handle: p.owner.handle,
  display_name: p.owner.display_name,
  shares: p.shares,
  color: colors.get(p.owner.id),
});
const rankRow = (person, you, stats) => ({
  handle: person.handle ?? null,
  display_name: person.display_name ?? null,
  you,
  profit: stats.profit,
  roi: stats.roi,
  units_sold: stats.units_sold,
});
const ALL_SALES = Object.freeze({ buys: false, sales: true, profit: true });

// The Board for the last 7 and 30 days at once, so switching asks nothing:
// you and everyone who shares profit with you ranked by profit; one profit
// line per friend who shares profit; and the products friends bought most,
// each with every friend's side as they share it. Two reads for everyone
// (buys and sales), each person's buy delay applied; your own sales are
// yours, so nothing of them is hidden. With nobody sharing profit there is
// no ranking or trend (not you alone), but the buying list stays.
async function boardFor(db, viewerId, win, now = new Date()) {
  const people = await visibleFollows(db, viewerId);
  const ranked = people.filter((p) => p.shares.profit);
  const notRanked = people.filter((p) => !p.shares.profit).map(personOf).sort(byName);
  const me = { ...selfPerson(viewerId), shares: ALL_SALES };
  const [user, rows] = await Promise.all([
    db.user.findUnique({ where: { id: viewerId }, select: { handle: true, display_name: true } }),
    windowRows(db, ranked.length ? [me, ...people] : people, win, now),
  ]);
  const colors = colorsFor(people.map((p) => ({ owner_id: p.owner.id, display_name: p.owner.display_name })));
  const entries = people.map((p) => entryOf(p, colors));
  const salesBy = byOwner(rows.sales);
  const rankingFrom = (from) => {
    if (!ranked.length) return [];
    const since = (list) => (list || []).filter((s) => s.date >= from);
    return rankRows([
      rankRow(user || {}, true, summarize([], since(salesBy.get(viewerId)), ALL_SALES)),
      ...ranked.map((p) => rankRow(personOf(p), false, summarize([], since(salesBy.get(p.owner.id)), ALL_SALES))),
    ]);
  };
  const friendSales = rows.sales.filter((s) => s.owner_id !== viewerId);
  const { lines, left_out: leftOut } = trendLines(entries, friendSales, win.days);
  return {
    window: { from: win.from, to: win.to },
    ranking: { 7: rankingFrom(win.from7), 30: rankingFrom(win.from) },
    not_ranked: notRanked,
    trend: { days: win.days, lines, left_out: leftOut },
    buying: {
      7: buyingItems(entries, rows.buys, friendSales, win.from7),
      30: buyingItems(entries, rows.buys, friendSales, win.from),
    },
  };
}

// --- A friend's page: their last 30 days in charts and lists ---------------

const ONLY_BUYS = Object.freeze({ buys: true, sales: false, profit: false });

// The numbers behind a person page: tiles, a day-by-day series, where they
// buy and sell, top products, best flips and, when `compare` and they share
// buys, the products you both bought with each side's average price. The
// preview of what a follower sees passes `compare: false`, so the follower's
// own buys are never read. Null when you may not see them.
async function statsFor(db, viewerId, ownerId, win, now = new Date(), { compare = true } = {}) {
  const follow = await accessFor(db, viewerId, ownerId);
  if (!follow) return null;
  const settings = await loadSettings(db, ownerId);
  const shares = effectiveShares(follow, settings);
  const shared = shares.buys || shares.sales;
  const withMine = Boolean(compare && shares.buys);
  const people = [{ owner: { id: ownerId }, settings, shares }];
  if (withMine) people.push({ ...selfPerson(viewerId), shares: ONLY_BUYS });
  const rows = await windowRows(db, people, win, now);
  const theirBuys = rows.buys.filter((b) => b.owner_id === ownerId);
  const theirSales = rows.sales.filter((s) => s.owner_id === ownerId);
  return {
    window: { from: win.from, to: win.to },
    shares,
    stats: summarize(theirBuys, theirSales, shares),
    daily: shared ? dailySeries(win.days, theirBuys, theirSales, shares) : null,
    stores: shares.buys ? placeTotals(theirBuys.map((b) => ({ name: b.store, value: b.total }))) : null,
    marketplaces: shares.sales ? placeTotals(theirSales.map((s) => ({ name: s.where, value: s.total }))) : null,
    top_products: shared ? topProducts(theirBuys, theirSales, shares) : null,
    best_flips: shares.profit ? bestFlips(theirSales) : null,
    both_bought: withMine ? bothBought(rows.buys.filter((b) => b.owner_id === viewerId), theirBuys) : null,
  };
}

module.exports = {
  DEFAULT_SETTINGS, DELAY_CHOICES, PAGE_SIZE,
  loadSettings, accessFor, effectiveShares, itemsFor, visibleFollows, feedFor, boardFor,
  peopleFor, personHeader, statsFor,
};
