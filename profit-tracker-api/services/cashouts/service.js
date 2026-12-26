const { syncDealEnds } = require('./dealEnds');
const { recordDealsSeen } = require('./dealAlerts');
const prisma = require('../../prisma');
const { requireOwned } = require('../ownership');
const { encryptKey, decryptKey, maskKey } = require('./crypto');
const { getAdapter } = require('./registry');
const activityLog = require('../activityLog');
const { saveReceivedRows, applyReceivedMatches } = require('./receivedSync');

// In-memory cache for live deals per connection
// Key: connectionId -> { deals: CashoutDeal[], fetchedAt: number, error: string | null }
const dealsCache = new Map();

// After a failed provider request, no new attempt until this time (epoch ms), so
// repeated clicks and page refreshes can't hammer a provider that is down or
// rate limiting us. Key: connectionId
const syncBlockedUntil = new Map();

// 60-second TTL for cache and manual sync cooldown
const CACHE_TTL_MS = 60 * 1000;
const MANUAL_SYNC_COOLDOWN_MS = 60 * 1000;
// How old the deal list may be when checking a deal before a commit.
const COMMIT_CHECK_MAX_AGE_MS = 60 * 1000;
const RETENTION_DAYS = 90;

// A cashout can ask to be checked less often (adapter.syncIntervalMs: EB every
// 30 minutes, Points4Days every 3 hours, LA once a day). Its deals are then also saved on the connection,
// so a restart doesn't mean asking again, and a failed check waits as long as
// a Sync now would.
const refreshEvery = (adapter) => adapter.syncIntervalMs || CACHE_TTL_MS;
const manualCooldown = (adapter) => adapter.manualSyncCooldownMs || MANUAL_SYNC_COOLDOWN_MS;

// "52 min", "3 h 5 min", "40s" for cooldown messages.
function waitText(seconds) {
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
}

// A connection that background sync should look at again soon (new, new key,
// working again): the scheduler stops waiting (syncScheduler.js). Required
// late: the scheduler requires this file.
function wakeScheduler() {
  require('./syncScheduler').wakeScheduledSync();
}

function safeConnection(conn) {
  if (!conn) return null;
  return {
    id: conn.id,
    provider: conn.provider,
    displayName: conn.display_name,
    keyLast4: conn.key_last4,
    status: conn.status,
    platformId: conn.platform_id,
    platformName: conn.platform?.name || null,
    lastSyncedAt: conn.last_synced_at,
    lastError: conn.last_error,
    createdAt: conn.created_at,
    updatedAt: conn.updated_at,
  };
}

// Connection lookups leave the saved deal list out (connectionSelect.js).
const { CONNECTION_SELECT } = require('./connectionSelect');

async function listConnections(userId) {
  const connections = await prisma.cashoutConnection.findMany({
    where: { user_id: userId },
    select: CONNECTION_SELECT,
    orderBy: { created_at: 'desc' },
  });
  return connections.map(safeConnection);
}

async function getConnection(userId, connectionId) {
  const conn = await prisma.cashoutConnection.findFirst({
    where: { id: connectionId, user_id: userId },
    select: CONNECTION_SELECT,
  });
  if (!conn) {
    const error = new Error('Cashout connection not found or access denied');
    error.status = 404;
    throw error;
  }
  return conn;
}

// The secret a connection stores: a pasted API key, or for cashouts with no
// API (credentialType 'login') the user's email and password, which the
// adapter packs into one string. Returns null when nothing was sent.
function readCredential(adapter, { apiKey, email, password }) {
  if (adapter.credentialType === 'login') {
    if (email === undefined && password === undefined) return null;
    const raw = adapter.buildCredential({ email, password });
    return { raw, masked: adapter.maskCredential(raw) };
  }
  if (!apiKey || typeof apiKey !== 'string' || !apiKey.trim()) return null;
  return { raw: apiKey.trim(), masked: maskKey(apiKey) };
}

async function createConnection(userId, { provider, displayName, apiKey, email, password, platformId }) {
  const adapter = getAdapter(provider, userId);
  const credential = readCredential(adapter, { apiKey, email, password });
  if (!credential) {
    const error = new Error(adapter.credentialType === 'login' ? 'Email and password are required.' : 'API key is required.');
    error.status = 400;
    throw error;
  }

  // One key per provider: a second would list every deal twice. A new key
  // replaces the old one on the existing connection.
  const existing = await prisma.cashoutConnection.findFirst({ where: { user_id: userId, provider } });
  if (existing) {
    const error = new Error('This cashout is already connected. Replace its key instead.');
    error.status = 409;
    throw error;
  }

  if (platformId) {
    await requireOwned('platform', platformId, userId, 'Platform');
  }

  // Pre-flight check: verify the key with the provider before saving
  await adapter.testKey(credential.raw);

  // A key that actually works is the real gate now -- CASHOUT_BETA_USER_IDS is
  // gone. This is idempotent, so it's safe to set on every successful add.
  await prisma.user.update({ where: { id: userId }, data: { cashout_access_granted: true } });

  // Encrypt the key
  const encryptedKey = encryptKey(credential.raw);
  const keyLast4 = credential.masked;

  const { result: created, activity } = await prisma.$transaction((tx) => activityLog.trackSetupChange(tx, userId, {
    action: 'create', recordType: 'cashout_connection',
  }, () => tx.cashoutConnection.create({
    data: {
      user_id: userId,
      provider,
      display_name: displayName ? displayName.trim() : null,
      encrypted_key: encryptedKey,
      key_last4: keyLast4,
      platform_id: platformId || null,
      status: 'active',
      last_synced_at: new Date(),
    },
    select: CONNECTION_SELECT,
  })));

  wakeScheduler();
  return { ...safeConnection(created), activity_id: activity?.id ?? null };
}

async function updateConnection(userId, connectionId, { displayName, apiKey, email, password, platformId }) {
  const conn = await getConnection(userId, connectionId);
  const adapter = getAdapter(conn.provider, userId);

  const updateData = {};

  if (displayName !== undefined) {
    updateData.display_name = displayName ? displayName.trim() : null;
  }

  if (platformId !== undefined) {
    if (platformId) {
      await requireOwned('platform', platformId, userId, 'Platform');
      updateData.platform_id = platformId;
    } else {
      updateData.platform_id = null;
    }
  }

  const credential = readCredential(adapter, { apiKey, email, password });
  if (credential) {
    await adapter.testKey(credential.raw);
    updateData.encrypted_key = encryptKey(credential.raw);
    updateData.key_last4 = credential.masked;
    updateData.status = 'active';
    updateData.last_error = null;
    updateData.last_synced_at = new Date();
    dealsCache.delete(connectionId);
    syncBlockedUntil.delete(connectionId);
  }

  // A replaced key is logged as such (never the key itself); undo can put the
  // name and platform back but not the old key.
  const { result: updated, activity } = await prisma.$transaction(async (tx) => {
    const tracked = await activityLog.trackSetupChange(tx, userId, {
      action: 'edit', recordType: 'cashout_connection', id: connectionId,
    }, () => tx.cashoutConnection.update({
      where: { id: connectionId },
      data: updateData,
      select: CONNECTION_SELECT,
    }));
    if (!credential) return tracked;
    if (tracked.activity) {
      const entry = await tx.activityLog.update({
        where: { id: tracked.activity.id },
        data: { detail: { ...tracked.activity.detail, key_replaced: true } },
      });
      return { ...tracked, activity: entry };
    }
    const entry = await activityLog.logEvent(tx, userId, {
      recordType: 'cashout_connection', recordId: connectionId, action: 'key_replaced',
      name: tracked.result.display_name || tracked.result.provider,
    });
    return { ...tracked, activity: entry };
  });

  if (credential) wakeScheduler();
  return { ...safeConnection(updated), activity_id: activity?.id ?? null };
}

async function testConnection(userId, connectionId) {
  const conn = await getConnection(userId, connectionId);
  const adapter = getAdapter(conn.provider, userId);

  try {
    const rawKey = decryptKey(conn.encrypted_key);
    await adapter.testKey(rawKey);

    await prisma.cashoutConnection.update({
      where: { id: connectionId },
      data: {
        status: 'active',
        last_error: null,
      },
      select: { id: true },
    });

    // Same idempotent grant as createConnection -- a key that still works on
    // re-test is just as much proof as one that worked the first time.
    await prisma.user.update({ where: { id: userId }, data: { cashout_access_granted: true } });
    if (conn.status !== 'active') wakeScheduler();

    return { success: true, message: 'Connection test passed.' };
  } catch (err) {
    await prisma.cashoutConnection.update({
      where: { id: connectionId },
      data: {
        // A failed test only means the key is bad if the provider said so. A
        // timeout or rate limit says nothing about it, and marking it would stop
        // background sync.
        ...(err.keyRejected ? { status: 'attention_needed' } : {}),
        last_error: err.message,
      },
      select: { id: true },
    });

    return { success: false, message: err.message };
  }
}

async function deleteConnection(userId, connectionId) {
  await getConnection(userId, connectionId);
  dealsCache.delete(connectionId);
  syncBlockedUntil.delete(connectionId);
  // Its commitments and item matches go with it (ON DELETE CASCADE); they are
  // logged so undo can bring them back. The key is not, so undo brings the
  // connection back without it.
  const { activity } = await prisma.$transaction((tx) => activityLog.trackSetupChange(tx, userId, {
    action: 'delete', recordType: 'cashout_connection', id: connectionId,
  }, () => tx.cashoutConnection.delete({ where: { id: connectionId } })));
  return { success: true, activity_id: activity?.id ?? null };
}

/**
 * Record deal snapshots if price or status changed.
 */
async function recordSnapshots(userId, connectionId, provider, deals) {
  if (!Array.isArray(deals) || deals.length === 0) return;

  const now = new Date();

  // Every listed deal's snapshots in one read, newest first, so the first one
  // seen of a deal is its latest.
  const snapshots = await prisma.cashoutDealSnapshot.findMany({
    where: { user_id: userId, provider, external_deal_id: { in: [...new Set(deals.map((deal) => deal.id))] } },
    select: { external_deal_id: true, payout: true, status: true },
    orderBy: { captured_at: 'desc' },
  });
  const latest = new Map();
  for (const row of snapshots) if (!latest.has(row.external_deal_id)) latest.set(row.external_deal_id, { payout: Number(row.payout), status: row.status });

  const changed = [];
  for (const deal of deals) {
    const current = { payout: Number(deal.payout) || 0, status: deal.status || 'active' };
    const last = latest.get(deal.id);
    // Save only on change
    if (last && last.payout === current.payout && last.status === current.status) continue;
    latest.set(deal.id, current);
    changed.push({
      user_id: userId,
      connection_id: connectionId,
      provider,
      external_deal_id: deal.id,
      external_item_id: deal.items?.[0]?.id || null,
      item_name: deal.name,
      payout: current.payout,
      retail: deal.retail !== null ? Number(deal.retail) : null,
      status: current.status,
      captured_at: now,
    });
  }
  if (changed.length) await prisma.cashoutDealSnapshot.createMany({ data: changed });

  // Retention cleanup: purge snapshots older than RETENTION_DAYS
  const retentionCutoff = new Date(Date.now() - RETENTION_DAYS * 24 * 60 * 60 * 1000);
  await prisma.cashoutDealSnapshot.deleteMany({
    where: {
      user_id: userId,
      captured_at: { lt: retentionCutoff },
    },
  });
}

/**
 * LA and Points4Days: read the site's Received items right after a real deals
 * check (same signed-in session), save them and move the sales that are
 * certainly in. Runs on its own: a failure is kept on the connection and
 * never thrown, so it can't fail or delay the deals. One read per connection
 * at a time.
 */
const receivedReads = new Map();

async function readReceived(userId, conn, adapter, rawKey) {
  try {
    const rows = await adapter.fetchReceivedItems(rawKey);
    await saveReceivedRows(userId, conn, rows);
    await applyReceivedMatches(userId, conn.id);
  } catch (err) {
    console.warn(`[cashouts] could not read received items for ${conn.provider}:`, err.message);
    try {
      await prisma.cashoutConnection.update({ where: { id: conn.id }, data: { received_last_error: err.message }, select: { id: true } });
    } catch (saveErr) {
      console.warn('[cashouts] could not save the received items error:', saveErr.message);
    }
  }
}

function startReceivedRead(userId, conn, adapter, rawKey) {
  if (typeof adapter.fetchReceivedItems !== 'function' || receivedReads.has(conn.id)) return;
  const read = readReceived(userId, conn, adapter, rawKey).finally(() => receivedReads.delete(conn.id));
  receivedReads.set(conn.id, read);
}

/**
 * Fetch deals for one connection with caching, error resilience, and snapshotting.
 */
// maxAgeMs: a commit check wants the payout and status as of the last minute,
// not the last 30. Only cashouts we commit through (EB) honour it: LA and
// Points4Days are never signed in to early.
async function fetchConnectionDeals(userId, connectionId, { forceRefresh = false, maxAgeMs = null } = {}) {
  const conn = await getConnection(userId, connectionId);
  const adapter = getAdapter(conn.provider, userId);

  let cached = dealsCache.get(connectionId);
  const now = Date.now();
  const ttl = maxAgeMs && typeof adapter.createCommit === 'function' ? Math.min(refreshEvery(adapter), maxAgeMs) : refreshEvery(adapter);
  // After a restart, a once-a-day cashout's saved list stands in for the cache.
  // (Read only here: getConnection leaves the list out.)
  if (!cached && adapter.syncIntervalMs && conn.last_synced_at) {
    const saved = await prisma.cashoutConnection.findUnique({ where: { id: conn.id }, select: { cached_deals: true } });
    if (Array.isArray(saved?.cached_deals)) {
      cached = { deals: saved.cached_deals, fetchedAt: new Date(conn.last_synced_at).getTime(), error: null };
      dealsCache.set(connectionId, cached);
    }
  }

  if (!forceRefresh && cached && !cached.error && now - cached.fetchedAt < ttl) {
    return {
      connection: safeConnection(conn),
      deals: cached.deals,
      lastUpdated: new Date(cached.fetchedAt).toISOString(),
      isStale: false,
    };
  }

  // Backing off after a failure: show what we have rather than asking again.
  if (!forceRefresh && cached && now < (syncBlockedUntil.get(connectionId) || 0)) {
    return {
      connection: safeConnection(conn),
      deals: cached.deals,
      lastUpdated: new Date(cached.fetchedAt).toISOString(),
      isStale: true,
      warning: `Refresh is paused after a failed attempt${conn.last_error ? `: ${conn.last_error.replace(/\.$/, '')}` : ''}. Showing last known data.`,
    };
  }
  // Nothing to show yet for a once-a-day cashout that just failed: say so
  // instead of signing in again on every page load.
  if (!forceRefresh && !cached && adapter.syncIntervalMs && now < (syncBlockedUntil.get(connectionId) || 0)) {
    throw Object.assign(new Error(`Checking ${conn.display_name || adapter.name} is paused after a failed attempt${conn.last_error ? `: ${conn.last_error.replace(/\.$/, '')}` : ''}. Try Sync now later.`), { status: 503 });
  }

  try {
    const rawKey = decryptKey(conn.encrypted_key);
    const deals = await adapter.fetchDeals(rawKey);

    syncBlockedUntil.delete(connectionId);
    dealsCache.set(connectionId, {
      deals,
      fetchedAt: now,
      error: null,
    });

    // Record snapshot on successful pull
    await recordSnapshots(userId, connectionId, conn.provider, deals);
    // New-deal alerts (dealAlerts.js). Best effort: never fails the deal list.
    try {
      await recordDealsSeen(conn.provider, deals);
    } catch (err) {
      console.warn('[cashouts] could not record deals for alerts:', err.message);
    }
    // Keep open commitments' deal end dates current for the To-Do list.
    // Best effort: never fails the deal list.
    try {
      await syncDealEnds(userId, connectionId, deals);
    } catch (err) {
      console.warn('[cashouts] could not update deal end dates:', err.message);
    }

    await prisma.cashoutConnection.update({
      where: { id: connectionId },
      data: {
        last_synced_at: new Date(now),
        last_error: null,
        status: 'active',
        ...(adapter.syncIntervalMs ? { cached_deals: deals } : {}),
      },
      // Don't send the saved deal list back.
      select: { id: true },
    });

    startReceivedRead(userId, conn, adapter, rawKey);

    return {
      connection: safeConnection(conn),
      deals,
      lastUpdated: new Date(now).toISOString(),
      isStale: false,
    };
  } catch (err) {
    const waitMs = Math.max(manualCooldown(adapter), (err.retryAfter || 0) * 1000);
    syncBlockedUntil.set(connectionId, Date.now() + waitMs);

    // Always keep the reason so Manage Connections can show it. Only a rejected
    // key (401/403) needs attention: an outage or rate limit clears up on its own,
    // and background sync skips connections that need attention.
    await prisma.cashoutConnection.update({
      where: { id: connectionId },
      data: err.keyRejected
        ? { status: 'attention_needed', last_error: err.message }
        : { last_error: err.message },
      select: { id: true },
    });

    // If we have cached deals, return them as stale with a warning
    if (cached && cached.deals) {
      return {
        connection: safeConnection(conn),
        deals: cached.deals,
        lastUpdated: new Date(cached.fetchedAt).toISOString(),
        isStale: true,
        warning: `Failed to refresh: ${err.message.replace(/\.$/, '')}. Showing last known data.`,
      };
    }

    throw err;
  }
}

/**
 * Sync single user connection (manual "Sync now"). Only the Cashout page's
 * Sync now button calls this (POST /api/cashouts/connections/:id/sync): no MCP
 * tool or background job may force a check.
 */
async function syncUserConnection(userId, connectionId) {
  const conn = await getConnection(userId, connectionId);
  const adapter = getAdapter(conn.provider);

  // A cooldown after a successful sync (60s, or an hour for a once-a-day
  // cashout), or longer after a failed one
  const lastSyncedAt = conn.last_synced_at ? new Date(conn.last_synced_at).getTime() : 0;
  const readyAt = Math.max(lastSyncedAt + manualCooldown(adapter), syncBlockedUntil.get(connectionId) || 0);
  const remainingMs = readyAt - Date.now();
  if (remainingMs > 0) {
    const remainingSeconds = Math.ceil(remainingMs / 1000);
    const name = conn.display_name || adapter.name;
    const error = new Error(`Sync cooldown active. Please wait ${waitText(remainingSeconds)} before syncing ${name} again.`);
    error.status = 429;
    error.cooldown = true;
    error.remainingSeconds = remainingSeconds;
    throw error;
  }

  const result = await fetchConnectionDeals(userId, connectionId, { forceRefresh: true });

  // Old data came back because the refresh failed. That is not a successful sync.
  if (result.isStale) {
    const error = new Error(result.warning);
    error.status = 502;
    throw error;
  }

  return result;
}

/**
 * Fetch deal price history snapshots for user.
 */
async function getDealHistory(userId, { externalDealId, provider, limit = 50 }) {
  const where = { user_id: userId };
  if (externalDealId) where.external_deal_id = externalDealId;
  if (provider) where.provider = provider;

  const snapshots = await prisma.cashoutDealSnapshot.findMany({
    where,
    orderBy: { captured_at: 'asc' },
    take: limit,
  });

  const firstSnapshot = await prisma.cashoutDealSnapshot.findFirst({
    where: { user_id: userId },
    orderBy: { captured_at: 'asc' },
  });

  return {
    trackingSince: firstSnapshot?.captured_at || null,
    snapshots: snapshots.map((s) => ({
      id: s.id,
      provider: s.provider,
      dealId: s.external_deal_id,
      itemName: s.item_name,
      payout: Number(s.payout),
      retail: s.retail !== null ? Number(s.retail) : null,
      status: s.status,
      capturedAt: s.captured_at,
    })),
  };
}

// Settings > Data > Import from cashouts, pulled live: reads the connected
// cashout's received items report for a date range with the saved login and
// returns it as importSold rows. Only cashouts whose adapter can read that
// report (LA, P4D) support it; EB is imported from its CSV export instead.
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
async function pullReceivedItems(userId, connectionId, { from, to } = {}) {
  const conn = await getConnection(userId, connectionId);
  const adapter = getAdapter(conn.provider);
  if (typeof adapter.fetchReceivedItems !== 'function') {
    throw Object.assign(new Error(`${adapter.settingsName || adapter.name} can't be pulled directly. Upload its CSV export instead.`), { status: 400 });
  }
  if (!ISO_DAY.test(String(from || '')) || !ISO_DAY.test(String(to || '')) || Number.isNaN(Date.parse(from)) || Number.isNaN(Date.parse(to))) {
    throw Object.assign(new Error('Pick a start and end date.'), { status: 400 });
  }
  if (from > to) throw Object.assign(new Error('The start date is after the end date.'), { status: 400 });
  const rows = await adapter.fetchReceivedItems(decryptKey(conn.encrypted_key));
  // Lazy: importSold pulls in prisma helpers this module doesn't otherwise need.
  const { parseParsefileTableRows } = require('./importSold');
  return { source: conn.provider, rows: parseParsefileTableRows(conn.provider, rows, { from, to }) };
}

// The deals of these connections as last checked, without asking the provider or
// saving anything: connection id -> deals, only for the ones with a saved list.
async function lastKnownDeals(userId, connectionIds) {
  const known = new Map();
  for (const id of connectionIds) if (Array.isArray(dealsCache.get(id)?.deals)) known.set(id, dealsCache.get(id).deals);
  const missing = connectionIds.filter((id) => !known.has(id));
  if (missing.length) {
    const saved = await prisma.cashoutConnection.findMany({ where: { user_id: userId, id: { in: missing } }, select: { id: true, cached_deals: true } });
    for (const row of saved) if (Array.isArray(row.cached_deals)) known.set(row.id, row.cached_deals);
  }
  return known;
}

module.exports = {
  COMMIT_CHECK_MAX_AGE_MS,
  lastKnownDeals,
  pullReceivedItems,
  listConnections,
  getConnection,
  createConnection,
  updateConnection,
  testConnection,
  deleteConnection,
  fetchConnectionDeals,
  syncUserConnection,
  getDealHistory,
  dealsCache,
  syncBlockedUntil,
  receivedReads,
};
