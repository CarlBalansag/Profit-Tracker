const { randomUUID } = require('crypto');
const express = require('express');
const router = express.Router();
const prisma = require('../prisma');
const { validateBody } = require('../middleware/validate');
const { recurringExpense, updateRecurringExpense } = require('../validation/schemas');
const { withExactFields, MAPPINGS } = require('../services/decimalRead');
const { requireOwned } = require('../services/ownership');
const activityLog = require('../services/activityLog');

// The expenses a recurring expense has generated, as trackChange refs.
const generatedRefs = async (tx, rec) => (rec?.id
  ? { expense: (await tx.expense.findMany({ where: { recurring_expense_id: rec.id }, select: { id: true } })).map((e) => e.id) }
  : {});

const isAuthenticated = (req, res, next) => {
  if (req.user) return next();
  res.status(401).json({ message: 'Unauthorized' });
};

const CARD_SELECT = { payment_method: { select: { id: true, name: true, type: true } } };

// Substitutes exact Decimal values on a recurring expense and its nested
// payment_method (same pattern as inventory.js/sales.js -- see QA-28).
function exactRecurring(rec) {
  if (!rec) return rec;
  const result = withExactFields(rec, MAPPINGS.recurringExpense);
  if (result.payment_method) result.payment_method = withExactFields(result.payment_method, MAPPINGS.paymentMethod);
  return result;
}

const parseLocalDate = (str) => {
  if (!str) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return new Date(str + 'T12:00:00.000Z');
  return new Date(str);
};

// ── Generate occurrence dates from start up to today ────────────────────────
function getOccurrences(frequency, start, end) {
  const today = new Date();
  today.setHours(23, 59, 59, 999);
  const cutoff = end && new Date(end) < today ? new Date(end) : today;

  const dates = [];
  const cursor = new Date(start);
  cursor.setHours(0, 0, 0, 0);
  const monthlyAnchorDay = cursor.getDate();

  // Don't generate future dates
  if (cursor > cutoff) return dates;

  while (cursor <= cutoff) {
    dates.push(new Date(cursor));
    if (frequency === 'weekly') {
      cursor.setDate(cursor.getDate() + 7);
    } else if (frequency === 'biweekly') {
      cursor.setDate(cursor.getDate() + 14);
    } else {
      // Clamp to the last day of the next month instead of letting Date overflow
      // Jan 31 into March when February has fewer days.
      const nextMonth = cursor.getMonth() + 1;
      const nextYear = cursor.getFullYear() + Math.floor(nextMonth / 12);
      const normalizedMonth = nextMonth % 12;
      const lastDay = new Date(nextYear, normalizedMonth + 1, 0).getDate();
      cursor.setFullYear(nextYear, normalizedMonth, Math.min(monthlyAnchorDay, lastDay));
    }
  }
  return dates;
}

// Monday 00:00 (local) of the week a date falls in.
function weekStart(date) {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d;
}

// Whether `date` is in the billing period already charged on `charged`: the
// same month, the same week, or for every-two-weeks that week or the next.
function samePeriod(frequency, charged, date) {
  const a = new Date(charged);
  const b = new Date(date);
  if (frequency === 'weekly') return weekStart(a).getTime() === weekStart(b).getTime();
  if (frequency === 'biweekly') {
    const weeks = Math.round((weekStart(b) - weekStart(a)) / (7 * 24 * 60 * 60 * 1000));
    return weeks >= 0 && weeks <= 1;
  }
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth();
}

// End of today (local), the same cutoff getOccurrences uses.
function endOfToday() {
  const today = new Date();
  today.setHours(23, 59, 59, 999);
  return today;
}

// ── Generate missing Expense entries for one recurring record ────────────────
async function generateEntries(rec, client) {
  const lastGen = rec.last_generated ? new Date(rec.last_generated) : null;
  const occurrences = getOccurrences(rec.frequency, rec.start_date, rec.end_date);

  // Filter to only occurrences after last_generated (or all if never generated)
  const toCreate = lastGen
    ? occurrences.filter(d => d > lastGen)
    : occurrences;

  if (toCreate.length === 0) return [];

  // createMany doesn't return ids, so they're set here to be logged.
  const rows = toCreate.map(date => ({
    id:                  randomUUID(),
      user_id:             rec.user_id,
      name:                rec.name,
      amount:              rec.amount,
      category:            rec.category,
      date,
      notes:               rec.notes || null,
      recurring_expense_id: rec.id,
      payment_method_id:   rec.payment_method_id || null,
  }));
  await client.expense.createMany({ data: rows, skipDuplicates: true });
  // A skipped duplicate has no row, so only ids that exist are returned.
  const created = await client.expense.findMany({ where: { id: { in: rows.map(r => r.id) } }, select: { id: true } });
  const createdIds = new Set(created.map(e => e.id));

  // Update last_generated to the most recent occurrence created
  const latest = toCreate[toCreate.length - 1];
  await client.recurringExpense.update({
    where: { id: rec.id },
    data:  { last_generated: latest },
  });
  return rows.map(r => r.id).filter(id => createdIds.has(id));
}

// ── GET all — also runs generation for active records ────────────────────────
router.get('/', isAuthenticated, async (req, res, next) => {
  try {
    const items = await prisma.recurringExpense.findMany({
      where: { user_id: req.user.id },
      orderBy: { start_date: 'desc' },
      include: CARD_SELECT,
    });

    // Generate missing entries for active recurring expenses
    // Each record runs in its own transaction with its Activity entry, so the
    // Automation page can revert what was added.
    await Promise.all(
      items.filter(r => r.active).map(r => prisma.$transaction(async (tx) => {
        const dates = getOccurrences(r.frequency, r.start_date, r.end_date)
          .filter(d => !r.last_generated || d > new Date(r.last_generated));
        await activityLog.trackChange(tx, req.user.id, {
          action: 'create', recordType: 'expense', source: 'recurring',
          recordId: (ids) => ids[0],
          refs: async (_t, ids) => ({ expense: ids || [] }),
          extra: { reason: { kind: 'recurring', recurring_id: r.id, name: r.name, frequency: r.frequency, dates } },
        }, () => generateEntries(r, tx));
      }))
    );

    res.json(items.map(exactRecurring));
  } catch (err) {
    next(err);
  }
});

// ── POST new recurring expense ────────────────────────────────────────────────
router.post('/', isAuthenticated, validateBody(recurringExpense), async (req, res, next) => {
  try {
    const { name, amount, category, frequency, start_date, end_date, notes, payment_method_id } = req.body;
    if (!name || !amount || !frequency || !start_date) {
      return res.status(400).json({ error: 'name, amount, frequency, and start_date are required' });
    }
    if (end_date && parseLocalDate(end_date) < parseLocalDate(start_date)) {
      return res.status(400).json({ error: 'End date cannot be before start date' });
    }
    await requireOwned('paymentMethod', payment_method_id, req.user.id, 'Payment method');

    const { result: rec, activity } = await prisma.$transaction((tx) => activityLog.trackSetupChange(tx, req.user.id, {
      action: 'create', recordType: 'recurring_expense',
      // The past occurrences it generates are part of the add (undo removes them).
      extraRefs: generatedRefs,
    }, async () => {
      const created = await tx.recurringExpense.create({
        data: {
          user_id:    req.user.id,
          name,
          amount:     parseFloat(amount),
          category:   category  || null,
          frequency,
          start_date: parseLocalDate(start_date),
          end_date:   end_date  ? parseLocalDate(end_date) : null,
          notes:      notes     || null,
          active:     true,
          payment_method_id: payment_method_id || null,
        },
      });

      // Immediately generate all past occurrences
      await generateEntries(created, tx);
      return tx.recurringExpense.findUnique({ where: { id: created.id }, include: CARD_SELECT });
    }));

    res.json({ ...exactRecurring(rec), activity_id: activity?.id ?? null });
  } catch (err) {
    next(err);
  }
});

// ── PUT update (also handles pause/resume via active field) ──────────────────
router.put('/:id', isAuthenticated, validateBody(updateRecurringExpense), async (req, res, next) => {
  try {
    const existing = await prisma.recurringExpense.findUnique({ where: { id: req.params.id } });
    if (!existing || existing.user_id !== req.user.id) {
      return res.status(404).json({ error: 'Not found' });
    }

    const { name, amount, category, frequency, start_date, end_date, notes, active, payment_method_id } = req.body;
    if (payment_method_id !== undefined) await requireOwned('paymentMethod', payment_method_id, req.user.id, 'Payment method');
    const data = {};
    if (name       !== undefined) data.name       = name;
    if (amount     !== undefined) data.amount     = parseFloat(amount);
    if (category   !== undefined) data.category   = category || null;
    if (frequency  !== undefined) data.frequency  = frequency;
    if (start_date !== undefined) data.start_date = parseLocalDate(start_date);
    if (end_date   !== undefined) data.end_date   = end_date ? parseLocalDate(end_date) : null;
    if (notes      !== undefined) data.notes      = notes || null;
    if (payment_method_id !== undefined) data.payment_method_id = payment_method_id || null;

    // A new start day or frequency moves the schedule: an occurrence that
    // lands in the period already charged (Nov 15 charged, start moved to the
    // 20th) is counted as charged, so the period isn't charged twice.
    const scheduleMoved = (data.start_date && data.start_date.getTime() !== new Date(existing.start_date).getTime())
      || (data.frequency && data.frequency !== existing.frequency);
    if (scheduleMoved && existing.last_generated) {
      const charged = new Date(existing.last_generated);
      const covered = getOccurrences(data.frequency ?? existing.frequency, data.start_date ?? existing.start_date, data.end_date !== undefined ? data.end_date : existing.end_date)
        .filter((d) => d > charged && samePeriod(existing.frequency, charged, d));
      if (covered.length) data.last_generated = covered[covered.length - 1];
    }

    // Resuming from paused: the months it was paused aren't charged. Only
    // occurrences after today are generated from here on.
    const wasInactive = !existing.active;
    const nowActive   = active === true;
    if (active !== undefined) data.active = Boolean(active);
    if (wasInactive && nowActive) data.last_generated = endOfToday();

    const effectiveStart = data.start_date ?? existing.start_date;
    const effectiveEnd = data.end_date !== undefined ? data.end_date : existing.end_date;
    if (effectiveEnd && new Date(effectiveEnd) < new Date(effectiveStart)) {
      return res.status(400).json({ error: 'End date cannot be before start date' });
    }

    const { result: updated, activity } = await prisma.$transaction((tx) => activityLog.trackSetupChange(tx, req.user.id, {
      action: 'edit', recordType: 'recurring_expense', id: req.params.id,
      extraRefs: (t) => generatedRefs(t, { id: req.params.id }),
    }, async () => {
      const saved = await tx.recurringExpense.update({ where: { id: req.params.id }, data });

      // If still active after update, generate any new entries
      if (saved.active) {
        await generateEntries(saved, tx);
      }
      return tx.recurringExpense.findUnique({ where: { id: saved.id }, include: CARD_SELECT });
    }));

    res.json({ ...exactRecurring(updated), activity_id: activity?.id ?? null });
  } catch (err) {
    next(err);
  }
});

// ── DELETE recurring expense and all its generated entries ───────────────────
router.delete('/:id', isAuthenticated, async (req, res, next) => {
  try {
    const existing = await prisma.recurringExpense.findUnique({ where: { id: req.params.id } });
    if (!existing || existing.user_id !== req.user.id) {
      return res.status(404).json({ error: 'Not found' });
    }

    // Delete all auto-generated expense entries tied to this recurring record.
    // They are logged with it, so undo brings them all back.
    const { activity } = await prisma.$transaction((tx) => activityLog.trackSetupChange(tx, req.user.id, {
      action: 'delete', recordType: 'recurring_expense', id: req.params.id,
    }, async () => {
      await tx.expense.deleteMany({ where: { recurring_expense_id: req.params.id, user_id: req.user.id } });
      await tx.recurringExpense.delete({ where: { id: req.params.id } });
    }));

    res.json({ success: true, activity_id: activity?.id ?? null });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
