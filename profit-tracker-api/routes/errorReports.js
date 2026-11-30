// The app's own error reports (services/errorReports.js):
//   POST /api/error-reports/client  an error the browser hit (crash, uncaught
//                                   error, a save that never reached the server)
//   POST /api/error-reports         "Report an issue" from the sidebar
const express = require('express');
const { z } = require('zod');
const { validateBody } = require('../middleware/validate');
const { record } = require('../services/errorReports');

const router = express.Router();

const isAuthenticated = (req, res, next) => {
  if (req.user) return next();
  res.status(401).json({ message: 'Unauthorized' });
};

// A browser stuck in an error loop can't fill the table: per person, at most
// this many automatic reports in the window (issue reports have their own cap).
const WINDOW_MS = 10 * 60 * 1000;
const LIMITS = { client: 30, report: 10 };
const recent = new Map();
function allow(userId, bucket, now = Date.now()) {
  const key = `${bucket}:${userId}`;
  const times = (recent.get(key) || []).filter((t) => now - t < WINDOW_MS);
  if (times.length >= LIMITS[bucket]) { recent.set(key, times); return false; }
  times.push(now);
  recent.set(key, times);
  if (recent.size > 5000) recent.clear();
  return true;
}

const text = (max) => z.string().max(max);
const clientError = z.object({
  kind: z.enum(['crash', 'unhandled', 'network', 'save-failed']),
  message: text(2000).min(1),
  stack: text(8000).optional().nullable(),
  page: text(500).optional().nullable(),
  app_version: text(20).optional().nullable(),
  status: z.number().int().min(0).max(999).optional().nullable(),
  method: text(10).optional().nullable(),
  path: text(500).optional().nullable(),
});

const recentError = z.object({
  kind: text(40).optional().nullable(),
  message: text(500),
  at: text(40).optional().nullable(),
});
const issueReport = z.object({
  description: z.string().trim().min(1, 'Say what went wrong').max(2000, 'Keep it under 2,000 characters'),
  page: text(500).optional().nullable(),
  app_version: text(20).optional().nullable(),
  recent_errors: z.array(recentError).max(5).optional(),
});

router.post('/client', isAuthenticated, validateBody(clientError), async (req, res) => {
  if (!allow(req.user.id, 'client')) return res.status(202).json({ ok: true, skipped: true });
  const b = req.body;
  const where = b.path ? `${b.method || ''} ${b.path}`.trim() : null;
  const kind = b.kind === 'save-failed' || b.kind === 'network'
    ? `${b.kind}${b.status ? ` ${b.status}` : ''}${where ? ` ${where}` : ''}`
    : b.kind;
  // An answer of 500 means the server already reported it from its side.
  if (b.kind === 'save-failed' && b.status === 500) return res.status(202).json({ ok: true, skipped: true });
  await record({
    source: 'client',
    kind,
    message: b.message,
    detail: b.stack || null,
    page: b.page,
    appVersion: b.app_version,
    userId: req.user.id,
    userAgent: req.get('User-Agent'),
  });
  res.status(202).json({ ok: true });
});

router.post('/', isAuthenticated, validateBody(issueReport), async (req, res) => {
  if (!allow(req.user.id, 'report')) {
    return res.status(429).json({ error: 'Too many reports in a short time. Try again in a few minutes.' });
  }
  const b = req.body;
  const errors = (b.recent_errors || [])
    .map((e) => `${e.at ? `${e.at} ` : ''}${e.kind ? `[${e.kind}] ` : ''}${e.message}`)
    .join('\n');
  const row = await record({
    source: 'report',
    kind: 'report',
    message: b.description,
    detail: errors || null,
    page: b.page,
    appVersion: b.app_version,
    userId: req.user.id,
    userAgent: req.get('User-Agent'),
  });
  if (!row) return res.status(503).json({ error: "Couldn't send the report right now. Try again in a minute." });
  res.status(201).json({ ok: true });
});

module.exports = router;
module.exports._allow = allow;
module.exports._recent = recent;
