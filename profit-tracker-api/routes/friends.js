const express = require('express');
const { createHash, randomBytes } = require('node:crypto');
const { z } = require('zod');
const router = express.Router();
const prisma = require('../prisma');
const { validateBody, validateQuery } = require('../middleware/validate');
const { friendsLimiter } = require('../middleware/rateLimiters');
const { sendToUser } = require('../services/push');
const { normalizeHandle, handleProblem, HANDLE_MESSAGES } = require('../services/friendsHandle');
const {
  DELAY_CHOICES, loadSettings, peopleFor, personHeader, itemsFor, feedFor, boardFor, statsFor,
} = require('../services/friendsView');
const { windowFor } = require('../services/friendsStats');

// Friends (docs/superpowers/specs/2026-12-21-friends-design.md): follow people
// by their exact username and see what they share with you. Everything a
// follower sees of someone else comes from services/friendsView.js.

const isAuthenticated = (req, res, next) => {
  if (req.user) return next();
  res.status(401).json({ message: 'Unauthorized' });
};

const fail = (res, status, error) => res.status(status).json({ error });
const NOT_FOUND = 'No one has that username.';
const NEEDS_SETUP = 'Pick your username first.';
const PROFIT_NEEDS_SALES = 'Profit can only be shared when Sales is.';
const NAME_RULE = 'Use a name of 1 to 40 characters.';
const DELAY_RULE = 'Pick right away, 1 hour, 6 hours or 1 day.';

const person = (user) => ({ user_id: user.id, handle: user.handle, display_name: user.display_name });
const byName = (a, b) => String(a.display_name || '').localeCompare(String(b.display_name || ''));

// Someone the signed-in user can find: they exist and haven't blocked them.
async function findVisible(viewerId, rawHandle) {
  const handle = normalizeHandle(rawHandle);
  if (!handle) return null;
  const user = await prisma.user.findUnique({ where: { handle }, select: { id: true, handle: true, display_name: true } });
  if (!user) return null;
  if (user.id === viewerId) return { self: true, user };
  const block = await prisma.followBlock.findUnique({ where: { blocker_id_blocked_id: { blocker_id: user.id, blocked_id: viewerId } } });
  return block ? null : { user };
}

async function meView(userId) {
  const [user, settings, followers, blocks, followingCount] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { handle: true, display_name: true } }),
    loadSettings(prisma, userId),
    prisma.follow.findMany({ where: { followee_id: userId }, include: { follower: { select: { id: true, handle: true, display_name: true } } } }),
    prisma.followBlock.findMany({ where: { blocker_id: userId }, include: { blocked: { select: { id: true, handle: true, display_name: true } } } }),
    prisma.follow.count({ where: { follower_id: userId } }),
  ]);
  return {
    handle: user?.handle ?? null,
    display_name: user?.display_name ?? null,
    settings,
    followers: followers.map((f) => ({
      ...person(f.follower),
      shares: { buys: f.share_buys, sales: f.share_sales, profit: f.share_profit && f.share_sales },
      followed_at: f.created_at.toISOString(),
    })).sort(byName),
    removed: blocks.map((b) => person(b.blocked)).sort(byName),
    following_count: followingCount,
  };
}

router.get('/me', isAuthenticated, async (req, res, next) => {
  try {
    res.json(await meView(req.user.id));
  } catch (err) {
    next(err);
  }
});

const meBody = z.object({
  handle: z.string().max(100).optional(),
  display_name: z.string().max(200).optional(),
  default_buys: z.boolean().optional(),
  default_sales: z.boolean().optional(),
  default_profit: z.boolean().optional(),
  buy_delay_minutes: z.number().int().optional(),
  paused: z.boolean().optional(),
}).strict();

// A username in the body counts against the friends limit like a lookup:
// "taken" or not would otherwise be a faster way to walk the usernames.
const limitUsernames = (req, res, next) => (req.body?.handle !== undefined ? friendsLimiter(req, res, next) : next());

router.put('/me', isAuthenticated, limitUsernames, validateBody(meBody), async (req, res, next) => {
  try {
    const userId = req.user.id;
    const body = req.body;
    const current = await prisma.user.findUnique({ where: { id: userId }, select: { handle: true } });
    if (!current?.handle && (body.handle === undefined || body.display_name === undefined)) {
      return fail(res, 400, 'Pick a username and a name first.');
    }
    const userData = {};
    if (body.handle !== undefined) {
      const handle = normalizeHandle(body.handle);
      const problem = handleProblem(handle);
      if (problem) return fail(res, problem === HANDLE_MESSAGES.taken ? 409 : 400, problem);
      userData.handle = handle;
    }
    if (body.display_name !== undefined) {
      const name = body.display_name.trim();
      if (name.length < 1 || name.length > 40) return fail(res, 400, NAME_RULE);
      userData.display_name = name;
    }
    const settings = { ...(await loadSettings(prisma, userId)) };
    for (const key of ['default_buys', 'default_sales', 'default_profit', 'buy_delay_minutes', 'paused']) {
      if (body[key] !== undefined) settings[key] = body[key];
    }
    if (!DELAY_CHOICES.includes(settings.buy_delay_minutes)) return fail(res, 400, DELAY_RULE);
    if (settings.default_profit && !settings.default_sales) return fail(res, 400, PROFIT_NEEDS_SALES);

    try {
      await prisma.$transaction([
        ...(Object.keys(userData).length ? [prisma.user.update({ where: { id: userId }, data: userData })] : []),
        prisma.friendSettings.upsert({ where: { user_id: userId }, create: { user_id: userId, ...settings }, update: settings }),
      ]);
    } catch (err) {
      if (err?.code === 'P2002') return fail(res, 409, HANDLE_MESSAGES.taken);
      throw err;
    }
    res.json(await meView(userId));
  } catch (err) {
    next(err);
  }
});

const lookupQuery = z.object({ handle: z.string().max(100) }).strict();

router.get('/lookup', isAuthenticated, friendsLimiter, validateQuery(lookupQuery), async (req, res, next) => {
  try {
    const found = await findVisible(req.user.id, req.query.handle);
    if (!found) return fail(res, 404, NOT_FOUND);
    if (found.self) return fail(res, 400, "That's you.");
    const follow = await prisma.follow.findUnique({
      where: { follower_id_followee_id: { follower_id: req.user.id, followee_id: found.user.id } },
      select: { id: true },
    });
    res.json({ handle: found.user.handle, display_name: found.user.display_name, following: Boolean(follow) });
  } catch (err) {
    next(err);
  }
});

// A new follow starts with what the followee shares with new followers.
async function createFollow(followerId, followeeId) {
  const defaults = await loadSettings(prisma, followeeId);
  try {
    await prisma.follow.create({
      data: {
        follower_id: followerId,
        followee_id: followeeId,
        share_buys: defaults.default_buys,
        share_sales: defaults.default_sales,
        share_profit: defaults.default_profit && defaults.default_sales,
      },
    });
    return true;
  } catch (err) {
    if (err?.code === 'P2002') return false; // already following (two taps at once)
    throw err;
  }
}

async function notifyNewFollower(follower, followeeId) {
  const prefs = await prisma.notificationSettings.findUnique({ where: { user_id: followeeId }, select: { new_follower: true } });
  if (prefs?.new_follower === false) return;
  Promise.resolve()
    .then(() => sendToUser(followeeId, {
      title: 'New follower',
      body: `${follower.display_name} (@${follower.handle}) started following you`,
      url: '/friends?sharing=1',
      tag: `follow-${follower.id}`,
    }))
    .catch((err) => console.warn('[friends] new-follower push failed:', err?.message || err));
}

const followBody = z.object({ handle: z.string().max(100) }).strict();

router.post('/follow', isAuthenticated, friendsLimiter, validateBody(followBody), async (req, res, next) => {
  try {
    const me = await prisma.user.findUnique({ where: { id: req.user.id }, select: { id: true, handle: true, display_name: true } });
    if (!me?.handle) return fail(res, 400, NEEDS_SETUP);
    const found = await findVisible(me.id, req.body.handle);
    if (!found) return fail(res, 404, NOT_FOUND);
    if (found.self) return fail(res, 400, "You can't follow yourself.");
    const created = await createFollow(me.id, found.user.id);
    if (created) {
      try {
        await notifyNewFollower(me, found.user.id);
      } catch (err) {
        console.warn('[friends] new-follower push skipped:', err?.message || err);
      }
    }
    res.status(created ? 201 : 200).json({ handle: found.user.handle, display_name: found.user.display_name });
  } catch (err) {
    next(err);
  }
});

router.delete('/follow/:handle', isAuthenticated, async (req, res, next) => {
  try {
    const handle = normalizeHandle(req.params.handle);
    if (handle) await prisma.follow.deleteMany({ where: { follower_id: req.user.id, followee: { handle } } });
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

// --- The Friends page and person pages --------------------------------------
// Everything covers the last 30 days. The app sends its own date as `today`
// (YYYY-MM-DD); the server uses it only within a day of its own date.

const today = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional();
const todayQuery = z.object({ today }).strict();
const windowOf = (query, now) => windowFor(query.today || null, now);

router.get('/', isAuthenticated, validateQuery(todayQuery), async (req, res, next) => {
  try {
    const userId = req.user.id;
    const now = new Date();
    const win = windowOf(req.query, now);
    const [me, people] = await Promise.all([
      prisma.user.findUnique({ where: { id: userId }, select: { handle: true } }),
      peopleFor(prisma, userId, win, now),
    ]);
    res.json({ set_up: Boolean(me?.handle), window: { from: win.from, to: win.to }, people: people.people, totals: people.totals });
  } catch (err) {
    next(err);
  }
});

// Everything the people you follow share with you, newest first.
const feedQuery = z.object({
  type: z.enum(['all', 'buys', 'sales']).optional(),
  handle: z.string().trim().min(1).max(40).optional(),
  q: z.string().trim().min(2).max(60).optional(),
  cursor: z.string().max(500).optional(),
  today,
}).strict();

router.get('/feed', isAuthenticated, validateQuery(feedQuery), async (req, res, next) => {
  try {
    const { type, handle, q, cursor } = req.query;
    const now = new Date();
    res.json(await feedFor(prisma, req.user.id, {
      type: type || 'all', handle: handle || null, q: q || null, cursor: cursor || null, now, since: windowOf(req.query, now).start,
    }));
  } catch (err) {
    next(err);
  }
});

// You and the people who share profit with you, ranked by profit over the
// last 7 and 30 days, the profit trend and what friends are buying.
router.get('/board', isAuthenticated, validateQuery(todayQuery), async (req, res, next) => {
  try {
    const now = new Date();
    res.json(await boardFor(prisma, req.user.id, windowOf(req.query, now), now));
  } catch (err) {
    next(err);
  }
});

const pageQuery = z.object({
  type: z.enum(['buys', 'sales']).optional(),
  cursor: z.string().max(500).optional(),
  today,
}).strict();

// A person page's list. Only its first page sends `person` (later pages send
// null): the header reads the 30 days for "last active", and Show more
// shouldn't redo that.
async function personPage(viewerId, ownerId, query, { preview = false } = {}) {
  const now = new Date();
  const win = windowOf(query, now);
  const first = !query.cursor;
  const person = await personHeader(prisma, viewerId, ownerId, win, now, { activity: first, preview });
  if (!person) return null;
  const page = await itemsFor(prisma, viewerId, ownerId, { type: query.type || 'buys', cursor: query.cursor || null, now, since: win.start });
  return { person: first ? person : null, items: page.items, next_cursor: page.next_cursor };
}

router.get('/people/:handle', isAuthenticated, validateQuery(pageQuery), async (req, res, next) => {
  try {
    const found = await findVisible(req.user.id, req.params.handle);
    const page = found && !found.self ? await personPage(req.user.id, found.user.id, req.query) : null;
    if (!page) return fail(res, 404, NOT_FOUND);
    res.json(page);
  } catch (err) {
    next(err);
  }
});

// The charts and sections of a person page, with what you both bought.
router.get('/people/:handle/stats', isAuthenticated, validateQuery(todayQuery), async (req, res, next) => {
  try {
    const found = await findVisible(req.user.id, req.params.handle);
    const now = new Date();
    const out = found && !found.self
      ? await statsFor(prisma, req.user.id, found.user.id, windowOf(req.query, now), now, { compare: true })
      : null;
    if (!out) return fail(res, 404, NOT_FOUND);
    res.json(out);
  } catch (err) {
    next(err);
  }
});

// --- Your followers -----------------------------------------------------------

const NOT_A_FOLLOWER = "They don't follow you.";
const followerOf = (followerId, followeeId) => prisma.follow.findUnique({
  where: { follower_id_followee_id: { follower_id: followerId, followee_id: followeeId } },
});

// What you see as one of your followers.
router.get('/preview/:followerId', isAuthenticated, validateQuery(pageQuery), async (req, res, next) => {
  try {
    const follow = await followerOf(req.params.followerId, req.user.id);
    const page = follow ? await personPage(req.params.followerId, req.user.id, req.query, { preview: true }) : null;
    if (!page) return fail(res, 404, NOT_A_FOLLOWER);
    res.json(page);
  } catch (err) {
    next(err);
  }
});

// The preview's charts and sections. It never compares with the follower's
// own buys, so nothing of theirs is read.
router.get('/preview/:followerId/stats', isAuthenticated, validateQuery(todayQuery), async (req, res, next) => {
  try {
    const follow = await followerOf(req.params.followerId, req.user.id);
    const now = new Date();
    const out = follow
      ? await statsFor(prisma, req.params.followerId, req.user.id, windowOf(req.query, now), now, { compare: false })
      : null;
    if (!out) return fail(res, 404, NOT_A_FOLLOWER);
    res.json(out);
  } catch (err) {
    next(err);
  }
});

const sharesBody = z.object({ buys: z.boolean(), sales: z.boolean(), profit: z.boolean() }).strict();

router.put('/followers/:followerId', isAuthenticated, validateBody(sharesBody), async (req, res, next) => {
  try {
    const { buys, sales, profit } = req.body;
    if (profit && !sales) return fail(res, 400, PROFIT_NEEDS_SALES);
    const follow = await followerOf(req.params.followerId, req.user.id);
    if (!follow) return fail(res, 404, NOT_A_FOLLOWER);
    const row = await prisma.follow.update({
      where: { id: follow.id },
      data: { share_buys: buys, share_sales: sales, share_profit: profit },
    });
    res.json({ shares: { buys: row.share_buys, sales: row.share_sales, profit: row.share_profit && row.share_sales } });
  } catch (err) {
    next(err);
  }
});

// Remove a follower: their follow of you goes, and they can't follow you
// again until you allow them. Your own follow of them is left alone.
router.post('/followers/:followerId/remove', isAuthenticated, async (req, res, next) => {
  try {
    const userId = req.user.id;
    const follow = await followerOf(req.params.followerId, userId);
    if (!follow) return fail(res, 404, NOT_A_FOLLOWER);
    await prisma.$transaction([
      prisma.follow.deleteMany({ where: { follower_id: follow.follower_id, followee_id: userId } }),
      prisma.followBlock.upsert({
        where: { blocker_id_blocked_id: { blocker_id: userId, blocked_id: follow.follower_id } },
        create: { blocker_id: userId, blocked_id: follow.follower_id },
        update: {},
      }),
    ]);
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

router.delete('/blocks/:userId', isAuthenticated, async (req, res, next) => {
  try {
    await prisma.followBlock.deleteMany({ where: { blocker_id: req.user.id, blocked_id: req.params.userId } });
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

// --- Invite links -----------------------------------------------------------
// A one-use link: whoever opens it (signed in, username set up) and the
// person who made it end up following each other. It never creates an
// account. Only the sha256 of the token is stored, as for sign-up invites.

const INVITE_DAYS = 7;
const LINK_GONE = 'This link has been used or has expired.';
const hashToken = (token) => createHash('sha256').update(token).digest('hex');

router.post('/invites', isAuthenticated, async (req, res, next) => {
  try {
    const userId = req.user.id;
    const me = await prisma.user.findUnique({ where: { id: userId }, select: { handle: true } });
    if (!me?.handle) return fail(res, 400, NEEDS_SETUP);
    const now = new Date();
    const token = randomBytes(24).toString('base64url');
    const expiresAt = new Date(now.getTime() + INVITE_DAYS * 24 * 60 * 60 * 1000);
    await prisma.$transaction([
      prisma.friendInvite.updateMany({ where: { user_id: userId, consumed_at: null }, data: { consumed_at: now } }),
      prisma.friendInvite.create({ data: { user_id: userId, token_hash: hashToken(token), expires_at: expiresAt } }),
    ]);
    res.status(201).json({ path: `/friends/join/${token}`, expires_at: expiresAt.toISOString() });
  } catch (err) {
    next(err);
  }
});

class LinkGone extends Error {}

// Inside a transaction: a follow from follower to followee, with followee's
// defaults, unless there already is one. True when it was created.
async function ensureFollow(tx, followerId, followeeId) {
  const existing = await tx.follow.findUnique({ where: { follower_id_followee_id: { follower_id: followerId, followee_id: followeeId } }, select: { id: true } });
  if (existing) return false;
  const defaults = await loadSettings(tx, followeeId);
  await tx.follow.create({
    data: {
      follower_id: followerId,
      followee_id: followeeId,
      share_buys: defaults.default_buys,
      share_sales: defaults.default_sales,
      share_profit: defaults.default_profit && defaults.default_sales,
    },
  });
  return true;
}

const tokenBody = z.object({ token: z.string().min(1).max(200) }).strict();

// A link the person opening it may use: 410 when it's used, expired, unknown
// or from someone who removed them, 400 when it's their own. removedByYou
// means they removed the sender, which only "Allow again" undoes.
async function liveInvite(token, viewerId) {
  const invite = await prisma.friendInvite.findUnique({
    where: { token_hash: hashToken(token) },
    include: { user: { select: { id: true, handle: true, display_name: true } } },
  });
  if (!invite || invite.consumed_at || invite.expires_at <= new Date()) return { status: 410, error: LINK_GONE };
  if (invite.user_id === viewerId) return { status: 400, error: "That's your own link." };
  const blockBetween = (blocker, blocked) => prisma.followBlock.findUnique({
    where: { blocker_id_blocked_id: { blocker_id: blocker, blocked_id: blocked } },
  });
  if (await blockBetween(invite.user_id, viewerId)) return { status: 410, error: LINK_GONE };
  return { inviter: invite.user, removedByYou: Boolean(await blockBetween(viewerId, invite.user_id)) };
}

// Who sent this link, so the join page can ask before anything is shared.
// Uses nothing up and works before setup. POST keeps the token out of URLs.
router.post('/invites/peek', isAuthenticated, friendsLimiter, validateBody(tokenBody), async (req, res, next) => {
  try {
    const found = await liveInvite(req.body.token, req.user.id);
    if (found.error) return fail(res, found.status, found.error);
    res.json({ handle: found.inviter.handle, display_name: found.inviter.display_name, removed_by_you: found.removedByYou });
  } catch (err) {
    next(err);
  }
});

router.post('/invites/accept', isAuthenticated, friendsLimiter, validateBody(tokenBody), async (req, res, next) => {
  try {
    const me = await prisma.user.findUnique({ where: { id: req.user.id }, select: { id: true, handle: true, display_name: true } });
    if (!me?.handle) return fail(res, 400, NEEDS_SETUP);
    const found = await liveInvite(req.body.token, me.id);
    if (found.error) return fail(res, found.status, found.error);
    const inviter = found.inviter;
    if (found.removedByYou) return fail(res, 409, `You removed ${inviter.display_name}. Allow them again under Sharing first.`);

    const now = new Date();
    let followedThem;
    try {
      followedThem = await prisma.$transaction(async (tx) => {
        const used = await tx.friendInvite.updateMany({
          where: { token_hash: hashToken(req.body.token), consumed_at: null, expires_at: { gt: now } },
          data: { consumed_at: now, consumed_by_id: me.id },
        });
        if (used.count !== 1) throw new LinkGone();
        const created = await ensureFollow(tx, me.id, inviter.id);
        await ensureFollow(tx, inviter.id, me.id);
        return created;
      });
    } catch (err) {
      if (err instanceof LinkGone) return fail(res, 410, LINK_GONE);
      throw err;
    }
    if (followedThem) {
      try {
        await notifyNewFollower(me, inviter.id);
      } catch (err) {
        console.warn('[friends] new-follower push skipped:', err?.message || err);
      }
    }
    res.json({ handle: inviter.handle, display_name: inviter.display_name });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
module.exports.createFollow = createFollow;
module.exports.notifyNewFollower = notifyNewFollower;
