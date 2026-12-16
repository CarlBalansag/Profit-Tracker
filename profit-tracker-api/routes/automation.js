// Automation page API: review and revert every automatic change
// (services/automation.js). The email-only parts (naming a purchase, settings)
// stay in routes/email.js.
const express = require('express');
const { z } = require('zod');
const { validateBody } = require('../middleware/validate');
const { toConfirmCount, confirmEntries, revertEntry, lastRuns } = require('../services/automation');

const router = express.Router();

const isAuthenticated = (req, res, next) => {
  if (req.user) return next();
  res.status(401).json({ message: 'Unauthorized' });
};

const fail = (err, res, next) => (err.status ? res.status(err.status).json({ error: err.message }) : next(err));

// How many automatic changes wait for a check, and when each job last ran.
router.get('/review', isAuthenticated, async (req, res, next) => {
  try {
    const [to_confirm, last_runs] = await Promise.all([toConfirmCount(req.user.id), lastRuns(req.user.id)]);
    res.json({ to_confirm, last_runs });
  } catch (err) { next(err); }
});

const confirmBody = z.object({ ids: z.array(z.string().uuid()).min(1).max(500) }).strict();
router.post('/confirm', isAuthenticated, validateBody(confirmBody), async (req, res, next) => {
  try { res.json({ confirmed: await confirmEntries(req.user.id, req.body.ids) }); } catch (err) { next(err); }
});

router.post('/:id/revert', isAuthenticated, async (req, res, next) => {
  try { res.json(await revertEntry(req.user.id, req.params.id)); } catch (err) { fail(err, res, next); }
});

module.exports = router;
