// The sums behind the Friends screens, over the last 30 days. Everything here
// is pure: friendsView.js reads the rows (and applies who may see what), and
// these functions only add up the rows they are given. Money comes in as
// Decimal and goes out as numbers rounded to cents.
//
// Row shapes:
//   BuyRow  = { owner_id, id, product_name, units, total, store, date, logged_at }
//             (total = unit cost × units)
//   SaleRow = { owner_id, id, product_name, units, unit_price, total, where, date, at, profit, cost }
//             (units = units kept; total = unit price × units kept)
//   Shares  = { buys, sales, profit }

const { decimal } = require('./decimalFinance');

const DAY = 24 * 60 * 60 * 1000;
const WINDOW_DAYS = 30;
const COLORS = 8;

const cents = (value) => decimal(value || 0).toDecimalPlaces(2).toNumber();
const dayKey = (date) => new Date(date).toISOString().slice(0, 10);
const dayStart = (key) => new Date(`${key}T00:00:00.000Z`);
const addDays = (key, n) => dayKey(dayStart(key).getTime() + n * DAY);
const sum = (rows, pick) => rows.reduce((acc, row) => acc.plus(pick(row) || 0), decimal(0));
const unitsOf = (rows) => rows.reduce((acc, row) => acc + (Number(row.units) || 0), 0);
const byText = (a, b) => String(a || '').localeCompare(String(b || ''));
const roiOf = (profit, cost) => (decimal(cost).gt(0)
  ? decimal(profit).div(cost).times(100).toDecimalPlaces(1).toNumber()
  : 0);
const avgOf = (total, units) => (units > 0 ? cents(decimal(total).div(units)) : null);

// A real calendar day written YYYY-MM-DD, or null.
function realDay(text) {
  if (typeof text !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const date = dayStart(text);
  return Number.isNaN(date.getTime()) || dayKey(date) !== text ? null : text;
}

// Today and the 29 days before. The viewer's own day is used when it is
// within one day of the server's (time zones); anything else falls back.
function windowFor(today, now = new Date()) {
  const serverDay = dayKey(now);
  const asked = realDay(today);
  const day = asked && Math.abs(dayStart(asked) - dayStart(serverDay)) <= DAY ? asked : serverDay;
  const from = addDays(day, -(WINDOW_DAYS - 1));
  const days = Array.from({ length: WINDOW_DAYS }, (_, i) => addDays(from, i));
  return {
    today: day,
    from,
    to: day,
    from7: addDays(day, -6),
    days,
    start: dayStart(from),
    end: dayStart(addDays(day, 1)),
  };
}

const productKey = (name) => String(name || '').trim().toLowerCase().replace(/\s+/g, ' ');

function summarize(buys, sales, shares) {
  const cost = sum(sales, (s) => s.cost);
  const profit = sum(sales, (s) => s.profit);
  return {
    units_bought: shares.buys ? unitsOf(buys) : null,
    spent: shares.buys ? cents(sum(buys, (b) => b.total)) : null,
    units_sold: shares.sales ? unitsOf(sales) : null,
    sales: shares.sales ? cents(sum(sales, (s) => s.total)) : null,
    profit: shares.profit ? cents(profit) : null,
    roi: shares.profit ? roiOf(profit, cost) : null,
  };
}

function newer(a, b) {
  if (a.date !== b.date) return a.date > b.date;
  if (a.time !== b.time) return a.time > b.time;
  return a.id > b.id;
}

function latestOf(buys, sales) {
  let best = null;
  const consider = (kind, row, time) => {
    const entry = { kind, row, date: row.date, time: new Date(time).getTime(), id: row.id };
    if (!best || newer(entry, best)) best = entry;
  };
  buys.forEach((b) => consider('buy', b, b.logged_at));
  sales.forEach((s) => consider('sale', s, s.at));
  return best ? { kind: best.kind, product_name: best.row.product_name, date: best.date } : null;
}

// The name written most often (by units) for a group of rows.
function spellingOf(rows) {
  const counts = new Map();
  rows.forEach((row) => counts.set(row.product_name, (counts.get(row.product_name) || 0) + (Number(row.units) || 0) + 0.001));
  return [...counts.entries()].sort((a, b) => (b[1] - a[1]) || byText(a[0], b[0]))[0][0];
}

function groupByProduct(rows) {
  const groups = new Map();
  rows.forEach((row) => {
    const key = productKey(row.product_name);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  });
  return groups;
}

function mostBought(buys) {
  if (!buys.length) return null;
  const products = [...groupByProduct(buys).values()]
    .map((rows) => ({ product_name: spellingOf(rows), units: unitsOf(rows) }))
    .sort((a, b) => (b.units - a.units) || byText(a.product_name, b.product_name));
  const stores = new Map();
  buys.forEach((b) => { if (b.store) stores.set(b.store, (stores.get(b.store) || 0) + (Number(b.units) || 0)); });
  const store = [...stores.entries()].sort((a, b) => (b[1] - a[1]) || byText(a[0], b[0]))[0];
  return { product_name: products[0].product_name, units: products[0].units, store: store ? store[0] : null };
}

function lastActive(buys, sales) {
  const times = [...buys.map((b) => b.logged_at), ...sales.map((s) => s.at)]
    .map((t) => new Date(t).getTime())
    .filter((t) => !Number.isNaN(t));
  return times.length ? new Date(Math.max(...times)).toISOString() : null;
}

function dailySeries(days, buys, sales, shares) {
  return days.map((date) => {
    const dayBuys = buys.filter((b) => b.date === date);
    const daySales = sales.filter((s) => s.date === date);
    return {
      date,
      spent: shares.buys ? cents(sum(dayBuys, (b) => b.total)) : null,
      sales: shares.sales ? cents(sum(daySales, (s) => s.total)) : null,
      profit: shares.profit ? cents(sum(daySales, (s) => s.profit)) : null,
    };
  });
}

function placeTotals(rows, top = 5) {
  const totals = new Map();
  rows.forEach((row) => {
    const name = String(row.name || '').trim() || 'Unknown';
    totals.set(name, (totals.get(name) || decimal(0)).plus(row.value || 0));
  });
  const sorted = [...totals.entries()]
    .sort((a, b) => b[1].comparedTo(a[1]) || byText(a[0], b[0]))
    .map(([name, value]) => ({ name, value }));
  const kept = sorted.slice(0, top).map((r) => ({ name: r.name, value: cents(r.value) }));
  const rest = sorted.slice(top);
  if (rest.length) kept.push({ name: 'Other', value: cents(sum(rest, (r) => r.value)) });
  return kept;
}

function topProducts(buys, sales, shares, n = 6) {
  const keys = new Map();
  const add = (row, side) => {
    const key = productKey(row.product_name);
    if (!keys.has(key)) keys.set(key, { buys: [], sales: [] });
    keys.get(key)[side].push(row);
  };
  if (shares.buys) buys.forEach((b) => add(b, 'buys'));
  if (shares.sales) sales.forEach((s) => add(s, 'sales'));
  const rows = [...keys.values()].map((g) => {
    const bought = unitsOf(g.buys);
    const sold = unitsOf(g.sales);
    return {
      product_name: spellingOf([...g.buys, ...g.sales]),
      units_bought: shares.buys ? bought : null,
      avg_paid: shares.buys ? avgOf(sum(g.buys, (b) => b.total), bought) : null,
      units_sold: shares.sales ? sold : null,
      avg_sold: shares.sales ? avgOf(sum(g.sales, (s) => s.total), sold) : null,
      profit: shares.profit ? cents(sum(g.sales, (s) => s.profit)) : null,
    };
  });
  const sort = shares.profit ? 'profit' : 'units';
  rows.sort((a, b) => (sort === 'profit' ? (b.profit - a.profit) : 0)
    || ((b.units_bought || 0) - (a.units_bought || 0))
    || ((b.units_sold || 0) - (a.units_sold || 0))
    || byText(a.product_name, b.product_name));
  return { sort, rows: rows.slice(0, n) };
}

function bestFlips(sales, n = 3) {
  return sales
    .filter((s) => decimal(s.cost || 0).gt(0))
    .map((s) => ({
      id: s.id,
      product_name: s.product_name,
      quantity: s.units,
      unit_price: cents(s.unit_price),
      where: s.where || null,
      date: s.date,
      roi: roiOf(s.profit, s.cost),
      profit: cents(s.profit),
    }))
    .sort((a, b) => (b.roi - a.roi) || (b.profit - a.profit) || byText(a.product_name, b.product_name))
    .slice(0, n);
}

function bothBought(mine, theirs, n = 6) {
  const myGroups = groupByProduct(mine);
  return [...groupByProduct(theirs).entries()]
    .filter(([key]) => myGroups.has(key))
    .map(([key, rows]) => {
      const mineRows = myGroups.get(key);
      return {
        product_name: spellingOf(rows),
        units: unitsOf(rows),
        you_paid: avgOf(sum(mineRows, (b) => b.total), unitsOf(mineRows)),
        they_paid: avgOf(sum(rows, (b) => b.total), unitsOf(rows)),
      };
    })
    .sort((a, b) => (b.units - a.units) || byText(a.product_name, b.product_name))
    .slice(0, n)
    .map(({ product_name, you_paid, they_paid }) => ({ product_name, you_paid, they_paid }));
}

// { units, avg_each, total, mixed_prices } for one friend's rows of one product.
function sideOf(rows, each) {
  const units = unitsOf(rows);
  const total = sum(rows, (r) => r.total);
  const prices = new Set(rows.map((r) => cents(each(r))));
  return { units, avg_each: avgOf(total, units), total: cents(total), mixed_prices: prices.size > 1 };
}

function buyingItems(people, buys, sales, from, n = 8) {
  const byOwner = new Map(people.map((p) => [p.owner_id, p]));
  const inBuys = buys.filter((b) => b.date >= from && byOwner.get(b.owner_id)?.shares.buys);
  const inSales = sales.filter((s) => s.date >= from && byOwner.get(s.owner_id)?.shares.sales);
  const salesByKey = groupByProduct(inSales);
  const items = [...groupByProduct(inBuys).entries()].map(([key, rows]) => {
    const itemSales = salesByKey.get(key) || [];
    const unitsBought = unitsOf(rows);
    const unitsSold = unitsOf(itemSales);
    const avgPaid = avgOf(sum(rows, (b) => b.total), unitsBought);
    const avgSold = avgOf(sum(itemSales, (s) => s.total), unitsSold);
    const owners = new Set([...rows, ...itemSales].map((r) => r.owner_id));
    const rowsFor = [...owners].map((ownerId) => {
      const person = byOwner.get(ownerId);
      const theirBuys = rows.filter((b) => b.owner_id === ownerId);
      const theirSales = itemSales.filter((s) => s.owner_id === ownerId);
      return {
        handle: person.handle,
        display_name: person.display_name,
        bought: person.shares.buys ? sideOf(theirBuys, (b) => decimal(b.total).div(b.units || 1)) : null,
        sold: person.shares.sales ? sideOf(theirSales, (s) => s.unit_price) : null,
        profit: person.shares.profit && theirSales.length ? cents(sum(theirSales, (s) => s.profit)) : null,
      };
    }).sort((a, b) => ((b.bought?.units || 0) - (a.bought?.units || 0)) || byText(a.display_name, b.display_name));
    return {
      product_name: spellingOf(rows),
      buyers: new Set(rows.map((b) => b.owner_id)).size,
      units_bought: unitsBought,
      avg_paid: avgPaid,
      avg_sold: avgSold,
      spread: avgSold == null || avgPaid == null ? null : cents(decimal(avgSold).minus(avgPaid)),
      people: rowsFor,
    };
  });
  return items
    .sort((a, b) => (b.buyers - a.buyers) || (b.units_bought - a.units_bought) || byText(a.product_name, b.product_name))
    .slice(0, n);
}

// Each person's colour: their place in the list sorted by name, wrapping after 8.
function colorsFor(people) {
  const sorted = people.slice().sort((a, b) => byText(a.display_name, b.display_name));
  return new Map(sorted.map((p, i) => [p.owner_id, (i % COLORS) + 1]));
}

function trendLines(people, sales, days, cap = 8) {
  const index = new Map(days.map((d, i) => [d, i]));
  const all = people.filter((p) => p.shares.profit).map((p) => {
    const daily = days.map(() => decimal(0));
    sales.forEach((s) => {
      if (s.owner_id === p.owner_id && index.has(s.date)) daily[index.get(s.date)] = daily[index.get(s.date)].plus(s.profit || 0);
    });
    const total = sum(daily, (d) => d);
    return { person: p, total, daily: daily.map(cents) };
  }).sort((a, b) => b.total.comparedTo(a.total) || byText(a.person.display_name, b.person.display_name));
  const drawn = all.slice(0, cap);
  // Keep each line's own colour unless a line with more profit already has it;
  // those take the lowest colour no other drawn line uses.
  const used = new Set();
  const clashes = [];
  drawn.forEach((line, i) => {
    const color = line.person.color || 1;
    if (used.has(color)) clashes.push(i);
    else { used.add(color); line.color = color; }
  });
  clashes.forEach((i) => {
    let color = 1;
    while (used.has(color) && color < COLORS) color += 1;
    used.add(color);
    drawn[i].color = color;
  });
  return {
    lines: drawn.map((l) => ({ handle: l.person.handle, display_name: l.person.display_name, color: l.color, daily: l.daily })),
    left_out: all.slice(cap)
      .map((l) => ({ handle: l.person.handle, display_name: l.person.display_name }))
      .sort((a, b) => byText(a.display_name, b.display_name)),
  };
}

const rankRows = (rows) => rows.slice().sort((a, b) => ((b.profit || 0) - (a.profit || 0)) || byText(a.display_name, b.display_name));

module.exports = {
  WINDOW_DAYS,
  cents,
  dayKey,
  windowFor,
  productKey,
  summarize,
  latestOf,
  mostBought,
  lastActive,
  dailySeries,
  placeTotals,
  topProducts,
  bestFlips,
  bothBought,
  buyingItems,
  colorsFor,
  trendLines,
  rankRows,
};
