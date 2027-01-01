// Card bills: the reading side, shared by the MCP tools (list_card_bills,
// record_card_payment, set_card_bill) and the Credit Card page
// (routes/creditcard.js), so both always show the same numbers. The writes are
// in cardBillWrites.js.
//
// A bill is one card and one due date (YYYY-MM-DD), the same pair the To-Do key
// "card-due:<card id>:<due date>" uses, so no bill has to exist as a row:
//   CardBill     what the statement said (balance, minimum), once told
//   CardPayment  each payment made towards that due date
//   TodoState    the bill marked paid by hand (mark_card_bill_paid, the app)
// Whether it is unpaid, partial or paid is worked out from those three on every
// read and never stored, so they can't disagree.
const { Decimal, decimal } = require('./money');
const { addDays, monthlyDates } = require('./cardDates');
const { cardCalendar, markCovers, settleCards, splitPayments, unchargedTotals, userDays, usualClose, withSavedDays } = require('./cardLedger');
const { computeCardWindows } = require('./cardNetToPay');

const RECENT_DAYS = 31;
// As long as the To-Do list keeps a missed bill up (todos.js cardOverdueShown).
const MISSED_SHOWN_DAYS = 5;

const money = (value) => (value === null || value === undefined ? null : decimal(value).toDecimalPlaces(2).toNumber());
const sumOf = (payments) => payments.reduce((sum, p) => sum.plus(decimal(p.amount)), decimal(0));
const knownBalance = (bill) => (bill?.statement_balance === null || bill?.statement_balance === undefined ? null : decimal(bill.statement_balance));
const billKey = (cardId, dueDate) => `card-due:${cardId}:${dueDate}`;
const badRequest = (message) => Object.assign(new Error(message), { toolError: true, status: 400 });

function ordinal(n) {
  const rest = n % 100;
  if (rest >= 11 && rest <= 13) return `${n}th`;
  return `${n}${{ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th'}`;
}

// The due date a caller means: the one given, checked against the card's due
// day (the month's last day when it is short), else the next one from `from`.
function resolveDueDate(card, dueDate, { today, from = today, recorded = false }) {
  // Already has a payment or balance (the due day may have changed since).
  if (dueDate && recorded) return dueDate;
  if (!card.due_day) throw badRequest(`${card.name} has no due day set. Add one first (update_payment_method, or Settings > Data Setup).`);
  if (!dueDate) return monthlyDates(card.due_day, from).next;
  const [y, m, d] = dueDate.split('-').map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  if (d !== Math.min(card.due_day, lastDay)) {
    throw badRequest(`${card.name} is due on the ${ordinal(card.due_day)} of each month; ${dueDate} is not one of its due dates.`);
  }
  const next = monthlyDates(card.due_day, today).next;
  if (dueDate > next) throw badRequest(`That bill isn't due yet. The next one is due ${next}.`);
  return dueDate;
}

// The day the statement a due date pays closed: the date saved on the bill, else
// the card's last usual close before it.
const statementEnd = (card, dueDate, closeDate = null) => closeDate || usualClose(card, dueDate);

// The days on that statement, from the same calendar the running balance uses
// (cardLedger.js), so no charge is on two bills. bills: the card's saved ones.
function billCycle(card, bills, dueDate) {
  const calendar = cardCalendar(card, bills, usualClose(card, dueDate), dueDate);
  return calendar.cycles[calendar.indexForDue(dueDate)];
}

// A card whose due day changed can have this statement saved under its old due
// date. That date, so the statement never gets a second, blank bill; null when
// there is none. saved: the card's own bills and payments.
function sameStatementDue(card, dueDate, saved) {
  if (saved.some((s) => s.due_date === dueDate)) return null;
  const end = statementEnd(card, dueDate);
  return saved.find((s) => statementEnd(card, s.due_date, s.statement_close_date) === end)?.due_date || null;
}

// The same, read from the database for a write that names no due date.
async function savedDueDate(tx, card, dueDate) {
  const own = { where: { user_id: card.user_id, payment_method_id: card.id } };
  const saved = [...await tx.cardBill.findMany(own), ...await tx.cardPayment.findMany(own)];
  return sameStatementDue(card, dueDate, saved) || dueDate;
}

function billState({ balance, paid, marked }) {
  if (marked || (balance !== null && paid.greaterThanOrEqualTo(balance))) return 'paid';
  return paid.greaterThan(0) ? 'partial' : 'unpaid';
}

// A bill nobody recorded anything on, said the way the card's ledger says it:
// nothing_owed when no reselling is on it (personal charges aren't tracked, so
// never "nothing due"), assumed_paid when the ledger takes it as paid. Just
// after the due date it stays unpaid, like the To-Do list's missed bill.
function untouchedStatus({ dueDate, today, reselling, settled }) {
  const none = settled
    ? (settled.state === 'open' ? settled.left : settled.amount).lessThanOrEqualTo(0)
    : !reselling.net && !reselling.spend;
  if (none) return 'nothing_owed';
  return settled?.settled_by === 'assumed' && dueDate < addDays(today, -MISSED_SHOWN_DAYS) ? 'assumed_paid' : 'unpaid';
}

const presentPayment = (p, paidFrom) => ({
  id: p.id, amount: money(p.amount), date: p.date, paid_from_account: paidFrom ?? p.paid_from?.name ?? p.paid_from_label ?? null,
  allocation: p.allocation || null, external_id: p.external_id || null, notes: p.notes || null,
});

function presentBill(card, dueDate, { today, bill, payments, marked, reselling = { net: 0 }, cycle, settled = null }) {
  // A payment made by the closing date is already inside the balance the
  // statement shows, so it never comes off that balance a second time.
  const { before, after } = splitPayments(card, dueDate, bill, payments);
  const paid = sumOf(after);
  const paidBefore = sumOf(before);
  const balance = knownBalance(bill);
  // Only what was said to be reselling counts as reselling: a mixed or
  // unmarked payment is reported apart, never split by a guess.
  const resellingPaid = sumOf(after.filter((p) => p.allocation === 'reselling'));
  // The cycle's own charges, plus what came onto this statement from earlier
  // ones, less refunds that paid it down after it closed (cardLedger.js).
  const net = decimal(reselling.net).plus(settled ? settled.carried_in.plus(settled.credit_used_before).minus(settled.refundedAfter || 0) : 0);
  const resellingLeft = net.minus(sumOf(payments.filter((p) => p.allocation === 'reselling')));
  const personalPaid = sumOf(after.filter((p) => p.allocation === 'personal'));
  // Charges the statement was too low to hold: they are on the next one.
  const movedOn = decimal(settled?.excess || 0);
  const remaining = balance === null ? null : balance.minus(paid);
  const covers = marked && !(settled?.marked && !markCovers(settled));
  const state = billState({ balance, paid, marked: covers });
  const untouched = state === 'unpaid' && balance === null && !marked && !payments.length;
  const status = untouched ? untouchedStatus({ dueDate, today, reselling, settled }) : state;
  return {
    payment_method_id: card.id,
    card_name: card.name,
    last4: card.last4 || null,
    due_date: dueDate,
    statement_close_date: bill?.statement_close_date || (card.statement_close_day ? cycle.end : null),
    statement_balance: money(balance),
    minimum_due: money(bill?.minimum_due),
    reselling_net_to_pay: money(net),
    reselling_period: { start_date: cycle.start, end_date: cycle.end },
    reselling_paid: money(resellingPaid),
    // Never more than what is left of the whole bill.
    reselling_remaining: ['paid', 'assumed_paid'].includes(status) ? 0 : money(Decimal.max(0, Decimal.min(resellingLeft, remaining ?? resellingLeft, marked && settled ? settled.left : resellingLeft))),
    // What to pay to clear the reselling charges: the cashback used for losses
    // lowers reselling_remaining, but the card still charged that money.
    reselling_to_settle: status === 'paid' ? 0 : settled ? money(Decimal.max(0, settled.settled_by === 'assumed' ? settled.amount : settled.left)) : null,
    reselling_moved_on: money(movedOn),
    personal_paid: money(personalPaid),
    unallocated_paid: money(paid.minus(resellingPaid).minus(personalPaid)),
    personal_remainder: balance === null ? null : money(Decimal.max(0, balance.plus(paidBefore).minus(net))),
    amount_paid: money(paid),
    paid_before_close: money(paidBefore),
    // Below zero is a credit on the card.
    remaining_due: money(remaining),
    status,
    marked_paid_in_todo: marked,
    ...(status === 'paid' && remaining?.greaterThan(0) ? { note: 'Marked paid by hand. The payments recorded here don\'t cover the whole statement balance.' } : {}),
    notes: bill?.notes || null,
    payments: payments.map((p) => ({ ...presentPayment(p), in_statement_balance: before.includes(p) })),
  };
}

// What is saved about one bill: its row, its payments and its To-Do mark.
async function loadBill(client, card, dueDate) {
  const own = { user_id: card.user_id, payment_method_id: card.id, due_date: dueDate };
  const [saved, payments, state, dayOf] = await Promise.all([
    client.cardBill.findFirst({ where: own }),
    client.cardPayment.findMany({ where: own, include: { paid_from: { select: { name: true } } }, orderBy: [{ date: 'asc' }, { created_at: 'asc' }] }),
    client.todoState.findFirst({ where: { user_id: card.user_id, key: billKey(card.id, dueDate) } }),
    userDays(client, card.user_id),
  ]);
  const bill = saved && withSavedDays([saved], dayOf)[0];
  return { bill, payments, state, counted: splitPayments(card, dueDate, bill, payments).after };
}

// Whether the payments alone cover the bill, whatever its To-Do mark says.
const isCovered = ({ bill, counted }) => billState({ balance: knownBalance(bill), paid: sumOf(counted), marked: false }) === 'paid';

// One bill exactly as list_card_bills shows it, for the answer to a write.
async function describeBill(client, card, dueDate, today) {
  const { bill, payments, state } = await loadBill(client, card, dueDate);
  const own = await client.cardBill.findMany({ where: { user_id: card.user_id, payment_method_id: card.id } });
  const cycle = billCycle(card, withSavedDays(own, await userDays(client, card.user_id)), dueDate);
  const [[nets], ledgers] = await Promise.all([computeCardWindows(client, card.user_id, [cycle]), settleCards(client, card.user_id, today, { cards: [card], card: card.id })]);
  const settled = ledgers.get(card.id).cycles.find((c) => c.due_date === dueDate);
  return presentBill(card, dueDate, { today, bill, payments, marked: state?.state === 'done', reselling: nets.get(card.id), cycle, settled });
}

// All the listed bills together. One card's credit never pays another card's
// bill, so credits are kept apart, and a bill marked paid by hand owes nothing.
// repeated: reselling charges two listed bills both show, because the later
// statement carries what the earlier one left. They count once.
function billTotals(rows, repeated = { net: 0, left: 0 }) {
  const add = (list, pick) => list.reduce((sum, row) => sum.plus(decimal(pick(row) ?? 0)), decimal(0));
  const known = rows.filter((r) => r.statement_balance !== null);
  const owing = known.filter((r) => r.statement_balance > 0);
  const billed = add(owing, (r) => r.statement_balance);
  const left = add(owing.filter((r) => r.status !== 'paid'), (r) => r.remaining_due);
  const count = (status) => rows.filter((r) => r.status === status).length;
  return {
    total_statement_balance: money(billed),
    total_credits: money(add(known.filter((r) => r.statement_balance < 0), (r) => -r.statement_balance)),
    total_reselling_net_to_pay: money(add(rows.filter((r) => r.reselling_net_to_pay > 0), (r) => r.reselling_net_to_pay).minus(repeated.net)),
    total_reselling_remaining: money(add(rows, (r) => r.reselling_remaining).minus(repeated.left)),
    total_amount_paid: money(add(rows, (r) => r.amount_paid)),
    total_remaining_due: money(left),
    // Rounded down, so it says 100 only when nothing is left.
    percent_paid: billed.greaterThan(0) ? billed.minus(left).div(billed).times(100).floor().toNumber() : null,
    count_unpaid: count('unpaid'), count_partial: count('partial'), count_paid: count('paid'), count_assumed_paid: count('assumed_paid'), count_nothing_owed: count('nothing_owed'), count_unconfigured: count('unconfigured'),
    count_without_balance: rows.length - known.length,
  };
}

// What is left on each bill due from `from` on whose balance is known, by
// To-Do key, for the To-Do list. statement_end says which statement it is.
async function openAmounts(prisma, userId, from, cards) {
  const where = { user_id: userId, due_date: { gte: from } };
  const [saved, payments, dayOf] = await Promise.all([prisma.cardBill.findMany({ where }), prisma.cardPayment.findMany({ where }), userDays(prisma, userId)]);
  const bills = withSavedDays(saved, dayOf);
  const found = new Map();
  for (const bill of bills) {
    const balance = knownBalance(bill);
    const card = cards.find((c) => c.id === bill.payment_method_id);
    if (balance === null || !card) continue;
    const own = payments.filter((p) => p.payment_method_id === bill.payment_method_id && p.due_date === bill.due_date);
    const paid = sumOf(splitPayments(card, bill.due_date, bill, own).after);
    found.set(billKey(bill.payment_method_id, bill.due_date), {
      statement_balance: money(balance), amount_paid: money(paid), remaining_due: money(balance.minus(paid)),
      statement_end: statementEnd(card, bill.due_date, bill.statement_close_date),
    });
  }
  return found;
}

// No due date set and nothing recorded: listed all the same, so no card is
// left out without a word.
const unconfiguredRow = (card) => ({
  payment_method_id: card.id, card_name: card.name, last4: card.last4 || null,
  due_date: null, statement_close_date: null, statement_balance: null, minimum_due: null,
  reselling_net_to_pay: null, reselling_period: null, reselling_paid: 0, reselling_remaining: null, reselling_to_settle: null, reselling_moved_on: 0,
  personal_paid: 0, unallocated_paid: 0, personal_remainder: null, amount_paid: 0, paid_before_close: 0, remaining_due: null,
  status: 'unconfigured', marked_paid_in_todo: false, notes: null, payments: [],
});

// A card by exact name or last 4, or (partial: true) every card either is part of.
function matchCards(cards, text, { partial = false } = {}) {
  const term = String(text || '').trim().toLowerCase();
  const exact = cards.filter((c) => c.name.toLowerCase() === term || (c.last4 && c.last4 === term));
  if (exact.length || !partial) return exact;
  return cards.filter((c) => c.name.toLowerCase().includes(term) || (c.last4 && c.last4.includes(term)));
}

async function listCardBills(prisma, userId, { today, month = null, includePaid = true, card = null }) {
  const mine = { where: { user_id: userId } };
  const [allCards, saved, payments, states, dayOf] = await Promise.all([
    prisma.paymentMethod.findMany({ where: { user_id: userId, type: 'Credit' }, orderBy: { name: 'asc' } }),
    prisma.cardBill.findMany(mine),
    prisma.cardPayment.findMany({ ...mine, include: { paid_from: { select: { name: true } } }, orderBy: [{ date: 'asc' }, { created_at: 'asc' }] }),
    prisma.todoState.findMany({ where: { user_id: userId, state: 'done', key: { startsWith: 'card-due:' } }, select: { key: true } }),
    userDays(prisma, userId),
  ]);
  const bills = withSavedDays(saved, dayOf);
  const cards = card ? matchCards(allCards, card, { partial: true }) : allCards;
  if (card && !cards.length) throw badRequest(`No credit card matches "${card}". Existing cards: ${allCards.map((c) => c.name).join(', ') || '(none set up yet)'}`);
  const done = new Set(states.map((s) => s.key));

  const ledgers = cards.length ? await settleCards(prisma, userId, today, { cards }) : new Map();
  const settledFor = (pm, dueDate) => ledgers.get(pm.id).cycles.find((c) => c.due_date === dueDate);

  const found = [];
  const unconfigured = [];
  for (const pm of cards) {
    const own = { bills: bills.filter((b) => b.payment_method_id === pm.id), payments: payments.filter((p) => p.payment_method_id === pm.id) };
    const recorded = new Set([...own.bills, ...own.payments].map((r) => r.due_date));
    const near = pm.due_day ? monthlyDates(pm.due_day, today) : { next: null, previous: null };
    if (!pm.due_day && !recorded.size) { unconfigured.push(pm); continue; }
    const dates = new Set(recorded);
    const usual = [];
    if (month) {
      if (pm.due_day) usual.push(monthlyDates(pm.due_day, `${month}-01`).next);
    } else {
      usual.push(...[near.next, near.previous].filter(Boolean));
    }
    usual.filter((d) => !sameStatementDue(pm, d, [...own.bills, ...own.payments])).forEach((d) => dates.add(d));
    for (const dueDate of dates) {
      const bill = own.bills.find((b) => b.due_date === dueDate) || null;
      const facts = {
        bill,
        payments: own.payments.filter((p) => p.due_date === dueDate),
        marked: done.has(billKey(pm.id, dueDate)),
        cycle: billCycle(pm, own.bills, dueDate),
      };
      const status = presentBill(pm, dueDate, { today, ...facts, settled: settledFor(pm, dueDate) }).status;
      const lastTouched = [dueDate, ...facts.payments.map((p) => p.date)].sort().pop();
      const recent = lastTouched >= addDays(today, -RECENT_DAYS);
      // Without a balance a bill can never be known to be covered, so it drops
      // off in time like a paid one instead of staying open for good.
      const knownOpen = knownBalance(bill) !== null;
      if (!includePaid && status === 'paid') continue;
      if (month ? !dueDate.startsWith(month) : dueDate !== near.next && !(status === 'paid'
        ? recent
        : knownOpen || (recorded.has(dueDate) && recent) || dueDate >= addDays(today, -MISSED_SHOWN_DAYS))) continue;
      found.push({ pm, dueDate, facts });
    }
  }

  const nets = await computeCardWindows(prisma, userId, found.map(({ facts }) => facts.cycle));
  const rows = found.map(({ pm, dueDate, facts }, i) => presentBill(pm, dueDate, { today, ...facts, reselling: nets[i].get(pm.id), settled: settledFor(pm, dueDate) }));
  // What a later listed bill shows again: never more than both of them show.
  const repeated = { net: decimal(0), left: decimal(0) };
  found.forEach(({ pm, dueDate }, i) => {
    const { cycles } = ledgers.get(pm.id);
    const at = cycles.findIndex((c) => c.due_date === dueDate);
    const next = at >= 0 && cycles[at + 1];
    const j = next ? found.findIndex((f) => f.pm === pm && f.dueDate === next.due_date) : -1;
    if (j >= 0) {
      const both = (amount, field) => Decimal.max(0, Decimal.min(amount, rows[i][field], rows[j][field]));
      // The last closed statement's unpaid part isn't on the open cycle.
      const left = next.state === 'open' ? decimal(0) : cycles[at].left;
      repeated.left = repeated.left.plus(both(left, 'reselling_remaining'));
      repeated.net = repeated.net.plus(both(left.plus(cycles[at].excess || 0), 'reselling_net_to_pay'));
    }
  });
  rows.sort((a, b) => a.due_date.localeCompare(b.due_date) || a.card_name.localeCompare(b.card_name));
  const all = [...rows, ...unconfigured.map(unconfiguredRow)];
  // Per card, not per bill: which statement they land on isn't known yet.
  const waiting = cards.filter((pm) => ledgers.get(pm.id).uncharged.length);
  return {
    today,
    totals: { ...billTotals(all, repeated), ...unchargedTotals(waiting.flatMap((pm) => ledgers.get(pm.id).uncharged)) },
    uncharged_by_card: waiting.map((pm) => ({ payment_method_id: pm.id, card_name: pm.name, last4: pm.last4 || null, ...unchargedTotals(ledgers.get(pm.id).uncharged) })),
    bills: all,
  };
}

// The bill a new payment goes to when none is named: an earlier one the tracker
// knows is still short, else the next one due on or after the payment. A
// statement balance that isn't the earlier bill's is a newer statement's.
async function defaultDueDate(tx, card, { today, date, balance }) {
  const next = await savedDueDate(tx, card, resolveDueDate(card, null, { today, from: date }));
  const previous = await savedDueDate(tx, card, monthlyDates(card.due_day, date).previous);
  const facts = await loadBill(tx, card, previous);
  const known = knownBalance(facts.bill);
  if (facts.state?.state === 'done' || known === null) return next;
  if (balance !== undefined && balance !== null && !decimal(balance).equals(known)) return next;
  return isCovered(facts) ? next : previous;
}

module.exports = {
  billKey, resolveDueDate, defaultDueDate, matchCards, listCardBills, presentPayment, statementEnd,
  loadBill, isCovered, describeBill, openAmounts, knownBalance, savedDueDate, sameStatementDue,
};
