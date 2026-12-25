const express = require('express');
const router = express.Router();
const prisma = require('../prisma');
const { z } = require('zod');
const { computeCardDashboard } = require('../services/cardNetToPay');
const { listCardBills } = require('../services/cardBills');
const { cardLedger } = require('../services/cardLedger');
const { recordCardPayment, setCardBill, removeCardPayment } = require('../services/cardBillWrites');
const { queueCalendarFeed } = require('../services/calendarFeed');
const { validateBody } = require('../middleware/validate');
const { resolveToday } = require('./todos');

const isAuthenticated = (req, res, next) => {
  if (req.user) return next();
  res.status(401).json({ message: 'Unauthorized' });
};

// GET /dashboard
// Returns credit-card spending breakdown for a calendar month, plus each card's
// statement, open cycle and estimated reselling balance as of today.
// Only includes inventory purchased with PaymentMethod.type = 'Credit'.
// The actual math lives in services/cardNetToPay.js, shared with the MCP
// server's get_card_net_to_pay tool so the two never disagree.
router.get('/dashboard', isAuthenticated, async (req, res, next) => {
  try {
    const result = await computeCardDashboard(prisma, req.user.id, req.query.month, { today: resolveToday(req.query.today) });
    res.json(result);
  } catch (err) {
    next(err);
  }
});

// GET /paid-bills
// The card bills marked paid, here or on the To-Do list, as [{ card_id,
// due_date }]. A bill is the to-do key "card-due:<card id>:<due date>".
router.get('/paid-bills', isAuthenticated, async (req, res, next) => {
  try {
    const states = await prisma.todoState.findMany({
      where: { user_id: req.user.id, state: 'done' },
      select: { key: true },
    });
    const bills = states
      .map(({ key }) => /^card-due:(.+):(\d{4}-\d{2}-\d{2})$/.exec(key))
      .filter(Boolean)
      .map(([, card_id, due_date]) => ({ card_id, due_date }));
    res.json({ bills });
  } catch (err) {
    next(err);
  }
});

// ─── Statements and payments ─────────────────────────────────────────────────
// The same services as the MCP tools list_card_bills, record_card_payment and
// set_card_bill, so a payment recorded in one shows in the other.
const day = z.string().refine((v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`))
  && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v, 'Enter a real date.');
const cents = z.number({ message: 'Enter an amount.' }).finite()
  .refine((n) => Math.abs(Math.round(n * 100) - n * 100) < 1e-6 && Math.abs(n) <= 999999999999.99, 'Use no more than 2 decimal places.');
const dayOfMonth = z.number().int().min(1, 'Use a day from 1 to 31.').max(31, 'Use a day from 1 to 31.');
const paymentBody = z.object({
  payment_method_id: z.string().min(1).max(64),
  amount: cents.refine((n) => n >= 0.01, 'Enter an amount above $0.'),
  date: day,
  due_date: day.optional(),
  paid_from_account: z.string().max(200).nullable().optional(),
  allocation: z.enum(['reselling', 'personal', 'mixed']).nullable().optional(),
  external_id: z.string().max(200).nullable().optional(),
  notes: z.string().max(2000).nullable().optional(),
  today: z.string().optional(),
}).strict();
const statementBody = z.object({
  payment_method_id: z.string().min(1).max(64),
  due_date: day.optional(),
  from_due_date: day.optional(),
  statement_close_date: day.nullable().optional(),
  statement_balance: cents.nullable().optional(),
  minimum_due: cents.nonnegative('Enter $0 or more.').nullable().optional(),
  notes: z.string().max(1000).nullable().optional(),
  statement_close_day: dayOfMonth.nullable().optional(),
  due_day: dayOfMonth.nullable().optional(),
  today: z.string().optional(),
}).strict();

const context = (req, today) => ({ userId: req.user.id, source: 'web', today: resolveToday(today) });
async function ownCard(userId, id) {
  const card = await prisma.paymentMethod.findFirst({ where: { id, user_id: userId } });
  if (!card) throw Object.assign(new Error('That card no longer exists.'), { status: 404 });
  return card;
}
const answer = (work) => async (req, res, next) => {
  try {
    await work(req, res);
  } catch (err) {
    if (err.status && err.status < 500) return res.status(err.status).json({ error: err.message });
    next(err);
  }
};

// GET /ledger/:cardId?today=YYYY-MM-DD
// Every row behind one card's numbers, grouped by statement cycle.
router.get('/ledger/:cardId', isAuthenticated, answer(async (req, res) => {
  const ledger = await cardLedger(prisma, req.user.id, req.params.cardId, resolveToday(req.query.today));
  if (!ledger) throw Object.assign(new Error('That card no longer exists.'), { status: 404 });
  res.json(ledger);
}));

// GET /bills?month=YYYY-MM&today=YYYY-MM-DD
// Every credit card's bills. Without month: the next one and any still open.
router.get('/bills', isAuthenticated, answer(async (req, res) => {
  const { month, today } = req.query;
  if (month !== undefined && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw Object.assign(new Error('month must be YYYY-MM'), { status: 400 });
  res.json(await listCardBills(prisma, req.user.id, { today: resolveToday(today), month: month || null }));
}));

router.post('/payments', isAuthenticated, validateBody(paymentBody), answer(async (req, res) => {
  const { payment_method_id, today, ...input } = req.body;
  const { payment, bill, already_recorded, activity_id } = await recordCardPayment(
    prisma, context(req, today), () => ownCard(req.user.id, payment_method_id), { ...input, external_id: input.external_id || undefined },
  );
  res.status(already_recorded ? 200 : 201).json({ payment, bill, already_recorded, activity_id });
}));

router.delete('/payments/:id', isAuthenticated, answer(async (req, res) => {
  res.json(await removeCardPayment(prisma, context(req), req.params.id));
}));

router.put('/bills', isAuthenticated, validateBody(statementBody), answer(async (req, res) => {
  const { payment_method_id, today, ...input } = req.body;
  const { bill, activity_id } = await setCardBill(prisma, context(req, today), await ownCard(req.user.id, payment_method_id), input);
  if (input.due_day !== undefined) queueCalendarFeed(req.user.id);
  res.json({ bill, activity_id });
}));

module.exports = router;
