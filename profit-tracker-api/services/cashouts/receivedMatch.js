'use strict';

// Received items from the parsefile cashouts (LA / Points4Days), matched to the
// user's sales by tracking number. Everything here is pure (no database, no
// network): the same matcher runs after each read (to link rows and move
// sales) and, read only, when building To-Dos.
//
// Five checks per row, all required for `matched`:
//   tracking  the rows share a tracking number with the sale (the caller
//             groups rows by tracking and picks candidate sales by it)
//   oneSale   price and quantity pick exactly one sale (a multi-item sale
//             counts as one)
//   quantity  received is not more than the sale has at that price
//   price     the row's unit price equals the sale line's within a cent
//             (skipped when the sale has no price yet)
//   date      the row was created on or after the purchase date
// Item names are never compared.

const { cleanText, parsefileUnitPrice, parsefileDate, trackingList, num } = require('./importSold');

const flag = (value) => value === true || value === 1 || /^(1|true|yes)$/i.test(String(value ?? '').trim());
// The paid column holds the paid date; empty, 0 or "false" means not paid.
const filled = (value) => value !== false && !/^(0|false|no|null)?$/i.test(String(value ?? '').trim());

// One row of the site's Received items table -> the shape saved per line.
function toReceivedRow(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const lineId = cleanText(raw.f_id, 60);
  if (!lineId) return null;
  const qty = Number(raw.f_qty);
  const commission = num(raw.f_commission);
  return {
    line_id: lineId,
    receipt_id: cleanText(raw.f_receipt, 60),
    created_on: parsefileDate(raw.f_created),
    item: cleanText(raw.f_item),
    qty: Number.isInteger(qty) && qty > 0 ? qty : 0,
    unit_price: parsefileUnitPrice(qty, num(raw.f_ext_total), num(raw.f_price), commission),
    commission,
    status: cleanText(raw.f_status, 60),
    verified: flag(raw.f_verified),
    void: flag(raw.f_void),
    paid: filled(raw.f_paid),
    tracking_numbers: trackingList(raw.f_tracking),
  };
}

const trackingKey = (value) => String(value ?? '').trim().toUpperCase().replace(/\s+/g, '');

// Money in whole cents, so 42.5 vs 42.50000001 can't differ. Accepts numbers,
// strings and Decimal-like values. Null when there is no usable amount.
function cents(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(typeof value === 'object' ? String(value) : value);
  return Number.isFinite(n) ? Math.round(n * 100) : null;
}

const formatCents = (c) => `$${(c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// Date or date-like string -> 'YYYY-MM-DD' (UTC day), else null.
function dayOf(value) {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString().slice(0, 10);
  const m = String(value ?? '').match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : null;
}

const bySaleId = (a, b) => (a.saleId < b.saleId ? -1 : a.saleId > b.saleId ? 1 : 0);

// Candidate sales -> units. Sales sharing a sale_group_id are one unit (one
// multi-item sale); every other sale is its own unit.
function buildUnits(sales) {
  const byKey = new Map();
  for (const s of sales || []) {
    if (!s || !s.id) continue;
    const key = s.sale_group_id || s.id;
    if (!byKey.has(key)) byKey.set(key, []);
    const priceCents = cents(s.unit_price);
    byKey.get(key).push({
      saleId: s.id,
      quantity: Math.max(0, (Number(s.quantity) || 0) - (Number(s.refunded_qty) || 0)),
      price: priceCents ? priceCents / 100 : null,
      purchaseDate: dayOf(s.inventory?.purchase_date),
      status: s.workflow_status ?? null,
      paid: Boolean(s.paid_at),
    });
  }
  return [...byKey.entries()]
    .map(([key, lines]) => {
      lines.sort(bySaleId);
      return { key, saleIds: lines.map((l) => l.saleId), lines };
    })
    .sort((a, b) => (a.saleIds[0] < b.saleIds[0] ? -1 : a.saleIds[0] > b.saleIds[0] ? 1 : 0));
}

const fits = (rowCents, line) => line.cents === null || (rowCents !== null && Math.abs(rowCents - line.cents) <= 1);
const sumQty = (lines) => lines.reduce((t, l) => t + l.quantity, 0);
const earliest = (lines) => lines.map((l) => l.purchaseDate).filter(Boolean).sort()[0] || null;

function dateCheck(created, lines) {
  const first = earliest(lines);
  if (!created) return { ok: false, problem: 'The scan has no received date.' };
  if (!first) return { ok: false, problem: 'Your sale has no purchase date.' };
  if (created < first) return { ok: false, problem: `Received on ${created}, before the purchase date ${first}.` };
  return { ok: true, problem: null };
}

const quantityProblem = (received, sold) => `Received ${received}, your sale has ${sold}.`;

// rows: saved received rows of ONE tracking group (voided rows left out by the
// caller). units: buildUnits() of the sales with that tracking number.
function matchRows(rows, units) {
  const list = (units || []).map((u) => ({
    key: u.key,
    lines: u.lines.map((l) => ({ ...l, cents: cents(l.price) })).sort(bySaleId),
  }));
  const inputRows = rows || [];

  if (!list.length) {
    return {
      rows: inputRows.map((r) => ({
        line_id: r.line_id, state: 'unmatched', score: 0,
        checks: { tracking: false, oneSale: false, quantity: false, price: false, date: false },
        unitKey: null, saleId: null, problem: 'No sale has this tracking number.',
      })),
      units: [],
    };
  }

  const work = inputRows.map((r) => {
    const rowCents = cents(r.unit_price);
    const qty = Number(r.qty) || 0;
    const options = list
      .map((unit) => ({ unit, idx: unit.lines.map((l, i) => (fits(rowCents, l) ? i : -1)).filter((i) => i >= 0) }))
      .filter((o) => o.idx.length);
    return { r, rowCents, qty, created: dayOf(r.created_on), options };
  });

  // Rows that fit exactly one unit share that unit's capacity with every other
  // row fitting the same lines (same price).
  const buckets = new Map();
  for (const w of work) {
    if (w.options.length !== 1) continue;
    const { unit, idx } = w.options[0];
    w.bucket = `${unit.key}|${idx.join(',')}`;
    if (!buckets.has(w.bucket)) buckets.set(w.bucket, { unitKey: unit.key, received: 0, capacity: sumQty(idx.map((i) => unit.lines[i])) });
    buckets.get(w.bucket).received += w.qty;
  }

  // Hand assigned rows to the line with room left, first by sale id.
  const remaining = new Map(list.map((u) => [u.key, u.lines.map((l) => l.quantity)]));
  const out = work.map((w) => {
    const checks = { tracking: true, oneSale: false, quantity: false, price: false, date: false };
    const problems = [];
    let unitKey = null;
    let saleId = null;

    if (w.options.length === 1) {
      const { unit, idx } = w.options[0];
      const lines = idx.map((i) => unit.lines[i]);
      const bucket = buckets.get(w.bucket);
      checks.oneSale = true;
      checks.price = true;
      checks.quantity = bucket.received <= bucket.capacity;
      if (!checks.quantity) problems.push(quantityProblem(bucket.received, bucket.capacity));
      const date = dateCheck(w.created, lines);
      checks.date = date.ok;
      if (date.problem) problems.push(date.problem);
      unitKey = unit.key;
      const left = remaining.get(unit.key);
      const withRoom = idx.find((i) => left[i] > 0);
      saleId = unit.lines[withRoom ?? idx[0]].saleId;
      let toPlace = w.qty;
      for (const i of idx) {
        const take = Math.min(left[i], toPlace);
        left[i] -= take;
        toPlace -= take;
        if (!toPlace) break;
      }
    } else if (w.options.length > 1) {
      checks.price = true;
      problems.push('Two sales with this tracking number match; pick one.');
      const capacities = w.options.map((o) => sumQty(o.idx.map((i) => o.unit.lines[i])));
      checks.quantity = capacities.some((c) => w.qty <= c);
      if (!checks.quantity) problems.push(quantityProblem(w.qty, Math.max(...capacities)));
      const dates = w.options.map((o) => dateCheck(w.created, o.idx.map((i) => o.unit.lines[i])));
      checks.date = dates.some((d) => d.ok);
      if (!checks.date) problems.push(dates[0].problem);
    } else {
      // No sale line has this price. Still say how the rest compares, and link
      // the sale when there is only one.
      const allLines = list.flatMap((u) => u.lines);
      const prices = [...new Set(allLines.map((l) => l.cents).filter((c) => c !== null))].sort((a, b) => a - b);
      const scanned = w.rowCents === null ? 'Scanned with no price' : `Scanned at ${formatCents(w.rowCents)}`;
      problems.push(`${scanned}; your sale says ${prices.map(formatCents).join(' or ')}.`);
      checks.oneSale = list.length === 1;
      const sold = Math.max(...list.map((u) => sumQty(u.lines)));
      checks.quantity = w.qty <= sold;
      if (!checks.quantity) problems.push(quantityProblem(w.qty, sold));
      const date = dateCheck(w.created, allLines);
      checks.date = date.ok;
      if (date.problem) problems.push(date.problem);
      if (list.length === 1) {
        unitKey = list[0].key;
        saleId = list[0].lines[0]?.saleId ?? null;
      }
    }

    const score = Object.values(checks).filter(Boolean).length;
    const state = score === 5 ? 'matched' : w.options.length > 1 ? 'ambiguous' : 'mismatch';
    return {
      line_id: w.r.line_id, state, score, checks, unitKey, saleId,
      problem: state === 'matched' ? null : problems.join(' '),
    };
  });

  const unitsOut = list.map((u) => {
    const assigned = work.filter((w) => w.options.length === 1 && w.options[0].unit.key === u.key);
    const received = assigned.reduce((t, w) => t + w.qty, 0);
    const overflow = [...buckets.values()].some((b) => b.unitKey === u.key && b.received > b.capacity);
    const linked = out.filter((o) => o.unitKey === u.key);
    return {
      key: u.key,
      received,
      quantity: sumQty(u.lines),
      complete: received > 0 && !overflow && remaining.get(u.key).every((left) => left === 0),
      allCertain: linked.length > 0 && linked.every((o) => o.state === 'matched'),
    };
  });

  return { rows: out, units: unitsOut };
}

module.exports = { toReceivedRow, buildUnits, matchRows, trackingKey };
