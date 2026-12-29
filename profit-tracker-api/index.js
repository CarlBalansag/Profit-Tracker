require('dotenv').config();
const monitoring = require('./monitoring');
const express = require('express');
const cors = require('cors');
const compression = require('compression');
const helmet = require('helmet');
const prisma = require('./prisma');
const { CONNECT_TIMEOUT_SECONDS } = require('./services/databaseConnection');
const { Pool } = require('pg');
const session = require('express-session');
const pgSession = require('connect-pg-simple')(session);
const { firebaseConfig, getFirebaseAuth } = require('./services/firebase');
const { createFirebaseAuth } = require('./routes/firebaseAuth');
const paymentMethodsRouter = require('./routes/paymentMethods');
const inventoryRouter = require('./routes/inventory');
const salesRouter = require('./routes/sales');
const platformsRouter = require('./routes/platforms');
const analyticsRouter = require('./routes/analytics');
const accountsRouter = require('./routes/accounts');
const preferencesRouter = require('./routes/preferences');
const expensesRouter = require('./routes/expenses');
const recurringExpensesRouter = require('./routes/recurringExpenses');
const receiptsRouter = require('./routes/receipts');
const creditCardRouter = require('./routes/creditcard');
const ebayPriceRouter = require('./routes/ebayPrice');
const goalsRouter = require('./routes/goals');
const productNotesRouter = require('./routes/productNotes');
const transactionNotesRouter = require('./routes/transactionNotes');
const refundsRouter = require('./routes/refunds');
const calendarEventsRouter = require('./routes/calendarEvents');
const buyersRouter = require('./routes/buyers');
const apiKeysRouter = require('./routes/apiKeys');
const cashoutsRouter = require('./routes/cashouts');
const dataResetRouter = require('./routes/dataReset');
const { router: invitesRouter } = require('./routes/invites');
const { verifySyncSecret, runScheduledSync } = require('./services/cashouts/syncScheduler');
const mcpRouter = require('./routes/mcp');
const { apiKeyAuth } = require('./middleware/apiKeyAuth');
const { apiLimiter, mcpLimiter } = require('./middleware/rateLimiters');
const { requestLog } = require('./middleware/requestLog');

const app = express();
const isProd = process.env.NODE_ENV === 'production';
const FRONTEND_URL = process.env.FRONTEND_URL || 'http://localhost:5173';
const firebaseSettings = firebaseConfig();
const firebaseAuth = createFirebaseAuth({ prisma, config: firebaseSettings, auth: getFirebaseAuth(firebaseSettings) });

// Guard: refuse to start without a proper session secret (all environments)
if (!process.env.SESSION_SECRET || process.env.SESSION_SECRET.length < 32) {
  console.error('FATAL: SESSION_SECRET must be set to a string of at least 32 characters.');
  process.exit(1);
}

// Trust Render's reverse proxy so secure cookies work over HTTPS
if (isProd) app.set('trust proxy', 1);

// Request log (method, route, status, time; nothing private). Off in tests.
if (process.env.NODE_ENV !== 'test') app.use(requestLog());

// Protective response headers. This server only answers with JSON, so nothing
// it sends may load scripts, be framed, or be guessed into another file type.
// Also drops the "X-Powered-By: Express" header.
app.use(helmet({
  contentSecurityPolicy: { useDefaults: false, directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
  crossOriginResourcePolicy: { policy: 'same-site' },
}));

// Compress all responses — cuts JSON payload size by ~65-75%
app.use(compression());
app.use('/auth', (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

// Allow frontend connection with credentials
app.use(cors({
  origin: FRONTEND_URL,
  credentials: true
}));
// Discord slash commands (/recap). Signed by Discord, so mounted ahead of the
// JSON parser (the signature covers the raw body), the CSRF check and the
// session guard; routes/discordInteractions.js checks the signature and owner.
const discordInteractions = require('./routes/discordInteractions');
app.use('/discord/interactions', discordInteractions.createDiscordInteractions());

// A 5 MiB receipt expands to roughly 6.7 MiB when sent as base64 JSON.
app.use('/auth/firebase', firebaseAuth.preflight, express.json({ limit: '16kb' }));
app.use(express.json({ limit: '7mb' }));

// MCP server for the AI finance assistant — mounted here, ahead of the CSRF
// check and the Firebase session guard below, because neither applies to it:
// a bearer-token client has no browser cookie to forge and no session to
// read. apiKeyAuth is this path's entire auth story; it never falls through
// to firebaseAuth.guard.
app.use('/mcp', apiKeyAuth, mcpLimiter, mcpRouter);

// Background cashout sync — protected by CASHOUT_SYNC_SECRET bearer token.
// Mounted ahead of CSRF and Firebase session guards as it is called by an external scheduler.
app.post('/internal/cashouts/sync', async (req, res) => {
  const authHeader = req.get('Authorization');
  const verify = verifySyncSecret(authHeader);
  if (!verify.ok) {
    return res.status(verify.status || 401).json({ error: verify.message });
  }

  try {
    const summary = await runScheduledSync();
    if (summary.status === 'locked') {
      return res.status(409).json(summary);
    }
    res.json(summary);
  } catch (err) {
    res.status(500).json({ error: 'Background sync error: ' + err.message });
  }
});

// Push notification scheduler -- NOTIFICATIONS_CRON_SECRET bearer token, called
// every few minutes by an outside cron (services/notificationRun.js).
app.post('/internal/notifications/run', async (req, res) => {
  const { verifyRunSecret, runNotifications } = require('./services/notificationRun');
  const verify = verifyRunSecret(req.get('Authorization'));
  if (!verify.ok) return res.status(verify.status || 401).json({ error: verify.message });
  try {
    res.json(await runNotifications());
  } catch (err) {
    console.error('[notifications] run failed:', err.message);
    res.status(500).json({ error: 'Notification run failed.' });
  }
});

// Email sync -- EMAIL_SYNC_SECRET bearer token, called every 10-15 minutes by
// an outside cron (services/email/sync.js). Reads only allow-listed senders.
app.post('/internal/email/sync', async (req, res) => {
  const { verifySyncSecret, startScheduledEmailSync } = require('./services/email/sync');
  const verify = verifySyncSecret(req.get('Authorization'));
  if (!verify.ok) return res.status(verify.status || 401).json({ error: verify.message });
  try {
    // Answers within 20 seconds either way: a long run carries on in the
    // background and the cron service gets "still running" (202), not a timeout.
    const { status, body } = await startScheduledEmailSync();
    res.status(status).json(body);
  } catch (err) {
    console.error('[email] scheduled sync failed:', err?.code || 'error');
    res.status(500).json({ error: 'Email sync failed.' });
  }
});

// Stores users asked ProfitTracker to support, counted across users (no user
// ids or addresses). Same secret as the sync; for planning which store to add next.
app.get('/internal/email/store-requests', async (req, res) => {
  const { verifySyncSecret } = require('./services/email/sync');
  const verify = verifySyncSecret(req.get('Authorization'));
  if (!verify.ok) return res.status(verify.status || 401).json({ error: verify.message });
  try {
    res.json({ stores: await require('./routes/email').storeRequests() });
  } catch (err) {
    console.error('[email] store requests failed:', err?.code || 'error');
    res.status(500).json({ error: 'Could not list store requests.' });
  }
});

// CSRF protection: every state-changing request from the SPA must include this header.
// Browsers never attach custom headers to cross-origin simple requests, so its presence
// proves the request came from JavaScript running on our frontend, not a forged form.
app.use((req, res, next) => {
  const safeMethods = ['GET', 'HEAD', 'OPTIONS'];
  if (safeMethods.includes(req.method)) return next();
  if (req.get('Origin') !== FRONTEND_URL) return res.status(403).json({ error: 'CSRF check failed' });
  if (req.headers['x-requested-with'] === 'XMLHttpRequest') return next();
  return res.status(403).json({ error: 'CSRF check failed' });
});

// Session pool — uses DIRECT_URL (non-pooled Neon) so connect-pg-simple can
// use persistent connections. Strip channel_binding param which node-postgres
// does not support as a query string parameter.
const rawSessionUrl = process.env.DIRECT_URL || process.env.DATABASE_URL || '';
const sessionDbUrl = rawSessionUrl.replace(/([?&])channel_binding=[^&]*/g, (_, sep) => sep);
const sessionPool = new Pool({
  connectionString: sessionDbUrl,
  ssl: isProd ? { rejectUnauthorized: false } : false,
  max: 3,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: CONNECT_TIMEOUT_SECONDS * 1000,
});
sessionPool.on('error', (err) => {
  console.error('[session-pool] idle client error:', err.message);
});
sessionPool.query('SELECT 1')
  .then(() => console.log('[session-pool] Neon DB reachable'))
  .catch((err) => console.error('[session-pool] Neon DB NOT reachable:', err.message));

// Session Middleware — stored in PostgreSQL so logins survive server restarts/redeploys
app.use(session({
  store: new pgSession({
    pool: sessionPool,
    tableName: 'user_sessions',
    createTableIfMissing: true,
    errorLog: (...args) => console.error('[pg-session-store]', ...args),
    // Without this, connect-pg-simple runs its own DELETE every ~15 min (randomized
    // 7.5-22.5 min) for the life of the process — on Render's always-on instance that
    // keeps re-waking Neon's auto-suspended compute around the clock, driving most of
    // the account's compute-hour usage. Expired rows are already excluded by the get()
    // query's `expire >= now` filter, so skipping pruning here is safe; stale rows are
    // harmless and can be cleaned up out-of-band if the table ever needs it.
    pruneSessionInterval: false,
    // No expiry write on every request (a database round trip each time).
    // The cookie isn't re-sent (resave and rolling are off), so it expires 30
    // days after sign-in either way; the row now keeps that same date.
    disableTouch: true,
  }),
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    secure: isProd,        // HTTPS only in production
    httpOnly: true,
    sameSite: isProd ? 'none' : 'lax',  // cross-origin cookies in production
    maxAge: 1000 * 60 * 60 * 24 * 30   // 30 days in ms
  }
}));

// Logout must run before the Firebase guard so an expired/revoked cookie can still be cleared.
app.post('/auth/logout', firebaseAuth.logout);

// Firebase session guard — populates req.user and req.firebaseIdentity for all other routes.
app.use(firebaseAuth.guard);

app.use('/auth/firebase', firebaseAuth.router);
// Parser failures must not reach general telemetry with a token-containing request body.
app.use('/auth/firebase', (err, req, res, next) => {
  res.status(err.status === 413 ? 413 : 400).json({ error: err.status === 413 ? 'Authentication request too large.' : 'Invalid authentication request.' });
});

// Request limit for the data API, counted per signed-in user (see
// middleware/rateLimiters.js). After the guard, so req.user is known.
app.use('/api', apiLimiter);

// --- ROUTES ---
app.use('/api/payment-methods', paymentMethodsRouter);
app.use('/api/card-catalog', require('./routes/cardCatalog'));
app.use('/api/inventory', inventoryRouter);
app.use('/api/sales', salesRouter);
app.use('/api/platforms', platformsRouter);
app.use('/api/analytics', analyticsRouter);
app.use('/api/accounts', accountsRouter);
app.use('/api/preferences', preferencesRouter);
app.use('/api/expenses', expensesRouter);
app.use('/api/schedule-c', require('./routes/scheduleC'));
app.use('/api/tax', require('./routes/tax'));
app.use('/api/recurring-expenses', recurringExpensesRouter);
app.use('/api/receipts', receiptsRouter);
app.use('/api/creditcard', creditCardRouter);
app.use('/api/ebay-price', ebayPriceRouter);
app.use('/api/goals', goalsRouter);
app.use('/api/product-notes', productNotesRouter);
app.use('/api/dashboard-note', require('./routes/dashboardNote'));
app.use('/api/friends', require('./routes/friends'));
app.use('/api/transaction-notes', transactionNotesRouter);
app.use('/api/refunds', refundsRouter);
app.use('/api/calendar-events', calendarEventsRouter);
app.use('/api/buyers', buyersRouter);
app.use('/api/invoices', require('./routes/invoices'));
app.use('/api/api-keys', apiKeysRouter);
app.use('/api/cashouts', cashoutsRouter);
app.use('/api/data-reset', dataResetRouter);
app.use('/api/invites', invitesRouter);
app.use('/api/activity', require('./routes/activity'));
app.use('/api/automation', require('./routes/automation'));
app.use('/api/todos', require('./routes/todos'));
app.use('/api/reminders', require('./routes/reminders'));
app.use('/api/push', require('./routes/push'));
app.use('/api/email', require('./routes/email'));
app.use('/api/error-reports', require('./routes/errorReports'));

// Health Check
app.get('/health', (req, res) => {
  res.json({ status: 'ok', time: new Date() });
});

// Retired Discord entry points never contact Discord or create accounts.
app.get(['/auth/discord', '/auth/discord/callback'], (req, res) => res.redirect(`${FRONTEND_URL}/login`));

// Current Session Route
app.get('/auth/me', (req, res) => {
  if (req.user) res.json(firebaseAuth.publicUser(req.user, req.firebaseIdentity));
  else res.status(401).json({ message: 'Unauthorized' });
});

// Dev-only login switch for local browser testing across accounts
if (!isProd) {
  app.post('/auth/dev-login', async (req, res) => {
    const targetUserId = req.body?.userId || '4a7506f4-77bf-4896-9764-0b0cc369f802';
    const targetUser = await prisma.user.findUnique({ where: { id: targetUserId } });
    if (!targetUser) return res.status(404).json({ error: 'User not found' });
    req.session.devUserId = targetUser.id;
    await new Promise((resolve, reject) => req.session.save((err) => (err ? reject(err) : resolve())));
    res.json(firebaseAuth.publicUser(targetUser));
  });
}

// Mark tutorial as seen
app.patch('/auth/me', async (req, res) => {
  if (!req.user) return res.status(401).json({ message: 'Unauthorized' });
  const { tutorial_seen } = req.body;
  if (typeof tutorial_seen !== 'boolean') return res.status(400).json({ message: 'Invalid payload' });
  const updated = await prisma.user.update({
    where: { id: req.user.id },
    data: { tutorial_seen },
  });
  res.json(firebaseAuth.publicUser(updated));
});

// Central error handler: 4xx messages reach the person, 500s stay hidden in production
app.use(require('./middleware/errorHandler').createErrorHandler({
  isProd,
  monitoring,
  reportError: (err, req) => { require('./services/errorReports').recordServerError(err, req); },
}));

// Default Port
const PORT = process.env.PORT || 3000;

app.listen(PORT, () => {
  console.log(`Profit Tracker API server running on port ${PORT}`);
  // Keeps Discord's /recap command registered (only when the bot is set up).
  // A rate-limited try (Discord's 429) is tried again later, up to 3 times.
  const registerSlashCommands = (left) => discordInteractions.registerCommands()
    .then((done) => { if (done) console.log('[discord] slash commands registered'); })
    .catch((err) => {
      console.error('[discord] could not register slash commands:', err.message);
      if (err.rateLimited && left > 0) setTimeout(() => registerSlashCommands(left - 1), 10 * 60 * 1000).unref();
    });
  registerSlashCommands(3);
});
