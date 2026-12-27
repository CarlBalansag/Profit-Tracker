const express = require('express');
const router = express.Router();
const { validateBody } = require('../middleware/validate');
const {
  createCashoutConnection,
  updateCashoutConnection,
} = require('../validation/schemas');
const { listAvailableCashouts } = require('../services/cashouts/registry');
const {
  listConnections,
  getConnection,
  createConnection,
  updateConnection,
  testConnection,
  deleteConnection,
  fetchConnectionDeals,
  syncUserConnection,
  getDealHistory,
} = require('../services/cashouts/service');
const commitsService = require('../services/cashouts/commits');
const { logPurchase } = require('../services/cashouts/logPurchase');
const pendingCommit = require('../services/cashouts/pendingCommit');
const { appCommitsPaused } = require('../services/cashouts/appCommits');
const prisma = require('../prisma');
const { CONNECTION_FIELDS } = require('../services/cashouts/connectionSelect');
const { logCashout } = require('../services/cashouts/activityEvents');
const clientRequest = require('../services/clientRequest');
const importSold = require('../services/cashouts/importSold');
const importHistory = require('../services/cashouts/importHistory');
const { queueCalendarFeed } = require('../services/calendarFeed');
const fillCosts = require('../services/storeOrders/fillCosts');
const { pullReceivedItems } = require('../services/cashouts/service');

// Errors from these routes. A message we wrote (it has a status) or the
// provider's own refusal is shown as is. Anything else (a database error, a
// bug) is logged and replaced with a plain message, never a stack detail.
// committed / ambiguous tell the app a binding write may already be done.
function sendCashoutError(res, err) {
  const prismaError = /^P\d{4}$/.test(String(err.code || ''));
  const providerError = !prismaError && Boolean(err.keyRejected || err.permissionDenied || err.rateLimited || err.code);
  const known = Boolean(err.status) || providerError;
  if (!known) console.error('Cashout route error:', err);
  res.status(err.status || (err.rateLimited ? 429 : providerError ? 400 : 500)).json({
    error: known ? err.message : 'Something went wrong on our side. If this was a commit or a tracking send, check Commitments before trying again.',
    code: prismaError ? null : (err.code || null),
    ...(err.committed ? { committed: true } : {}),
    ...(err.ambiguous ? { ambiguous: true } : {}),
  });
}

const isAuthenticated = (req, res, next) => {
  if (req.user) return next();
  res.status(401).json({ message: 'Unauthorized' });
};

// GET /api/cashouts/providers — returns supported services available to the authenticated user
router.get('/providers', isAuthenticated, (req, res, next) => {
  try {
    const available = listAvailableCashouts();
    res.json(available);
  } catch (err) {
    next(err);
  }
});

// GET /api/cashouts/connections — list user's connections (never contains keys)
router.get('/connections', isAuthenticated, async (req, res, next) => {
  try {
    const connections = await listConnections(req.user.id);
    res.json(connections);
  } catch (err) {
    next(err);
  }
});

// GET /api/cashouts/received -- what the LA and Points4Days "Received items"
// checks have seen: when each connection was last checked (and any error), and
// per linked sale how many units the site says it received. Read only, only the
// signed-in user's rows, never any key.
router.get('/received', isAuthenticated, async (req, res, next) => {
  try {
    const { getAdapter } = require('../services/cashouts/registry');
    const providerName = (provider) => getAdapter(provider)?.name || provider;
    const conns = await prisma.cashoutConnection.findMany({
      where: { user_id: req.user.id, provider: { in: ['la', 'p4d'] } },
      select: CONNECTION_FIELDS,
      orderBy: { created_at: 'asc' },
    });
    const rows = await prisma.cashoutReceivedItem.findMany({
      where: { user_id: req.user.id, void: false, sale_id: { not: null } },
    });
    const saleIds = [...new Set(rows.map((row) => row.sale_id))];
    const sales = saleIds.length
      ? await prisma.sales.findMany({ where: { id: { in: saleIds } }, select: { id: true, quantity: true } })
      : [];
    const quantityOf = new Map(sales.map((sale) => [sale.id, sale.quantity]));
    const bySale = {};
    for (const row of rows) {
      if (!quantityOf.has(row.sale_id)) continue;
      const entry = bySale[row.sale_id] || (bySale[row.sale_id] = {
        provider_name: providerName(row.provider), received_on: null, received_qty: 0, quantity: quantityOf.get(row.sale_id),
      });
      entry.received_qty += Number(row.qty) || 0;
      if (row.created_on && (!entry.received_on || row.created_on > entry.received_on)) entry.received_on = row.created_on;
    }
    res.json({
      connections: conns.map((conn) => ({
        id: conn.id, name: providerName(conn.provider), provider: conn.provider,
        checked_at: conn.received_checked_at, error: conn.received_last_error,
      })),
      sales: bySale,
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/cashouts/connections — add connection (validates key with provider first)
router.post('/connections', isAuthenticated, validateBody(createCashoutConnection), async (req, res, next) => {
  try {
    const { provider, display_name, api_key, email, password, platform_id } = req.body;
    const connection = await createConnection(req.user.id, {
      provider,
      displayName: display_name,
      apiKey: api_key,
      email,
      password,
      platformId: platform_id,
    });
    res.status(201).json(connection);
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message });
  }
});

// POST /api/cashouts/connections/:id/test — test connection key
router.post('/connections/:id/test', isAuthenticated, async (req, res, next) => {
  try {
    const result = await testConnection(req.user.id, req.params.id);
    res.json(result);
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

// PATCH /api/cashouts/connections/:id — update connection
router.patch('/connections/:id', isAuthenticated, validateBody(updateCashoutConnection), async (req, res, next) => {
  try {
    const { display_name, api_key, email, password, platform_id } = req.body;
    const updated = await updateConnection(req.user.id, req.params.id, {
      displayName: display_name,
      apiKey: api_key,
      email,
      password,
      platformId: platform_id,
    });
    res.json(updated);
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message });
  }
});

// DELETE /api/cashouts/connections/:id — remove connection
router.delete('/connections/:id', isAuthenticated, async (req, res, next) => {
  try {
    const { activity_id } = await deleteConnection(req.user.id, req.params.id);
    res.json({ success: true, message: 'Connection removed successfully.', activity_id });
  } catch (err) {
    res.status(err.status || 404).json({ error: err.message });
  }
});

// POST /api/cashouts/connections/:id/sync — manual "Sync now" with cooldown
router.post('/connections/:id/sync', isAuthenticated, async (req, res, next) => {
  try {
    const result = await syncUserConnection(req.user.id, req.params.id);
    res.json(result);
  } catch (err) {
    if (err.cooldown) {
      return res.status(429).json({
        error: err.message,
        cooldown: true,
        remainingSeconds: err.remainingSeconds,
      });
    }
    res.status(err.status || 500).json({ error: err.message });
  }
});

// GET /api/cashouts/deal-alerts — the last week of new cashout deals (from
// every cashout, connected or not), with this user's profit and best card.
router.get('/deal-alerts', isAuthenticated, async (req, res, next) => {
  try {
    res.json(await require('../services/cashouts/dealAlerts').listDealFeed(req.user.id, { limit: req.query.limit }));
  } catch (err) {
    next(err);
  }
});

// GET /api/cashouts/deals — live deals from each connected cashout service
router.get('/deals', isAuthenticated, async (req, res, next) => {
  try {
    const connections = await listConnections(req.user.id);
    if (connections.length === 0) {
      return res.json({ connections: [], deals: [] });
    }

    const requestedConnId = req.query.connectionId;
    const targetConnections = requestedConnId
      ? connections.filter((c) => c.id === requestedConnId)
      : connections.filter((c) => c.status !== 'disconnected');

    const dealsByConnection = await Promise.all(
      targetConnections.map(async (conn) => {
        try {
          const fetchResult = await fetchConnectionDeals(req.user.id, conn.id);
          // When each deal was first seen, for sorting by Recently Added.
          // Best effort: the list still loads without it.
          let firstSeen = new Map();
          try {
            firstSeen = await require('../services/cashouts/dealAlerts').firstSeenDates(conn.provider, fetchResult.deals.map((deal) => deal.id));
          } catch (err) {
            console.warn('[cashouts] could not read first-seen dates:', err.message);
          }
          return {
            connection: conn,
            deals: fetchResult.deals.map((deal) => ({ ...deal, firstSeenAt: firstSeen.get(String(deal.id)) || null })),
            lastUpdated: fetchResult.lastUpdated,
            isStale: fetchResult.isStale,
            warning: fetchResult.warning || null,
          };
        } catch (err) {
          return {
            connection: conn,
            deals: [],
            lastUpdated: null,
            isStale: true,
            error: err.message,
          };
        }
      })
    );

    res.json({
      connections: targetConnections,
      results: dealsByConnection,
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/cashouts/market/stock — Inventory > Other cash-outs: what other
// buying groups pay for the items in stock, from two public deal boards
// (services/marketFeeds). Read only; the boards are read at most every 30 min.
router.get('/market/stock', isAuthenticated, async (req, res, next) => {
  try {
    res.json(await require('../services/marketFeeds').stockOffers(req.user.id));
  } catch (err) {
    next(err);
  }
});

// GET /api/cashouts/history — deal snapshot history
router.get('/history', isAuthenticated, async (req, res, next) => {
  try {
    const { dealId, provider, limit } = req.query;
    const parsedLimit = limit ? Math.min(parseInt(limit, 10), 100) : 50;
    const history = await getDealHistory(req.user.id, {
      externalDealId: dealId,
      provider,
      limit: parsedLimit,
    });
    res.json(history);
  } catch (err) {
    next(err);
  }
});

// GET /api/cashouts/commitments — local commitment records (read_commits' local mirror)
router.get('/commitments', isAuthenticated, async (req, res, next) => {
  try {
    const { connectionId, status } = req.query;
    const commitments = await commitsService.listLocalCommitments(req.user.id, { connectionId, status });
    res.json(commitments);
  } catch (err) {
    next(err);
  }
});

// GET /api/cashouts/connections/:id/commits — live commitments from the provider
router.get('/connections/:id/commits', isAuthenticated, async (req, res, next) => {
  try {
    const { limit, offset, search, dealStatus, dealId } = req.query;
    const result = await commitsService.listCommits(req.user.id, req.params.id, {
      limit: limit ? parseInt(limit, 10) : undefined,
      offset: offset ? parseInt(offset, 10) : undefined,
      search,
      dealStatus,
      dealId: dealId ? parseInt(dealId, 10) : undefined,
    });
    res.json(result);
  } catch (err) {
    sendCashoutError(res, err);
  }
});

// GET /api/cashouts/connections/:id/commits/:commitmentId — one live commitment
router.get('/connections/:id/commits/:commitmentId', isAuthenticated, async (req, res, next) => {
  try {
    const result = await commitsService.getCommit(req.user.id, req.params.id, req.params.commitmentId);
    res.json(result);
  } catch (err) {
    sendCashoutError(res, err);
  }
});

// POST /api/cashouts/connections/:id/commits — commit to a deal line item on its own
// (Log Purchase below does this plus tracking plus the purchase/sale records together.)
router.post('/connections/:id/commits', isAuthenticated, async (req, res, next) => {
  try {
    const { deal_id, item_id, quantity } = req.body;
    const commitment = await commitsService.createCommitment(req.user.id, req.params.id, {
      dealId: deal_id, itemId: item_id, quantity,
    });
    await logCashout(req.user.id, 'commit', commitment);
    res.status(201).json(commitment);
  } catch (err) {
    sendCashoutError(res, err);
  }
});

// PATCH /api/cashouts/commitments/:id — change a commitment's quantity
router.patch('/commitments/:id', isAuthenticated, async (req, res, next) => {
  try {
    const commitment = await commitsService.updateCommitment(req.user.id, req.params.id, { quantity: req.body.quantity });
    await logCashout(req.user.id, 'change_quantity', commitment);
    res.json(commitment);
  } catch (err) {
    sendCashoutError(res, err);
  }
});

// GET /api/cashouts/commitments/:id/pending -- what committing a purchase that
// was logged before it shipped would send, at the cashout's payout right now.
router.get('/commitments/:id/pending', isAuthenticated, async (req, res) => {
  try {
    res.json(await pendingCommit.previewPending(req.user.id, req.params.id));
  } catch (err) {
    sendCashoutError(res, err);
  }
});

// POST /api/cashouts/commitments/:id/commit -- commit that purchase with the
// cashout and send the sale's tracking number. Only ever called from the
// user's confirm; adding tracking alone never commits.
router.post('/commitments/:id/commit', isAuthenticated, async (req, res) => {
  try {
    const result = await pendingCommit.commitPending(req.user.id, req.params.id, { insuredValue: req.body?.insured_value });
    await logCashout(req.user.id, 'commit', result?.commitment || result?.record || result);
    res.json(result);
  } catch (err) {
    sendCashoutError(res, err);
  }
});

// PATCH /api/cashouts/commitments/:id/switches -- Commitments' "Commit to
// <cashout>" and "Send tracking" checkboxes on a purchase not committed yet:
// { auto_commit?, send_tracking? }. Changes nothing at the cashout.
router.patch('/commitments/:id/switches', isAuthenticated, async (req, res) => {
  try {
    res.json(await pendingCommit.setSwitches(req.user.id, req.params.id, req.body || {}));
  } catch (err) {
    sendCashoutError(res, err);
  }
});

// POST /api/cashouts/commitments/:id/mark-committed -- with "Commit to
// <cashout>" off: the user committed on the cashout's site, so this only marks
// it committed here. Nothing is sent. The response says whether to offer
// sending the tracking number (tracking_send), like a sale save does.
router.post('/commitments/:id/mark-committed', isAuthenticated, async (req, res) => {
  try {
    const record = await pendingCommit.markCommitted(req.user.id, req.params.id);
    const sale = record.sale_id ? await prisma.sales.findFirst({ where: { id: record.sale_id } }) : null;
    // Paused (appCommits.js): the user sends tracking on the cashout's site too.
    const paused = appCommitsPaused(record.connection?.provider ?? (await prisma.cashoutConnection.findFirst({ where: { id: record.connection_id }, select: { provider: true } }))?.provider);
    const offer = sale?.tracking_number && !paused ? await commitsService.trackingChangedForSale(sale.id, sale.tracking_number) : null;
    res.json({ commitment: record, tracking_send: offer });
  } catch (err) {
    sendCashoutError(res, err);
  }
});

// POST /api/cashouts/commitments/:id/tracking -- send the sale's current
// tracking number for an active commitment (it changed after committing, or
// the first send failed). A number the cashout already has isn't sent again.
router.post('/commitments/:id/tracking', isAuthenticated, async (req, res) => {
  try {
    const result = await commitsService.sendCommitmentTracking(req.user.id, req.params.id);
    res.json({ commitment: result.record, sent: result.sent, shared: result.shared });
  } catch (err) {
    sendCashoutError(res, err);
  }
});

// DELETE /api/cashouts/commitments/:id — withdraw a commitment
router.delete('/commitments/:id', isAuthenticated, async (req, res, next) => {
  try {
    // ?all=true withdraws the whole provider commitment (every purchase on
    // it); otherwise only this purchase's units come off it.
    // ?delete_purchase=true (a not-yet-committed commitment only) also deletes
    // the purchase and sale it was logged with, undoable from Activity.
    if (req.query.delete_purchase === 'true') {
      const removed = await commitsService.removePendingWithPurchase(req.user.id, req.params.id);
      if (removed.purchase_deleted) queueCalendarFeed(req.user.id);
      await logCashout(req.user.id, 'withdraw', removed, { name: removed.sale?.inventory?.product_name });
      return res.json(removed);
    }
    const commitment = await commitsService.deleteCommitment(req.user.id, req.params.id, { all: req.query.all === 'true' });
    await logCashout(req.user.id, 'withdraw', commitment?.record || commitment);
    res.json(commitment);
  } catch (err) {
    sendCashoutError(res, err);
  }
});

// POST /api/cashouts/connections/:id/tracking — submit tracking numbers on their own
router.post('/connections/:id/tracking', isAuthenticated, async (req, res, next) => {
  try {
    const { tracking_codes, description, insured_value } = req.body;
    const result = await commitsService.submitTracking(req.user.id, req.params.id, {
      trackingCodes: tracking_codes, description, insuredValue: insured_value,
    });
    res.status(201).json(result);
  } catch (err) {
    sendCashoutError(res, err);
  }
});

// GET /api/cashouts/connections/:id/tracking — previously submitted tracking numbers
router.get('/connections/:id/tracking', isAuthenticated, async (req, res, next) => {
  try {
    const { limit, offset } = req.query;
    const result = await commitsService.listTrackingSubmissions(req.user.id, req.params.id, {
      limit: limit ? parseInt(limit, 10) : undefined,
      offset: offset ? parseInt(offset, 10) : undefined,
    });
    res.json(result);
  } catch (err) {
    sendCashoutError(res, err);
  }
});

// POST /api/cashouts/import/preview — parse an uploaded sold/received items
// report ({ source: 'eb'|'la'|'p4d', csv }) and say which rows are new.
// Writes nothing.
router.post('/import/preview', isAuthenticated, async (req, res) => {
  try {
    res.json(await importSold.preview(req.user.id, { source: req.body?.source, csv: req.body?.csv }));
  } catch (err) {
    sendCashoutError(res, err);
  }
});

// POST /api/cashouts/connections/:id/import/preview — the same, pulled from a
// connected cashout's own report with its saved login ({ from, to } dates).
router.post('/connections/:id/import/preview', isAuthenticated, async (req, res) => {
  try {
    const { source, rows } = await pullReceivedItems(req.user.id, req.params.id, { from: req.body?.from, to: req.body?.to });
    res.json(await importSold.preview(req.user.id, { source, rows }));
  } catch (err) {
    sendCashoutError(res, err);
  }
});

// POST /api/cashouts/import/commit — write the previewed purchases the user
// kept: { source, platform_id, vendor_id?, payment_method_id?, groups: [...] }.
router.post('/import/commit', isAuthenticated, async (req, res) => {
  try {
    const b = req.body || {};
    const result = await importSold.commit(req.user.id, {
      source: b.source,
      platformId: b.platform_id,
      vendorId: b.vendor_id || null,
      paymentMethodId: b.payment_method_id || null,
      groups: b.groups,
      fileName: typeof b.file_name === 'string' ? b.file_name : null,
    });
    res.status(201).json(result);
  } catch (err) {
    sendCashoutError(res, err);
  }
});

// GET /api/cashouts/imports — past cashout imports, newest first, each with
// how many of its purchases are still there.
router.get('/imports', isAuthenticated, async (req, res) => {
  try {
    res.json(await importHistory.list(req.user.id));
  } catch (err) {
    sendCashoutError(res, err);
  }
});

// GET /api/cashouts/imports/:id — one import and the purchases (with their
// sales) it added that are still there.
router.get('/imports/:id', isAuthenticated, async (req, res) => {
  try {
    res.json(await importHistory.detail(req.user.id, req.params.id));
  } catch (err) {
    sendCashoutError(res, err);
  }
});

// POST /api/cashouts/imports/:id/undo — delete everything that import added
// that's still there, in one step. Logged in Activity, where Undo restores it.
router.post('/imports/:id/undo', isAuthenticated, async (req, res) => {
  try {
    const result = await importHistory.undo(req.user.id, req.params.id);
    queueCalendarFeed(req.user.id);
    res.json(result);
  } catch (err) {
    sendCashoutError(res, err);
  }
});

// POST /api/cashouts/import/costs/preview — read a store's order export
// ({ source: 'amazon', csv } or { source, files: [{ id, csv, accountId }] }) and pair it with purchases the cashout import
// saved without a cost. Writes nothing.
router.post('/import/costs/preview', isAuthenticated, async (req, res) => {
  try {
    res.json(await fillCosts.preview(req.user.id, { source: req.body?.source, csv: req.body?.csv, files: req.body?.files }));
  } catch (err) {
    sendCashoutError(res, err);
  }
});

// POST /api/cashouts/import/costs/match — pair the purchases a cashout import
// is about to create with a store's order export ({ source, csv, groups }),
// so the review can fill in their costs before importing. Writes nothing.
router.post('/import/costs/match', isAuthenticated, async (req, res) => {
  try {
    res.json(await fillCosts.matchReport(req.user.id, { source: req.body?.source, csv: req.body?.csv, files: req.body?.files, groups: req.body?.groups }));
  } catch (err) {
    sendCashoutError(res, err);
  }
});

// POST /api/cashouts/import/costs/commit — fill in the costs the user kept:
// { source, vendor_id?, payment_method_id?, use_order_date?, items: [...] }.
router.post('/import/costs/commit', isAuthenticated, async (req, res) => {
  try {
    const b = req.body || {};
    res.json(await fillCosts.commit(req.user.id, {
      source: b.source,
      vendorId: b.vendor_id || null,
      paymentMethodId: b.payment_method_id || null,
      useOrderDate: b.use_order_date === true,
      items: b.items,
    }));
  } catch (err) {
    sendCashoutError(res, err);
  }
});

// POST /api/cashouts/connections/:id/log-purchase — commit, submit tracking, and
// record the purchase + sale together. The real Log Purchase action.
router.post('/connections/:id/log-purchase', isAuthenticated, async (req, res, next) => {
  try {
    const b = req.body;
    // The same Log Purchase sent again with its request_id (a double tap, a
    // retry after a lost reply) answers with the first one instead of
    // committing or saving a second time.
    const requestId = clientRequest.parseRequestId(b.request_id);
    const { result } = await clientRequest.claimed(prisma, req.user.id, requestId, 'cashout_log_purchase', async () => {
      const logged = await logPurchase(req.user.id, {
        connectionId: req.params.id,
        dealId: b.deal_id,
        itemId: b.item_id,
        dealName: b.deal_name,
        itemName: b.item_name,
        quantity: b.quantity,
        trackingCodes: b.tracking_codes,
        insuredValue: b.insured_value,
        vendorId: b.vendor_id,
        accountId: b.account_id,
        paymentMethodId: b.payment_method_id,
        unitCost: b.unit_cost,
        taxExempt: b.tax_exempt,
        salesTax: b.sales_tax,
        cashbackRate: b.cashback_rate,
        cashbackEarned: b.cashback_earned,
        purchaseDate: b.purchase_date,
        unitPayout: b.unit_payout,
        saleDate: b.sale_date,
        platformId: b.platform_id,
        orderNumber: b.order_number,
        notChargedYet: b.not_charged_yet,
        cardChargedDate: b.card_charged_date,
      });
      await logCashout(req.user.id, 'log_purchase', logged.commitment, {
        name: logged.inventory?.product_name || b.item_name || b.deal_name, quantity: b.quantity,
      });
      return logged;
    });
    res.status(201).json(result);
  } catch (err) {
    sendCashoutError(res, err);
  }
});

module.exports = router;
