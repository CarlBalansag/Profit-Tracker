// To-Do page API. The items are worked out from the user's records on every
// read (services/todos.js); the only thing written is what the user did with
// one item -- snoozed, dismissed, waiting until paid (a late payout), or
// marked done (a card bill paid) -- as a TodoState row keyed by the item's key.
const express = require('express');
const { z } = require('zod');
const prisma = require('../prisma');
const { validateBody } = require('../middleware/validate');
const { listTodos, blankPaidSales, PAID_TO_SKIP } = require('../services/todos');
const { trackChange } = require('../services/activityLog');
const { resolveReviewItem } = require('../services/statusReview');
const { DEBIT_TYPE } = require('../services/payoutDefaults');

const router = express.Router();

const isAuthenticated = (req, res, next) => {
  if (req.user) return next();
  res.status(401).json({ message: 'Unauthorized' });
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
// "<type>:<record id>" with an optional ":<YYYY-MM-DD>" for one occurrence or
// ":<second record id>" (an email order and the match it may belong to).
const KEY_RE = /^[a-z][a-z_-]{1,30}:[A-Za-z0-9-]{1,64}(:[A-Za-z0-9-]{1,64})?$/;
const serverToday = () => new Date().toISOString().slice(0, 10);

// The user's own date, from their device. Anything not a real date within a
// day or so of the server's clock falls back to the server's date, so a bad
// value can't pull items far into the past or future.
function resolveToday(value) {
  const fallback = serverToday();
  if (typeof value !== 'string' || !DATE_RE.test(value)) return fallback;
  const parsed = Date.parse(`${value}T00:00:00Z`);
  if (Number.isNaN(parsed) || new Date(parsed).toISOString().slice(0, 10) !== value) return fallback;
  const drift = Math.abs(parsed - Date.parse(`${fallback}T00:00:00Z`)) / 86400000;
  return drift <= 1 ? value : fallback;
}

const stateBody = z.object({
  key: z.string().regex(KEY_RE, 'Not a to-do key.'),
  action: z.enum(['snooze', 'dismiss', 'done', 'until_paid']),
  until: z.string().regex(DATE_RE, 'until must be YYYY-MM-DD.').optional(),
  today: z.string().optional(),
}).strict();

const STATE_OF = { snooze: 'snoozed', dismiss: 'dismissed', done: 'done', until_paid: 'waiting' };

router.get('/', isAuthenticated, async (req, res, next) => {
  try {
    res.json(await listTodos(prisma, req.user.id, resolveToday(req.query.today)));
  } catch (err) {
    next(err);
  }
});

router.post('/state', isAuthenticated, validateBody(stateBody), async (req, res, next) => {
  try {
    const { key, action, until } = req.body;
    const today = resolveToday(req.body.today);
    // Only a late payout can wait until it's paid; it clears once it is.
    if (action === 'until_paid' && !key.startsWith('payout:')) {
      return res.status(400).json({ error: 'Only a late payout can wait until it is paid.' });
    }
    if (action === 'snooze') {
      if (!until) return res.status(400).json({ error: 'Pick a date to snooze until.' });
      const days = (Date.parse(`${until}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000;
      if (!(days >= 1 && days <= 366)) return res.status(400).json({ error: 'Snooze until a day from tomorrow to a year out.' });
    }
    const data = { state: STATE_OF[action], until: action === 'snooze' ? until : null };
    const saved = await prisma.todoState.upsert({
      where: { user_id_key: { user_id: req.user.id, key } },
      create: { user_id: req.user.id, key, ...data },
      update: data,
    });
    res.json({ key: saved.key, state: saved.state, until: saved.until });
  } catch (err) {
    next(err);
  }
});

// Answer a status-review question (services/statusReview.js).
const reviewBody = z.object({ choice: z.string().min(1).max(40) }).strict();
router.post('/status-review/:key', isAuthenticated, validateBody(reviewBody), async (req, res, next) => {
  try {
    const { key } = req.params;
    if (!KEY_RE.test(key) || !key.startsWith('review-')) return res.status(400).json({ error: 'Not a review item.' });
    res.json({ key, ...(await resolveReviewItem(prisma, req.user.id, key, req.body.choice)) });
  } catch (err) {
    next(err);
  }
});

// "Paid to" for past paid sales (services/todos.js paidToItems): the sales a
// marketplace or cash-out's item covers, with the user's debit cards to pick
// from, and the answer -- fill all with the place's card, or a card or a skip
// per sale. Filling is one Activity entry (Undo); a sale filled in the
// meantime is left as it is.
const MAX_PAID_TO = 500;
async function ownPlace(userId, platformId) {
  const platform = await prisma.platform.findFirst({ where: { id: platformId, user_id: userId, type: { in: ['Marketplace', 'Cashout'] } } });
  if (!platform) throw Object.assign(new Error('Marketplace or cash-out not found'), { status: 404 });
  return platform;
}
const debitCards = (userId) => prisma.paymentMethod.findMany({ where: { user_id: userId, type: DEBIT_TYPE }, select: { id: true, name: true }, orderBy: { name: 'asc' } });

router.get('/paid-to/:platformId', isAuthenticated, async (req, res, next) => {
  try {
    const platform = await ownPlace(req.user.id, req.params.platformId);
    const cards = await debitCards(req.user.id);
    const sales = await blankPaidSales(prisma, req.user.id, platform.id, {
      id: true, sale_date: true, paid_at: true, paid_amount: true, quantity: true, inventory: { select: { product_name: true } },
    });
    sales.sort((a, b) => new Date(b.paid_at) - new Date(a.paid_at));
    res.json({
      platform: { id: platform.id, name: platform.name },
      card: cards.find((c) => c.id === platform.payout_payment_method_id) || null,
      cards,
      total: sales.length,
      sales: sales.slice(0, MAX_PAID_TO).map((s) => ({
        id: s.id, item: s.inventory?.product_name || 'Item', qty: s.quantity,
        sale_date: s.sale_date, paid_at: s.paid_at, paid_amount: s.paid_amount === null ? null : Number(s.paid_amount),
      })),
    });
  } catch (err) {
    next(err);
  }
});

const paidToBody = z.object({
  all: z.literal(true).optional(),
  fills: z.array(z.object({ sale_id: z.string().uuid(), payment_method_id: z.string().uuid() }).strict()).max(MAX_PAID_TO).optional(),
  skip: z.array(z.string().uuid()).max(MAX_PAID_TO).optional(),
}).strict();

router.post('/paid-to/:platformId', isAuthenticated, validateBody(paidToBody), async (req, res, next) => {
  try {
    const userId = req.user.id;
    const platform = await ownPlace(userId, req.params.platformId);
    const cards = new Map((await debitCards(userId)).map((c) => [c.id, c.name]));
    const blankSales = await blankPaidSales(prisma, userId, platform.id);
    const blank = new Set(blankSales.map((s) => s.id));
    const saleKey = new Map(blankSales.map((s) => [s.id, s.sale_group_id || s.id]));
    let fills;
    if (req.body.all) {
      const name = cards.get(platform.payout_payment_method_id);
      if (!name) return res.status(400).json({ error: 'Pick a Paid to card for this place first.' });
      fills = [...blank].map((id) => ({ id, name }));
    } else {
      for (const f of req.body.fills || []) {
        if (!cards.has(f.payment_method_id)) return res.status(400).json({ error: 'Paid to must be one of your debit cards.' });
      }
      // Only this place's sales that are still blank (and the user's own).
      fills = (req.body.fills || []).filter((f) => blank.has(f.sale_id)).map((f) => ({ id: f.sale_id, name: cards.get(f.payment_method_id) }));
    }
    let filled = 0;
    let activity = null;
    if (fills.length) {
      ({ result: filled, activity } = await prisma.$transaction((tx) => trackChange(tx, userId, {
        action: 'edit', recordType: 'sale', source: 'web', recordId: fills[0].id,
        refs: async () => ({ sales: fills.map((f) => f.id) }),
      }, async () => {
        // One update per card, so a long backlog is a handful of statements.
        let count = 0;
        const byName = new Map();
        for (const f of fills) byName.set(f.name, [...(byName.get(f.name) || []), f.id]);
        for (const [name, saleIds] of byName) {
          const done = await tx.sales.updateMany({
            where: { id: { in: saleIds }, platform_id: platform.id, inventory: { user_id: userId }, paid_at: { not: null }, payout_account: null },
            data: { payout_account: name },
          });
          count += done.count;
        }
        return count;
      }), { timeout: 30000 }));
    }
    const skips = req.body.all ? [] : [...new Set(req.body.skip || [])].filter((id) => blank.has(id));
    for (const id of skips) {
      const key = `${PAID_TO_SKIP}${id}`;
      await prisma.todoState.upsert({
        where: { user_id_key: { user_id: userId, key } },
        create: { user_id: userId, key, state: 'dismissed', until: null },
        update: { state: 'dismissed', until: null },
      });
    }
    // Counted the way the To-Do counts them: items sold together are one sale.
    const filledSales = Math.min(filled, new Set(fills.map((f) => saleKey.get(f.id))).size);
    res.json({ filled: filledSales, skipped: skips.length, activity_id: activity?.id ?? null });
  } catch (err) {
    next(err);
  }
});

// Undo: show the item again.
router.delete('/state', isAuthenticated, async (req, res, next) => {
  try {
    const { key } = req.query;
    if (typeof key !== 'string' || !KEY_RE.test(key)) return res.status(400).json({ error: 'Not a to-do key.' });
    const { count } = await prisma.todoState.deleteMany({ where: { user_id: req.user.id, key } });
    res.json({ key, restored: count > 0 });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
module.exports.resolveToday = resolveToday;
