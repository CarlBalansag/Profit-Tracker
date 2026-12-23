// Card bills for the MCP tools list_card_bills and record_card_payment.
//
// A bill is one card and one due date (YYYY-MM-DD), the same pair the To-Do key
// "card-due:<card id>:<due date>" uses, so no bill has to exist as a row:
//   CardBill     what the statement said (balance, minimum), once told
//   CardPayment  each payment made towards that due date
//   TodoState    the bill marked paid by hand (mark_card_bill_paid, the app)
// Whether it is unpaid, partial or paid is worked out from those three on every
// read and never stored, so they can't disagree.
const { decimal } = require('./money');
const { monthlyDates } = require('./todos');
const { computeCardWindows } = require('./cardNetToPay');

const DAY_MS = 24 * 60 * 60 * 1000;
const RECENT_DAYS = 31;
// As long as the To-Do list keeps a missed bill up (todos.js cardOverdueShown).
const MISSED_SHOWN_DAYS = 5;

const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const money = (value) => (value === null || value === undefined ? null : decimal(value).toDecimalPlaces(2).toNumber());
const billKey = (cardId, dueDate) => `card-due:${cardId}:${dueDate}`;
const badRequest = (message) => Object.assign(new Error(message), { toolError: true });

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

// The statement a due date belongs to: the last close before it, back to the
// close before that. Without a close day cycles are calendar months, as on the
// Cash Flow page (cashFlow.js cardBalances).
function statementCycle(card, dueDate) {
  const closeDay = card.statement_close_day || 31;
  const end = monthlyDates(closeDay, dueDate).previous;
  return { start: addDays(monthlyDates(closeDay, end).previous, 1), end };
}

function billState({ balance, paid, marked }) {
  if (marked || (balance !== null && paid.greaterThanOrEqualTo(balance))) return 'paid';
  return paid.greaterThan(0) ? 'partial' : 'unpaid';
}

const presentPayment = (p, paidFrom) => ({
  id: p.id, amount: money(p.amount), date: p.date, paid_from_account: paidFrom ?? p.paid_from?.name ?? null,
  external_id: p.external_id || null, notes: p.notes || null,
});

function presentBill(card, dueDate, { bill, payments, marked, resellingNet, cycle }) {
  const paid = payments.reduce((sum, p) => sum.plus(decimal(p.amount)), decimal(0));
  const balance = bill?.statement_balance === null || bill?.statement_balance === undefined ? null : decimal(bill.statement_balance);
  const remaining = balance === null ? null : balance.minus(paid);
  const status = billState({ balance, paid, marked });
  return {
    payment_method_id: card.id,
    card_name: card.name,
    last4: card.last4 || null,
    due_date: dueDate,
    statement_close_date: card.statement_close_day ? cycle.end : null,
    statement_balance: money(balance),
    minimum_due: money(bill?.minimum_due),
    reselling_net_to_pay: resellingNet,
    reselling_period: { start_date: cycle.start, end_date: cycle.end },
    personal_remainder: balance === null ? null : money(balance.minus(decimal(resellingNet))),
    amount_paid: money(paid),
    remaining_due: remaining === null ? null : money(remaining.isNegative() ? 0 : remaining),
    status,
    marked_paid_in_todo: marked,
    ...(status === 'paid' && remaining?.greaterThan(0) ? { note: 'Marked paid by hand. The payments recorded here don\'t cover the whole statement balance.' } : {}),
    payments: payments.map((p) => presentPayment(p)),
  };
}

// The bill's money without the reselling part, for record_card_payment's answer.
function billSummary(bill, payments, marked) {
  const { statement_balance, minimum_due, amount_paid, remaining_due, status, marked_paid_in_todo, note } = presentBill(
    { id: null, name: null }, null, { bill, payments, marked, resellingNet: 0, cycle: {} },
  );
  return { statement_balance, minimum_due, amount_paid, remaining_due, status, marked_paid_in_todo, ...(note ? { note } : {}) };
}

// No due date set and nothing recorded: listed all the same, so no card is
// left out without a word.
const unconfiguredRow = (card) => ({
  payment_method_id: card.id, card_name: card.name, last4: card.last4 || null,
  due_date: null, statement_close_date: null, statement_balance: null, minimum_due: null,
  reselling_net_to_pay: null, reselling_period: null, personal_remainder: null, amount_paid: 0, remaining_due: null,
  status: 'unconfigured', marked_paid_in_todo: false, payments: [],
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
  const [allCards, bills, payments, states] = await Promise.all([
    prisma.paymentMethod.findMany({ where: { user_id: userId, type: 'Credit' }, orderBy: { name: 'asc' } }),
    prisma.cardBill.findMany(mine),
    prisma.cardPayment.findMany({ ...mine, include: { paid_from: { select: { name: true } } }, orderBy: [{ date: 'asc' }, { created_at: 'asc' }] }),
    prisma.todoState.findMany({ where: { user_id: userId, state: 'done', key: { startsWith: 'card-due:' } }, select: { key: true } }),
  ]);
  const cards = card ? matchCards(allCards, card, { partial: true }) : allCards;
  if (card && !cards.length) throw badRequest(`No credit card matches "${card}". Existing cards: ${allCards.map((c) => c.name).join(', ') || '(none set up yet)'}`);
  const done = new Set(states.map((s) => s.key));

  const found = [];
  const unconfigured = [];
  for (const pm of cards) {
    const own = { bills: bills.filter((b) => b.payment_method_id === pm.id), payments: payments.filter((p) => p.payment_method_id === pm.id) };
    const recorded = new Set([...own.bills, ...own.payments].map((r) => r.due_date));
    const near = pm.due_day ? monthlyDates(pm.due_day, today) : { next: null, previous: null };
    if (!pm.due_day && !recorded.size) { unconfigured.push(pm); continue; }
    const dates = new Set(recorded);
    if (month) {
      if (pm.due_day) dates.add(monthlyDates(pm.due_day, `${month}-01`).next);
    } else {
      [near.next, near.previous].filter(Boolean).forEach((d) => dates.add(d));
    }
    for (const dueDate of dates) {
      const facts = {
        bill: own.bills.find((b) => b.due_date === dueDate) || null,
        payments: own.payments.filter((p) => p.due_date === dueDate),
        marked: done.has(billKey(pm.id, dueDate)),
        cycle: statementCycle(pm, dueDate),
      };
      const status = presentBill(pm, dueDate, { ...facts, resellingNet: 0 }).status;
      const lastTouched = [dueDate, ...facts.payments.map((p) => p.date)].sort().pop();
      const recent = lastTouched >= addDays(today, -RECENT_DAYS);
      // Without a balance a bill can never be known to be covered, so it drops
      // off in time like a paid one instead of staying open for good.
      const knownOpen = facts.bill?.statement_balance !== null && facts.bill?.statement_balance !== undefined;
      if (!includePaid && status === 'paid') continue;
      if (month ? !dueDate.startsWith(month) : dueDate !== near.next && !(status === 'paid'
        ? recent
        : knownOpen || (recorded.has(dueDate) && recent) || dueDate >= addDays(today, -MISSED_SHOWN_DAYS))) continue;
      found.push({ pm, dueDate, facts });
    }
  }

  const nets = await computeCardWindows(prisma, userId, found.map(({ facts }) => facts.cycle));
  const rows = found.map(({ pm, dueDate, facts }, i) => presentBill(pm, dueDate, { ...facts, resellingNet: nets[i].get(pm.id) ?? 0 }));
  rows.sort((a, b) => a.due_date.localeCompare(b.due_date) || a.card_name.localeCompare(b.card_name));
  return { today, bills: [...rows, ...unconfigured.map(unconfiguredRow)] };
}

// The bill a new payment goes to when none is named: an earlier one the tracker
// knows is still short, else the next one due on or after the payment. A
// statement balance that isn't the earlier bill's is a newer statement's.
async function defaultDueDate(tx, card, { today, date, balance }) {
  const next = resolveDueDate(card, null, { today, from: date });
  const { previous } = monthlyDates(card.due_day, date);
  const [bill, payments, state] = await Promise.all([
    tx.cardBill.findFirst({ where: { payment_method_id: card.id, due_date: previous } }),
    tx.cardPayment.findMany({ where: { payment_method_id: card.id, due_date: previous } }),
    tx.todoState.findFirst({ where: { user_id: card.user_id, key: billKey(card.id, previous), state: 'done' } }),
  ]);
  if (state || bill?.statement_balance === null || bill?.statement_balance === undefined) return next;
  if (balance !== undefined && !decimal(balance).equals(decimal(bill.statement_balance))) return next;
  const paid = payments.reduce((sum, p) => sum.plus(decimal(p.amount)), decimal(0));
  return paid.lessThan(decimal(bill.statement_balance)) ? previous : next;
}

module.exports = {
  billKey, resolveDueDate, defaultDueDate, matchCards, listCardBills, billSummary, presentPayment, statementCycle,
};
