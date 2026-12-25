// Card bills: the writing side, shared by the MCP tools (record_card_payment,
// set_card_bill) and the Credit Card page (routes/creditcard.js).
//
// Each write takes the card's row lock first, so two at once see each other,
// keeps the bill's To-Do mark in step, and is one undoable Activity entry.
//   ctx = { userId, source: 'web' | 'assistant', today: 'YYYY-MM-DD' }
const activityLog = require('./activityLog');
const { decimal } = require('./money');
const { addDays, monthlyDates } = require('./cardDates');
const { normalizeExternalId, isExternalIdConflict } = require('./expenseExternalId');
const {
  billKey, resolveDueDate, defaultDueDate, presentPayment, loadBill, isCovered, describeBill, knownBalance, savedDueDate,
} = require('./cardBills');

// A statement is due within a few weeks of closing; more than this is a typo.
const LONGEST_GRACE_DAYS = 62;

const fail = (message, status = 400) => Object.assign(new Error(message), { toolError: true, status });
const text = (value) => String(value ?? '').trim() || null;
const given = (fields) => Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined));
// Not a full lock: a payment made from this card to another one may still
// point at it, so two cards paying each other never wait on one another.
const lockCard = (tx, cardId) => tx.$queryRaw`SELECT id FROM "PaymentMethod" WHERE id = ${cardId} FOR NO KEY UPDATE`;

// A closing date says which statement it is: the first due day after it.
function dueAfterClose(card, closeDate, today) {
  if (closeDate < addDays(today, -366)) throw fail(`${closeDate} is over a year ago. Pass due_date too if you mean that old bill.`);
  return resolveDueDate(card, monthlyDates(card.due_day, addDays(closeDate, 1)).next, { today });
}

function requireCredit(card) {
  if (card.type !== 'Credit') throw fail(`${card.name} is not a credit card, so it has no bill.`);
}

// The account a payment came from: a saved one when the name matches, else the
// name as typed. Blank and "Unknown" are nothing.
async function paidFrom(prisma, userId, card, name) {
  const typed = text(name);
  if (!typed) return {};
  const saved = await prisma.paymentMethod.findFirst({ where: { user_id: userId, name: { equals: typed, mode: 'insensitive' } } });
  if (saved?.id === card.id) throw fail('A card can\'t be paid from itself.');
  if (saved) return { paid_from_id: saved.id };
  return typed.toLowerCase() === 'unknown' ? {} : { paid_from_label: typed.slice(0, 200) };
}

// on: when it was marked, for a mark that moves (cardLedger.js uses the day).
async function markPaid(tx, userId, key, on = new Date()) {
  await tx.todoState.upsert({
    where: { user_id_key: { user_id: userId, key } },
    create: { user_id: userId, key, state: 'done', until: null, updated_at: on },
    update: { state: 'done', until: null, updated_at: on },
  });
}

function checkCloseDate(closeDate, dueDate) {
  if (!closeDate) return;
  if (closeDate >= dueDate) throw fail(`A statement closes before it is due: ${closeDate} is not before ${dueDate}.`);
  if (closeDate < addDays(dueDate, -LONGEST_GRACE_DAYS)) throw fail(`${closeDate} is too long before the due date ${dueDate} to be that statement's closing date.`);
}

async function saveBill(tx, userId, card, dueDate, existing, said) {
  if (!Object.keys(said).length) return existing;
  if (existing) {
    // updated_at is the day the balance was saved (cardLedger.js tells from it
    // which payments are already in it), so a new note or minimum keeps it.
    const was = knownBalance(existing);
    const now = said.statement_balance === undefined ? was : knownBalance(said);
    const same = was === null ? now === null : now !== null && now.equals(was);
    return tx.cardBill.update({ where: { id: existing.id }, data: { ...said, updated_at: (same && existing.updated_at) || new Date() } });
  }
  return tx.cardBill.create({ data: { user_id: userId, payment_method_id: card.id, due_date: dueDate, ...said } });
}

// The records of a bill for its Activity entry. A bill moving from another due
// date brings its payments and the old date's mark with it.
const billRefs = async (tx, card, dueDate, movedFrom = null) => {
  const found = [await loadBill(tx, card, dueDate), ...(movedFrom ? [await loadBill(tx, card, movedFrom)] : [])];
  return {
    cardBill: found.flatMap((f) => (f.bill ? [f.bill.id] : [])),
    todoState: found.flatMap((f) => (f.state ? [f.state.id] : [])),
    ...(movedFrom ? { cardPayment: found.flatMap((f) => f.payments.map((p) => p.id)) } : {}),
  };
};

// input: amount, date, due_date, statement_close_date, statement_balance,
// minimum_due, paid_from_account, allocation, external_id, notes, mark_bill_paid
async function recordCardPayment(prisma, ctx, findCard, input) {
  const { userId, source, today } = ctx;
  const { amount, date, due_date, statement_close_date, statement_balance, minimum_due, allocation, notes, mark_bill_paid } = input;
  const externalId = normalizeExternalId(input.external_id) ?? null;
  const answer = async (payment, extra) => {
    const card = await prisma.paymentMethod.findUnique({ where: { id: payment.payment_method_id } });
    const bill = await describeBill(prisma, card, payment.due_date, today);
    return { payment: bill.payments.find((p) => p.id === payment.id) || presentPayment(payment), card, bill, ...extra };
  };
  const alreadyRecorded = async () => {
    const existing = externalId ? await prisma.cardPayment.findFirst({ where: { user_id: userId, external_id: externalId } }) : null;
    return existing ? answer(existing, { already_recorded: true, activity_id: null }) : null;
  };
  const duplicate = await alreadyRecorded();
  if (duplicate) return duplicate;

  const card = await findCard();
  requireCredit(card);
  if (date > today) throw fail(`${date} is in the future. Record a payment once it was made.`);
  const from = await paidFrom(prisma, userId, card, input.paid_from_account);
  try {
    const { result: made, activity } = await prisma.$transaction(async (tx) => {
      await lockCard(tx, card.id);
      const saved = due_date ? await loadBill(tx, card, due_date) : null;
      // Far from the payment, a closing date is more likely mistyped than a bill
      // that old: ask for the due date instead of opening one.
      if (!due_date && statement_close_date && statement_close_date < addDays(date, -LONGEST_GRACE_DAYS)) {
        throw fail(`${statement_close_date} is too long before this payment to be sure which bill it was for. Pass due_date too.`);
      }
      // A card with no due day can still have a payment for a due date given.
      const dueDate = !card.due_day && due_date ? due_date
        : due_date ? resolveDueDate(card, due_date, { today, recorded: Boolean(saved.bill || saved.payments.length) })
          : statement_close_date && card.due_day ? await savedDueDate(tx, card, dueAfterClose(card, statement_close_date, today))
            : await defaultDueDate(tx, card, { today, date, balance: statement_balance });
      checkCloseDate(statement_close_date, dueDate);
      return activityLog.trackChange(tx, userId, {
        action: 'create', recordType: 'card_payment', productName: card.name, source,
        recordId: (row) => row.id,
        refs: async (t, row) => ({ cardPayment: row ? [row.id] : [], ...await billRefs(t, card, dueDate) }),
      }, async () => {
        const before = await loadBill(tx, card, dueDate);
        const known = knownBalance(before.bill);
        if (!due_date && statement_balance !== undefined && known !== null && !known.equals(decimal(statement_balance))) {
          throw fail(`${card.name}'s bill due ${dueDate} already has a statement balance of $${known.toFixed(2)}. Pass due_date to say which bill this is, or to correct that balance.`);
        }
        await saveBill(tx, userId, card, dueDate, before.bill, given({ statement_balance, minimum_due, statement_close_date }));
        const row = await tx.cardPayment.create({
          data: {
            user_id: userId, payment_method_id: card.id, due_date: dueDate, amount, date,
            ...from, allocation: allocation || null, external_id: externalId, notes: text(notes),
            // Set after the lock: the database's own default is when the
            // transaction began, which can be before a payment it waited for.
            created_at: new Date(),
          },
        });
        const now = await loadBill(tx, card, dueDate);
        const covered = isCovered(now);
        if (now.state?.state !== 'done' && (mark_bill_paid === true || (mark_bill_paid !== false && covered))) {
          await markPaid(tx, userId, billKey(card.id, dueDate));
        } else if (now.state?.state === 'done' && isCovered(before) && !covered && mark_bill_paid !== true) {
          // Covered until this higher balance: it is open again.
          await tx.todoState.delete({ where: { id: now.state.id } });
        }
        return row;
      });
    });
    return answer(made, { already_recorded: false, activity_id: activity?.id ?? null });
  } catch (err) {
    // The same id sent twice at once: the other one won.
    const other = isExternalIdConflict(err) ? await alreadyRecorded() : null;
    if (other) return other;
    throw err;
  }
}

// Saves what a statement says, with no payment. null clears a field; a bill
// left with nothing on it is removed. The card's usual days can be changed in
// the same save (the Credit Card page's Set statement).
// from_due_date is the due date the bill is saved under now, when that was
// wrong: the bill, its payments and its paid mark move to due_date.
// input: due_date, from_due_date, statement_close_date, statement_balance,
// minimum_due, notes, statement_close_day, due_day
async function setCardBill(prisma, ctx, card, input) {
  const { userId, source, today } = ctx;
  requireCredit(card);
  const said = given({
    statement_balance: input.statement_balance, minimum_due: input.minimum_due,
    statement_close_date: input.statement_close_date,
    notes: input.notes === undefined ? undefined : text(input.notes),
  });
  const days = given({ statement_close_day: input.statement_close_day, due_day: input.due_day });
  const movedFrom = input.from_due_date && input.from_due_date !== input.due_date ? input.from_due_date : null;
  if (movedFrom && !input.due_date) throw fail('Give due_date, the date the bill moves to.');
  if (!movedFrom && !Object.keys(said).length && !Object.keys(days).length) throw fail('Nothing to save: give a statement balance, minimum due, closing date or note.');

  const { dueDate, activity } = await prisma.$transaction(async (tx) => {
    await lockCard(tx, card.id);
    const usual = { ...await tx.paymentMethod.findUnique({ where: { id: card.id } }), ...days };
    const named = input.due_date ? await loadBill(tx, card, input.due_date) : null;
    let due = null;
    const old = movedFrom ? await loadBill(tx, card, movedFrom) : null;
    if (old) {
      if (!old.bill && !old.payments.length) throw fail(`${card.name} has nothing saved for a bill due ${movedFrom}.`);
      if (named.bill || named.payments.length) throw fail(`${card.name} already has a bill due ${input.due_date}. Correct that one instead.`, 409);
    }
    if (old || Object.keys(said).length) {
      if (input.due_date) {
        due = usual.due_day ? resolveDueDate(usual, input.due_date, { today, recorded: Boolean(named.bill || named.payments.length) }) : input.due_date;
      } else {
        due = resolveDueDate(usual, null, { today });
        if (input.statement_close_date) due = dueAfterClose(usual, input.statement_close_date, today);
        due = await savedDueDate(tx, usual, due);
      }
    }
    const { activity: entry } = await activityLog.trackChange(tx, userId, {
      action: 'edit', recordType: 'card_bill', recordId: card.id, productName: card.name, source,
      extra: { due_date: due },
      refs: async (t) => ({
        ...(Object.keys(days).length ? { paymentMethod: [card.id] } : {}),
        ...(due ? await billRefs(t, card, due, movedFrom) : {}),
      }),
    }, async () => {
      if (Object.keys(days).length) await tx.paymentMethod.update({ where: { id: card.id }, data: days });
      if (!due) return;
      if (old) {
        const where = { user_id: userId, payment_method_id: card.id, due_date: movedFrom };
        await tx.cardBill.updateMany({ where, data: { due_date: due, ...(old.bill?.updated_at ? { updated_at: old.bill.updated_at } : {}) } });
        await tx.cardPayment.updateMany({ where, data: { due_date: due } });
        if (old.state?.state === 'done') {
          await tx.todoState.delete({ where: { id: old.state.id } });
          await markPaid(tx, userId, billKey(card.id, due), old.state.updated_at || undefined);
        }
      }
      const before = await loadBill(tx, card, due);
      checkCloseDate(said.statement_close_date === undefined ? before.bill?.statement_close_date : said.statement_close_date, due);
      const row = await saveBill(tx, userId, card, due, before.bill, said);
      const empty = row && ['statement_balance', 'minimum_due', 'statement_close_date', 'notes'].every((f) => (row[f] ?? null) === null);
      if (empty) await tx.cardBill.delete({ where: { id: row.id } });
      const now = await loadBill(tx, card, due);
      const covered = isCovered(now);
      const was = isCovered(before);
      if (covered && !was && now.state?.state !== 'done') await markPaid(tx, userId, billKey(card.id, due));
      else if (!covered && was && now.state?.state === 'done') await tx.todoState.delete({ where: { id: now.state.id } });
    });
    return { dueDate: due, activity: entry };
  });
  const saved = await prisma.paymentMethod.findUnique({ where: { id: card.id } });
  return { card: saved, bill: dueDate ? await describeBill(prisma, saved, dueDate, today) : null, activity_id: activity?.id ?? null };
}

// Takes a payment out of a bill's history, whichever it is.
async function removeCardPayment(prisma, ctx, id) {
  const { userId, source } = ctx;
  const found = await prisma.cardPayment.findFirst({ where: { id, user_id: userId } });
  if (!found) throw fail('That payment no longer exists.', 404);
  const card = await prisma.paymentMethod.findFirst({ where: { id: found.payment_method_id, user_id: userId } });
  const { activity } = await prisma.$transaction(async (tx) => {
    await lockCard(tx, card.id);
    return activityLog.trackChange(tx, userId, {
      action: 'delete', recordType: 'card_payment', recordId: id, productName: card.name, source,
      refs: async (t) => ({ cardPayment: [id], todoState: (await billRefs(t, card, found.due_date)).todoState }),
    }, async () => {
      const before = await loadBill(tx, card, found.due_date);
      const { count } = await tx.cardPayment.deleteMany({ where: { id, user_id: userId } });
      if (!count) throw fail('That payment no longer exists.', 404);
      await reopenIfShort(tx, card, found.due_date, isCovered(before), found.created_at);
    });
  });
  return { bill: await describeBill(prisma, card, found.due_date, ctx.today), activity_id: activity?.id ?? null };
}

// After a payment or balance is taken back: a bill that was covered and no
// longer is comes back on the To-Do list. A mark older than what was taken
// back was made by hand before it, and stays. Returns the mark it removed.
async function reopenIfShort(tx, card, dueDate, wasCovered, since) {
  if (!wasCovered) return null;
  const now = await loadBill(tx, card, dueDate);
  if (now.state?.state !== 'done' || isCovered(now) || new Date(now.state.updated_at) < new Date(since)) return null;
  await tx.todoState.delete({ where: { id: now.state.id } });
  return now.state;
}

module.exports = { recordCardPayment, setCardBill, removeCardPayment, reopenIfShort, markPaid };
