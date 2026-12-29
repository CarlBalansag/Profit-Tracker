// The Year-end check: what to look at before a tax year is final, for any
// year. Everything is as of the end of December 31 in the user's time zone
// (or as of today while the year is still running), so a sale paid or
// cancelled in January still shows as it stood on December 31.
//
// A past state comes from the dates on the record, then from the activity
// history. When neither says, the record is counted as "uncertain" on its
// line. Nothing is guessed, and nothing is saved.
const { Decimal, decimal, isRealizedSale, exactExpectedPayout } = require('./decimalFinance');
const { batchFactsForForecast, heldAtYearEnd, isCancelledPurchase } = require('./scheduleCBooks');
const { withExactFields, MAPPINGS } = require('./decimalRead');
const { EXCLUDED_FROM_FINANCIALS } = require('./statusTransitions');
const { payoutStatus } = require('./payoutStatus');
const { placeSale, stepOf, isDelivered } = require('./taxBasis');

const ZERO = new Decimal(0);
const money = (d) => decimal(d).toDecimalPlaces(2).toFixed(2);
const utcDay = (value) => new Date(value).toISOString().slice(0, 10);
const hasAmount = (value) => value !== null && value !== undefined;

// The status a record had at the end of `asOf`, or undefined when its records
// don't say. changedAt: when its current status began. since: when the
// activity history starts; it can't speak for a day before that.
function statusAt(asOf, { current, changedAt, moves = [], since = null, dayOf }) {
  if (changedAt && dayOf(changedAt) <= asOf) return current;
  const before = moves.filter((move) => dayOf(move.at) <= asOf);
  if (before.length) return before[before.length - 1].to;
  if (moves.length && since && dayOf(since) <= asOf) return moves[0].from ?? undefined;
  return undefined;
}

/**
 * inventories: rows with sales (as the books read them); worksheet and books
 * for the year; moves: loadStatusMoves(); time: userTime().
 * Lines: [{ key, count, amount, uncertain, records }]. Records carry ids, the
 * day that matters and an amount; the app writes the words.
 */
function buildYearEndCheck({ year, inventories = [], worksheet, books, moves = { sales: new Map(), purchases: new Map() }, time }) {
  const thisYear = Number(time.today.slice(0, 4));
  const yearEnd = `${year}-12-31`;
  if (year > thisYear) return { year, state: 'future', as_of: null, lines: [] };
  const open = year === thisYear;
  const asOf = open ? time.today : yearEnd;
  const lines = new Map();
  const line = (key) => {
    if (!lines.has(key)) lines.set(key, { key, count: 0, total: ZERO, uncertain: 0, records: [] });
    return lines.get(key);
  };
  const add = (key, record, amount) => {
    const l = line(key);
    l.count += 1; l.total = l.total.plus(amount); l.records.push({ ...record, amount: money(amount) });
  };
  ['paid_no_date', 'paid_no_amount', 'delivered_no_date', 'unreviewed_expenses', 'duplicate_expenses', 'unpaid', 'paid_later', 'earlier_paid', 'inventory', 'preorders'].forEach(line);

  for (const raw of inventories) {
    const name = raw.product_name || 'Untitled item';
    for (const rawSale of raw.sales || []) {
      const sale = withExactFields(rawSale, MAPPINGS.sales);
      const saleDay = utcDay(sale.sale_date);
      if (saleDay > asOf) continue;
      const saleYear = Number(saleDay.slice(0, 4));
      const history = moves.sales.get(sale.id) || [];
      const atEnd = () => statusAt(asOf, { current: stepOf(sale), changedAt: sale.workflow_status_changed_at, moves: history, since: moves.since, dayOf: time.dayOf });
      if (!isRealizedSale(sale)) {
        // Cancelled, returned or disputed now. It only belongs here if that
        // happened after the year ended.
        if (open) continue;
        const ended = sale.cancelled_at || sale.voided_at || sale.returned_at || sale.disputed_at;
        if (ended && time.dayOf(ended) <= asOf) continue;
        if (!ended) {
          const then = atEnd();
          if (then === undefined) { if (saleYear === year) line('unpaid').uncertain += 1; continue; }
          if (EXCLUDED_FROM_FINANCIALS.includes(then)) continue;
        }
      }
      const record = { sale_id: sale.id, inventory_id: raw.id, name, sold: saleDay };
      const price = decimal(sale.unit_price || 0).times(Number(sale.quantity) || 0);
      const expected = exactExpectedPayout(rawSale);
      const received = hasAmount(sale.paid_amount) ? decimal(sale.paid_amount) : expected;
      const paidDay = sale.paid_at ? time.dayOf(sale.paid_at) : null;
      const paidNow = isRealizedSale(sale) ? payoutStatus(sale) !== 'unpaid' : Boolean(paidDay);

      if (paidDay && saleYear < year && Number(paidDay.slice(0, 4)) === year) add('earlier_paid', { ...record, paid: paidDay }, received);
      if (paidDay && saleYear === year && paidDay > yearEnd) add('paid_later', { ...record, paid: paidDay }, received);

      // No payment date on a sale paid now, or returned or disputed since:
      // only the history can say if it was paid by then.
      const neverPaid = !paidNow && (isRealizedSale(sale) || (stepOf(sale) === 'CANCELLED' && !history.length));
      if (paidDay ? paidDay > asOf : neverPaid) add('unpaid', { ...record, paid: paidDay }, price);
      else if (!paidDay && !open) {
        const then = atEnd();
        if (then === undefined) { if (saleYear === year) line('unpaid').uncertain += 1; }
        else if (then !== 'PAID') add('unpaid', { ...record, paid: null }, price);
      }

      if (!isRealizedSale(sale)) continue;
      const places = placeSale(sale, { moves: history, time });
      if (saleYear !== year) {
        // An older sale whose missing date could put it in this year.
        if (paidNow && !paidDay && places.payment.state === 'uncertain') add('paid_no_date', record, expected);
        if (places.delivery.state === 'uncertain') add('delivered_no_date', record, price);
        continue;
      }
      if (paidNow && !paidDay) add('paid_no_date', record, expected);
      if (paidNow && !hasAmount(sale.paid_amount)) add('paid_no_amount', { ...record, paid: paidDay }, expected);
      // Paid sales only matter here when the missing date could change the year.
      if (!sale.delivered_at && isDelivered(stepOf(sale))
        && (!paidNow || places.delivery.state === 'uncertain')) add('delivered_no_date', record, price);
    }

    const cancelled = isCancelledPurchase(raw);
    // Cancelled after the year ended, it was still on order that day.
    if (cancelled && !(raw.cancelled_at && time.dayOf(raw.cancelled_at) > asOf)) continue;
    const batch = batchFactsForForecast(raw);
    const held = cancelled ? 0 : heldAtYearEnd(batch, year);
    if (held > 0) {
      const l = line('inventory');
      l.count += held;
      l.records.push({ inventory_id: raw.id, name, units: held, amount: money(batch.unit.times(held)) });
    }
    if (utcDay(raw.purchase_date) <= asOf && !(raw.received_at && time.dayOf(raw.received_at) <= asOf)) {
      const then = open ? raw.receiving_status
        : statusAt(asOf, { current: raw.receiving_status, changedAt: raw.receiving_status_changed_at, moves: moves.purchases.get(raw.id), since: moves.since, dayOf: time.dayOf });
      // One already sold by then wasn't waiting to arrive.
      if (then === undefined) { if (held > 0) line('preorders').uncertain += 1; }
      else if (then === 'PRE_ORDER') add('preorders', { inventory_id: raw.id, name, units: batch.kept, bought: utcDay(raw.purchase_date) }, batch.taxCost);
    }
  }

  for (const row of worksheet.rows || []) {
    const expense = { expense_id: row.id, name: row.name, paid: row.tax_details?.paid_date || null };
    if (row.status === 'pending') add('unreviewed_expenses', expense, decimal(row.amount));
    if (row.possible_duplicate_of) add('duplicate_expenses', { ...expense, duplicate_of: row.possible_duplicate_of }, decimal(row.amount));
  }

  const stock = (n) => books.partIII.find((l) => l.line === n)?.amount ?? '0.00';
  const out = [...lines.values()].map(({ total, ...l }) => ({
    ...l,
    amount: l.key === 'inventory' ? stock('41') : money(total),
    ...(l.key === 'inventory' ? { start: stock('35') } : {}),
    records: l.records.sort((a, b) => String(a.sold || a.bought || a.paid || '').localeCompare(String(b.sold || b.bought || b.paid || '')) || a.name.localeCompare(b.name)),
  }));
  return { year, state: open ? 'open' : 'ended', as_of: asOf, zone: time.zone, lines: out };
}

module.exports = { buildYearEndCheck, statusAt };
