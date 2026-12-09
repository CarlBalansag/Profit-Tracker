const express = require('express');
const router = express.Router();
const prisma = require('../prisma');

// The Dashboard notes dialog: one free-text note per user, for their own
// reminders. A save says which version it was typed on (base_updated_at); if
// the note changed since (another device saved first), the save is refused
// with the newer copy so the app can let the user pick, instead of one device
// quietly wiping out the other's text.

const MAX_LENGTH = 20000;

const isAuthenticated = (req, res, next) => {
  if (req.user) return next();
  res.status(401).json({ message: 'Unauthorized' });
};

const present = (row) => ({
  body: row?.body ?? '',
  updated_at: row?.updated_at ? row.updated_at.toISOString() : null,
});

const readNote = (userId) => prisma.dashboardNote.findUnique({ where: { user_id: userId } });

router.get('/', isAuthenticated, async (req, res, next) => {
  try {
    res.json({ note: present(await readNote(req.user.id)) });
  } catch (err) {
    next(err);
  }
});

function parseBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'Expected a JSON object' };
  const extra = Object.keys(body).filter((key) => !['body', 'base_updated_at', 'force'].includes(key));
  if (extra.length) return { error: `Unknown field: ${extra[0]}` };
  if (typeof body.body !== 'string') return { error: 'body must be text' };
  if (body.body.length > MAX_LENGTH) return { error: `Notes can be up to ${MAX_LENGTH.toLocaleString('en-US')} characters` };
  if (body.force !== undefined && typeof body.force !== 'boolean') return { error: 'force must be true or false' };
  let base = null;
  if (body.base_updated_at !== undefined && body.base_updated_at !== null) {
    if (typeof body.base_updated_at !== 'string' || Number.isNaN(Date.parse(body.base_updated_at))) {
      return { error: 'base_updated_at must be a date' };
    }
    base = new Date(body.base_updated_at);
  }
  return { text: body.body, base, force: body.force === true };
}

router.put('/', isAuthenticated, async (req, res, next) => {
  const parsed = parseBody(req.body);
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  const userId = req.user.id;
  const now = new Date();

  try {
    if (parsed.force) {
      const row = await prisma.dashboardNote.upsert({
        where: { user_id: userId },
        create: { user_id: userId, body: parsed.text, updated_at: now },
        update: { body: parsed.text, updated_at: now },
      });
      return res.json({ note: present(row) });
    }

    if (parsed.base) {
      // Only the version the user was editing may be replaced; one statement,
      // so two saves racing can't both pass the check.
      const { count } = await prisma.dashboardNote.updateMany({
        where: { user_id: userId, updated_at: parsed.base },
        data: { body: parsed.text, updated_at: now },
      });
      if (count === 1) return res.json({ note: present({ body: parsed.text, updated_at: now }) });
    } else {
      try {
        const row = await prisma.dashboardNote.create({ data: { user_id: userId, body: parsed.text, updated_at: now } });
        return res.json({ note: present(row) });
      } catch (err) {
        if (err?.code !== 'P2002') throw err;
      }
    }

    // The note changed (or was made) somewhere else since this copy was loaded.
    const current = await readNote(userId);
    if (!current) {
      // It was there when loaded but is gone now; nothing to overwrite.
      const row = await prisma.dashboardNote.create({ data: { user_id: userId, body: parsed.text, updated_at: now } });
      return res.json({ note: present(row) });
    }
    return res.status(409).json({ error: 'This note was changed on another device.', note: present(current) });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
module.exports.MAX_LENGTH = MAX_LENGTH;
