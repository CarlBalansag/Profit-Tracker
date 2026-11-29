const express = require('express');
const router = express.Router();
const prisma = require('../prisma');
const { validateBody } = require('../middleware/validate');
const { goal: goalSchema, updateGoal } = require('../validation/schemas');
const activityLog = require('../services/activityLog');
const { parseAmount } = require('../services/money');
const { goalsWithProgress, withProgress } = require('../services/goalProgress');

const isAuthenticated = (req, res, next) => {
  if (req.user) return next();
  res.status(401).json({ message: 'Unauthorized' });
};

const badRequest = (message) => Object.assign(new Error(message), { status: 400 });
const WHOLE_NUMBER_METRICS = new Set(['unitsSold', 'oldStock']);
const FIELDS = ['metric', 'name', 'target', 'repeat', 'start_date', 'end_date', 'payment_method_id', 'include_expenses',
  'reward', 'reward_value', 'stock_days', 'manual_progress', 'active'];
const INCLUDE = { payment_method: { select: { name: true } } };

// The user's "today" (the app sends its local date, like the To-Do page),
// else today in UTC.
const todayOf = (req) => (/^\d{4}-\d{2}-\d{2}$/.test(String(req.query.today || ''))
  ? String(req.query.today) : new Date().toISOString().slice(0, 10));
const asDay = (key) => (key ? new Date(`${key}T00:00:00.000Z`) : null);
const dayKey = (date) => (date ? new Date(date).toISOString().slice(0, 10) : null);

function amount(value, field, wholeNumber) {
  if (value === null || value === undefined) return value;
  if (wholeNumber) {
    if (!Number.isInteger(value)) throw badRequest(`${field} must be a whole number.`);
    return value;
  }
  try {
    return parseAmount(value, 2).toNumber();
  } catch (err) {
    throw badRequest(`${field}: ${err.message}`);
  }
}

// The goal as it will be saved: `existing` (on an edit) with `body` on top,
// checked as a whole. Returns the columns to write.
async function resolveGoal(userId, body, existing, today) {
  const merged = { ...(existing || {}) };
  if (existing) {
    merged.start_date = dayKey(existing.start_date);
    merged.end_date = dayKey(existing.end_date);
    for (const key of ['target', 'reward_value', 'manual_progress']) {
      if (existing[key] !== null && existing[key] !== undefined) merged[key] = Number(existing[key]);
    }
  }
  for (const key of FIELDS) if (body[key] !== undefined) merged[key] = body[key];
  const { metric } = merged;

  const target = amount(merged.target, 'target', WHOLE_NUMBER_METRICS.has(metric));
  if (!target || target <= 0) throw badRequest('Set a target above 0.');

  let { repeat, start_date: start, end_date: end } = merged;
  if (repeat) {
    start = null; end = null;
  } else {
    start = start || dayKey(existing?.created_at) || today;
    if (!end) throw badRequest('Pick an end date, or make the goal repeat.');
    if (end < start) throw badRequest('The end date is before the start date.');
  }

  let paymentMethodId = null;
  if (metric === 'cardSpend') {
    paymentMethodId = merged.payment_method_id || null;
    if (!paymentMethodId) throw badRequest('Pick the card this bonus is for.');
    const card = await prisma.paymentMethod.findFirst({ where: { id: paymentMethodId, user_id: userId } });
    if (!card) throw badRequest('That card was not found.');
  }

  return {
    metric,
    name: merged.name ?? null,
    target,
    repeat: repeat || null,
    start_date: asDay(start),
    end_date: asDay(end),
    payment_method_id: paymentMethodId,
    include_expenses: metric === 'cardSpend' ? Boolean(merged.include_expenses) : false,
    reward: merged.reward ?? null,
    reward_value: amount(merged.reward_value ?? null, 'reward_value', false),
    stock_days: metric === 'oldStock' ? (merged.stock_days || 60) : null,
    manual_progress: metric === 'custom' ? amount(merged.manual_progress ?? 0, 'manual_progress', false) : null,
    active: merged.active ?? true,
  };
}

// GET all goals, each with its progress in the current window
router.get('/', isAuthenticated, async (req, res, next) => {
  try {
    const goals = await prisma.goal.findMany({
      where: { user_id: req.user.id },
      include: INCLUDE,
      orderBy: { created_at: 'asc' },
    });
    res.json(await goalsWithProgress(goals, req.user.id, todayOf(req)));
  } catch (err) {
    next(err);
  }
});

// POST preview: a goal's progress before it is saved (the goal builder shows
// "you've already spent $X on this card"). Saves nothing. With `id`, the
// edit is previewed on top of that goal.
router.post('/preview', isAuthenticated, validateBody(updateGoal.extend({ id: goalSchema.shape.payment_method_id })), async (req, res, next) => {
  try {
    const today = todayOf(req);
    let existing = null;
    if (req.body.id) {
      existing = await prisma.goal.findUnique({ where: { id: req.body.id } });
      if (!existing || existing.user_id !== req.user.id) return res.status(404).json({ error: 'Not found' });
    }
    if (!existing && !req.body.metric) throw badRequest('Pick what the goal tracks.');
    const data = await resolveGoal(req.user.id, req.body, existing, today);
    const card = data.payment_method_id
      ? await prisma.paymentMethod.findFirst({ where: { id: data.payment_method_id, user_id: req.user.id }, select: { name: true } })
      : null;
    const draft = { ...data, id: existing?.id ?? null, created_at: existing?.created_at ?? new Date(), payment_method: card };
    res.json(await withProgress(draft, req.user.id, today));
  } catch (err) {
    next(err);
  }
});

// POST create a goal
router.post('/', isAuthenticated, validateBody(goalSchema), async (req, res, next) => {
  try {
    const today = todayOf(req);
    const data = await resolveGoal(req.user.id, req.body, null, today);
    const { result: created, activity } = await prisma.$transaction((tx) => activityLog.trackSetupChange(tx, req.user.id, {
      action: 'create', recordType: 'goal',
    }, () => tx.goal.create({ data: { user_id: req.user.id, ...data }, include: INCLUDE })));
    res.json({ ...(await withProgress(created, req.user.id, today)), activity_id: activity?.id ?? null });
  } catch (err) {
    next(err);
  }
});

// PUT update a goal (any of its fields; the rest stay)
router.put('/:id', isAuthenticated, validateBody(updateGoal), async (req, res, next) => {
  try {
    const existing = await prisma.goal.findUnique({ where: { id: req.params.id } });
    if (!existing || existing.user_id !== req.user.id) {
      return res.status(404).json({ error: 'Not found' });
    }
    const today = todayOf(req);
    const data = await resolveGoal(req.user.id, req.body, existing, today);
    const { result: updated, activity } = await prisma.$transaction((tx) => activityLog.trackSetupChange(tx, req.user.id, {
      action: 'edit', recordType: 'goal', id: req.params.id,
    }, () => tx.goal.update({ where: { id: req.params.id }, data, include: INCLUDE })));
    res.json({ ...(await withProgress(updated, req.user.id, today)), activity_id: activity?.id ?? null });
  } catch (err) {
    next(err);
  }
});

// DELETE a goal
router.delete('/:id', isAuthenticated, async (req, res, next) => {
  try {
    const existing = await prisma.goal.findUnique({ where: { id: req.params.id } });
    if (!existing || existing.user_id !== req.user.id) {
      return res.status(404).json({ error: 'Not found' });
    }
    const { activity } = await prisma.$transaction((tx) => activityLog.trackSetupChange(tx, req.user.id, {
      action: 'delete', recordType: 'goal', id: req.params.id,
    }, () => tx.goal.delete({ where: { id: req.params.id } })));
    res.json({ success: true, activity_id: activity?.id ?? null });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
