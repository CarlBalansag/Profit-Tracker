// Activity log + Undo API; the rules live in services/activityLog.js.
const express = require('express');
const router = express.Router();
const { listActivity } = require('../services/activityLog');
const { undoOrRevert } = require('../services/automation');
const { attachSources, attachRecords } = require('../services/email/review');

const isAuthenticated = (req, res, next) => {
  if (req.user) return next();
  res.status(401).json({ message: 'Unauthorized' });
};

// GET /api/activity?before=<iso>&limit=50[&group=records|setup][&source=email|auto|carrier|...] -- newest first.
router.get('/', isAuthenticated, async (req, res, next) => {
  try {
    const page = await listActivity(req.user.id, req.query);
    // The Automation page: each email change with the email it came from.
    // Only the email entries get one; the other automatic changes get just the
    // record as it is now. The page's order stays.
    if (req.query.source === 'email' || req.query.source === 'auto') {
      const emailEntries = page.entries.filter((e) => e.source === 'email');
      const withSources = new Map((await attachSources(req.user.id, emailEntries)).map((e) => [e.id, e]));
      const others = await attachRecords(req.user.id, page.entries.filter((e) => e.source !== 'email'));
      for (const e of others) withSources.set(e.id, e);
      page.entries = page.entries.map((e) => withSources.get(e.id) || e);
    }
    res.json(page);
  } catch (err) {
    next(err);
  }
});

// POST /api/activity/:id/undo
router.post('/:id/undo', isAuthenticated, async (req, res, next) => {
  try {
    res.json(await undoOrRevert(req.user.id, req.params.id));
  } catch (err) {
    next(err);
  }
});

module.exports = router;
