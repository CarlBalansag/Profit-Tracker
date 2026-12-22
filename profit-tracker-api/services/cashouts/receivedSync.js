'use strict';

// Received items from the parsefile cashouts (LA / Points4Days): save every row
// the site's Received items table shows, match them to the user's sales by
// tracking number (receivedMatch.js) and move a sale to Waiting for Payment
// once, when everything in it is certainly in (5 of 5 checks on every row of
// its box). Never writes a sale's price, fees or profit: only its status and
// delivered date, through the same receipt_received transition the email
// receipts use, logged in Activity (source 'cashout') with Undo.

const prisma = require('../../prisma');
const statusTransitions = require('../statusTransitions');
const { CONNECTION_FIELDS } = require('./connectionSelect');
const activityLog = require('../activityLog');
const { getAdapter } = require('./registry');
const { dateAtNoon } = require('./importSold');
const { toReceivedRow, buildUnits, matchRows, trackingKey } = require('./receivedMatch');

const MOVE_FROM = statusTransitions.SYSTEM_ACTION_FROM.sale.receipt_received;

const providerName = (provider) => {
  try { return getAdapter(provider).name; } catch { return provider; }
};

const cents = (v) => (v === null || v === undefined || v === '' ? null : Math.round(Number(String(v)) * 100));
const time = (v) => (v ? new Date(v).getTime() : null);

// The site's figures as saved, compared field by field so an unchanged row
// isn't written again on every read.
function sameRow(saved, row) {
  return saved.receipt_id === row.receipt_id
    && time(saved.created_on) === time(row.created_on)
    && saved.item === row.item
    && saved.qty === row.qty
    && cents(saved.unit_price) === cents(row.unit_price)
    && cents(saved.commission) === cents(row.commission)
    && saved.status === row.status
    && saved.verified === row.verified
    && saved.void === row.void
    && saved.paid === row.paid
    && (saved.tracking_numbers || []).join(',') === row.tracking_numbers.join(',');
}

// Saves (creates or updates) one row per (connection, line id). Rows first
// seen on the connection's very first read are `baseline`: they are linked but
// never move a sale. received_checked_at is set last, so a read cut short is
// still a baseline read next time.
async function saveReceivedRows(userId, connection, rawRows) {
  // Prisma drops an undefined filter, which would pick any of the user's connections.
  const conn = connection?.id ? await prisma.cashoutConnection.findFirst({ where: { id: connection.id, user_id: userId }, select: CONNECTION_FIELDS }) : null;
  if (!conn) throw Object.assign(new Error('Cashout connection not found'), { status: 404 });
  const baseline = conn.received_checked_at == null;

  const byLine = new Map();
  for (const raw of rawRows || []) {
    const row = toReceivedRow(raw);
    if (!row) continue;
    byLine.set(row.line_id, { ...row, created_on: row.created_on ? dateAtNoon(row.created_on) : null });
  }
  const rows = [...byLine.values()];

  const existing = rows.length
    ? await prisma.cashoutReceivedItem.findMany({ where: { connection_id: conn.id, line_id: { in: rows.map((r) => r.line_id) } } })
    : [];
  const savedByLine = new Map(existing.map((r) => [r.line_id, r]));
  const fresh = rows.filter((r) => !savedByLine.has(r.line_id));
  if (fresh.length) {
    await prisma.cashoutReceivedItem.createMany({
      data: fresh.map((r) => ({ ...r, user_id: userId, connection_id: conn.id, provider: conn.provider, baseline })),
      skipDuplicates: true,
    });
  }
  for (const row of rows) {
    const saved = savedByLine.get(row.line_id);
    if (saved && !sameRow(saved, row)) {
      const { line_id: _line, ...data } = row;
      await prisma.cashoutReceivedItem.update({ where: { id: saved.id }, data });
    }
  }

  await prisma.cashoutConnection.update({
    where: { id: conn.id },
    data: { received_checked_at: new Date(), received_last_error: null },
    select: { id: true },
  });
  return { saved: rows.length, baseline };
}

const saleKeys = (s) => [s.tracking_number, ...(s.extra_tracking_numbers || []), ...(s.handoff_tracking_numbers || []), s.inventory?.tracking_number]
  .map(trackingKey).filter(Boolean);

const SALE_SELECT = {
  id: true, quantity: true, refunded_qty: true, unit_price: true, sale_group_id: true, workflow_status: true, paid_at: true,
  tracking_number: true, extra_tracking_numbers: true, handoff_tracking_numbers: true,
  inventory: { select: { purchase_date: true, tracking_number: true } },
};

// The user's sales (not voided) shipped with any of these tracking numbers --
// the sale's own, its extra boxes, either carrier's number of a box, or its purchase's -- plus the other lines of
// their multi-item sales. Each key maps to the units (buildUnits) it touches.
async function loadCandidateUnits(userId, trackingKeys, client = prisma) {
  const keys = [...new Set((trackingKeys || []).map(trackingKey).filter(Boolean))];
  const out = new Map(keys.map((k) => [k, []]));
  if (!keys.length) return out;
  const wanted = new Set(keys);

  const found = await client.sales.findMany({
    where: {
      inventory: { user_id: userId },
      voided_at: null,
      OR: [
        { tracking_number: { in: keys, mode: 'insensitive' } },
        { extra_tracking_numbers: { hasSome: [...keys, ...keys.map((k) => k.toLowerCase())] } },
        { handoff_tracking_numbers: { hasSome: [...keys, ...keys.map((k) => k.toLowerCase())] } },
        { inventory: { tracking_number: { in: keys, mode: 'insensitive' } } },
      ],
    },
    select: SALE_SELECT,
  });
  // Same rule as the query, in code: spaces and case never decide a match.
  const hits = found.filter((s) => saleKeys(s).some((k) => wanted.has(k)));
  const groupIds = [...new Set(hits.map((s) => s.sale_group_id).filter(Boolean))];
  const siblings = groupIds.length
    ? await client.sales.findMany({ where: { inventory: { user_id: userId }, voided_at: null, sale_group_id: { in: groupIds } }, select: SALE_SELECT })
    : [];
  const sales = new Map([...hits, ...siblings].map((s) => [s.id, s]));

  for (const unit of buildUnits([...sales.values()])) {
    const unitKeys = new Set(unit.saleIds.flatMap((id) => saleKeys(sales.get(id))));
    // Every tracking number of the unit, so a caller can find the rest of its boxes.
    unit.trackingKeys = [...unitKeys];
    for (const k of unitKeys) if (out.has(k)) out.get(k).push(unit);
  }
  return out;
}

// Rows that share any tracking number are one box, and so are all the tracking
// numbers of one candidate sale (its own, its extra boxes, its purchase's, and
// its sale group's): a sale shipped in two boxes is checked as a whole. Rows
// with no tracking number are each their own group.
function groupByTracking(rows, unitsByKey = new Map()) {
  const parent = new Map();
  const find = (k) => { while (parent.get(k) !== k) k = parent.get(k); return k; };
  const groups = new Map();
  const loose = [];
  for (const row of rows) {
    const keys = (row.tracking_numbers || []).map(trackingKey).filter(Boolean);
    if (!keys.length) { loose.push([row]); continue; }
    for (const k of keys) if (!parent.has(k)) parent.set(k, k);
    for (const k of keys.slice(1)) parent.set(find(k), find(keys[0]));
  }
  const unitRoot = new Map();
  for (const [k, units] of unitsByKey) {
    if (!parent.has(k)) continue;
    for (const u of units) {
      if (unitRoot.has(u.key)) parent.set(find(k), find(unitRoot.get(u.key)));
      else unitRoot.set(u.key, k);
    }
  }
  for (const row of rows) {
    const keys = (row.tracking_numbers || []).map(trackingKey).filter(Boolean);
    if (!keys.length) continue;
    const root = find(keys[0]);
    if (!groups.has(root)) groups.set(root, { keys: new Set(), rows: [] });
    const g = groups.get(root);
    keys.forEach((k) => g.keys.add(k));
    g.rows.push(row);
  }
  return [...[...groups.values()].map((g) => ({ keys: [...g.keys], rows: g.rows })), ...loose.map((r) => ({ keys: [], rows: r }))];
}

const validQty = (qty) => Number.isInteger(qty) && qty > 0;

// Scores one box (a groupByTracking group of non-void rows) against its
// candidate units. Pure: the move after each read and the To-Do list both use
// it, so they always agree. Returns each row's outcome by row id (state, score,
// problem, sale, and the checks when the matcher ran) plus the matcher result.
function scoreBox(group, unitsByKey) {
  const units = [...new Map(group.keys.flatMap((k) => unitsByKey.get(k) || []).map((u) => [u.key, u])).values()];
  const outcomes = new Map();
  const counted = group.rows.filter((r) => validQty(r.qty));
  for (const row of group.rows.filter((r) => !validQty(r.qty))) {
    outcomes.set(row.id, { match_state: 'mismatch', score: null, problem: 'The scan has no quantity.', sale_id: null, checks: null });
  }
  if (!group.keys.length) {
    for (const row of counted) outcomes.set(row.id, { match_state: 'unmatched', score: 0, problem: 'The scan has no tracking number.', sale_id: null, checks: null });
    return { units, outcomes, counted, result: null };
  }
  const result = matchRows(counted, units);
  const byLine = new Map(counted.map((r) => [r.line_id, r]));
  for (const r of result.rows) {
    outcomes.set(byLine.get(r.line_id).id, { match_state: r.state, score: r.score, problem: r.problem, sale_id: r.saleId, checks: r.checks });
  }
  return { units, outcomes, counted, result };
}

const rowKeys = (row) => (row.tracking_numbers || []).map(trackingKey).filter(Boolean);

// The boxes holding these rows, for a read-only re-score (To-Dos): every other
// non-void row of the same connections that shares a tracking number with them,
// directly or through a candidate sale's other boxes, plus the candidate units.
// Same rows and units the move saw, so the re-score agrees with it.
async function loadReceivedBoxes(userId, seeds, client = prisma) {
  const live = (seeds || []).filter((r) => !r.void);
  const connIds = [...new Set(live.map((r) => r.connection_id))];
  const rows = new Map(live.map((r) => [r.id, r]));
  let keys = new Set(live.flatMap(rowKeys));
  let unitsByKey = new Map();
  for (let hop = 0; hop < 3 && keys.size; hop += 1) {
    const mates = await client.cashoutReceivedItem.findMany({
      where: { user_id: userId, connection_id: { in: connIds }, void: false, tracking_numbers: { hasSome: [...keys] } },
    });
    for (const r of mates) if (rowKeys(r).some((k) => keys.has(k))) rows.set(r.id, r);
    const rowKeySet = new Set([...rows.values()].flatMap(rowKeys));
    unitsByKey = await loadCandidateUnits(userId, [...rowKeySet], client);
    const next = new Set([...rowKeySet, ...[...unitsByKey.values()].flat().flatMap((u) => u.trackingKeys || [])]);
    if ([...next].every((k) => keys.has(k))) break;
    keys = next;
  }
  return { rows: [...rows.values()], unitsByKey };
}

// Matches the connection's saved rows and moves the sales that are certainly
// all in. Returns how many sales moved and how many rows matched / need a look.
async function applyReceivedMatches(userId, connectionId) {
  const conn = await prisma.cashoutConnection.findFirst({ where: { id: connectionId, user_id: userId }, select: CONNECTION_FIELDS });
  if (!conn) return { moved: 0, matched: 0, flagged: 0 };
  const name = providerName(conn.provider);
  const rows = await prisma.cashoutReceivedItem.findMany({ where: { user_id: userId, connection_id: conn.id } });

  const outcome = new Map(); // row id -> { match_state, score, problem, sale_id }
  for (const row of rows.filter((r) => r.void && r.sale_id)) {
    outcome.set(row.id, { match_state: 'mismatch', score: row.score, problem: `Voided by ${name}.`, sale_id: row.sale_id });
  }

  const live = rows.filter((r) => !r.void);
  const unitsByKey = await loadCandidateUnits(userId, live.flatMap((r) => r.tracking_numbers || []));
  const groups = groupByTracking(live, unitsByKey);
  const toMove = [];
  for (const group of groups) {
    const { units, outcomes, counted, result } = scoreBox(group, unitsByKey);
    for (const [id, { checks: _checks, ...saved }] of outcomes) outcome.set(id, saved);
    if (!result) continue;
    const byLine = new Map(counted.map((r) => [r.line_id, r]));

    // Every row in the box must be settled, not only the unit's own: a row that
    // fits no sale might still belong to it.
    if (group.rows.some((r) => outcome.get(r.id).match_state !== 'matched')) continue;
    for (const u of result.units) {
      if (!u.complete || !u.allCertain) continue;
      const unitRows = result.rows.filter((r) => r.unitKey === u.key).map((r) => byLine.get(r.line_id));
      if (unitRows.some((r) => r.baseline)) continue;
      const unit = units.find((x) => x.key === u.key);
      if (!unit.lines.every((l) => !l.paid && MOVE_FROM.includes(l.status))) continue;
      const latest = unitRows.map((r) => r.created_on).filter(Boolean).sort((a, b) => new Date(b) - new Date(a))[0];
      toMove.push({ saleIds: unit.saleIds, receivedAt: latest || new Date(), lineIds: unitRows.map((r) => r.line_id).sort() });
    }
  }

  for (const row of rows) {
    const next = outcome.get(row.id);
    if (!next) continue;
    if (row.match_state === next.match_state && row.score === next.score && row.problem === next.problem && row.sale_id === next.sale_id) continue;
    await prisma.cashoutReceivedItem.update({ where: { id: row.id }, data: next });
  }

  let moved = 0;
  for (const move of toMove) {
    // Only once: a sale this check already moved (even if the user undid it)
    // is left alone.
    const before = await prisma.activityLog.findFirst({
      where: { user_id: userId, source: 'cashout', record_type: 'sale', record_id: { in: move.saleIds } },
      select: { id: true },
    });
    if (before) continue;
    // Every line of the sale moves together or none does: a line no longer
    // movable (status changed, paid, or a 409) leaves the whole sale as it was,
    // with nothing written, so the next read tries again.
    try {
      const count = await prisma.$transaction(async (tx) => {
        const fresh = [];
        for (const saleId of move.saleIds) {
          const line = await tx.sales.findFirst({ where: { id: saleId, inventory: { user_id: userId } }, include: { inventory: true } });
          if (!line || line.paid_at || !MOVE_FROM.includes(line.workflow_status)) return 0;
          fresh.push(line);
        }
        for (const line of fresh) {
          const result = await statusTransitions.applyTransition(tx, 'sale', line, 'receipt_received', { received_at: move.receivedAt, user_id: userId });
          await activityLog.logStatus(tx, userId, 'sale', line, result, { source: 'cashout', extra: { received_line_ids: move.lineIds, provider: conn.provider } });
        }
        return fresh.length;
      });
      moved += count;
    } catch (err) {
      if (err?.status !== 409) throw err;
    }
  }

  const states = [...outcome.values()].map((o) => o.match_state);
  return { moved, matched: states.filter((s) => s === 'matched').length, flagged: states.filter((s) => s !== 'matched').length };
}

module.exports = { saveReceivedRows, loadCandidateUnits, applyReceivedMatches, groupByTracking, scoreBox, loadReceivedBoxes };
