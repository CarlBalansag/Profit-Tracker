// What a credit card carries from reselling, worked out in one place for the
// Credit Card page, the AI tools, Cash Flow, the To-Do list and Settings.
//
// The tracker only knows reselling activity, so every figure here is about
// that, never the card's real bank balance. The one bank figure is a statement
// balance the user typed in (CardBill.statement_balance).
//
//   cardEntries()  every charge and credit on a card, one row each:
//                  purchases (tax, fees and inbound shipping included),
//                  expenses, shipping labels, and store refunds as credits
//   settleCard()   those rows sorted into statement cycles, with what each
//                  cycle's bill settled and what is still open
//
// The rules:
//   - A purchase is dated the day it was charged: card_charged_date when it has
//     one, else purchase_date. One not charged yet is in no cycle and no
//     balance; it is listed apart (uncharged) until it is (cardCharge.js).
//   - A cycle runs from the day after one close to the next close, both ends
//     included: anything dated on the closing day is on the statement that
//     closes that day. Without a close day cycles are calendar months.
//   - What isn't settled moves on to the next cycle; it is never dropped.
//   - A statement balance below the tracked charges means the rest wasn't on
//     that statement (it posted later), so the rest moves on too.
//   - Paying a statement in full, or marking it paid, settles what was on it.
//     Otherwise only payments marked reselling do: a mixed or unmarked payment
//     is reported apart, never split by a guess.
//     A paid mark settles only what was there the day it was made: a later
//     charge is still owed, and a later refund is a credit.
//   - A store refund before the due date pays an estimated statement down
//     first, as issuers do. It never changes a balance the user typed in: that
//     refund comes off the cycle it arrived in.
//   - Most people have old cycles they paid but never recorded. Until a card
//     has its first saved statement balance, payment or paid mark, a cycle
//     counts as paid once its due date passes ("assumed"). From that first
//     record on, nothing is assumed.
const { Decimal, decimal, countsAsPurchase, isRealizedSale, grossBatchCost } = require('./decimalFinance');
const { addDays, daysBetween, monthlyDates } = require('./cardDates');
const { chargeDate, isUncharged } = require('./cardCharge');
const { withExactList, MAPPINGS } = require('./decimalRead');

// A limit under this is far more likely a typo (5 for 5000) than a real limit.
const LOW_LIMIT = 100;

const zero = () => new Decimal(0);
const money = (value) => decimal(value).toDecimalPlaces(2).toNumber();
const isoDay = (date) => (typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : new Date(date).toISOString().slice(0, 10));
const sum = (list, pick = (x) => x.amount) => list.reduce((total, x) => total.plus(decimal(pick(x))), zero());
const known = (bill) => (bill?.statement_balance === null || bill?.statement_balance === undefined ? null : decimal(bill.statement_balance));

// Every charge (above 0) and credit (below 0) on every card, as
// Map(card id -> rows). Takes the rows as Prisma gives them, all of one user's.
function cardEntries({ inventories = [], sales = [], refunds = [], expenses = [] }) {
  const byCard = new Map();
  const add = (cardId, entry) => {
    if (!cardId || entry.amount.isZero()) return;
    if (!byCard.has(cardId)) byCard.set(cardId, []);
    byCard.get(cardId).push({ ...entry, date: isoDay(entry.date) });
  };
  // A cancelled order the store never charged for was never on the card.
  const purchases = new Map(inventories.filter(countsAsPurchase).map((inv) => [inv.id, inv]));
  for (const inv of purchases.values()) {
    if (isUncharged(inv)) continue;
    const parts = {
      items: decimal(inv.unit_purchase_cost || 0).times(Number(inv.qty_purchased) || 0),
      tax: decimal(inv.sales_tax || 0), fees: decimal(inv.fees || 0),
      shipping: decimal(inv.shipping_cost_inbound || 0), gift_card: decimal(inv.gift_card_amount || 0).negated(),
    };
    add(inv.payment_method_id, { kind: 'purchase', id: inv.id, inventory_id: inv.id, date: chargeDate(inv), name: inv.product_name, amount: grossBatchCost(inv), parts });
  }
  for (const e of expenses) add(e.payment_method_id, { kind: 'expense', id: e.id, date: e.date, name: e.name, amount: decimal(e.amount || 0) });
  // Only sales that count, the same rule as every sale-side total.
  for (const s of sales.filter(isRealizedSale)) {
    add(s.sale_shipping_payment_method_id, { kind: 'label', id: s.id, inventory_id: s.inventory_id, sale_id: s.id, date: s.sale_date, name: s.inventory?.product_name || 'Sale', amount: decimal(s.sale_shipping || 0) });
  }
  // A store refund goes back to the card that paid. A buyer refund (sale_id) is
  // money the user pays out, not a card credit.
  for (const r of refunds) {
    const inv = !r.sale_id && (purchases.get(r.inventory_id) || (r.inventory && countsAsPurchase(r.inventory) ? r.inventory : null));
    if (inv && decimal(r.amount || 0).greaterThan(0)) {
      add(inv.payment_method_id, { kind: 'refund', id: r.id, inventory_id: inv.id, date: r.date, name: inv.product_name, amount: decimal(r.amount).negated() });
    }
  }
  return byCard;
}

// The purchases the store hasn't charged yet, as Map(card id -> rows), oldest
// order first. Their date is the day they were ordered.
function unchargedPurchases(inventories) {
  const byCard = new Map();
  for (const inv of inventories.filter((i) => countsAsPurchase(i) && isUncharged(i) && i.payment_method_id)) {
    if (!byCard.has(inv.payment_method_id)) byCard.set(inv.payment_method_id, []);
    byCard.get(inv.payment_method_id).push({ inventory_id: inv.id, name: inv.product_name, date: isoDay(inv.purchase_date), amount: grossBatchCost(inv) });
  }
  for (const rows of byCard.values()) rows.sort((a, b) => a.date.localeCompare(b.date));
  return byCard;
}
const unchargedTotals = (rows = []) => ({ uncharged_reselling_total: money(sum(rows)), uncharged_count: rows.length });

// The last close before a due date by the card's usual days.
const usualClose = (card, dueDate) => monthlyDates(card.statement_close_day || 31, dueDate).previous;

// The closing date up to which payments are already inside the balance the
// user typed in, or null when that can't be known: no balance, no closing day,
// or a balance last saved before that date came (the statement closed earlier).
// saved_on is the day the balance was saved, in the user's time zone
// (withSavedDays).
const savedOn = (bill) => (known(bill) !== null && (bill.saved_on || bill.updated_at || bill.created_at) ? isoDay(bill.saved_on || bill.updated_at || bill.created_at) : null);

// Turns a saved moment into the user's own day: an evening in the US is already
// the next day in UTC. Required here, not above: notificationRun reads the To-Do
// list, which reads this file.
async function userDays(client, userId) {
  const { localNow, DEFAULTS } = require('./notificationRun');
  const settings = await client.notificationSettings.findUnique({ where: { user_id: userId }, select: { timezone: true } });
  return (date) => localNow(new Date(date), settings?.timezone || DEFAULTS.timezone).date;
}

// Bills as saved, plus the day each balance was saved. updated_at is that
// moment: other edits leave it alone (cardBillWrites.saveBill).
const withSavedDays = (bills, dayOf) => bills.map((b) => ({ ...b, saved_on: b.updated_at || b.created_at ? dayOf(b.updated_at || b.created_at) : null }));
function balanceCloseDate(card, dueDate, bill) {
  const saved = savedOn(bill);
  const close = bill?.statement_close_date || (card.statement_close_day ? usualClose(card, dueDate) : null);
  return saved && close && saved >= close ? close : null;
}

// A bill's payments, split into those its typed-in balance already has in it
// and those that count against that balance.
function splitPayments(card, dueDate, bill, payments) {
  const close = balanceCloseDate(card, dueDate, bill);
  return {
    before: payments.filter((p) => close !== null && p.date <= close),
    after: payments.filter((p) => close === null || p.date > close),
  };
}

// The card's closing dates from `from` to the first one after `today`. A
// closing date saved on a bill replaces the usual one for that statement, so
// every day is in exactly one cycle.
function cardCalendar(card, bills, from, today) {
  const saved = bills.filter((b) => b.statement_close_date).sort((a, b) => a.due_date.localeCompare(b.due_date));
  const closeDay = card.statement_close_day || Number(saved.at(-1)?.statement_close_date.slice(8)) || 31;
  const special = new Map();
  for (const bill of bills) {
    const usual = monthlyDates(closeDay, bill.due_date).previous;
    const typed = savedOn(bill);
    if (bill.statement_close_date) special.set(bill.due_date, bill.statement_close_date);
    // A balance typed in before the usual day: that statement closed early.
    else if (typed && typed < usual && typed > monthlyDates(closeDay, usual).previous) special.set(bill.due_date, typed);
  }
  let closes = [];
  const start = [from, ...special.values()].sort()[0];
  for (let day = monthlyDates(closeDay, start).next; ; day = monthlyDates(closeDay, addDays(day, 1)).next) {
    closes.push(day);
    if (day > addDays(today, 62)) break;
  }
  const own = [...new Set(special.values())];
  closes = [...closes.filter((day) => !own.some((c) => Math.abs(daysBetween(c, day)) <= 15)), ...own].sort();
  // A balance typed in for a closing date still ahead: that statement is known,
  // so the open cycle is the one after it.
  const stated = bills.filter((b) => known(b) !== null).map((b) => special.get(b.due_date));
  // A calendar month standing in for a statement stays open through its last day.
  const ended = (day) => (card.statement_close_day || saved.length ? day <= today : day < today);
  closes = closes.slice(0, closes.findIndex((day) => !ended(day) && !stated.includes(day)) + 1);
  const first = monthlyDates(closeDay, closes[0]).previous;
  const cycles = closes.map((end, i) => ({ start: addDays(i ? closes[i - 1] : first, 1), end }));
  const indexOf = (day) => {
    const i = cycles.findIndex((c) => day <= c.end);
    return i < 0 ? cycles.length - 1 : i;
  };
  // The statement a due date pays: the last close before it.
  const indexForDue = (dueDate) => {
    if (special.has(dueDate)) return indexOf(special.get(dueDate));
    let found = 0;
    cycles.forEach((c, i) => { if (c.end < dueDate) found = i; });
    return found;
  };
  return { cycles, indexOf, indexForDue };
}

// One card's cycles, oldest first, and what is open today.
//   entries  its rows from cardEntries (one dated after today is left out)
//   bills    its CardBill rows; payments its CardPayment rows
//   marks    the due dates marked paid on the To-Do list, with the day each was
//            marked (Map), or without (Set)
function settleCard({ card, entries = [], bills = [], payments = [], marks = new Set(), today }) {
  const rows = entries.filter((e) => e.date <= today).sort((a, b) => a.date.localeCompare(b.date));
  const dueDates = [...new Set([...bills, ...payments].map((r) => r.due_date).concat([...marks.keys()]))].sort();
  // Always at least the last closed cycle, even on a card with nothing on it.
  const from = [rows[0]?.date, dueDates[0] && usualClose(card, dueDates[0]), usualClose(card, today)].filter(Boolean).sort()[0];
  const { cycles: ranges, indexOf, indexForDue } = cardCalendar(card, bills, from, today);
  const dueAfter = (end) => (card.due_day ? monthlyDates(card.due_day, addDays(end, 1)).next : null);

  const cycles = ranges.map(({ start, end }) => ({ start, end, due_date: dueAfter(end), rows: [], payments: [], bill: null, marked: false, marked_on: '', recorded: false }));
  rows.forEach((row) => cycles[indexOf(row.date)].rows.push(row));
  for (const dueDate of dueDates) {
    const cycle = cycles[indexForDue(dueDate)];
    const bill = bills.find((b) => b.due_date === dueDate) || null;
    const own = payments.filter((p) => p.due_date === dueDate);
    const { before, after } = splitPayments(card, dueDate, bill, own);
    cycle.due_date = dueDate;
    if (known(bill) !== null || !cycle.bill) cycle.bill = bill || cycle.bill;
    cycle.payments.push(...own.map((p) => ({ ...p, in_statement: before.includes(p) })));
    cycle.before = [...(cycle.before || []), ...before];
    cycle.after = [...(cycle.after || []), ...after];
    if (marks.has(dueDate)) {
      cycle.marked = true;
      cycle.marked_on = [cycle.marked_on, marks.get?.(dueDate) || '9999-12-31'].sort()[1];
    }
    cycle.recorded = cycle.recorded || known(bill) !== null || own.length > 0 || marks.has(dueDate);
  }
  const firstRecord = cycles.findIndex((c) => c.recorded);

  let carry = zero(); // above 0: still owed from before; below 0: a credit
  let unallocated = zero();
  let statementUnpaid = zero();
  cycles.forEach((cycle, i) => {
    const open = i === cycles.length - 1;
    const balance = known(cycle.bill);
    const paidNow = cycle.after || [];
    const resellingPaid = sum((cycle.payments).filter((p) => p.allocation === 'reselling'));
    const charges = sum(cycle.rows.filter((r) => r.amount.greaterThan(0)));
    const credits = sum(cycle.rows.filter((r) => r.amount.lessThan(0))).negated();
    const usedBefore = cycle.creditUsed || zero();
    const total = carry.plus(charges).minus(credits.minus(usedBefore));
    Object.assign(cycle, { state: open ? 'open' : 'closed', carried_in: carry, charges, credits, credit_used_before: usedBefore });

    // Payments nobody said were reselling or personal.
    const unsaid = (list) => sum(list.filter((p) => p.allocation !== 'reselling' && p.allocation !== 'personal'));
    // What was on the cycle the day it was marked paid.
    const markedAmount = () => Decimal.max(0, carry.plus(usedBefore).plus(sum(cycle.rows.filter((r) => r.date <= cycle.marked_on))));

    if (open) {
      // The mark already settled what a payment before it paid.
      unallocated = unallocated.plus(unsaid(cycle.payments.filter((p) => !cycle.marked || p.date > cycle.marked_on)));
      const byMark = cycle.marked ? markedAmount() : zero();
      const settled = Decimal.max(resellingPaid, byMark);
      const by = byMark.greaterThan(resellingPaid) ? 'marked' : 'payments';
      Object.assign(cycle, { settled, settled_by: settled.isZero() ? null : by, left: total.minus(settled) });
      return;
    }

    let amount = Decimal.max(0, total);
    const credit = Decimal.min(0, total);
    let excess = zero();
    let settled;
    let by;
    let over = zero();
    if (balance !== null) {
      const billed = Decimal.max(0, balance);
      const onIt = Decimal.min(amount, billed.plus(sum(cycle.before || [])));
      excess = amount.minus(onIt);
      amount = onIt;
      const paid = sum(paidNow);
      // Marked before it closed: only what was there that day (see below).
      const early = cycle.marked && cycle.marked_on < cycle.end ? markedAmount() : null;
      if ((cycle.marked && early === null) || paid.greaterThanOrEqualTo(balance)) {
        settled = amount;
        by = paid.greaterThanOrEqualTo(balance) ? 'payments' : 'marked';
        // Reselling money beyond the whole statement is a credit on the card.
        over = Decimal.min(Decimal.max(0, paid.minus(billed)), sum(paidNow.filter((p) => p.allocation === 'reselling')));
      } else {
        // Never more left than what is left of the statement itself.
        const left = Decimal.min(amount.minus(Decimal.min(amount, Decimal.max(resellingPaid, early || 0))), balance.minus(paid));
        settled = amount.minus(left);
        by = settled.isZero() ? null : early?.greaterThan(resellingPaid) ? 'marked' : 'payments';
        // Less the part that had to be reselling for the statement to be this low.
        const beyond = settled.minus(Decimal.min(amount, resellingPaid));
        unallocated = unallocated.plus(Decimal.max(0, unsaid(paidNow).minus(beyond)));
      }
    } else {
      // Refunds that came by the due date paid this statement down.
      const next = cycles[i + 1];
      // One that came after it was marked paid is a credit instead.
      const until = [cycle.due_date, cycle.marked ? cycle.marked_on : cycle.due_date].sort()[0];
      const arrived = cycle.due_date ? sum(next.rows.filter((r) => r.amount.lessThan(0) && r.date <= until)).negated() : zero();
      next.creditUsed = Decimal.min(amount, arrived);
      amount = amount.minus(next.creditUsed);
      cycle.refundedAfter = next.creditUsed;
      const assumed = (firstRecord < 0 || i < firstRecord) && (!cycle.due_date || cycle.due_date < today);
      if (cycle.marked) {
        const byMark = cycle.marked_on >= cycle.end ? amount : markedAmount();
        const paidUp = Decimal.max(byMark, resellingPaid);
        settled = Decimal.min(amount, paidUp);
        over = paidUp.minus(settled);
        by = 'marked';
      } else if (assumed) {
        settled = amount;
        by = 'assumed';
      } else {
        settled = Decimal.min(amount, resellingPaid);
        over = resellingPaid.minus(settled);
        by = resellingPaid.isZero() ? null : 'payments';
        unallocated = unallocated.plus(unsaid(cycle.payments));
      }
    }
    const left = amount.minus(settled);
    Object.assign(cycle, { amount, excess, settled, settled_by: amount.isZero() && settled.isZero() ? null : by, left, over });
    const isLast = i === cycles.length - 2;
    if (isLast) statementUnpaid = left;
    // The last statement's unpaid part is shown as that, not inside the open cycle.
    carry = credit.plus(excess).minus(over).plus(isLast ? zero() : left);
  });

  const current = cycles.at(-1);
  return {
    cycles,
    last: cycles.length > 1 ? cycles.at(-2) : null,
    current,
    statementUnpaid,
    openCycle: current.left,
    running: statementUnpaid.plus(current.left),
    unallocated,
    tracked: firstRecord >= 0,
  };
}

// How much of the limit the reselling balance uses. No limit, or one so small
// it must be a typo, gives no percentage instead of a misleading one.
function limitUse(limit, balance) {
  const value = Number(limit) || 0;
  if (value <= 0) return { limit_status: 'none', limit_left: null, utilization_pct: null };
  if (value < LOW_LIMIT) return { limit_status: 'check', limit_left: null, utilization_pct: null };
  return {
    limit_status: 'ok',
    limit_left: money(decimal(value).minus(balance)),
    utilization_pct: money(Decimal.max(0, decimal(balance)).div(value).times(100)),
  };
}

// Whether a cycle's paid mark covers its whole statement: not when it was made
// before the close and more was charged since.
const markCovers = (cycle) => cycle.marked && !(cycle.marked_on < cycle.end && cycle.left.greaterThan(0));

// The short version every surface shows for one card.
function cardSummary(card, settled) {
  const { current, last, running, unallocated, tracked } = settled;
  // The statement the user typed in: the last one, else an older one still owed.
  const owes = (c) => known(c.bill) !== null && !markCovers(c) && sum(c.after || []).lessThan(known(c.bill));
  const typed = settled.cycles.filter((c) => c.bill && known(c.bill) !== null);
  const shown = typed.at(-1) === last ? last : typed.filter(owes).at(-1);
  const paid = shown && sum(shown.after || []);
  return {
    // null until a statement balance is entered: never a made-up $0.
    statement: shown ? {
      due_date: shown.bill.due_date, close_date: shown.end, balance: money(known(shown.bill)), amount_paid: money(paid),
      remaining_due: money(known(shown.bill).minus(paid)), paid: !owes(shown),
    } : null,
    // A refund that paid the last statement down is counted there, not here.
    current_cycle: { start_date: current.start, end_date: current.end, reselling_spend: money(current.charges.minus(current.credits).plus(current.credit_used_before)) },
    // The last closed cycle's tracked part still unpaid, and when it is due.
    last_cycle: last ? { start_date: last.start, end_date: last.end, due_date: last.due_date, reselling_unpaid: money(last.left) } : null,
    est_reselling_balance: money(running),
    // Ordered but not charged by the store yet: in none of the figures above.
    ...unchargedTotals(settled.uncharged),
    unallocated_payments: money(unallocated),
    // Whether older cycles are still taken as paid (nothing recorded yet).
    assumes_past_paid: !tracked,
    ...limitUse(card.credit_limit, running),
  };
}

// The itemized version, newest cycle first, for View details.
function presentCycles(settled, accounts = new Map()) {
  return settled.cycles.map((c) => ({
    start_date: c.start, end_date: c.end, due_date: c.due_date, state: c.state,
    carried_in: money(c.carried_in), charges: money(c.charges), credits: money(c.credits),
    credit_used_before: money(c.credit_used_before),
    statement_balance: c.bill && known(c.bill) !== null ? money(known(c.bill)) : null,
    // Charges the entered balance was too low to hold, and store refunds that
    // came after the close and paid this statement down.
    moved_on: money(c.excess || 0), refunded_after: money(c.refundedAfter || 0), settled: money(c.settled), settled_by: c.settled_by, left: money(c.left),
    rows: c.rows.map((r) => ({
      kind: r.kind, id: r.id, inventory_id: r.inventory_id || null, sale_id: r.sale_id || null, date: r.date, name: r.name, amount: money(r.amount),
      ...(r.parts ? { parts: Object.fromEntries(Object.entries(r.parts).filter(([, v]) => !v.isZero()).map(([k, v]) => [k, money(v)])) } : {}),
    })),
    payments: c.payments.map((p) => ({
      id: p.id, amount: money(p.amount), date: p.date, due_date: p.due_date, allocation: p.allocation || null,
      paid_from_account: accounts.get(p.paid_from_id) || p.paid_from_label || null, in_statement: p.in_statement,
    })),
  })).filter((c) => c.state === 'open' || c.rows.length || c.payments.length || c.statement_balance !== null || c.settled || c.left).reverse();
}

// One card's full ledger, or null when it isn't this user's credit card.
async function cardLedger(prisma, userId, cardId, today) {
  const methods = await prisma.paymentMethod.findMany({ where: { user_id: userId } });
  const card = methods.find((m) => m.id === cardId && m.type === 'Credit');
  if (!card) return null;
  const settled = (await settleCards(prisma, userId, today, { cards: [card], card: card.id })).get(card.id);
  return { today, card: { id: card.id, name: card.name, last4: card.last4 || null }, summary: cardSummary(card, settled), cycles: presentCycles(settled, new Map(methods.map((m) => [m.id, m.name]))),
    uncharged: (settled.uncharged || []).map((r) => ({ ...r, amount: money(r.amount) })) };
}

const marksByCard = (states, dayOf) => {
  const found = new Map();
  for (const { key, updated_at } of states) {
    const [, id, due] = /^card-due:(.+):(\d{4}-\d{2}-\d{2})$/.exec(key) || [];
    if (id) found.set(id, (found.get(id) || new Map()).set(due, updated_at ? dayOf(updated_at) : null));
  }
  return found;
};

// The bills, payments and paid marks of a user, ready for settleCard.
async function loadRecords(prisma, userId) {
  const mine = { where: { user_id: userId } };
  const [saved, payments, states, dayOf] = await Promise.all([
    prisma.cardBill.findMany(mine),
    prisma.cardPayment.findMany({ ...mine, orderBy: [{ date: 'asc' }, { created_at: 'asc' }] }),
    prisma.todoState.findMany({ where: { user_id: userId, state: 'done', key: { startsWith: 'card-due:' } }, select: { key: true, updated_at: true } }),
    userDays(prisma, userId),
  ]);
  const bills = withSavedDays(saved, dayOf);
  const marks = marksByCard(states, dayOf);
  return (cardId) => ({
    bills: bills.filter((b) => b.payment_method_id === cardId),
    payments: payments.filter((p) => p.payment_method_id === cardId),
    marks: marks.get(cardId) || new Map(),
  });
}

const columns = (...names) => Object.fromEntries(names.map((n) => [n, true]));
const PURCHASE_COLUMNS = columns('id', 'payment_method_id', 'purchase_date', 'product_name', 'qty_purchased', 'cancel_kind', 'cancelled_at', 'status', 'receiving_status',
  'not_charged_yet', 'card_charged_date', 'receiving_status_changed_at', 'tracking_number',
  'unit_purchase_cost', 'sales_tax', 'fees', 'shipping_cost_inbound', 'gift_card_amount',
  'unit_purchase_cost_decimal', 'sales_tax_decimal', 'fees_decimal', 'shipping_cost_inbound_decimal', 'gift_card_amount_decimal');
const LABEL_COLUMNS = {
  ...columns('id', 'inventory_id', 'sale_date', 'sale_shipping_payment_method_id', 'sale_shipping', 'sale_shipping_decimal', 'status', 'workflow_status'),
  inventory: { select: { product_name: true } },
};

// Every credit card of a user, settled as of today: Map(card id -> settleCard).
async function settleCards(prisma, userId, today, { cards = null, card = null } = {}) {
  const on = card || { not: null };
  // Only the columns the math needs: this reads every purchase ever put on a card.
  const [all, inventories, sales, expenses, refunds, recordsOf] = await Promise.all([
    cards || prisma.paymentMethod.findMany({ where: { user_id: userId, type: 'Credit' } }),
    prisma.inventory.findMany({ where: { user_id: userId, payment_method_id: on }, select: PURCHASE_COLUMNS }),
    prisma.sales.findMany({ where: { inventory: { user_id: userId }, sale_shipping_payment_method_id: on }, select: LABEL_COLUMNS }),
    prisma.expense.findMany({ where: { user_id: userId, payment_method_id: on }, select: { id: true, name: true, date: true, payment_method_id: true, amount: true, amount_decimal: true } }),
    prisma.refund.findMany({ where: { user_id: userId, inventory: { user_id: userId, payment_method_id: on } }, select: { id: true, inventory_id: true, sale_id: true, amount: true, date: true } }),
    loadRecords(prisma, userId),
  ]);
  const purchases = withExactList(inventories, MAPPINGS.inventory);
  const uncharged = unchargedPurchases(purchases);
  const entries = cardEntries({
    inventories: purchases, sales: withExactList(sales, MAPPINGS.sales),
    expenses: withExactList(expenses, MAPPINGS.expense), refunds,
  });
  return new Map(all.filter((c) => !card || c.id === card)
    .map((c) => [c.id, { ...settleCard({ card: c, entries: entries.get(c.id), ...recordsOf(c.id), today }), uncharged: uncharged.get(c.id) || [] }]));
}

module.exports = {
  LOW_LIMIT, cardLedger, cardEntries, cardCalendar, settleCard, settleCards, loadRecords, cardSummary, presentCycles, limitUse, markCovers, splitPayments, userDays, unchargedTotals, usualClose, withSavedDays,
};
