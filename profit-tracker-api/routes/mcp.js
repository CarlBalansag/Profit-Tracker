// MCP server for the reselling profit tracker. Stateless Streamable HTTP: a
// fresh McpServer + transport per request (no server-held session), which is
// what makes this safe to run on an instance that can restart/scale without
// losing in-flight session state. Auth is middleware/apiKeyAuth.js, mounted
// ahead of this router in index.js -- req.user/req.apiKeyId are already set
// by the time any of this runs.
const express = require('express');
const router = express.Router();
const { z } = require('zod');
const prisma = require('../prisma');
const { decimal } = require('../services/money');
const { listRefunds, recordRefund, removeRefund, fullRefund } = require('../services/refunds');
const activityLog = require('../services/activityLog');
const { undoOrRevert } = require('../services/automation');
const { saleEconomics, allocatedCost, batchCost, isRealizedSale, keptQuantity, heldSaleQuantity, countsAsPurchase, COUNTING_PURCHASE_WHERE, cashbackAfterEdit } = require('../services/decimalFinance');
const { payoutStatus } = require('../services/payoutStatus');
const { markSalesPaid } = require('../services/markSalesPaid');
const bookkeeping = require('../services/bookkeeping');
const { normalizeExternalId, findExpenseByExternalId, duplicateError, isExternalIdConflict } = require('../services/expenseExternalId');
const { MANUAL_EXPENSE_CATEGORIES, LEGACY_EXPENSE_CATEGORIES, normalizeExpenseCategory, expenseCategoryToSave, shownExpenseCategory } = require('../services/expenseCategories');
const { receivablesSummary } = require('../services/owed');
const { profitReport, PROFIT_GROUPS, DATE_BASES } = require('../services/profitReport');
const { matchDeposit } = require('../services/depositMatch');
const statusTransitions = require('../services/statusTransitions');
const { boxesPatch } = require('../services/saleTracking');
const { nextOnHand } = require('../services/transactionEdit');
const { cancelPurchase } = require('../services/cancelPurchase');
const { saleTaxFields } = require('../services/saleTax');
const { detectCarrier } = require('../services/tracking');
const { computeCardDashboard } = require('../services/cardNetToPay');
const { recordChanges } = require('../services/changeLog');
const { resolveRewardFields } = require('../services/cardRewards');
const { autoUpdateFromCatalog, withCatalogFields } = require('../services/linkedCards');
const { getCatalog, getCatalogIndex } = require('../services/cardCatalog');
const { earnsText, storeRates, catalogSummary, resellingPerks } = require('../services/cardDescriptions');
const transactionNotes = require('../services/transactionNotes');
const cashoutService = require('../services/cashouts/service');
const { presentDeal, parseNotes } = require('../services/cashouts/dealPresenter');
const { missingDetails } = require('../services/cashouts/dealDetails');
const { saleParts } = require('../services/saleProfit');
const cardBills = require('../services/cardBills');
const cardBillWrites = require('../services/cardBillWrites');
const { cashoutName, cashoutMatches } = require('../services/cashouts/cashoutName');
const cashoutCommits = require('../services/cashouts/commits');
const { logPurchase } = require('../services/cashouts/logPurchase');
const { checkAmazonOrderNumber } = require('../services/amazonOrderRule');
const { splitByWeight } = require('../services/splitByWeight');
const { changeStatusByTracking, normalizeTracking, MAX_ITEMS: TRACKING_MAX_ITEMS } = require('../services/trackingStatusChange');
const pendingCommit = require('../services/cashouts/pendingCommit');
const { logCashout } = require('../services/cashouts/activityEvents');
const { listTodos, monthlyDates, GROUPS: TODO_GROUPS } = require('../services/todos');
const { localNow, DEFAULTS: NOTIFY_DEFAULTS } = require('../services/notificationRun');
const { runOnce } = require('../services/clientRequest');
const { computeCashFlowPeriod } = require('../services/cashFlow');
const reminderRules = require('../services/reminders');
const { queueCalendarFeed } = require('../services/calendarFeed');

// The AI guide (shared/aiGuide.mjs) is an ES module shared with the website,
// so it loads asynchronously once; every request waits for it before building
// its server (it is needed for the server instructions and get_ai_guide).
let aiGuide = null;
const aiGuideReady = import('../../shared/aiGuide.mjs').then((mod) => { aiGuide = mod; return mod; });

const toDateOnly = (d) => (d ? new Date(d).toISOString().slice(0, 10) : null);
const toNum = (d) => (d === null || d === undefined ? 0 : (typeof d.toNumber === 'function' ? d.toNumber() : Number(d)));
const localNoon = (dateStr) => new Date(`${dateStr}T12:00:00.000Z`);

// Resolution order for a shipment's carrier: a manual/MCP-set override wins,
// then the carrier the last live tracking check actually confirmed, then a
// best-effort guess from the tracking number's format. Shared by list_sales,
// list_inventory, and list_shipments so all three agree.
function resolveCarrier(storedCarrier, trackingNumber, trackingInfo) {
  if (storedCarrier) return storedCarrier;
  if (trackingInfo && trackingInfo.carrier) return trackingInfo.carrier;
  return detectCarrier(trackingNumber) || null;
}

// Mirrors the "adding a tracking number for the first time is the
// add_tracking/add_outbound_tracking business action" gate + auto-advance
// that routes/inventory.js and routes/sales.js apply on their own PUT routes
// (see the comments there), so an edit made through the MCP server enforces
// the exact same invariant: a purchase/sale already past the shipping stage
// cannot silently be set back to "awaiting a tracking number" by clearing and
// re-adding one through a different endpoint. `explicitStatusProvided` skips
// the auto-advance (never overrides a status the caller set in the same
// call) but never skips the gate itself.
function trackingGateAndAdvance(kind, existing, trackingNumber, explicitStatusProvided) {
  const data = {};
  if (trackingNumber === undefined) return data;
  const trimmed = trackingNumber === null ? '' : String(trackingNumber).trim();
  const currentStatus = kind === 'inventory' ? existing.receiving_status : existing.workflow_status;
  const action = kind === 'inventory' ? 'add_tracking' : 'add_outbound_tracking';
  if (trimmed && !existing.tracking_number && currentStatus && !statusTransitions.isActionAllowed(existing, kind, action)) {
    throw Object.assign(new Error(
      kind === 'inventory'
        ? 'A tracking number cannot be added to a purchase that has already been received'
        : 'A tracking number cannot be added to a sale that is not awaiting shipment'
    ), { toolError: true });
  }
  if (!explicitStatusProvided && trimmed && !existing.tracking_number) {
    const advanced = statusTransitions.trackingAttached(kind, existing, trimmed);
    Object.assign(data, advanced.data);
    const statusField = kind === 'inventory' ? 'receiving_status' : 'workflow_status';
    if (advanced.data[statusField]) data[`${statusField}_changed_at`] = new Date();
  }
  return data;
}

// Rejects a syntactically-plausible but non-existent date (e.g. 2026-02-30),
// not just the YYYY-MM-DD shape -- same check validation/schemas.js's
// calendarDate uses, reimplemented here since that one isn't exported.
const { chargeChange } = require('../services/cardCharge');
const strictDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date must be YYYY-MM-DD').refine((value) => {
  const [year, month, day] = value.split('-').map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day;
}, 'date must be a real calendar date');

// Every live deal across every connected cashout, each paired with the
// connection it came from. Uses the same cache fetchConnectionDeals keeps
// (30 minutes for EB, 3 hours for Points4Days, a day for LA). No MCP tool forces a
// fresh fetch: that is only the Sync now button on the Cashout page.
async function loadLiveCashoutDeals(userId) {
  const connections = await cashoutService.listConnections(userId);
  const perConnection = await Promise.all(connections.map(async (conn) => {
    try {
      const result = await cashoutService.fetchConnectionDeals(userId, conn.id);
      return { conn, result };
    } catch (err) {
      return { conn, result: { deals: [], lastUpdated: null, isStale: true, warning: err.message } };
    }
  }));
  const deals = [];
  for (const { conn, result } of perConnection) {
    for (const deal of result.deals || []) {
      deals.push({ deal: presentDeal(deal, conn), connection: conn, synced_at: result.lastUpdated });
    }
  }
  return { deals, connections: perConnection.map(({ conn, result }) => ({ conn, result })) };
}

// Resolves a loose "cashout" name (display name or provider,
// case-insensitive, partial) to one connection -- shared so the
// commit/tracking tools below agree on it.
async function resolveConnection(userId, cashoutQuery) {
  const connections = await cashoutService.listConnections(userId);
  if (!cashoutQuery) {
    if (connections.length === 1) return connections[0];
    throw Object.assign(new Error(connections.length === 0
      ? 'No cashout is connected.'
      : 'More than one cashout is connected -- pass "cashout" to say which one.'), { toolError: true });
  }
  const match = connections.find((c) => cashoutMatches(c, cashoutQuery));
  if (!match) throw Object.assign(new Error(`No connected cashout matches "${cashoutQuery}".`), { toolError: true });
  return match;
}

// Everything about a commitment that still reads right after its deal has
// ended: the deal and item are saved on the row (cashouts/dealDetails.js), with
// the logged purchase and sale filling in what an older row doesn't have.
// `known` is that connection's deals as last checked, when there are any.
function presentCommitment(raw, known) {
  const { sale } = raw;
  const listed = known?.find((d) => String(d.id) === String(raw.external_deal_id)) || null;
  const record = { ...raw, ...(listed ? missingDetails(raw, listed) : {}) };
  const { deliveryRestriction, shipToAddress } = parseNotes(record.deal_notes);
  const expired = record.deal_expires_at ? new Date(record.deal_expires_at).getTime() <= Date.now() : null;
  const saved = record.unit_payout ?? sale?.unit_price_decimal ?? sale?.unit_price ?? null;
  const unitPayout = saved === null ? null : decimal(saved).toDecimalPlaces(2);
  return {
    id: record.id,
    cashout: cashoutName(record.connection),
    cashout_provider: record.connection?.provider || null,
    deal_id: record.external_deal_id,
    deal_name: record.deal_name || null,
    item_id: record.external_item_id,
    item_name: record.item_name || sale?.inventory?.product_name || null,
    item_identifiers: { asin: record.item_asin || null, upc: record.item_upc || null, model: record.item_model || null, sku: record.item_sku || null },
    provider_commitment_id: record.external_commitment_id,
    // This purchase's own units (provider_commitment_units_total is the provider's total).
    quantity: record.quantity,
    status: record.status,
    unit_payout: unitPayout ? toNum(unitPayout) : null,
    // Only a commitment made with the cashout locks its price in.
    locked_payout: unitPayout && !['pending', 'committing', 'withdrawn'].includes(record.status) ? toNum(unitPayout) : null,
    expected_payout_total: unitPayout ? toNum(unitPayout.times(record.quantity)) : null,
    deal_expires_at: record.deal_expires_at ? new Date(record.deal_expires_at).toISOString() : null,
    deal_expired: expired,
    // Null when that cashout's deal list was never saved.
    deal_active: expired ? false : known ? Boolean(listed && listed.status === 'active') : null,
    // No cashout gives an arrival deadline; one in its notes stays readable there.
    due_date: null,
    ship_to_address: shipToAddress,
    delivery_restriction: deliveryRestriction,
    deal_notes: record.deal_notes || null,
    sale_id: record.sale_id,
    // Only where the sale was loaded with it (list_cashout_commitments).
    ...(sale !== undefined ? {
      purchase_id: sale?.inventory_id || null,
      order_number: sale?.inventory?.order_number || null,
      sale_status: sale ? sale.workflow_status || sale.status || null : null,
      payout_status: sale ? payoutStatus(sale) : null,
    } : {}),
    tracking_codes: record.tracking_codes || [],
    tracking_submitted_at: record.tracking_submitted_at ? new Date(record.tracking_submitted_at).toISOString() : null,
    tracking_error: record.tracking_error,
    // Why this purchase isn't committed (the provider refused, e.g. limit
    // reached) -- contact the cashout about these units.
    commit_error: record.commit_error || null,
    // The user's two checkboxes in Commitments (both true unless turned off).
    // auto_commit false: they committed on the cashout's site, so
    // adding tracking only marks it committed here. send_tracking false: its
    // tracking is never sent to the cashout.
    auto_commit: record.auto_commit !== false,
    send_tracking: record.send_tracking !== false,
    created_at: new Date(record.created_at).toISOString(),
  };
}

// Rows that share one provider commitment (several purchases of one item):
// each row also says the commitment's total across all of them.
function withSharedTotals(records, knownDeals = new Map()) {
  const totals = new Map();
  for (const r of records) {
    if (r.status === 'active' && r.external_commitment_id) {
      totals.set(r.external_commitment_id, (totals.get(r.external_commitment_id) || 0) + (Number(r.quantity) || 0));
    }
  }
  return records.map((r) => {
    const total = r.status === 'active' && r.external_commitment_id ? totals.get(r.external_commitment_id) : null;
    // commitment_total is the old name for the same number of units.
    return { ...presentCommitment(r, knownDeals.get(r.connection_id)), provider_commitment_units_total: total, commitment_total: total };
  });
}

function jsonResult(data) {
  return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
}
// Validation/ownership/not-found failures surface as a normal (non-protocol)
// tool error, so the assistant sees the message and can react to it instead
// of the call just failing outright.
function errorResult(message) {
  return { content: [{ type: 'text', text: message }], isError: true };
}

// Binding cashout writes (commit, change, withdraw, send tracking) only go
// through a key its owner has allowed to make them (Settings > API Keys).
async function requireCashoutWrites(apiKeyId) {
  const key = apiKeyId ? await prisma.apiKey.findUnique({ where: { id: apiKeyId } }) : null;
  if (!key?.allow_cashout_writes) {
    throw new Error("This API key isn't allowed to make cashout commitments or send tracking. Nothing was sent. Turn on \"Allow cashout writes\" for this key in Settings > API Keys.");
  }
}

async function logWrite(userId, apiKeyId, tool, payload) {
  try {
    await prisma.mcpWriteLog.create({ data: { user_id: userId, api_key_id: apiKeyId || null, tool, payload } });
  } catch (err) {
    // A logging failure must never take down an otherwise-successful write.
    console.error('[mcp-write-log] failed to record write:', err.message);
  }
}

async function findOrCreateVendor(userId, name) {
  const trimmed = String(name || '').trim();
  if (!trimmed) throw Object.assign(new Error('store is required'), { toolError: true });
  const existing = await prisma.platform.findFirst({
    where: { user_id: userId, name: { equals: trimmed, mode: 'insensitive' } },
  });
  if (existing) return existing;
  return prisma.platform.create({ data: { user_id: userId, name: trimmed, type: 'Vendor', fee_pct: 0 } });
}

// Payment methods are never auto-created -- their cashback rate/credit limit
// configuration shouldn't be guessed on the AI's behalf.
async function findPaymentMethod(userId, name) {
  const trimmed = String(name || '').trim();
  const existing = await prisma.paymentMethod.findFirst({
    where: { user_id: userId, name: { equals: trimmed, mode: 'insensitive' } },
  });
  if (existing) return existing;
  const all = await prisma.paymentMethod.findMany({ where: { user_id: userId }, select: { name: true } });
  const names = all.map((m) => m.name).join(', ') || '(none set up yet)';
  throw Object.assign(new Error(`No payment method named "${trimmed}". Existing methods: ${names}`), { toolError: true });
}

// A store that must already exist (no auto-create): used when an account at
// that store is named, since a brand-new store can't have accounts yet.
async function findExistingStore(userId, name, client = prisma) {
  const trimmed = String(name || '').trim();
  if (!trimmed) throw Object.assign(new Error('store is required'), { toolError: true });
  const existing = await client.platform.findFirst({
    where: { user_id: userId, name: { equals: trimmed, mode: 'insensitive' } },
  });
  if (existing) return existing;
  throw Object.assign(new Error(`No store named "${trimmed}" yet, so it has no saved accounts. Leave account out, or add the store and its accounts in Data Setup first.`), { toolError: true });
}

const storeAccountText = (a) => `${a.name}${a.username || a.email ? ` (${a.username || a.email})` : ''}`;

// One of the user's saved logins at a store (Data Setup > Accounts), named by
// its id, account name, username or email -- only that store's accounts count.
async function findStoreAccount(userId, store, wanted, client = prisma) {
  const key = String(wanted || '').trim().toLowerCase();
  const accounts = await client.account.findMany({ where: { user_id: userId, platform_id: store.id } });
  if (!accounts.length) {
    throw Object.assign(new Error(`${store.name} has no saved accounts. Leave account out, or add one in Data Setup > Accounts.`), { toolError: true });
  }
  const byId = accounts.find((a) => a.id.toLowerCase() === key);
  if (byId) return byId;
  const matches = accounts.filter((a) => [a.name, a.username, a.email].some((v) => v && v.trim().toLowerCase() === key));
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) {
    throw Object.assign(new Error(`"${wanted}" matches more than one ${store.name} account (${matches.map(storeAccountText).join(', ')}). Pass its id from list_store_accounts.`), { toolError: true });
  }
  throw Object.assign(new Error(`No ${store.name} account matching "${wanted}". Its accounts: ${accounts.map(storeAccountText).join(', ')}`), { toolError: true });
}

// Platforms (a sale's buyer) are never auto-created by update_sale/add_sale --
// unlike a purchase's vendor, picking the wrong existing marketplace/cashout
// by typo would misattribute a sale's payout, so the caller must name one
// that already exists. `client` lets this run inside a transaction.
async function findPlatformByName(userId, name, client = prisma) {
  const trimmed = String(name || '').trim();
  if (!trimmed) throw Object.assign(new Error('platform is required'), { toolError: true });
  const existing = await client.platform.findFirst({
    where: { user_id: userId, name: { equals: trimmed, mode: 'insensitive' } },
  });
  if (existing) return existing;
  const all = await client.platform.findMany({ where: { user_id: userId }, select: { name: true, type: true } });
  const names = all.map((p) => `${p.name} (${p.type})`).join(', ') || '(none set up yet)';
  throw Object.assign(new Error(`No platform named "${trimmed}". Existing: ${names}`), { toolError: true });
}

// Shared response shape for update_shipment, for both kinds.
function shipmentResult(direction, record, itemName) {
  const status = direction === 'inbound' ? (record.receiving_status || record.status) : (record.workflow_status || record.status);
  const statusChangedAt = direction === 'inbound' ? record.receiving_status_changed_at : record.workflow_status_changed_at;
  return {
    id: record.id,
    direction,
    item: itemName,
    tracking_number: record.tracking_number || null,
    carrier: resolveCarrier(record.carrier, record.tracking_number, record.tracking_info),
    status,
    last_updated: toDateOnly(record.tracking_info?.checkedAt || statusChangedAt),
  };
}

// update_shipment's inbound (Inventory) branch: same tracking gate/auto-advance
// as update_purchase, plus an optional direct receiving-status correction
// (validated the same way statusTransitions' correct_status action validates
// one, but written here as a plain guarded update rather than going through
// applyTransition, since this tool is a direct field correction, not a
// one-click business action with side effects like restoring quantity).
async function updateInventoryShipment(tx, userId, existing, { tracking_number, carrier, status }) {
  const data = {};
  const changes = [];

  if (tracking_number !== undefined) {
    const newTracking = tracking_number || null;
    const advance = trackingGateAndAdvance('inventory', existing, tracking_number, status !== undefined);
    Object.assign(data, advance);
    if (advance.receiving_status) changes.push({ field: 'receiving_status', oldValue: existing.receiving_status, newValue: advance.receiving_status });
    if (newTracking !== existing.tracking_number) { data.tracking_number = newTracking; changes.push({ field: 'tracking_number', oldValue: existing.tracking_number, newValue: newTracking }); }
  }
  if (carrier !== undefined) {
    const newCarrier = carrier || null;
    if (newCarrier !== existing.carrier) { data.carrier = newCarrier; changes.push({ field: 'carrier', oldValue: existing.carrier, newValue: newCarrier }); }
  }
  if (status !== undefined) {
    const normalized = String(status).trim().toUpperCase();
    if (!statusTransitions.INVENTORY_RECEIVING_STATUSES.includes(normalized)) {
      throw Object.assign(new Error(`Invalid receiving status. Must be one of: ${statusTransitions.INVENTORY_RECEIVING_STATUSES.join(', ')}`), { toolError: true });
    }
    if (normalized !== existing.receiving_status) {
      data.receiving_status = normalized;
      data.receiving_status_changed_at = new Date();
      changes.push({ field: 'receiving_status', oldValue: existing.receiving_status, newValue: normalized });
    }
  }

  if (Object.keys(data).length === 0) return shipmentResult('inbound', existing, existing.product_name);

  const claim = await tx.inventory.updateMany({
    where: { id: existing.id, user_id: userId, receiving_status: existing.receiving_status ?? null },
    data,
  });
  if (claim.count !== 1) throw Object.assign(new Error('Purchase changed while saving. Reload and retry.'), { status: 409 });

  await recordChanges(tx, userId, 'Inventory', existing.id, changes);
  const updated = await tx.inventory.findUnique({ where: { id: existing.id } });
  return shipmentResult('inbound', updated, updated.product_name);
}

// update_shipment's outbound (Sales) branch, same reasoning as the inventory
// branch above. A valid status is validated against this sale's own workflow
// path plus the shared exception statuses -- same set correct_status checks --
// and the legacy status column is dual-written for the three exception
// statuses so isRealizedSale (which also checks the legacy column) and any
// legacy-reading screen agree immediately, same as applyTransition's
// correct_status does.
async function updateSaleShipment(tx, userId, existing, { tracking_number, carrier, status }) {
  const data = {};
  const changes = [];

  if (tracking_number !== undefined) {
    const newTracking = tracking_number || null;
    const advance = trackingGateAndAdvance('sale', existing, tracking_number, status !== undefined);
    Object.assign(data, advance);
    if (advance.workflow_status) changes.push({ field: 'workflow_status', oldValue: existing.workflow_status, newValue: advance.workflow_status });
    if (newTracking !== existing.tracking_number) { data.tracking_number = newTracking; changes.push({ field: 'tracking_number', oldValue: existing.tracking_number, newValue: newTracking }); }
    // Without its first number the box has no second one either.
    if (data.tracking_number !== undefined && existing.handoff_tracking_numbers?.length) Object.assign(data, boxesPatch(existing, { tracking_number: newTracking }));
  }
  if (carrier !== undefined) {
    const newCarrier = carrier || null;
    if (newCarrier !== existing.carrier) { data.carrier = newCarrier; changes.push({ field: 'carrier', oldValue: existing.carrier, newValue: newCarrier }); }
  }
  if (status !== undefined) {
    const normalized = String(status).trim().toUpperCase();
    const workflow = statusTransitions.resolveSaleWorkflow(existing.workflow_type);
    const valid = [...statusTransitions.SALE_STATUSES_BY_WORKFLOW[workflow], ...statusTransitions.SALE_EXCEPTION_STATUSES];
    if (!valid.includes(normalized)) {
      throw Object.assign(new Error(`Invalid status for this sale's workflow. Must be one of: ${valid.join(', ')}`), { toolError: true });
    }
    const refusal = statusTransitions.exceptionStatusRefusal(normalized, existing.workflow_status);
    if (refusal) {
      throw Object.assign(new Error(`${refusal.message}. Use void_sale for a sale that was never real.`), { toolError: true });
    }
    if (statusTransitions.reopensRestoredSale(existing, { workflow_status: normalized })) {
      throw Object.assign(new Error(statusTransitions.REOPEN_REFUSED_MESSAGE), { toolError: true });
    }
    // Moving a sale to PAID here would only flip the status, leaving paid_at,
    // paid_amount and payout_account empty -- a "paid" sale with no record of
    // the money. mark_sale_paid is the one MCP path that writes the payment.
    // Re-sending PAID for a sale already PAID stays a harmless no-op.
    if (normalized === 'PAID' && existing.workflow_status !== 'PAID') {
      throw Object.assign(new Error('update_shipment cannot mark a sale PAID because it records no payment. Use mark_sale_paid with the payout date and amount instead.'), { toolError: true });
    }
    if (normalized !== existing.workflow_status) {
      data.workflow_status = normalized;
      data.workflow_status_changed_at = new Date();
      Object.assign(data, statusTransitions.legacySaleStatusPatch(normalized), statusTransitions.leaveExceptionPatch(existing, normalized));
      changes.push({ field: 'workflow_status', oldValue: existing.workflow_status, newValue: normalized });
    }
  }

  if (Object.keys(data).length === 0) return shipmentResult('outbound', existing, existing.inventory.product_name);

  const claim = await tx.sales.updateMany({
    where: { id: existing.id, workflow_status: existing.workflow_status ?? null, inventory: { user_id: userId } },
    data,
  });
  if (claim.count !== 1) throw Object.assign(new Error('Sale changed while saving. Reload and retry.'), { status: 409 });

  await recordChanges(tx, userId, 'Sales', existing.id, changes);
  const updated = await tx.sales.findUnique({ where: { id: existing.id } });
  return shipmentResult('outbound', updated, existing.inventory.product_name);
}

// One short line added to every tool result while this key's AI hasn't read
// the current guide, for AIs that ignore the connect instructions. It stops
// as soon as the AI calls get_ai_guide (the key's version is then current).
function guideNotice(guideVersion) {
  const current = aiGuide.AI_GUIDE_VERSION;
  if (!guideVersion) return `Note: you haven't read the Profit Tracker AI guide yet. Call get_ai_guide (no arguments) to learn how these tools work.`;
  if (Number.parseFloat(guideVersion) < Number.parseFloat(current)) {
    return `Note: the Profit Tracker AI guide has updates (you have ${guideVersion}, current is ${current}). Call get_ai_guide (no arguments) for just the changes.`;
  }
  return null;
}

function buildServer(userId, apiKeyId, guideVersion = null) {
  // Sent once when an AI connects. Clients that pass server instructions to
  // the model get told to catch up on the guide; get_ai_guide works either way.
  const instructions = `Profit Tracker records a reseller's purchases, sales, payouts, expenses and cards. `
    + `Its AI guide (how the data works, the rules, and every tool) is at version ${aiGuide.AI_GUIDE_VERSION}. `
    + 'At the start of a session, before other tools, call get_ai_guide with no arguments: it returns the full guide the first time, '
    + 'and after that only what changed since this connection last read it (or that you are up to date).';
  // The MCP packages load with the first AI request, so the server starts sooner.
  const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
  const server = new McpServer({ name: 'profit-tracker', version: '1.0.0' }, { capabilities: {}, instructions });
  const notice = guideNotice(guideVersion);
  if (notice) {
    // Every tool except get_ai_guide itself gets the notice as a separate
    // trailing text block, so its JSON result (content[0]) is unchanged.
    const register = server.registerTool.bind(server);
    server.registerTool = (name, config, handler) => register(name, config, async (...args) => {
      const result = await handler(...args);
      if (name === 'get_ai_guide' || !result || !Array.isArray(result.content)) return result;
      return { ...result, content: [...result.content, { type: 'text', text: notice }] };
    });
  }

  // ------------------------------------------------------------------ reads

  server.registerTool('get_ai_guide', {
    description: 'How to use these tools: the Profit Tracker AI guide. Call it at the start of a session with no arguments. '
      + 'The first time, it returns the full guide. After that it remembers (per API key) which version you last read and returns only what changed since, '
      + 'or kind "up_to_date" with nothing to read -- so calling it every session is cheap. '
      + 'Pass full: true for the whole guide again (e.g. in a new chat that has forgotten it), or since to say which version you already know.',
    inputSchema: z.object({
      full: z.boolean().optional().describe('Return the whole guide, whatever you have read before.'),
      since: z.string().regex(/^\d+\.\d+$/, 'since must look like 1.45').optional().describe('The guide version you already know, instead of the one remembered for this key.'),
    }).strict(),
  }, async ({ full, since }) => {
    try {
      const current = aiGuide.AI_GUIDE_VERSION;
      const oldest = aiGuide.AI_GUIDE_UPDATES[aiGuide.AI_GUIDE_UPDATES.length - 1].version;
      const key = apiKeyId ? await prisma.apiKey.findFirst({ where: { id: apiKeyId, user_id: userId } }) : null;
      const remembered = key?.ai_guide_version ?? null;
      const known = since ?? remembered;
      let kind;
      let text;
      if (full || !known || Number.parseFloat(known) < Number.parseFloat(oldest)) {
        kind = 'full';
        text = aiGuide.fullGuideText();
      } else {
        text = aiGuide.updatesSinceText(known);
        kind = text ? 'updates' : 'up_to_date';
        if (!text) text = `You already know the current guide (version ${current}). Nothing new.`;
      }
      // Remember what this key's AI now knows. Metadata on the key, like
      // last_used_at -- not the user's records, so not an Activity entry.
      if (key && remembered !== current) {
        await prisma.apiKey.update({ where: { id: key.id }, data: { ai_guide_version: current } });
      }
      return jsonResult({ kind, current_version: current, you_had: known ?? null, text });
    } catch (err) {
      return errorResult(err.message || 'Failed to load the AI guide');
    }
  });

  server.registerTool('list_sales', {
    description: 'List sales with optional filters. Dates are YYYY-MM-DD. "buyer" is the marketplace/cashout the sale went through (e.g. eBay, Windy City) -- the same platform picked when the sale was recorded, not a separate contact. '
      + 'To tell whether a sale was paid, read payout_status, not status: status is the workflow step, and a sale can be paid before it reaches PAID. '
      + 'payout_status is "unpaid" (no payment recorded), "partial" (paid, but payout_short_amount says it came in short) or "paid". '
      + 'payout_date is the day the money actually arrived, not an expected date; payout_amount is this sale\'s share of that deposit. '
      + 'One deposit covering several sales shows as the same payout_date, payout_account and payout_reference on each of them -- there is no separate deposit record. '
      + 'A "paid" sale with an empty payout_date and payout_amount was marked paid by a status change alone, so no payment details were recorded for it; mark_sale_paid can add them. '
      + 'net (sale_amount minus fees and buyer refunds) is what the sale should pay out, and is what profit is based on -- not payout_amount.',
    inputSchema: {
      start_date: z.string().optional().describe('YYYY-MM-DD, inclusive'),
      end_date: z.string().optional().describe('YYYY-MM-DD, inclusive'),
      buyer: z.string().optional().describe('Filter by the sale\'s marketplace/cashout name (case-insensitive, partial match)'),
      payout_status: z.enum(['unpaid', 'partial', 'paid']).optional().describe('Payment state, worked out from the recorded payment -- the field to use for "was I paid".'),
      limit: z.number().int().min(1).max(500).optional().describe('Omit to return every matching sale.'),
    },
  }, async ({ start_date, end_date, buyer, payout_status: payoutFilter, limit }) => {
    const where = { inventory: { user_id: userId } };
    if (start_date || end_date) {
      where.sale_date = {};
      if (start_date) where.sale_date.gte = localNoon(start_date);
      if (end_date) where.sale_date.lte = localNoon(end_date);
    }
    const sales = await prisma.sales.findMany({
      where,
      include: { inventory: { include: { vendor: true } }, platform: true },
      orderBy: { sale_date: 'desc' },
      ...(limit ? { take: limit } : {}),
    });
    const filtered = sales.filter((s) => {
      if (buyer && !(s.platform?.name || '').toLowerCase().includes(buyer.toLowerCase())) return false;
      if (payoutFilter && payoutStatus(s) !== payoutFilter) return false;
      return true;
    });
    return jsonResult(filtered.map((s) => {
      const { revenue, cost } = saleEconomics(s.inventory, s);
      return {
        id: s.id,
        item: s.inventory.product_name,
        qty: s.quantity,
        sale_date: toDateOnly(s.sale_date),
        buyer: s.platform?.name || null,
        buyer_type: s.platform?.type || null,
        store_bought: s.inventory.vendor?.name || null,
        cost: toNum(cost.toDecimalPlaces(2)),
        sale_amount: toNum(decimal(s.unit_price).times(s.quantity).toDecimalPlaces(2)),
        fees: toNum(decimal(s.commission_fee).plus(s.sale_shipping).toDecimalPlaces(2)),
        net: toNum(revenue.toDecimalPlaces(2)),
        status: s.workflow_status || s.status,
        payout_status: payoutStatus(s),
        payout_date: toDateOnly(s.paid_at),
        payout_amount: s.paid_amount !== null ? toNum(s.paid_amount) : null,
        payout_account: s.payout_account || null,
        payout_reference: s.paid_reference || null,
        payout_short_amount: s.payout_short_amount !== null ? toNum(s.payout_short_amount) : 0,
        tracking_number: s.tracking_number || null,
        carrier: resolveCarrier(s.carrier, s.tracking_number, s.tracking_info),
        notes: s.notes || null,
      };
    }));
  });

  // Days until a purchase's store return window closes (negative once closed),
  // or null when it has none or nothing left in stock to send back -- the same
  // rule as the website's badge (profit-tracker-app/src/utils/returnWindow.js),
  // counted in calendar days from today (the user's: userToday()).
  const returnDaysLeft = (inv, today) => {
    if (!inv.return_by_date) return null;
    if (Number(inv.qty_on_hand) <= 0) return null;
    const day = (d) => Math.floor(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) / 86400000);
    return day(new Date(inv.return_by_date)) - day(new Date(`${today}T12:00:00.000Z`));
  };

  server.registerTool('list_inventory', {
    description: 'List inventory purchases, newest first, paged. status = receiving status (did it arrive); availability = Available/Sold Out from qty_on_hand. return_by_date / return_days_left show the store return window; pass return_closing_within_days to find what has to go back soon.',
    inputSchema: {
      status: z.string().optional(),
      availability: z.enum(['Available', 'Sold Out']).optional(),
      return_closing_within_days: z.number().int().min(0).max(365).optional().describe('Only purchases whose store return window is still open and closes within this many days (0 = last day is today), soonest first. Items with nothing left in stock are left out -- a sold item can\'t go back to the store.'),
      limit: z.number().int().min(1).max(100).optional().describe('Default 20.'),
      offset: z.number().int().min(0).optional().describe('Default 0.'),
    },
  }, async ({ status, availability, return_closing_within_days, limit, offset }) => {
    const inventories = await prisma.inventory.findMany({
      // A cancel you weren't charged for is not stock (same as the Inventory page).
      where: { user_id: userId, ...COUNTING_PURCHASE_WHERE },
      include: { vendor: true, account: { select: { name: true } } },
      orderBy: { purchase_date: 'desc' },
    });
    const now = Date.now();
    const today = await userToday();
    const filtered = inventories
      .filter((inv) => !status || String(inv.receiving_status || inv.status || '').toUpperCase() === status.toUpperCase())
      .filter((inv) => !availability || statusTransitions.availabilityLabel(inv) === availability)
      .filter((inv) => {
        if (return_closing_within_days === undefined) return true;
        const left = returnDaysLeft(inv, today);
        return left !== null && left >= 0 && left <= return_closing_within_days;
      });
    if (return_closing_within_days !== undefined) filtered.sort((a, b) => returnDaysLeft(a, today) - returnDaysLeft(b, today));
    const start = offset ?? 0;
    const page = filtered.slice(start, start + (limit ?? 20));
    const items = page.map((inv) => ({
      id: inv.id,
      item: inv.product_name,
      qty: inv.qty_purchased,
      qty_on_hand: inv.qty_on_hand,
      unit_cost: toNum(decimal(inv.unit_purchase_cost)),
      total_cost: toNum(batchCost(inv).toDecimalPlaces(2)),
      purchase_date: toDateOnly(inv.purchase_date),
      not_charged_yet: inv.not_charged_yet === true,
      card_charged_date: toDateOnly(inv.card_charged_date),
      store: inv.vendor?.name || null,
      account: inv.account?.name || null,
      status: inv.receiving_status || inv.status,
      availability: statusTransitions.availabilityLabel(inv),
      days_held: Math.max(0, Math.floor((now - new Date(inv.purchase_date).getTime()) / 86400000)),
      order_number: inv.order_number || null,
      tracking_number: inv.tracking_number || null,
      carrier: resolveCarrier(inv.carrier, inv.tracking_number, inv.tracking_info),
      tax_exempt: inv.tax_exempt,
      notes: inv.notes || null,
      market_value: inv.market_value === null || inv.market_value === undefined ? null : toNum(decimal(inv.market_value)),
      return_by_date: toDateOnly(inv.return_by_date),
      return_days_left: returnDaysLeft(inv, today),
    }));
    return jsonResult({ items, total: filtered.length, truncated: start + page.length < filtered.length });
  });

  function expenseJson(e, paymentMethodName, extra = {}) {
    const { category, stored } = shownExpenseCategory(e.category);
    return {
      id: e.id,
      ...extra,
      description: e.name,
      amount: toNum(decimal(e.amount)),
      date: toDateOnly(e.date),
      category,
      ...(stored ? { category_as_saved: stored } : {}),
      vendor: e.vendor || null,
      order_number: e.order_number || null,
      paid_from_account: paymentMethodName,
      notes: e.notes || null,
      external_id: e.external_id || null,
    };
  }
  // The account an expense was paid from, or null when it isn't known.
  async function expenseAccount(name) {
    const trimmed = String(name ?? '').trim();
    if (!trimmed) return null;
    if (trimmed.toLowerCase() === 'unknown') return findPaymentMethod(userId, trimmed).catch((err) => { if (err.toolError) return null; throw err; });
    return findPaymentMethod(userId, trimmed);
  }

  server.registerTool('list_expenses', {
    description: `List business expenses, newest first, with optional filters. Dates are YYYY-MM-DD. Each has its vendor, order_number, paid_from_account and external_id, null when not saved. category is one of ${MANUAL_EXPENSE_CATEGORIES.map((c) => c.value).join(', ')}, or a retired one still on older expenses (${LEGACY_EXPENSE_CATEGORIES.map((c) => c.value).join(', ')}), or null. Free text saved before these existed reads as OTHER, with the text in category_as_saved.`,
    inputSchema: {
      start_date: z.string().optional(),
      end_date: z.string().optional(),
      category: z.string().optional().describe('A category code or label.'),
      vendor: z.string().max(200).optional().describe('Part of the vendor name, case-insensitive.'),
      order_number: z.string().max(200).optional().describe('Case, spaces and dashes are ignored.'),
      paid_from_account: z.string().max(200).optional().describe('Part of the account name, case-insensitive. "Unknown" finds expenses with no account set.'),
    },
  }, async ({ start_date, end_date, category, vendor, order_number, paid_from_account }) => {
    const where = { user_id: userId };
    if (start_date || end_date) {
      where.date = {};
      if (start_date) where.date.gte = localNoon(start_date);
      if (end_date) where.date.lte = localNoon(end_date);
    }
    if (vendor?.trim()) where.vendor = { contains: vendor.trim(), mode: 'insensitive' };
    const expenses = await prisma.expense.findMany({ where, include: { payment_method: true }, orderBy: { date: 'desc' } });
    const wanted = normalizeExpenseCategory(category)?.toLowerCase();
    const id = (text) => String(text || '').replace(/[\s-]/g, '').toLowerCase();
    return jsonResult(expenses
      .filter((e) => !wanted || Object.values(shownExpenseCategory(e.category)).some((c) => c?.toLowerCase() === wanted))
      .filter((e) => !id(order_number) || id(e.order_number) === id(order_number))
      .filter((e) => {
        const account = paid_from_account?.trim().toLowerCase();
        const name = e.payment_method?.name.toLowerCase();
        return !account || (account === 'unknown' && !name) || Boolean(name?.includes(account));
      })
      .map((e) => expenseJson(e, e.payment_method?.name || null)));
  });

  // What each buyer (marketplace/cashout name) still owes, biggest first.
  const unpaidByBuyer = (receivables) => {
    const rows = new Map();
    for (const payer of receivables.payers) {
      const buyer = payer.platform?.name || 'Unknown';
      const row = rows.get(buyer) || { buyer, owed: 0, sale_count: 0, owed_now: 0, on_the_way: 0 };
      row.sale_count += payer.sale_count;
      for (const [key, value] of [['owed', payer.total], ['owed_now', payer.owed_now], ['on_the_way', payer.on_the_way]]) {
        row[key] = toNum(decimal(row[key]).plus(value).toDecimalPlaces(2));
      }
      rows.set(buyer, row);
    }
    return [...rows.values()].sort((a, b) => b.owed - a.owed);
  };

  server.registerTool('get_cashflow_summary', {
    description: 'Overall cash-flow snapshot, as of today and over all time unless noted. '
      + 'unpaid_receivables (also as owed_to_me): everything sold and not paid yet, plus the short part of short-paid sales, at the expected payout (price less fees, label and buyer refunds; a label paid by card is not taken off). It is the same total as get_unpaid_by_buyer, and splits into owed_now (the buyer or cash-out has taken the item in; the same as get_todos waiting_payments) and on_the_way (not shipped or not taken in yet). '
      + 'coming_back is NOT money still to come: it is the net revenue of every sale ever made, already paid or not (cancelled, returned and disputed ones left out), to compare with spent, everything ever paid for purchases after store refunds. For money still to come use unpaid_receivables. '
      + 'unsold_inventory_cost (also as on_hand_value): what the stock on hand cost. by_buyer has each marketplace/cashout\'s all-time net revenue and what it owes now. Also market value and unrealized profit of priced stock. '
      + 'Pass period (7 Days, 30 Days, YTD, All Time) or from and to for a date range: the answer then adds period, the Cash Flow page\'s tiles for that range -- sold (what sales made, by sale date), paid (payouts received, by payout date), spent (purchases plus expenses, by date) and how many sales each counts, items sold together counting once -- plus previous, the same for the period just before it. The rest of the answer is always as of today.',
    inputSchema: {
      period: z.enum(['7 Days', '30 Days', 'YTD', 'All Time']).optional().describe('A named range ending today, as on the Cash Flow page.'),
      from: strictDate.optional().describe('First day of a custom range (YYYY-MM-DD). Needs to.'),
      to: strictDate.optional().describe('Last day of a custom range, included. Needs from.'),
    },
  }, async ({ period, from, to }) => {
    if (Boolean(from) !== Boolean(to)) return errorResult('Pass both from and to for a date range.');
    if (from && period) return errorResult('Pass either period or from and to, not both.');
    if (from && from > to) return errorResult('to is before from.');
    let periodBlock = null;
    if (period || from) {
      const shapePeriod = (p) => ({ from: p.from, to: p.to, sold: p.sold, sold_count: p.soldCount, paid: p.paid, paid_count: p.paidCount, spent: p.spent, purchases: p.purchases, expenses: p.expenses });
      const result = await computeCashFlowPeriod(prisma, userId, from ? { date: 'Custom', from, to } : { date: period }, new Date(`${await userToday()}T12:00:00.000Z`));
      periodBlock = { date: result.date, ...shapePeriod(result), previous: result.previous ? shapePeriod(result.previous) : null };
    }
    const [allInventories, sales] = await Promise.all([
      prisma.inventory.findMany({ where: { user_id: userId } }),
      prisma.sales.findMany({ where: { inventory: { user_id: userId } }, include: { inventory: true, platform: true } }),
    ]);
    const inventories = allInventories.filter(countsAsPurchase);
    const spent = inventories.reduce((sum, inv) => sum.plus(batchCost(inv)), decimal(0));
    const onHand = inventories.reduce((sum, inv) => sum.plus(allocatedCost(inv, inv.qty_on_hand)), decimal(0));

    // Market-value view over live (not cancelled) stock. Unpriced rows are
    // counted, not valued, so unrealized_profit only compares like with like.
    const liveStock = inventories.filter((inv) => inv.qty_on_hand > 0);
    const pricedStock = liveStock.filter((inv) => inv.market_value !== null && inv.market_value !== undefined);
    const marketValueOnHand = pricedStock.reduce((sum, inv) => sum.plus(decimal(inv.market_value).times(inv.qty_on_hand)), decimal(0));
    const pricedCostBasis = pricedStock.reduce((sum, inv) => sum.plus(allocatedCost(inv, inv.qty_on_hand)), decimal(0));

    const byBuyer = new Map();
    const receivables = receivablesSummary(sales);
    const buyerEntry = (name) => {
      if (!byBuyer.has(name)) byBuyer.set(name, { buyer: name, revenue: decimal(0), owed: decimal(0) });
      return byBuyer.get(name);
    };
    let comingBack = decimal(0);
    for (const sale of sales.filter(isRealizedSale)) {
      const { revenue } = saleEconomics(sale.inventory, sale);
      comingBack = comingBack.plus(revenue);
      const entry = buyerEntry(sale.platform?.name || 'Unknown');
      entry.revenue = entry.revenue.plus(revenue);
    }
    for (const b of unpaidByBuyer(receivables)) buyerEntry(b.buyer).owed = decimal(b.owed);

    return jsonResult({
      owed_to_me: receivables.total,
      unpaid_receivables: receivables.total,
      owed_now: receivables.owed_now,
      on_the_way: receivables.on_the_way,
      unpaid_sale_count: receivables.sale_count,
      unsold_inventory_cost: toNum(onHand.toDecimalPlaces(2)),
      coming_back: toNum(comingBack.toDecimalPlaces(2)),
      spent: toNum(spent.toDecimalPlaces(2)),
      on_hand_value: toNum(onHand.toDecimalPlaces(2)),
      by_buyer: [...byBuyer.values()].map((b) => ({
        buyer: b.buyer,
        revenue: toNum(b.revenue.toDecimalPlaces(2)),
        owed: toNum(b.owed.toDecimalPlaces(2)),
      })),
      market_value_on_hand: toNum(marketValueOnHand.toDecimalPlaces(2)),
      priced_cost_basis: toNum(pricedCostBasis.toDecimalPlaces(2)),
      unrealized_profit: toNum(marketValueOnHand.minus(pricedCostBasis).toDecimalPlaces(2)),
      unpriced_items: liveStock.length - pricedStock.length,
      ...(periodBlock ? { period: periodBlock } : {}),
    });
  });

  server.registerTool('get_unpaid_by_buyer', {
    description: 'Totals of sold-but-unpaid (and short-paid) sales, grouped by buyer -- the sale\'s marketplace/cashout (e.g. eBay), not a person. '
      + 'An unpaid sale counts its full expected payout (price less fees, label and buyer refunds; a label paid by card is not taken off); a partial one counts only its payout_short_amount. Cancelled, voided, returned and disputed sales are left out. '
      + 'owed splits into owed_now (the buyer or cash-out has taken the item in) and on_the_way (not shipped or not taken in yet). The owed column adds up to get_cashflow_summary\'s unpaid_receivables, and owed_now to get_todos waiting_payments. sale_count counts sale records, one per item.',
    inputSchema: {},
  }, async () => {
    const sales = await prisma.sales.findMany({ where: { inventory: { user_id: userId } }, include: { platform: true } });
    return jsonResult(unpaidByBuyer(receivablesSummary(sales)));
  });
  // "Today" in the user's own time zone (saved with their notification
  // settings), so a bill due today isn't a day off for the AI.
  const userToday = async () => {
    const settings = await prisma.notificationSettings.findUnique({ where: { user_id: userId }, select: { timezone: true } });
    return localNow(new Date(), settings?.timezone || NOTIFY_DEFAULTS.timezone).date;
  };
  // What update_todo can do with an item, in its words: the To-Do page's
  // Mark paid, Looks right and Done (a reminder) are all "done". Buttons that
  // open a window in the app (handled, hold, edit) have no tool here.
  const TODO_ACTION = { mark_paid: 'done', confirm: 'done', complete: 'done', snooze: 'snooze', dismiss: 'dismiss', until_paid: 'until_paid' };
  const todoActions = (entry) => [...new Set((entry.actions || []).map((a) => TODO_ACTION[a]).filter(Boolean))];

  server.registerTool('get_todos', {
    description: 'The To-Do list, the same one the To-Do page shows: what needs them now, worked out from their records '
      + '(unshipped sales, late payouts, cash-out commitments needing tracking, card bills due, unlisted stock, their own reminders...). '
      + 'Each item has a type, group, urgency (overdue, today, soon, info), title, detail, optional due_date and amount, and a link (the app page it opens). '
      + 'An item clears on its own once its record is fixed, so to act on one, change the record with the usual tools (confirm with the user first). '
      + 'Each item\'s actions are what update_todo can do with it (done, snooze, dismiss, until_paid). '
      + 'Also returns waiting_payments (money owed now by each payer, with overdue_sales owed 21+ days). It only counts sales the buyer or cash-out has already taken in, or paid short, so it is smaller than get_unpaid_by_buyer while items are on their way: waiting_payments_summary has filter_applied, filtered_total (this list), on_the_way_total and all_unpaid_total (the same as get_unpaid_by_buyer and get_cashflow_summary unpaid_receivables). And cleared_week (payouts in, sales moved on and card bills paid in the last 7 days). '
      + 'Items the user snoozed, dismissed or set to wait until paid are left out unless include_hidden is true. Read-only.',
    inputSchema: {
      group: z.enum(TODO_GROUPS).optional().describe(`Only one group: ${TODO_GROUPS.join(', ')}.`),
      include_hidden: z.boolean().optional().describe('Also list items the user snoozed, dismissed or set to wait until paid.'),
    },
  }, async ({ group, include_hidden: includeHidden }) => {
    try {
      const today = await userToday();
      const todos = await listTodos(prisma, userId, today);
      const shape = (entry) => ({
        key: entry.key,
        type: entry.type,
        group: entry.group,
        urgency: entry.urgency,
        title: entry.title,
        detail: entry.detail,
        due_date: entry.due_date,
        amount: entry.amount,
        link: entry.link,
        actions: todoActions(entry),
        ...(entry.state ? { hidden_as: entry.state, hidden_until: entry.until || null } : {}),
      });
      const pick = (list) => (group ? list.filter((entry) => entry.group === group) : list);
      return jsonResult({
        today,
        counts: todos.counts,
        items: pick(todos.items).map(shape),
        hidden_count: todos.hidden,
        ...(includeHidden ? { hidden_items: pick(todos.hidden_items).map(shape) } : {}),
        waiting_payments: todos.waiting_payments,
        waiting_payments_summary: todos.waiting_payments_summary,
        cleared_week: todos.cleared_week,
      });
    } catch (err) {
      return errorResult(err.message || 'Failed to load the to-do list');
    }
  });

  // ----------------------------------------------------------------- writes

  // Activity log: every add/edit the assistant makes is logged in the same
  // transaction, exactly like the website's routes, so it shows on the
  // Activity page (marked "AI assistant") and can be undone there or with
  // undo_activity. mark_sale_paid logs one entry per deposit inside
  // services/markSalesPaid.js; log_cashout_purchase logs its purchase + sale
  // inside services/cashouts/logPurchase.js. What was sent to a cashout is a
  // log-only entry on top (commit_activity_id), since undo can't take it back.
  const track = (tx, meta, work) => activityLog.trackChange(tx, userId, { source: 'assistant', ...meta }, work);
  // One save per request_id, the same guard the app's forms use: the save and
  // its answer are stored in one transaction, and the same request_id sent
  // again (an AI retrying after a timeout) gets that answer back instead of
  // saving twice. Without a request_id every call saves.
  const saveOnce = (requestId, tool, work) => runOnce(prisma, userId, requestId, `mcp_${tool}`, work);
  const saleRefs = async (t, saleId) => {
    const sale = await t.sales.findUnique({ where: { id: saleId }, select: { inventory_id: true } });
    return sale ? { inventory: [sale.inventory_id], sales: [saleId] } : { sales: [saleId] };
  };
  const purchaseRefs = async (t, purchaseId) => ({
    inventory: [purchaseId],
    sales: (await t.sales.findMany({ where: { inventory_id: purchaseId }, select: { id: true } })).map((x) => x.id),
  });

  const writeError = (message) => Object.assign(new Error(message), { toolError: true });

  server.registerTool('update_todo', {
    description: 'Act on one To-Do item the way its buttons on the To-Do page do. key comes from get_todos, and each item lists the actions it takes. '
      + 'done: a card bill is marked paid, a reminder is finished (a repeating one moves to its next date), a cash-out move is confirmed as right. '
      + 'snooze: hide it until a date (until, from tomorrow to a year out). dismiss: hide it for good. until_paid: a late payout hides until it is paid. '
      + 'show_again: undo any of these, putting the item back on the list (a finished reminder stays finished). '
      + 'None of these changes a purchase, sale or payment -- most items clear on their own once their record is fixed with the usual tools. Ask the user first.',
    inputSchema: z.object({
      key: z.string().min(1).max(200),
      action: z.enum(['done', 'snooze', 'dismiss', 'until_paid', 'show_again']),
      until: strictDate.optional().describe('For snooze: the day it comes back.'),
    }).strict(),
  }, async ({ key, action, until }) => {
    try {
      if (action === 'show_again') {
        const { count } = await prisma.todoState.deleteMany({ where: { user_id: userId, key } });
        await logWrite(userId, apiKeyId, 'update_todo', { key, action });
        return jsonResult({ key, restored: count > 0 });
      }
      const today = await userToday();
      const todos = await listTodos(prisma, userId, today);
      const entry = [...todos.items, ...(todos.hidden_items || [])].find((e) => e.key === key);
      if (!entry) throw writeError(`${key} is not on the To-Do list. Call get_todos for the current keys.`);
      const allowed = todoActions(entry);
      if (!allowed.includes(action)) {
        throw writeError(`"${entry.title}" can't be ${action}. ${allowed.length ? `It takes: ${allowed.join(', ')}.` : 'It has no actions here.'} It clears on its own once its record is fixed.`);
      }
      if (action === 'done' && entry.type === 'reminder') {
        // Same as Done on the To-Do page (POST /api/reminders/:id/complete),
        // guarded on the date seen so a repeat can't skip a cycle.
        const existing = await prisma.reminder.findFirst({ where: { id: entry.reminder.id, user_id: userId } });
        if (!existing || existing.done_at) throw writeError('This reminder is already done.');
        const next = reminderRules.nextDueDate(existing, today);
        const { count } = await prisma.reminder.updateMany({
          where: { id: existing.id, user_id: userId, due_date: existing.due_date, done_at: null },
          data: next ? { due_date: next } : { done_at: new Date() },
        });
        if (!count) throw writeError('This reminder changed. Call get_todos and try again.');
        queueCalendarFeed(userId);
        await logWrite(userId, apiKeyId, 'update_todo', { key, action });
        return jsonResult({ key, state: 'done', reminder: existing.title, next_due_date: next || null });
      }
      if (action === 'snooze') {
        if (!until) throw writeError('Pass until, the day it should come back.');
        const days = (Date.parse(`${until}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000;
        if (!(days >= 1 && days <= 366)) throw writeError('Snooze until a day from tomorrow to a year out.');
      }
      const STATE = { snooze: 'snoozed', dismiss: 'dismissed', done: 'done', until_paid: 'waiting' };
      const data = { state: STATE[action], until: action === 'snooze' ? until : null };
      const saved = await prisma.todoState.upsert({
        where: { user_id_key: { user_id: userId, key } },
        create: { user_id: userId, key, ...data },
        update: data,
      });
      await logWrite(userId, apiKeyId, 'update_todo', { key, action, until });
      return jsonResult({ key: saved.key, state: saved.state, until: saved.until || null });
    } catch (err) {
      return errorResult(err.message || 'Failed to update the to-do');
    }
  });

  server.registerTool('add_reminder', {
    description: 'Add a reminder of the user\'s own, like Add reminder on the To-Do page. It shows on the To-Do list a few days before it is due, on the Calendar and in their phone calendar. '
      + 'Optionally about one of their cards. repeat: none (default), weekly, biweekly, monthly or yearly.',
    inputSchema: z.object({
      title: z.string().min(1).max(200),
      due_date: strictDate,
      due_time: z.string().optional().describe('HH:MM, 24-hour, their own time.'),
      repeat: z.enum(['none', 'weekly', 'biweekly', 'monthly', 'yearly']).optional(),
      notes: z.string().max(1000).optional(),
      card: z.string().optional().describe('Existing payment method name, when the reminder is about a card.'),
    }).strict(),
  }, async (args) => {
    try {
      const pm = args.card?.trim() ? await findPaymentMethod(userId, args.card) : null;
      const parsed = reminderRules.createReminder.safeParse({
        title: args.title, notes: args.notes, due_date: args.due_date, due_time: args.due_time, repeat: args.repeat, payment_method_id: pm ? pm.id : undefined,
      });
      if (!parsed.success) throw writeError(parsed.error.issues[0].message);
      const { title, notes = null, due_date, due_time = null, repeat, payment_method_id = null } = parsed.data;
      const reminder = await prisma.reminder.create({
        data: { user_id: userId, title, notes, due_date, due_time, repeat, payment_method_id, repeat_from: repeat === 'none' ? null : due_date },
      });
      queueCalendarFeed(userId);
      await logWrite(userId, apiKeyId, 'add_reminder', args);
      return jsonResult({
        id: reminder.id, title: reminder.title, due_date: reminder.due_date, due_time: reminder.due_time || null,
        repeat: reminder.repeat, notes: reminder.notes || null, card: pm ? pm.name : null,
      });
    } catch (err) {
      return errorResult(err.message || 'Failed to add the reminder');
    }
  });

  server.registerTool('mark_card_bill_paid', {
    description: 'Mark a credit card\'s bill paid, like Mark paid on the Credit Card page: the bill stops showing as due there and on the To-Do list. It records no payment and moves no money -- it only marks that bill. To record an actual payment, use record_card_payment, which also marks the bill paid once it is covered; for a statement of $0 or a credit, use set_card_bill. '
      + 'Leave due_date out for the bill the Credit Card page and To-Do list show (due today or next); pass an earlier due date for a bill that was due before. '
      + 'Marking a bill already marked paid changes nothing (already_paid: true). To unmark it, update_todo with the returned key and show_again.',
    inputSchema: z.object({
      card: z.string().min(1).describe('Existing card name.'),
      due_date: strictDate.optional(),
    }).strict(),
  }, async ({ card, due_date }) => {
    try {
      const pm = await findPaymentMethod(userId, card);
      if (pm.type !== 'Credit') throw writeError(`${pm.name} is not a credit card, so it has no bill.`);
      // The bill the To-Do list and Credit Card page show: due today or next,
      // in the user's own time zone, on the month's last day when it is short.
      const date = cardBills.resolveDueDate(pm, due_date, { today: await userToday() });
      const key = cardBills.billKey(pm.id, date);
      const existing = await prisma.todoState.findUnique({ where: { user_id_key: { user_id: userId, key } } });
      if (existing?.state === 'done') return jsonResult({ card: pm.name, due_date: date, key, already_paid: true });
      await prisma.todoState.upsert({
        where: { user_id_key: { user_id: userId, key } },
        create: { user_id: userId, key, state: 'done', until: null },
        update: { state: 'done', until: null },
      });
      await logWrite(userId, apiKeyId, 'mark_card_bill_paid', { card, due_date });
      return jsonResult({ card: pm.name, due_date: date, key, already_paid: false });
    } catch (err) {
      return errorResult(err.message || 'Failed to mark the bill paid');
    }
  });

  server.registerTool('list_card_bills', {
    description: 'Every credit card\'s bills: what the statement said, how much of it is reselling, what was paid and what is left. Without month: each card\'s next bill, plus earlier ones with a balance that isn\'t covered yet, ones paid (or partly paid with no balance known) in the last 31 days, and ones missed in the last 5 days. Use month for any older bill. With month: the bills due in that month. '
      + 'Every credit card is listed; one with no due day set and nothing recorded has status "unconfigured" and due_date null. '
      + 'statement_balance and minimum_due are null until told (set_card_bill or record_card_payment). reselling_net_to_pay is get_card_net_to_pay\'s calculation, but over the bill\'s own statement cycle (reselling_period) instead of a calendar month, so the two differ; it counts purchases, expenses, shipping labels and store refunds. personal_remainder: the rest of the statement, anything not in the tracker included. '
      + 'reselling_to_settle = the payment that clears the reselling charges; it is above reselling_remaining when cashback was used for losses, because the card still charged that money. '
      + 'reselling_moved_on = tracked charges the entered balance was too low to hold (they posted after it closed): they are owed on the next statement, not dropped. '
      + 'amount_paid adds up the payments made after the statement closed; remaining_due = statement_balance - amount_paid, below 0 when the card has a credit. A payment made on or before the closing date is already inside statement_balance, so it is in paid_before_close instead (in_statement_balance: true in payments) and never subtracted again. '
      + 'reselling_paid counts only payments marked reselling; reselling_remaining is what is left of reselling_net_to_pay after them, never more than remaining_due (0 once the bill is paid); unallocated_paid is payments marked mixed or not marked, which may be part reselling. '
      + 'totals adds up the bills listed: total_remaining_due leaves out paid bills and credits (total_credits), and count_without_balance says how many have no balance saved, so are not in it. total_reselling_net_to_pay counts a card whose store refunds outweigh its purchases as 0: that credit pays no other card. '
      + 'totals.uncharged_reselling_total and uncharged_count = orders the stores have not charged yet, on no bill and in no other total; uncharged_by_card lists them per card. '
      + 'status: "paid" when payments cover the statement balance or the bill was marked paid by hand (marked_paid_in_todo); "partial" when something was paid but not all, or the balance isn\'t known; "assumed_paid" when nothing was ever recorded on the card up to that bill and it is more than 5 days past due, so its reselling charges are taken as paid (reselling_remaining 0); "nothing_owed" when nothing is recorded and no reselling charges are on it -- the card may still have personal charges; "unpaid" when nothing is recorded and reselling charges are on it -- the user may still have paid it and not said so. Read-only.',
    inputSchema: z.object({
      month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'month must be YYYY-MM').optional().describe('Bills due in this month.'),
      include_paid: z.boolean().optional().describe('Default true.'),
      card: z.string().min(1).max(200).optional().describe('Card name or last 4 digits, or part of either.'),
    }).strict(),
  }, async ({ month, include_paid, card }) => {
    try {
      return jsonResult(await cardBills.listCardBills(prisma, userId, { today: await userToday(), month: month || null, includePaid: include_paid !== false, card: card || null }));
    } catch (err) {
      return errorResult(err.message || 'Failed to list card bills');
    }
  });

  // Amounts in whole cents; a statement balance can be 0 or a credit.
  const wholeCents = z.number().finite().refine((n) => Math.abs(Math.round(n * 100) - n * 100) < 1e-6 && Math.abs(n) <= 999999999999.99, 'must be in whole cents');
  const cardContext = async () => ({ userId, source: 'assistant', today: await userToday() });
  // One card by name or last 4 digits.
  const creditCard = async (name) => {
    const credit = await prisma.paymentMethod.findMany({ where: { user_id: userId, type: 'Credit' } });
    const found = cardBills.matchCards(credit, name);
    if (found.length > 1) throw writeError(`"${name}" is more than one card: ${found.map((c) => `${c.name}${c.last4 ? ` (${c.last4})` : ''}`).join(', ')}. Use a name only one of them has.`);
    return found[0] || findPaymentMethod(userId, name);
  };

  server.registerTool('record_card_payment', {
    description: 'Record a payment the user already made to a credit card. It moves no money and is not an expense or a cost: the purchases on the card are already counted. Partial payments add up. '
      + 'due_date says which bill it paid; left out, it is an earlier bill whose recorded statement balance is still short, else the first bill due on or after the payment date -- so pass due_date for a late payment. A statement_balance different from the one saved never replaces it unless due_date is given. '
      + 'Give statement_balance (and minimum_due) when known: it is saved on that bill, and once payments cover it the bill is marked paid on the To-Do list and Credit Card page by itself. If a higher balance is given later, a bill that was covered opens again. mark_bill_paid true marks it paid whatever the balance; false never marks it. '
      + 'Pass external_id (the bank/card/Copilot transaction id) when importing: a payment with that id already recorded comes back with already_recorded: true and nothing is saved. A payment shows on two statements, the card\'s and the bank\'s: record it once. Logged in Activity; undo_activity takes back the payment, the balance it set and the paid mark; several payments to one bill are undone newest first.',
    inputSchema: z.object({
      card: z.string().min(1).max(200).describe('Existing credit card name, or its last 4 digits.'),
      amount: wholeCents.refine((n) => n >= 0.01, 'amount must be more than 0'),
      date: strictDate.describe('The day it was paid. Not in the future.'),
      due_date: strictDate.optional().describe('Due date of the bill it paid.'),
      paid_from_account: z.string().max(200).nullable().optional().describe('The bank account it was paid from. Linked to the saved payment method of that name, or kept as typed when there is none. Leave out (or "Unknown") when not known.'),
      allocation: z.enum(['reselling', 'personal', 'mixed']).optional().describe('What the payment covered. Leave out when the user has not said; only "reselling" counts toward reselling_paid.'),
      statement_close_date: strictDate.optional().describe('The day that statement closed. Without due_date it also picks the bill: the first due date after it.'),
      statement_balance: wholeCents.optional().describe('The statement\'s full balance; 0 or negative (a credit) when nothing is owed.'),
      minimum_due: wholeCents.nonnegative().optional().describe('The statement\'s minimum payment.'),
      external_id: z.string().max(200).optional().describe('Transaction id from the bank, card or Copilot. Unique per payment.'),
      notes: z.string().max(2000).optional(),
      mark_bill_paid: z.boolean().optional(),
    }).strict(),
  }, async ({ card, ...input }) => {
    try {
      const { payment, card: pm, bill, already_recorded, activity_id } = await cardBillWrites.recordCardPayment(prisma, await cardContext(), () => creditCard(card), input);
      if (!already_recorded) await logWrite(userId, apiKeyId, 'record_card_payment', { card, ...input });
      // The payment's fields are also on the answer itself, as before `payment`.
      return jsonResult({ ...payment, card: pm.name, last4: pm.last4 || null, due_date: bill.due_date, already_recorded, activity_id, payment, bill });
    } catch (err) {
      return errorResult(err.message || 'Failed to record the card payment');
    }
  });

  server.registerTool('set_card_bill', {
    description: 'Save what a credit card statement says -- balance, minimum due, closing date, due date, a note -- with no payment. Use it when a statement closes or to correct one; use record_card_payment for a payment. Only the fields given change; null clears one. '
      + 'due_date says which bill; left out, it is the first due date after statement_close_date, else the bill due today or next. '
      + 'A statement_balance of 0, or below 0 for a credit, means nothing is due: the bill counts as paid and its To-Do goes away. Raising the balance above what was paid opens it again. '
      + 'If the due date is wrong every month, fix the card\'s payment_due_day with update_payment_method first. Logged in Activity; undo_activity puts the bill back as it was.',
    inputSchema: z.object({
      card: z.string().min(1).max(200).describe('Existing credit card name, or its last 4 digits.'),
      due_date: strictDate.optional().describe('Due date of the bill.'),
      from_due_date: strictDate.optional().describe('Only when the bill is saved under a wrong due date: that wrong date. The bill and its payments move to due_date.'),
      statement_close_date: strictDate.nullable().optional().describe('The day this statement closes or closed.'),
      statement_balance: wholeCents.nullable().optional().describe('The statement\'s full balance. 0 when nothing is owed, negative for a credit.'),
      minimum_due: wholeCents.nonnegative().nullable().optional(),
      notes: z.string().max(1000).nullable().optional(),
    }).strict(),
  }, async ({ card, ...input }) => {
    try {
      const saved = await cardBillWrites.setCardBill(prisma, await cardContext(), await creditCard(card), input);
      await logWrite(userId, apiKeyId, 'set_card_bill', { card, ...input });
      return jsonResult({ card: saved.card.name, last4: saved.card.last4 || null, due_date: saved.bill.due_date, activity_id: saved.activity_id, bill: saved.bill });
    } catch (err) {
      return errorResult(err.message || 'Failed to save the card bill');
    }
  });

  server.registerTool('mark_sale_paid', {
    description: 'Record a payout you received: marks one or more sales paid from a single deposit, and is the only tool that records payment details. Call it once per deposit with every sale it covers. '
      + 'If payout_amount is less than the combined net of the given sales, the shortfall is split across them in proportion and recorded as payout_short_amount (those sales show as "partial"), rather than silently absorbed. '
      + 'If it is more than the combined net, the extra is recorded on the last of the sales, so the payouts still add up to the deposit; check with the user that no sale is missing from it. '
      + 'Run match_deposit first: it says when the deposit is already recorded. '
      + 'A sale can be marked paid while it is OUTBOUND, AWAITING_HANDOFF, HANDED_OVER or WAITING_FOR_PAYMENT. '
      + 'It also backfills a sale that is already PAID but has no payment recorded (payout_date empty): the payout details are added and its status stays PAID. '
      + 'A PAID sale with a payment date but no amount takes the amount too, only with that same payout_date. '
      + 'A sale already PAID with a payment recorded, or not yet shipped, is refused. '
      + 'Each call is one Activity log entry covering every sale in it (activity_id in the result), and undo_activity reverses the whole deposit.',
    inputSchema: {
      sale_ids: z.array(z.string().uuid()).min(1).describe('Every sale the deposit covers.'),
      payout_date: z.string().describe('YYYY-MM-DD -- the day the money arrived.'),
      payout_amount: z.number().nonnegative().describe('The total of the deposit, not a per-sale amount.'),
      payout_account: z.string().optional().describe('Where the money landed, e.g. "Chase College", "PayPal", "eBay". Left out, the buyer\'s Paid to card from Data Setup is used when it has one.'),
      payout_reference: z.string().optional().describe('A note that identifies the deposit (e.g. a transfer id). Use the same one for every sale it covers.'),
    },
  }, async ({ sale_ids, payout_date, payout_amount, payout_account, payout_reference }) => {
    try {
      const { sales: updated, activity } = await markSalesPaid({
        userId,
        saleIds: sale_ids,
        payoutDate: localNoon(payout_date),
        payoutAmount: payout_amount,
        payoutAccount: payout_account || null,
        payoutReference: payout_reference || null,
        source: 'assistant',
      });
      await logWrite(userId, apiKeyId, 'mark_sale_paid', { sale_ids, payout_date, payout_amount, payout_account, payout_reference });
      return jsonResult(updated.map((s) => ({
        id: s.id,
        activity_id: activity?.id ?? null,
        payout_status: payoutStatus(s),
        payout_amount: toNum(s.paid_amount),
        payout_short_amount: s.payout_short_amount !== null ? toNum(s.payout_short_amount) : 0,
        payout_account: s.payout_account,
        payout_date: toDateOnly(s.paid_at),
        payout_reference: s.paid_reference,
      })));
    } catch (err) {
      return errorResult(err.message || 'Failed to mark sales paid');
    }
  });

  // The two card-charge fields, shared by every tool that saves a purchase
  // (services/cardCharge.js holds the rules).
  const NOT_CHARGED_YET = z.boolean().optional().describe('true when the store has not charged the credit card yet (it charges when the order ships). Default false. Credit cards only, and not once it has shipped or has tracking.');
  const CARD_CHARGED_DATE = z.preprocess((v) => (v === '' ? null : v), strictDate.nullable()).optional().describe('YYYY-MM-DD: the day the card was charged, when that is not the purchase date. Decides which statement it is on. Not in the future.');
  const chargeJson = (inv) => ({ not_charged_yet: inv.not_charged_yet === true, card_charged_date: toDateOnly(inv.card_charged_date) });
  // Checked before anything is made, so a refusal never leaves a new store behind.
  const newCharge = async (cardName, { purchase_date, tracking_number }, input) => {
    if (!input.not_charged_yet && !input.card_charged_date) return {};
    const card = await findPaymentMethod(userId, cardName);
    return chargeChange(prisma, userId, null, {
      payment_method_id: card.id, purchase_date: purchase_date ? localNoon(purchase_date) : new Date(), status: 'PURCHASED', tracking_number: tracking_number || null,
    }, input);
  };

  server.registerTool('add_purchase', {
    description: 'Log a reselling inventory purchase. The store is created automatically if it is new; the card must already exist. Optionally name which of your saved accounts at that store you used (see list_store_accounts). For an order the store has not charged yet pass not_charged_yet: true: it stays off the card\'s statement and balances until it ships.',
    inputSchema: {
      item: z.string().min(1),
      qty: z.number().int().min(1),
      unit_cost: z.number().nonnegative(),
      store: z.string().min(1).describe('Vendor name, e.g. "POINTS4DAYS". Created automatically if new.'),
      account: z.string().optional().describe('Optional: which of your saved accounts at this store you bought on -- its name, username, email or id from list_store_accounts. The store must already exist and have that account.'),
      card_used: z.string().min(1).describe('Existing payment method name, e.g. "Chase College".'),
      purchase_date: z.string().describe('YYYY-MM-DD'),
      tax_exempt: z.boolean().optional().describe('Leave out to use the store\'s setting (stores marked "Tax-exempt purchases" in Data Setup start exempt).'),
      order_number: z.string().optional().describe('Required for an Amazon purchase when the user has email automation reading Amazon (3-7-7 digits, e.g. 111-1234567-1234567, from Your Orders > order details); the call is refused without it. Optional for other stores.'),
      tracking_number: z.string().optional(),
      carrier: z.string().optional().describe('Set explicitly if known; otherwise auto-detected from the tracking number.'),
      not_charged_yet: NOT_CHARGED_YET,
      card_charged_date: CARD_CHARGED_DATE,
      request_id: z.string().uuid('request_id must be a UUID').optional().describe('A new UUID for each thing you mean to save. If you retry (say after a timeout) send the same request_id: nothing is saved twice, and the first answer comes back with repeated: true.'),
    },
  }, async ({ item, qty, unit_cost, store, account, card_used, purchase_date, tax_exempt, order_number, tracking_number, carrier, not_charged_yet, card_charged_date, request_id }) => {
    try {
      // Checked first, by store name, so a refusal never leaves a new store behind.
      order_number = await checkAmazonOrderNumber(prisma, userId, { vendorName: String(store || '').trim(), orderNumber: order_number });
      const charge = await newCharge(card_used, { purchase_date, tracking_number }, { not_charged_yet, card_charged_date });
      const wantsAccount = Boolean(account && account.trim());
      // A named account needs a store that already exists, so nothing is
      // created when the account can't be found.
      const vendor = wantsAccount ? await findExistingStore(userId, store) : await findOrCreateVendor(userId, store);
      const storeAccount = wantsAccount ? await findStoreAccount(userId, vendor, account) : null;
      const paymentMethod = await findPaymentMethod(userId, card_used);
      const { result: out, repeated } = await saveOnce(request_id, 'add_purchase', async (tx) => {
      const { result: created, activity } = await track(tx, {
        action: 'create', recordType: 'purchase',
        refs: async (t, made) => (made ? { inventory: [made.id] } : {}),
        recordId: (made) => made.id,
      }, () => tx.inventory.create({
        data: {
          user_id: userId,
          product_name: item.trim(),
          vendor_id: vendor.id,
          account_id: storeAccount ? storeAccount.id : null,
          payment_method_id: paymentMethod.id,
          purchase_date: localNoon(purchase_date),
          unit_purchase_cost: unit_cost,
          qty_purchased: qty,
          qty_on_hand: qty,
          tax_exempt: tax_exempt ?? Boolean(vendor.type === 'Vendor' && vendor.tax_exempt_place),
          order_number: order_number || null,
          tracking_number: tracking_number || null,
          carrier: carrier || null,
          ...charge,
        },
      }));
      return {
        id: created.id,
        activity_id: activity?.id ?? null,
        item: created.product_name,
        qty: created.qty_purchased,
        unit_cost: toNum(decimal(created.unit_purchase_cost)),
        store: vendor.name,
        account: storeAccount ? storeAccount.name : null,
        card_used: paymentMethod.name,
        purchase_date: toDateOnly(created.purchase_date),
        ...chargeJson(created),
        tax_exempt: created.tax_exempt,
        order_number: created.order_number,
        tracking_number: created.tracking_number,
        carrier: resolveCarrier(created.carrier, created.tracking_number, created.tracking_info),
      };
      });
      if (!repeated) {
        await require('../services/email/linkLogged').linkLoggedPurchases(prisma, userId, [out.id])
          .catch((err) => console.error('[email] linking a logged purchase failed:', err?.code || err?.name));
        await logWrite(userId, apiKeyId, 'add_purchase', { item, qty, unit_cost, store, account, card_used, purchase_date, tax_exempt, order_number, tracking_number, carrier, not_charged_yet, card_charged_date, request_id });
      }
      return jsonResult({ ...out, repeated });
    } catch (err) {
      return errorResult(err.message || 'Failed to add purchase');
    }
  });

  const CATEGORY_HELP = `One of ${MANUAL_EXPENSE_CATEGORIES.map((c) => c.value).join(', ')} (a label such as "Proxies" or "Software / Tools" is turned into its code). Anything else is refused.`;
  server.registerTool('add_expense', {
    description: 'Log a general business expense (shipping supplies, tools, subscriptions, proxies, etc.). Do NOT use this for a cost that belongs to one purchase or sale -- purchase tax/shipping/fees and a sale\'s shipping label or platform fee are entered on that purchase or sale (update_purchase / update_sale) and already appear on the Expenses tab automatically. '
      + 'Give vendor and order_number when you have them: find_records then finds this expense by them, so the same order is not logged twice. '
      + 'Pass external_id (the bank/card/Copilot transaction id) when importing from a statement: if an expense with that id is already recorded, nothing is added and that expense comes back with already_recorded: true, so importing the same line twice is safe.',
    inputSchema: {
      description: z.string().min(1),
      amount: z.number().nonnegative(),
      date: strictDate,
      category: z.string().optional().describe(CATEGORY_HELP),
      paid_from_account: z.string().nullable().optional().describe('Existing payment method name. Leave out (or pass null or "Unknown") when you don\'t know it; the result then has paid_from_account: null.'),
      vendor: z.string().max(200).nullable().optional().describe('Where it was bought, e.g. "Amazon", "USPS".'),
      order_number: z.string().max(200).nullable().optional().describe('The store\'s order number.'),
      notes: z.string().max(2000).optional(),
      external_id: z.string().max(200).optional().describe('Transaction id from your bank, card or Copilot. Unique per expense.'),
    },
  }, async ({ description, amount, date, category, paid_from_account, vendor, order_number, notes, external_id }) => {
    const alreadyRecorded = async (externalId) => {
      const existing = await findExpenseByExternalId(prisma, userId, externalId);
      if (!existing) return null;
      const pm = existing.payment_method_id ? await prisma.paymentMethod.findUnique({ where: { id: existing.payment_method_id } }) : null;
      return jsonResult(expenseJson(existing, pm?.name || null, { already_recorded: true, activity_id: null }));
    };
    let externalId = null;
    try {
      externalId = normalizeExternalId(external_id) ?? null;
      const duplicate = await alreadyRecorded(externalId);
      if (duplicate) return duplicate;
      const savedCategory = expenseCategoryToSave(category) ?? null;
      const paymentMethod = await expenseAccount(paid_from_account);
      const { result: created, activity } = await prisma.$transaction((tx) => track(tx, {
        action: 'create', recordType: 'expense',
        refs: async (t, made) => ({ expense: made ? [made.id] : [] }),
        recordId: (made) => made.id,
      }, () => tx.expense.create({
        data: {
          user_id: userId,
          name: description.trim(),
          amount,
          category: savedCategory,
          date: localNoon(date),
          payment_method_id: paymentMethod?.id || null,
          vendor: vendor?.trim() || null,
          order_number: order_number?.trim() || null,
          notes: notes?.trim() || null,
          external_id: externalId,
        },
      })));
      await logWrite(userId, apiKeyId, 'add_expense', { description, amount, date, category, paid_from_account, vendor, order_number, notes, external_id });
      return jsonResult(expenseJson(created, paymentMethod?.name || null, { already_recorded: false, activity_id: activity?.id ?? null }));
    } catch (err) {
      // Two imports of the same line at once: the unique index stops the
      // second, which then reports the first as already recorded.
      if (isExternalIdConflict(err)) {
        const duplicate = await alreadyRecorded(externalId);
        if (duplicate) return duplicate;
      }
      return errorResult(err.message || 'Failed to add expense');
    }
  });

  server.registerTool('update_expense', {
    description: 'Edit a manual expense (from list_expenses): description, amount, date, category, the account it was paid from, vendor, order_number, notes, or external_id. Only the fields you pass change; an empty string clears vendor, order_number, notes, category or external_id (null does too for vendor and order_number), and null, "" or "Unknown" clears paid_from_account. '
      + 'Costs shown on the Expenses tab from a purchase or sale are not expenses -- edit them with update_purchase / update_sale. Logged in Activity and can be undone.',
    inputSchema: z.object({
      expense_id: z.string().uuid(),
      description: z.string().min(1).optional(),
      amount: z.number().nonnegative().optional(),
      date: strictDate.optional(),
      category: z.string().optional().describe(`${CATEGORY_HELP} Empty string clears it.`),
      paid_from_account: z.string().nullable().optional().describe('Existing payment method name. null, "" or "Unknown" clears it.'),
      vendor: z.string().max(200).nullable().optional(),
      order_number: z.string().max(200).nullable().optional(),
      notes: z.string().max(2000).optional(),
      external_id: z.string().max(200).optional(),
    }).strict(),
  }, async ({ expense_id, description, amount, date, category, paid_from_account, vendor, order_number, notes, external_id }) => {
    try {
      const existing = await prisma.expense.findUnique({ where: { id: expense_id } });
      if (!existing || existing.user_id !== userId) throw toolError('Expense not found or access denied');
      const data = {};
      if (description !== undefined) data.name = description.trim();
      if (amount !== undefined) data.amount = amount;
      if (date !== undefined) data.date = localNoon(date);
      if (category !== undefined) data.category = expenseCategoryToSave(category, existing.category);
      if (vendor !== undefined) data.vendor = vendor?.trim() || null;
      if (order_number !== undefined) data.order_number = order_number?.trim() || null;
      if (notes !== undefined) data.notes = notes.trim() || null;
      let paymentMethodName = null;
      if (paid_from_account !== undefined) {
        const pm = await expenseAccount(paid_from_account);
        data.payment_method_id = pm?.id || null;
        paymentMethodName = pm?.name || null;
      }
      const externalId = normalizeExternalId(external_id);
      if (externalId !== undefined) {
        const duplicate = await findExpenseByExternalId(prisma, userId, externalId, expense_id);
        if (duplicate) throw toolError(duplicateError(duplicate).message);
        data.external_id = externalId;
      }
      // Same rule as the website: changing what an expense is undoes its tax review.
      if (existing.tax_details?.reviewed && ['name', 'amount', 'date', 'category'].some((k) => data[k] !== undefined)) {
        data.tax_details = { ...existing.tax_details, reviewed: false };
      }
      const { result: updated, activity } = await prisma.$transaction((tx) => track(tx, {
        action: 'edit', recordType: 'expense', recordId: expense_id,
        refs: async () => ({ expense: [expense_id] }),
      }, async () => {
        if (!Object.keys(data).length) return existing;
        const claim = await tx.expense.updateMany({
          where: { id: expense_id, user_id: userId, tax_version: existing.tax_version ?? 0 },
          data: { ...data, tax_version: { increment: 1 } },
        });
        if (claim.count !== 1) throw toolError('Expense changed while saving. Reload and retry.');
        return tx.expense.findUnique({ where: { id: expense_id } });
      }));
      if (!paymentMethodName && updated.payment_method_id) {
        paymentMethodName = (await prisma.paymentMethod.findUnique({ where: { id: updated.payment_method_id } }))?.name || null;
      }
      await logWrite(userId, apiKeyId, 'update_expense', { expense_id, description, amount, date, category, paid_from_account, vendor, order_number, notes, external_id });
      return jsonResult(expenseJson(updated, paymentMethodName, { activity_id: activity?.id ?? null }));
    } catch (err) {
      if (isExternalIdConflict(err)) return errorResult('An expense with this external_id is already recorded.');
      return errorResult(err.message || 'Failed to update expense');
    }
  });

  server.registerTool('update_sale', {
    description: 'Edit an existing sale\'s price, fees, shipping, the card its shipping label was paid with, quantity, sale date, platform (buyer), outbound tracking/carrier, or notes. Never touches payout fields (paid_at, paid_amount, payout_account, payout_reference, payout_short_amount) -- use mark_sale_paid for those. Every changed field is recorded and reviewable via list_changes.',
    inputSchema: z.object({
      sale_id: z.string().uuid(),
      price: z.number().nonnegative().optional().describe('Per-unit sale price.'),
      fees: z.number().nonnegative().optional().describe('Marketplace/cashout commission.'),
      shipping: z.number().nonnegative().optional().describe('Outbound shipping cost.'),
      label_paid_with: z.string().optional().describe('Name of the existing card or account the shipping label was bought with (Pirate Ship, Shippo, ...). Empty string means it came out of the payout, with no card.'),
      qty: z.number().int().min(1).optional(),
      sale_date: strictDate.optional(),
      platform: z.string().min(1).optional().describe('Existing marketplace/cashout name -- the sale\'s buyer. Must already exist (see list_sales for names in use).'),
      tracking_number: z.string().optional().describe('Outbound tracking number. Empty string clears it.'),
      handoff_tracking_number: z.string().max(100).optional().describe('For a label with two numbers (FedEx SmartPost / Ground Economy, DHL eCommerce): the USPS number the box finishes its trip under. tracking_number is the first carrier\'s. Both are one package. Empty string clears it.'),
      carrier: z.string().optional().describe('Empty string clears it. Auto-detected from the tracking number when not set.'),
      notes: z.string().max(2000).optional().describe('Legacy single note field. Prefer add_note, which keeps a dated history of notes.'),
    }).strict(),
  }, async ({ sale_id, price, fees, shipping, label_paid_with, qty, sale_date, platform, tracking_number, handoff_tracking_number, carrier, notes }) => {
    // The items of one sale share their boxes: a second number set or cleared
    // here changes on the rest too, in the same change (one Undo).
    const boxSiblings = async (t) => {
      if (handoff_tracking_number === undefined) return [];
      const own = await t.sales.findUnique({ where: { id: sale_id }, select: { sale_group_id: true } });
      return own?.sale_group_id
        ? t.sales.findMany({ where: { sale_group_id: own.sale_group_id, id: { not: sale_id }, inventory: { user_id: userId } } })
        : [];
    };
    try {
      const { result, activity } = await prisma.$transaction(async (tx) => track(tx, {
        action: 'edit', recordType: 'sale', recordId: sale_id,
        refs: async (t) => {
          const refs = await saleRefs(t, sale_id);
          const others = await boxSiblings(t);
          return { inventory: [...new Set([...(refs.inventory || []), ...others.map((s) => s.inventory_id)])], sales: [sale_id, ...others.map((s) => s.id)] };
        },
      }, async () => {
        const existing = await tx.sales.findUnique({ where: { id: sale_id }, include: { inventory: true } });
        if (!existing || existing.inventory.user_id !== userId) {
          throw Object.assign(new Error('Sale not found or access denied'), { toolError: true });
        }

        let platformId = existing.platform_id;
        if (platform !== undefined) platformId = (await findPlatformByName(userId, platform, tx)).id;

        const newQty = qty !== undefined ? qty : existing.quantity;
        // Units the buyer sent back, or a cancel/void/return action restored,
        // are already in stock; the qty can't drop below them.
        const backInStock = (existing.refunded_qty || 0) + (existing.restored_qty || 0);
        if (newQty < backInStock) {
          throw Object.assign(new Error(`Cannot set qty below ${backInStock}, the units already returned to stock`), { toolError: true });
        }
        const qtyDiff = existing.quantity - newQty;
        if (qtyDiff < 0) {
          const claim = await tx.inventory.updateMany({
            where: { id: existing.inventory_id, qty_on_hand: { gte: -qtyDiff } },
            data: { qty_on_hand: { decrement: -qtyDiff } },
          });
          if (claim.count !== 1) throw Object.assign(new Error('Insufficient quantity on hand for this update'), { toolError: true });
        } else if (qtyDiff > 0) {
          await tx.inventory.update({ where: { id: existing.inventory_id }, data: { qty_on_hand: { increment: qtyDiff } } });
        }

        const data = {};
        const changes = [];
        if (price !== undefined && price !== existing.unit_price) { data.unit_price = price; changes.push({ field: 'unit_price', oldValue: existing.unit_price, newValue: price }); }
        if (fees !== undefined && fees !== existing.commission_fee) { data.commission_fee = fees; changes.push({ field: 'commission_fee', oldValue: existing.commission_fee, newValue: fees }); }
        if (shipping !== undefined && shipping !== existing.sale_shipping) { data.sale_shipping = shipping; changes.push({ field: 'sale_shipping', oldValue: existing.sale_shipping, newValue: shipping }); }
        if (label_paid_with !== undefined) {
          const labelCardId = label_paid_with.trim() ? (await findPaymentMethod(userId, label_paid_with)).id : null;
          if (labelCardId !== (existing.sale_shipping_payment_method_id ?? null)) {
            data.sale_shipping_payment_method_id = labelCardId;
            changes.push({ field: 'sale_shipping_payment_method_id', oldValue: existing.sale_shipping_payment_method_id, newValue: labelCardId });
          }
        }
        if (qty !== undefined && newQty !== existing.quantity) { data.quantity = newQty; changes.push({ field: 'quantity', oldValue: existing.quantity, newValue: newQty }); }
        if (sale_date !== undefined) {
          const oldDate = toDateOnly(existing.sale_date);
          if (sale_date !== oldDate) { data.sale_date = localNoon(sale_date); changes.push({ field: 'sale_date', oldValue: oldDate, newValue: sale_date }); }
        }
        if (platform !== undefined && platformId !== existing.platform_id) { data.platform_id = platformId; changes.push({ field: 'platform_id', oldValue: existing.platform_id, newValue: platformId }); }
        if (tracking_number !== undefined) {
          const newTracking = tracking_number || null;
          const advance = trackingGateAndAdvance('sale', existing, tracking_number, false);
          Object.assign(data, advance);
          if (advance.workflow_status) changes.push({ field: 'workflow_status', oldValue: existing.workflow_status, newValue: advance.workflow_status });
          if (newTracking !== existing.tracking_number) { data.tracking_number = newTracking; changes.push({ field: 'tracking_number', oldValue: existing.tracking_number, newValue: newTracking }); }
        }
        // The second number of the sale's first box; the other boxes keep theirs.
        if (handoff_tracking_number !== undefined || data.tracking_number !== undefined) {
          const [, ...otherHandoffs] = existing.handoff_tracking_numbers || [];
          const boxes = boxesPatch(existing, {
            tracking_number: data.tracking_number,
            ...(handoff_tracking_number !== undefined ? { handoff_tracking_numbers: [handoff_tracking_number, ...otherHandoffs] } : {}),
          });
          if (handoff_tracking_number?.trim() && !boxes.handoff_tracking_numbers[0]) {
            throw Object.assign(new Error('handoff_tracking_number needs a different tracking_number on the sale: the first carrier\'s'), { toolError: true });
          }
          for (const field of ['extra_tracking_numbers', 'handoff_tracking_numbers']) {
            const before = existing[field] || [];
            if (!boxes[field] || JSON.stringify(boxes[field]) === JSON.stringify(before)) continue;
            data[field] = boxes[field];
            changes.push({ field, oldValue: before.filter(Boolean).join(', ') || null, newValue: boxes[field].filter(Boolean).join(', ') || null });
          }
        }
        if (carrier !== undefined) {
          const newCarrier = carrier || null;
          if (newCarrier !== existing.carrier) { data.carrier = newCarrier; changes.push({ field: 'carrier', oldValue: existing.carrier, newValue: newCarrier }); }
        }
        if (notes !== undefined && notes !== (existing.notes || '')) { data.notes = notes; changes.push({ field: 'notes', oldValue: existing.notes, newValue: notes }); }

        if (Object.keys(data).length === 0) return existing;

        const claim = await tx.sales.updateMany({
          where: {
            id: sale_id, quantity: existing.quantity,
            ...(existing.refunded_qty !== undefined ? { refunded_qty: existing.refunded_qty } : {}),
            ...(existing.restored_qty !== undefined ? { restored_qty: existing.restored_qty } : {}),
          },
          data,
        });
        if (claim.count !== 1) throw Object.assign(new Error('Sale changed while saving. Reload and retry.'), { status: 409 });

        await recordChanges(tx, userId, 'Sales', sale_id, changes);
        const boxFields = ['extra_tracking_numbers', 'handoff_tracking_numbers'].filter((field) => data[field]);
        for (const other of boxFields.length ? await boxSiblings(tx) : []) {
          await tx.sales.update({ where: { id: other.id }, data: Object.fromEntries(boxFields.map((field) => [field, data[field]])) });
          await recordChanges(tx, userId, 'Sales', other.id, changes.filter((c) => boxFields.includes(c.field)));
        }
        return tx.sales.findUnique({ where: { id: sale_id } });
      }));
      await logWrite(userId, apiKeyId, 'update_sale', { sale_id, price, fees, shipping, label_paid_with, qty, sale_date, platform, tracking_number, handoff_tracking_number, carrier, notes });
      return jsonResult({
        id: result.id,
        activity_id: activity?.id ?? null,
        qty: result.quantity,
        price: toNum(result.unit_price),
        fees: toNum(result.commission_fee),
        shipping: toNum(result.sale_shipping),
        label_card_id: result.sale_shipping_payment_method_id ?? null,
        sale_date: toDateOnly(result.sale_date),
        platform_id: result.platform_id,
        tracking_number: result.tracking_number,
        handoff_tracking_number: result.handoff_tracking_numbers?.[0] || null,
        carrier: resolveCarrier(result.carrier, result.tracking_number, result.tracking_info),
        status: result.workflow_status || result.status,
        notes: result.notes,
      });
    } catch (err) {
      return errorResult(err.message || 'Failed to update sale');
    }
  });

  server.registerTool('update_purchase', {
    description: 'Edit an existing purchase\'s quantity, unit cost, purchase date, store, store account, notes, tracking, order number, tax-exempt flag, or when its card was charged. Total cost is derived (unit_cost x qty plus any tax/shipping/fees already on the purchase), not a separate field -- adjust unit_cost or qty to change it. Adding a tracking number for the first time behaves the same as on the website: it is rejected once the purchase has already been received, and otherwise auto-advances receiving status unless a status change happens through update_shipment in the same beat. A purchase marked not_charged_yet is charged by itself, dated today, once it gets tracking or is received (or its sale ships); pass card_charged_date for another day. not_charged_yet: false charges it by hand.',
    inputSchema: z.object({
      purchase_id: z.string().uuid(),
      qty: z.number().int().min(1).optional().describe('Quantity purchased. Cannot be set below the amount already sold from this purchase.'),
      unit_cost: z.number().nonnegative().optional(),
      purchase_date: strictDate.optional(),
      store: z.string().min(1).optional().describe('Vendor name -- created automatically if new, same as add_purchase. Changing the store clears an account from the old store unless account is also given.'),
      account: z.string().optional().describe('Which of your saved accounts at the purchase\'s store (after any store change) -- name, username, email or id from list_store_accounts. Empty string clears it.'),
      order_number: z.string().optional().describe('Empty string clears it.'),
      tracking_number: z.string().optional().describe('Empty string clears it.'),
      carrier: z.string().optional().describe('Empty string clears it. Auto-detected from the tracking number when not set.'),
      tax_exempt: z.boolean().optional(),
      not_charged_yet: NOT_CHARGED_YET,
      card_charged_date: CARD_CHARGED_DATE,
      notes: z.string().max(2000).optional().describe('Legacy single note field. Prefer add_note, which keeps a dated history of notes.'),
    }).strict(),
  }, async ({ purchase_id, qty, unit_cost, purchase_date, store, account, order_number, tracking_number, carrier, tax_exempt, not_charged_yet, card_charged_date, notes }) => {
    try {
      const { result, activity } = await prisma.$transaction(async (tx) => track(tx, {
        action: 'edit', recordType: 'purchase', recordId: purchase_id,
        refs: (t) => purchaseRefs(t, purchase_id),
      }, async () => {
        const existing = await tx.inventory.findUnique({ where: { id: purchase_id } });
        if (!existing || existing.user_id !== userId) {
          throw Object.assign(new Error('Purchase not found or access denied'), { toolError: true });
        }

        let vendorId = existing.vendor_id;
        if (store !== undefined) {
          const trimmed = store.trim();
          if (!trimmed) throw Object.assign(new Error('store cannot be empty'), { toolError: true });
          let vendor = await tx.platform.findFirst({ where: { user_id: userId, name: { equals: trimmed, mode: 'insensitive' } } });
          if (!vendor) vendor = await tx.platform.create({ data: { user_id: userId, name: trimmed, type: 'Vendor', fee_pct: 0 } });
          vendorId = vendor.id;
        }

        let newQtyPurchased = existing.qty_purchased;
        let newQtyOnHand = existing.qty_on_hand;
        if (qty !== undefined) {
          // On hand moves by the change, so a count corrected by hand survives.
          const sales = await tx.sales.findMany({ where: { inventory_id: purchase_id } });
          const outOfStock = sales.reduce((sum, sale) => sum + statusTransitions.unitsHeld(sale), 0) + (existing.refunded_qty || 0);
          const minimum = Math.max(outOfStock, existing.qty_purchased - existing.qty_on_hand);
          newQtyOnHand = nextOnHand(existing, { purchased: qty });
          if (qty < outOfStock || newQtyOnHand < 0) throw Object.assign(new Error(`Cannot set qty below ${minimum}, the amount already sold or out of stock from this purchase`), { toolError: true });
          newQtyPurchased = qty;
        }

        const data = {};
        const changes = [];
        if (unit_cost !== undefined && unit_cost !== existing.unit_purchase_cost) { data.unit_purchase_cost = unit_cost; changes.push({ field: 'unit_purchase_cost', oldValue: existing.unit_purchase_cost, newValue: unit_cost }); }
        if (qty !== undefined && newQtyPurchased !== existing.qty_purchased) {
          data.qty_purchased = newQtyPurchased;
          data.qty_on_hand = newQtyOnHand;
          changes.push({ field: 'qty_purchased', oldValue: existing.qty_purchased, newValue: newQtyPurchased });
          changes.push({ field: 'qty_on_hand', oldValue: existing.qty_on_hand, newValue: newQtyOnHand });
        }
        if (purchase_date !== undefined) {
          const oldDate = toDateOnly(existing.purchase_date);
          if (purchase_date !== oldDate) { data.purchase_date = localNoon(purchase_date); changes.push({ field: 'purchase_date', oldValue: oldDate, newValue: purchase_date }); }
        }
        if (store !== undefined && vendorId !== existing.vendor_id) { data.vendor_id = vendorId; changes.push({ field: 'vendor_id', oldValue: existing.vendor_id, newValue: vendorId }); }
        // The account always has to belong to the purchase's store.
        const oldAccountId = existing.account_id ?? null;
        let accountId = oldAccountId;
        if (account !== undefined) {
          if (!account.trim()) accountId = null;
          else {
            const storeRecord = vendorId ? await tx.platform.findFirst({ where: { id: vendorId, user_id: userId } }) : null;
            if (!storeRecord) throw Object.assign(new Error('This purchase has no store, so it can\'t have a store account. Set store too.'), { toolError: true });
            accountId = (await findStoreAccount(userId, storeRecord, account, tx)).id;
          }
        } else if (accountId && vendorId !== existing.vendor_id) {
          const current = await tx.account.findFirst({ where: { id: accountId, user_id: userId } });
          if (!current || current.platform_id !== vendorId) accountId = null;
        }
        if (accountId !== oldAccountId) { data.account_id = accountId; changes.push({ field: 'account_id', oldValue: oldAccountId, newValue: accountId }); }
        if (order_number !== undefined) {
          const newOrderNumber = order_number || null;
          if (newOrderNumber !== existing.order_number) { data.order_number = newOrderNumber; changes.push({ field: 'order_number', oldValue: existing.order_number, newValue: newOrderNumber }); }
        }
        if (tracking_number !== undefined) {
          const newTracking = tracking_number || null;
          const advance = trackingGateAndAdvance('inventory', existing, tracking_number, false);
          Object.assign(data, advance);
          if (advance.receiving_status) changes.push({ field: 'receiving_status', oldValue: existing.receiving_status, newValue: advance.receiving_status });
          if (newTracking !== existing.tracking_number) { data.tracking_number = newTracking; changes.push({ field: 'tracking_number', oldValue: existing.tracking_number, newValue: newTracking }); }
        }
        if (carrier !== undefined) {
          const newCarrier = carrier || null;
          if (newCarrier !== existing.carrier) { data.carrier = newCarrier; changes.push({ field: 'carrier', oldValue: existing.carrier, newValue: newCarrier }); }
        }
        if (tax_exempt !== undefined && tax_exempt !== existing.tax_exempt) { data.tax_exempt = tax_exempt; changes.push({ field: 'tax_exempt', oldValue: existing.tax_exempt, newValue: tax_exempt }); }
        if (notes !== undefined && notes !== (existing.notes || '')) { data.notes = notes; changes.push({ field: 'notes', oldValue: existing.notes, newValue: notes }); }

        // A saved cashback amount follows a change to cost or quantity.
        const nextCashback = cashbackAfterEdit(existing, data);
        if (nextCashback !== undefined && nextCashback !== toNum(existing.cashback_earned)) {
          data.cashback_earned = nextCashback;
          changes.push({ field: 'cashback_earned', oldValue: existing.cashback_earned, newValue: nextCashback });
        }

        const charge = await chargeChange(tx, userId, existing, data, { not_charged_yet, card_charged_date });
        for (const [field, value] of Object.entries(charge)) {
          const shown = (v) => (field === 'card_charged_date' ? toDateOnly(v) : v === true);
          if (shown(value) === shown(existing[field])) continue;
          data[field] = value;
          changes.push({ field, oldValue: shown(existing[field]), newValue: shown(value) });
        }

        if (Object.keys(data).length === 0) return existing;

        const claim = await tx.inventory.updateMany({ where: { id: purchase_id, qty_on_hand: existing.qty_on_hand }, data });
        if (claim.count !== 1) throw Object.assign(new Error('Purchase changed while saving. Reload and retry.'), { status: 409 });

        await recordChanges(tx, userId, 'Inventory', purchase_id, changes);
        return tx.inventory.findUnique({ where: { id: purchase_id } });
      }));
      await logWrite(userId, apiKeyId, 'update_purchase', { purchase_id, qty, unit_cost, purchase_date, store, account, order_number, tracking_number, carrier, tax_exempt, not_charged_yet, card_charged_date, notes });
      const resultAccount = result.account_id ? await prisma.account.findFirst({ where: { id: result.account_id, user_id: userId }, select: { name: true } }) : null;
      return jsonResult({
        id: result.id,
        activity_id: activity?.id ?? null,
        item: result.product_name,
        qty: result.qty_purchased,
        qty_on_hand: result.qty_on_hand,
        unit_cost: toNum(result.unit_purchase_cost),
        purchase_date: toDateOnly(result.purchase_date),
        ...chargeJson(result),
        account: resultAccount ? resultAccount.name : null,
        order_number: result.order_number,
        tracking_number: result.tracking_number,
        carrier: resolveCarrier(result.carrier, result.tracking_number, result.tracking_info),
        tax_exempt: result.tax_exempt,
        status: result.receiving_status || result.status,
        notes: result.notes,
      });
    } catch (err) {
      return errorResult(err.message || 'Failed to update purchase');
    }
  });

  server.registerTool('add_sale', {
    description: 'Log a new sale against an existing purchase. The platform (marketplace/cashout -- the sale\'s buyer) must already exist.',
    inputSchema: z.object({
      inventory_id: z.string().uuid(),
      qty: z.number().int().min(1),
      sale_price: z.number().nonnegative().describe('Per-unit sale price.'),
      fees: z.number().nonnegative().optional().describe('Marketplace/cashout commission. Defaults to 0.'),
      shipping: z.number().nonnegative().optional().describe('Outbound shipping cost. Defaults to 0.'),
      label_paid_with: z.string().optional().describe('Name of the existing card or account the shipping label was bought with (Pirate Ship, Shippo, ...). Leave out when it came out of the payout.'),
      sale_date: strictDate,
      platform: z.string().min(1).describe('Existing marketplace/cashout name -- the sale\'s buyer.'),
      tracking_number: z.string().optional().describe('Outbound tracking number, if already known.'),
      carrier: z.string().optional().describe('Auto-detected from the tracking number when not set.'),
      notes: z.string().max(2000).optional().describe('Legacy single note field. Prefer add_note, which keeps a dated history of notes.'),
      request_id: z.string().uuid('request_id must be a UUID').optional().describe('A new UUID for each thing you mean to save. If you retry (say after a timeout) send the same request_id: nothing is saved twice, and the first answer comes back with repeated: true.'),
    }).strict(),
  }, async ({ inventory_id, qty, sale_price, fees, shipping, label_paid_with, sale_date, platform, tracking_number, carrier, notes, request_id }) => {
    try {
      const { result: out, repeated } = await saveOnce(request_id, 'add_sale', async (tx) => {
      const { result, activity } = await track(tx, {
        action: 'create', recordType: 'sale',
        refs: async (t, created) => ({ inventory: [inventory_id], sales: created ? [created.id] : [] }),
        recordId: (created) => created.id,
      }, async () => {
        const inv = await tx.inventory.findUnique({ where: { id: inventory_id } });
        if (!inv || inv.user_id !== userId) {
          throw Object.assign(new Error('Purchase not found or access denied'), { toolError: true });
        }
        const platformRecord = await findPlatformByName(userId, platform, tx);
        const labelCard = label_paid_with?.trim() ? await findPaymentMethod(userId, label_paid_with) : null;
        const claim = await tx.inventory.updateMany({
          where: { id: inventory_id, qty_on_hand: { gte: qty } },
          data: { qty_on_hand: { decrement: qty } },
        });
        if (claim.count !== 1) throw Object.assign(new Error('Insufficient quantity on hand'), { toolError: true });

        const workflowType = statusTransitions.resolveSaleWorkflow(platformRecord.workflow_preset);
        return tx.sales.create({
          data: {
            inventory_id,
            platform_id: platformRecord.id,
            quantity: qty,
            unit_price: sale_price,
            commission_fee: fees || 0,
            sale_shipping: shipping || 0,
            sale_shipping_payment_method_id: labelCard ? labelCard.id : null,
            sale_date: localNoon(sale_date),
            status: 'SOLD',
            workflow_type: workflowType,
            workflow_status: statusTransitions.legacyWorkflowStatus('SOLD', workflowType),
            workflow_status_changed_at: new Date(),
            ...saleTaxFields(platformRecord),
            tracking_number: tracking_number || null,
            carrier: carrier || null,
            notes: notes || null,
          },
        });
      });
      return {
        id: result.id,
        activity_id: activity?.id ?? null,
        inventory_id: result.inventory_id,
        qty: result.quantity,
        sale_price: toNum(result.unit_price),
        fees: toNum(result.commission_fee),
        shipping: toNum(result.sale_shipping),
        label_card_id: result.sale_shipping_payment_method_id ?? null,
        sale_date: toDateOnly(result.sale_date),
        platform_id: result.platform_id,
        tracking_number: result.tracking_number,
        carrier: resolveCarrier(result.carrier, result.tracking_number, result.tracking_info),
        notes: result.notes,
      };
      });
      if (!repeated) await logWrite(userId, apiKeyId, 'add_sale', { inventory_id, qty, sale_price, fees, shipping, label_paid_with, sale_date, platform, tracking_number, carrier, notes, request_id });
      return jsonResult({ ...out, repeated });
    } catch (err) {
      return errorResult(err.message || 'Failed to add sale');
    }
  });

  // Mirrors the Shipping page's exact inbound/outbound window (see
  // profit-tracker-app/src/pages/Shipping.jsx): a purchase only belongs here while it
  // is still waiting to arrive and has stock left, and a sale only belongs
  // here from "sold, needs a label" through "in transit" -- once a purchase is
  // received or a sale reaches its next milestone, it drops off the Shipping
  // page (and this tool) the same way.
  const SHIPMENT_INBOUND_RECEIVING_STATUSES = ['PRE_ORDER', 'PURCHASED', 'INBOUND'];
  const SHIPMENT_OUTBOUND_WORKFLOW_STATUSES = ['AWAITING_SHIPMENT', 'OUTBOUND'];

  server.registerTool('list_shipments', {
    description: 'List items on the Shipping page: inbound purchases still waiting to arrive, and outbound sales still waiting to ship/arrive. Each row has a tracking number, carrier, status, and when it was last updated.',
    inputSchema: {
      direction: z.enum(['inbound', 'outbound']).optional(),
      status: z.string().optional().describe('Filter by the item\'s current receiving/workflow status (case-insensitive), e.g. "INBOUND" or "AWAITING_SHIPMENT".'),
      missing_tracking: z.boolean().optional().describe('true to list only items with no tracking number yet.'),
    },
  }, async ({ direction, status, missing_tracking }) => {
    const rows = [];
    if (direction !== 'outbound') {
      const inbound = await prisma.inventory.findMany({
        where: { user_id: userId, receiving_status: { in: SHIPMENT_INBOUND_RECEIVING_STATUSES }, qty_on_hand: { gt: 0 } },
        orderBy: { purchase_date: 'desc' },
      });
      for (const inv of inbound) {
        rows.push({
          id: inv.id,
          item: inv.product_name,
          direction: 'inbound',
          carrier: resolveCarrier(inv.carrier, inv.tracking_number, inv.tracking_info),
          tracking_number: inv.tracking_number || null,
          status: inv.receiving_status || inv.status,
          last_updated: toDateOnly(inv.tracking_info?.checkedAt || inv.receiving_status_changed_at),
        });
      }
    }
    if (direction !== 'inbound') {
      const outbound = await prisma.sales.findMany({
        where: { inventory: { user_id: userId }, workflow_status: { in: SHIPMENT_OUTBOUND_WORKFLOW_STATUSES } },
        include: { inventory: true },
        orderBy: { sale_date: 'desc' },
      });
      for (const sale of outbound) {
        rows.push({
          id: sale.id,
          item: sale.inventory.product_name,
          direction: 'outbound',
          carrier: resolveCarrier(sale.carrier, sale.tracking_number, sale.tracking_info),
          tracking_number: sale.tracking_number || null,
          status: sale.workflow_status || sale.status,
          last_updated: toDateOnly(sale.tracking_info?.checkedAt || sale.workflow_status_changed_at),
        });
      }
    }
    const filtered = rows.filter((r) => {
      if (status && r.status?.toUpperCase() !== status.toUpperCase()) return false;
      if (missing_tracking && r.tracking_number) return false;
      return true;
    });
    return jsonResult(filtered);
  });

  server.registerTool('update_shipment', {
    description: 'Set or correct the tracking number, carrier, or shipping status on one inbound purchase or outbound sale, looked up by id -- works the same way for either, no need to say which. Adding a tracking number for the first time is rejected if the item is already past the shipping stage, same as the website. A sale cannot be moved to PAID here, because a status change records no payment -- use mark_sale_paid. Every change is recorded and reviewable via list_changes.',
    inputSchema: z.object({
      item_id: z.string().uuid().describe('An id from list_shipments (or list_inventory/list_sales).'),
      tracking_number: z.string().optional().describe('Empty string clears it.'),
      carrier: z.string().optional().describe('Empty string clears it. Auto-detected from the tracking number when not set.'),
      status: z.string().optional().describe('Receiving status for an inbound item (PRE_ORDER, PURCHASED, INBOUND, ON_HAND) or workflow status for an outbound sale -- see list_shipments for the item\'s current value and workflow. PAID is refused for a sale; use mark_sale_paid.'),
    }).strict(),
  }, async ({ item_id, tracking_number, carrier, status }) => {
    try {
      const result = await prisma.$transaction(async (tx) => {
        const inv = await tx.inventory.findUnique({ where: { id: item_id } });
        if (inv && inv.user_id === userId) {
          const { result: shipped, activity } = await track(tx, {
            action: 'edit', recordType: 'purchase', recordId: inv.id,
            refs: async () => ({ inventory: [inv.id] }),
          }, () => updateInventoryShipment(tx, userId, inv, { tracking_number, carrier, status }));
          return { ...shipped, activity_id: activity?.id ?? null };
        }
        const sale = await tx.sales.findUnique({ where: { id: item_id }, include: { inventory: true } });
        if (sale && sale.inventory.user_id === userId) {
          const { result: shipped, activity } = await track(tx, {
            action: 'edit', recordType: 'sale', recordId: sale.id,
            refs: async () => ({ inventory: [sale.inventory_id], sales: [sale.id] }),
          }, () => updateSaleShipment(tx, userId, sale, { tracking_number, carrier, status }));
          return { ...shipped, activity_id: activity?.id ?? null };
        }
        throw Object.assign(new Error('Shipment item not found or access denied'), { toolError: true });
      });
      await logWrite(userId, apiKeyId, 'update_shipment', { item_id, tracking_number, carrier, status });
      return jsonResult(result);
    } catch (err) {
      return errorResult(err.message || 'Failed to update shipment');
    }
  });

  // ─── Catching up with the app: several items in one sale or receipt, one
  // package's status, and cash-outs taking what is in stock. Each saves the
  // same way the app's own screen does (same helpers, one Activity entry).
  const catchupError = (message) => Object.assign(new Error(message), { toolError: true });
  const cents = (value) => Math.round(Number(value) * 100) / 100;

  server.registerTool('add_multi_item_sale', {
    description: 'Log one sale of several items sold together, like Record Sale with more than one item: one buyer, one payout, one shipment. '
      + 'Each item becomes its own sale row (its own purchase, qty and per-unit sale_price), tied by one sale_group_id and sharing the platform, sale date, label card and tracking. '
      + 'fees and shipping are for the whole sale and are split between the items by each one\'s share of the price, in whole cents. '
      + 'All or nothing: if any item lacks the stock, nothing is saved. One Activity entry, so one Undo removes the whole sale. '
      + 'A tracking number moves the sales along the same way the app does. For a single item use add_sale.',
    inputSchema: z.object({
      items: z.array(z.object({
        inventory_id: z.string().uuid().describe('The purchase the units come from (list_inventory).'),
        qty: z.number().int().min(1),
        sale_price: z.number().nonnegative().describe('Per-unit sale price of this item.'),
      }).strict()).min(2, 'A sale of several items needs at least two; use add_sale for one').max(25),
      platform: z.string().min(1).describe('Existing marketplace/cashout name -- the sale\'s buyer.'),
      sale_date: strictDate,
      fees: z.number().nonnegative().optional().describe('Commission for the whole sale. Defaults to 0.'),
      shipping: z.number().nonnegative().optional().describe('Shipping label cost for the whole sale. Defaults to 0.'),
      label_paid_with: z.string().optional().describe('Existing card or account the label was bought with. Leave out when it came out of the payout.'),
      tracking_number: z.string().optional(),
      extra_tracking_numbers: z.array(z.string().min(1)).max(20).optional().describe('More boxes in the same shipment.'),
      handoff_tracking_number: z.string().max(100).optional().describe('For a label with two numbers (FedEx SmartPost / Ground Economy, DHL eCommerce): the USPS number the box finishes its trip under. tracking_number is the first carrier\'s. Both are one package.'),
      request_id: z.string().uuid('request_id must be a UUID').optional().describe('A new UUID for each thing you mean to save. If you retry (say after a timeout) send the same request_id: nothing is saved twice, and the first answer comes back with repeated: true.'),
    }).strict(),
  }, async (args) => {
    try {
      const { items, platform, sale_date, fees, shipping, label_paid_with, tracking_number, extra_tracking_numbers, handoff_tracking_number, request_id } = args;
      const ids = items.map((it) => it.inventory_id);
      if (new Set(ids).size !== ids.length) throw catchupError('An item is in this sale twice. Use its quantity instead.');
      const owned = await prisma.inventory.findMany({ where: { id: { in: ids }, user_id: userId }, select: { id: true, product_name: true } });
      if (owned.length !== ids.length) throw catchupError('Purchase not found or access denied');
      const platformRecord = await findPlatformByName(userId, platform);
      const labelCard = label_paid_with?.trim() ? await findPaymentMethod(userId, label_paid_with) : null;
      const weights = items.map((it) => it.sale_price * it.qty);
      const feeSplit = splitByWeight(fees || 0, weights);
      const shipSplit = splitByWeight(shipping || 0, weights);
      const { saleCreateFields, claimStock } = require('./sales');
      if (handoff_tracking_number?.trim() && !tracking_number?.trim()) throw catchupError('handoff_tracking_number needs tracking_number too: the first carrier\'s number.');
      const rows = items.map((it, i) => saleCreateFields({
        inventory_id: it.inventory_id, platform_id: platformRecord.id, quantity: it.qty, unit_price: it.sale_price,
        commission_fee: feeSplit[i], sale_shipping: shipSplit[i], sale_shipping_payment_method_id: labelCard ? labelCard.id : null,
        sale_date, tracking_number: tracking_number || null, extra_tracking_numbers: extra_tracking_numbers || [],
        handoff_tracking_numbers: handoff_tracking_number ? [handoff_tracking_number] : [],
      }, platformRecord));
      const groupId = require('crypto').randomUUID();
      const names = ids.map((id) => owned.find((o) => o.id === id).product_name);
      const { result: out, repeated } = await saveOnce(request_id, 'add_multi_item_sale', async (tx) => {
      const { result: created, activity } = await track(tx, {
        action: 'create', recordType: 'sale',
        refs: async (_t, made) => ({ inventory: ids, sales: made ? made.map((m) => m.id) : [] }),
        recordId: (made) => made[0].id,
        productName: `${names[0]} + ${names.length - 1} more`,
      }, async () => {
        const made = [];
        for (const { saleQty, data } of rows) {
          await claimStock(tx, userId, data.inventory_id, saleQty);
          made.push(await tx.sales.create({ data: { ...data, sale_group_id: groupId } }));
        }
        return made;
      });
      return {
        sale_group_id: groupId,
        activity_id: activity?.id ?? null,
        items: created.map((s, i) => ({
          id: s.id, inventory_id: s.inventory_id, item: names[i], qty: s.quantity, sale_price: toNum(s.unit_price),
          fees: toNum(s.commission_fee), shipping: toNum(s.sale_shipping), status: s.workflow_status || s.status,
          tracking_number: s.tracking_number,
        })),
      };
      });
      if (!repeated) await logWrite(userId, apiKeyId, 'add_multi_item_sale', args);
      return jsonResult({ ...out, repeated });
    } catch (err) {
      return errorResult(err.message || 'Failed to add the sale');
    }
  });

  server.registerTool('add_multi_item_purchase', {
    description: 'Log several items bought on one receipt, like Add Transaction with more than one item: one store, account, card, date and order number. '
      + 'Each item becomes its own purchase. sales_tax, shipping and fees are for the whole receipt and are split between the items by each one\'s share of the subtotal (qty x unit_cost), in whole cents. '
      + 'Saved together with one Activity entry, so one Undo removes the whole receipt. The store is created if new; the card must already exist. '
      + 'Amazon purchases need order_number when the user has Amazon email automation on, the same as add_purchase. For a single item use add_purchase.',
    inputSchema: z.object({
      items: z.array(z.object({
        item: z.string().min(1),
        qty: z.number().int().min(1),
        unit_cost: z.number().nonnegative(),
      }).strict()).min(2, 'A receipt of several items needs at least two; use add_purchase for one').max(25),
      store: z.string().min(1),
      account: z.string().optional().describe('Optional: which of your saved accounts at this store (list_store_accounts). The store must already exist and have it.'),
      card_used: z.string().min(1).describe('Existing payment method name.'),
      purchase_date: strictDate,
      sales_tax: z.number().nonnegative().optional().describe('Tax on the whole receipt. Defaults to 0.'),
      shipping: z.number().nonnegative().optional().describe('Shipping on the whole receipt. Defaults to 0.'),
      fees: z.number().nonnegative().optional().describe('Other fees on the whole receipt. Defaults to 0.'),
      tax_exempt: z.boolean().optional().describe('Leave out to use the store\'s setting.'),
      order_number: z.string().optional(),
      tracking_number: z.string().optional().describe('When every item shipped in one box.'),
      not_charged_yet: NOT_CHARGED_YET,
      card_charged_date: CARD_CHARGED_DATE,
      request_id: z.string().uuid('request_id must be a UUID').optional().describe('A new UUID for each thing you mean to save. If you retry (say after a timeout) send the same request_id: nothing is saved twice, and the first answer comes back with repeated: true.'),
    }).strict(),
  }, async (args) => {
    try {
      const { items, store, account, card_used, purchase_date, sales_tax, shipping, fees, tax_exempt, tracking_number, request_id } = args;
      // Checked before any store is made, so a refusal never leaves a new store behind.
      const orderNumber = await checkAmazonOrderNumber(prisma, userId, { vendorName: String(store || '').trim(), orderNumber: args.order_number });
      const paymentMethod = await findPaymentMethod(userId, card_used);
      const charge = await newCharge(card_used, { purchase_date, tracking_number }, args);
      const wantsAccount = Boolean(account && account.trim());
      const vendor = wantsAccount ? await findExistingStore(userId, store) : await findOrCreateVendor(userId, store);
      const storeAccount = wantsAccount ? await findStoreAccount(userId, vendor, account) : null;
      const weights = items.map((it) => it.unit_cost * it.qty);
      const taxSplit = splitByWeight(sales_tax || 0, weights);
      const shipSplit = splitByWeight(shipping || 0, weights);
      const feeSplit = splitByWeight(fees || 0, weights);
      const exempt = tax_exempt ?? Boolean(vendor.type === 'Vendor' && vendor.tax_exempt_place);
      const { purchaseCreateData } = require('./inventory');
      const rows = items.map((it, i) => purchaseCreateData(userId, {
        product_name: it.item.trim(), vendor_id: vendor.id, account_id: storeAccount ? storeAccount.id : null,
        payment_method_id: paymentMethod.id, purchase_date, unit_purchase_cost: it.unit_cost, qty_purchased: it.qty,
        sales_tax: taxSplit[i], shipping_cost_inbound: shipSplit[i], fees: feeSplit[i],
        order_number: orderNumber || null, tracking_number: tracking_number || null, tax_exempt: exempt,
      }).data).map((row) => ({ ...row, ...charge }));
      const names = [...new Set(rows.map((r) => r.product_name))];
      const { result: out, repeated } = await saveOnce(request_id, 'add_multi_item_purchase', async (tx) => {
      const { result: created, activity } = await track(tx, {
        action: 'create', recordType: 'purchase',
        refs: async (_t, made) => (made ? { inventory: made.map((m) => m.id) } : {}),
        recordId: (made) => made[0].id,
        productName: names.length === 1 ? names[0] : `${names[0]} + ${rows.length - 1} more`,
      }, async () => {
        const made = [];
        for (const data of rows) made.push(await tx.inventory.create({ data }));
        return made;
      });
      return {
        activity_id: activity?.id ?? null,
        store: vendor.name,
        account: storeAccount ? storeAccount.name : null,
        card_used: paymentMethod.name,
        purchase_date: toDateOnly(created[0].purchase_date),
        ...chargeJson(created[0]),
        items: created.map((c) => ({
          id: c.id, item: c.product_name, qty: c.qty_purchased, unit_cost: toNum(decimal(c.unit_purchase_cost)),
          sales_tax: toNum(decimal(c.sales_tax)), shipping: toNum(decimal(c.shipping_cost_inbound)), fees: toNum(decimal(c.fees)),
          tax_exempt: c.tax_exempt, status: c.receiving_status || c.status,
        })),
      };
      });
      if (!repeated) {
        if (orderNumber) {
          await require('../services/email/linkLogged').linkLoggedPurchases(prisma, userId, out.items.map((c) => c.id))
            .catch((err) => console.error('[email] linking logged purchases failed:', err?.code || err?.name));
        }
        await logWrite(userId, apiKeyId, 'add_multi_item_purchase', args);
      }
      return jsonResult({ ...out, repeated });
    } catch (err) {
      return errorResult(err.message || 'Failed to add the purchases');
    }
  });

  server.registerTool('change_status_by_tracking', {
    description: 'Change the status of every item in one package at once -- all the purchases (or all the sales) that share a tracking number -- like Change all on the Statuses and Shipping pages. '
      + 'Matches the number as the main tracking number or one of a sale\'s extra boxes, ignoring spaces and case. Items that can\'t take the status (already in it, no status yet, cancelled, a kind of sale with no such step) are listed in skipped and left alone. '
      + 'The rest change together with one Activity entry, so one Undo puts them all back. Only the status changes: no money, stock or tracking. '
      + 'kind is needed because a drop-shipped item can have the same number on its purchase and its sale. '
      + 'CANCELLED, RETURNED and DISPUTED are refused (the user does those in the app), and so is PAID for a sale -- use mark_sale_paid. A sale already paid is skipped, never moved back. Up to 200 items per package. To change one item use update_shipment.',
    inputSchema: z.object({
      tracking_number: z.string().min(1),
      kind: z.enum(['purchase', 'sale']),
      status: z.string().min(1).describe('Purchases: PRE_ORDER, PURCHASED, INBOUND or ON_HAND. Sales: a step of their workflow (list_shipments shows each sale\'s), e.g. AWAITING_SHIPMENT, OUTBOUND, DELIVERED_TO_PROVIDER, SCANNED_IN, WAITING_FOR_PAYMENT.'),
    }).strict(),
  }, async ({ tracking_number, kind, status }) => {
    try {
      const wanted = status.trim().toUpperCase().replace(/[\s-]+/g, '_');
      if (kind === 'sale' && wanted === 'PAID') throw catchupError('A status change records no payment -- use mark_sale_paid.');
      const key = normalizeTracking(tracking_number);
      const rows = kind === 'purchase'
        ? await prisma.inventory.findMany({ where: { user_id: userId }, select: { id: true, tracking_number: true } })
        : await prisma.sales.findMany({ where: { inventory: { user_id: userId } }, select: { id: true, tracking_number: true, extra_tracking_numbers: true, handoff_tracking_numbers: true, workflow_status: true, paid_at: true, inventory: { select: { product_name: true } } } });
      const inBox = rows.filter((r) => normalizeTracking(r.tracking_number) === key
        || [...(r.extra_tracking_numbers || []), ...(r.handoff_tracking_numbers || [])].some((n) => normalizeTracking(n) === key));
      if (!inBox.length) throw catchupError(`No ${kind} has tracking number ${tracking_number.trim()}.`);
      if (inBox.length > TRACKING_MAX_ITEMS) {
        throw catchupError(`${inBox.length} ${kind === 'purchase' ? 'purchases' : 'sales'} have this tracking number, more than ${TRACKING_MAX_ITEMS} can change at once. Change them in the app.`);
      }
      // A paid sale stays where it is: moving it back would leave its status
      // disagreeing with the payment recorded on it.
      const isPaid = (r) => kind === 'sale' && (r.paid_at || r.workflow_status === 'PAID');
      const paidSkipped = inBox.filter(isPaid).map((r) => ({ id: r.id, product_name: r.inventory?.product_name || 'Item', reason: 'Already paid. Change it on its own card if it is wrong.' }));
      const ids = inBox.filter((r) => !isPaid(r)).map((r) => r.id);
      if (!ids.length) return jsonResult({ status: wanted, changed: [], skipped: paidSkipped.map((x) => ({ id: x.id, item: x.product_name, reason: x.reason })), activity_id: null });
      const result = await changeStatusByTracking(prisma, {
        kind: kind === 'purchase' ? 'inventory' : 'sale', userId, source: 'assistant',
        body: { tracking_number, ids, status: wanted },
      });
      await logWrite(userId, apiKeyId, 'change_status_by_tracking', { tracking_number, kind, status: wanted });
      return jsonResult({
        status: wanted,
        changed: result.changed,
        skipped: [...paidSkipped, ...result.skipped].map((x) => ({ id: x.id, item: x.product_name, reason: x.reason })),
        activity_id: result.activity?.id ?? null,
      });
    } catch (err) {
      return errorResult(err.message || 'Failed to change the status');
    }
  });

  server.registerTool('list_stock_cashout_matches', {
    description: 'Which connected cash-outs are taking the items the user has in stock, and for how much -- the Inventory page\'s My cash-outs tab. '
      + 'Each in-stock item (grouped by name, like the Inventory page) lists the matching deals with payout, profit_per_unit and total_profit against what a unit cost, roi_pct, and state (Open; Full; Locked, when the cash-out is not taking more from you right now; or Closed). '
      + 'Purchases have no UPC, so matching is by name: match is "strong" or "possible" (a best guess for the user to check). best_total_profit is the best Open deal\'s, or null. '
      + 'Deals are as last checked (see connections.synced_at); this never forces a new check. Read-only.',
    inputSchema: {
      cashout: z.string().optional().describe('Only this connected cash-out (display name, partial, case-insensitive).'),
      open_only: z.boolean().optional().describe('Only Open deals. Default false.'),
      limit: z.number().int().min(1).max(200).optional().describe('Items returned, best first. Default all.'),
    },
  }, async ({ cashout, open_only: openOnly, limit }) => {
    try {
      const { matchName, prepareCandidate } = await import('../../shared/stockMatch.mjs');
      const { deals, connections } = await loadLiveCashoutDeals(userId);
      const candidates = [];
      for (const { deal, connection } of deals) {
        if (cashout && !cashoutMatches(connection, cashout)) continue;
        // The same words as the app's My cash-outs tab (stockDeals.js dealState).
        let state = 'Open';
        if (deal.capacity?.full) state = 'Full';
        else if ((deal.status || 'active') !== 'active' || deal.available === false || deal.is_expired) state = 'Closed';
        else if (deal.capacity?.locked) state = 'Locked';
        const open = state === 'Open';
        if (openOnly && !open) continue;
        const items = deal.items.length ? deal.items : [{ item_id: null, name: deal.name, payout: deal.payout, upc: null }];
        for (const item of items) {
          candidates.push({
            id: `${deal.cashout}:${deal.id}`,
            deal, item, open, state,
            payout: Number(item.payout) > 0 ? Number(item.payout) : Number(deal.payout),
            prepared: prepareCandidate({ names: [item.name, deal.name], ids: [item.upc].filter(Boolean) }),
          });
        }
      }
      const stock = (await prisma.inventory.findMany({ where: { user_id: userId, qty_on_hand: { gt: 0 } } })).filter(countsAsPurchase);
      const groups = new Map();
      for (const inv of stock) {
        const g = groups.get(inv.product_name) || { qty: 0, cost: decimal(0) };
        g.qty += inv.qty_on_hand;
        g.cost = g.cost.plus(allocatedCost(inv, inv.qty_on_hand));
        groups.set(inv.product_name, g);
      }
      const out = [];
      for (const [name, g] of groups) {
        const unitCost = g.qty > 0 ? Number(g.cost) / g.qty : null;
        const seen = new Set();
        const offers = [];
        for (const m of candidates.length ? matchName(name, candidates) : []) {
          const c = m.candidate;
          if (seen.has(c.id)) continue;
          seen.add(c.id);
          const profit = unitCost === null || !Number.isFinite(c.payout) ? null : c.payout - unitCost;
          offers.push({
            cashout: c.deal.cashout, cashout_provider: c.deal.cashout_provider, deal_id: c.deal.id, deal_name: c.deal.name, item_name: c.item.name || c.deal.name,
            payout: Number.isFinite(c.payout) ? c.payout : null,
            state: c.state, expires_at: c.deal.expires_at, match: m.level,
            profit_per_unit: profit === null ? null : cents(profit),
            total_profit: profit === null ? null : cents(profit * g.qty),
            roi_pct: profit === null || !(unitCost > 0) ? null : Math.round((profit / unitCost) * 1000) / 10,
          });
        }
        if (!offers.length) continue;
        offers.sort((a, b) => (b.state === 'Open') - (a.state === 'Open') || (b.payout ?? 0) - (a.payout ?? 0));
        const open = offers.filter((o) => o.state === 'Open' && o.total_profit !== null);
        out.push({
          item: name, qty_in_stock: g.qty, unit_cost: unitCost === null ? null : cents(unitCost), total_cost: cents(Number(g.cost)),
          best_total_profit: open.length ? Math.max(...open.map((o) => o.total_profit)) : null,
          offers,
        });
      }
      out.sort((a, b) => (b.best_total_profit ?? -Infinity) - (a.best_total_profit ?? -Infinity) || a.item.localeCompare(b.item));
      const items = limit ? out.slice(0, limit) : out;
      return jsonResult({
        items,
        total: out.length,
        truncated: items.length < out.length,
        connections: connections.map(({ conn, result }) => ({ cashout: cashoutName(conn), synced_at: result.lastUpdated || conn.lastSyncedAt || null })),
      });
    } catch (err) {
      return errorResult(err.message || 'Failed to match stock to cash-out deals');
    }
  });

  server.registerTool('get_card_net_to_pay', {
    description: 'Per-card reselling snapshot, from the same calculation as the Credit Card page. Every figure is reselling only, from what is in the tracker, never the card\'s real bank balance; the one bank figure is statement, which the user entered. '
      + 'net_to_pay: one calendar month of purchases (tax, fees and inbound shipping included), expenses and shipping labels on the card, less store refunds and the rewards used to cover losses. Payments don\'t change it: it is not what is owed now. '
      + 'As of today, whatever the month: statement = the latest entered statement (balance, amount_paid since it closed, remaining_due), null when no balance was entered: say it isn\'t known, never $0. current_cycle = the open statement cycle and its reselling_spend. last_cycle = the last closed one and what of its reselling is unpaid. est_reselling_balance = reselling charges not paid yet over every cycle, less refunds and payments. '
      + 'unallocated_payments = payments marked mixed or not marked that did not finish their statement. They are not taken off est_reselling_balance: ask what they covered. assumes_past_paid true = nothing was ever recorded on this card, so cycles past their due date count as paid. '
      + 'limit_status: "none" = no limit saved, "check" = the saved limit is under $100 and probably a typo; utilization_pct is null for both. rewards_earned is for the month. '
      + 'uncharged_reselling_total and uncharged_count = orders on this card the store has not charged yet (not_charged_yet). They are in none of the other figures, and not in the bank\'s balance either until they ship. A purchase counts in the month and cycle it was charged (card_charged_date, else its purchase date). For every bill and payment use list_card_bills.',
    inputSchema: {
      month: z.string().regex(/^\d{4}-\d{2}$/, 'month must be YYYY-MM').optional().describe('Defaults to the current month. Only changes which purchases count toward Net to Pay -- due dates are always the next real one from today.'),
    },
  }, async ({ month }) => {
    // The bill the To-Do list and Credit Card page show: due today or next,
    // in the user's own time zone.
    const today = await userToday();
    const { cards } = await computeCardDashboard(prisma, userId, month, { today });
    return jsonResult(cards.map((card) => ({
      card: card.name,
      last4: card.last4,
      net_to_pay: card.amountToPay,
      ...card.ledger,
      due_date: card.due_day ? monthlyDates(card.due_day, today).next : null,
      // Rewards earned this month in dollars; for a points card, also the points.
      rewards_type: card.rewardType,
      rewards_earned: card.cashbackEarned,
      ...(card.rewardType === 'points' ? { points_earned: Math.round((card.cashbackEarned * 100) / (card.pointValueCents || 1)) } : {}),
    })));
  });

  // ------------------------------------------- platforms and payment methods

  const toolError = (message) => Object.assign(new Error(message), { toolError: true });

  server.registerTool('add_platform', {
    description: 'Create a marketplace, cashout, or vendor platform.',
    inputSchema: z.object({
      name: z.string().trim().min(1).max(100),
      type: z.enum(['Marketplace', 'Cashout', 'Vendor']),
      fee_pct: z.number().min(0).max(100).optional().describe('Platform fee percent, e.g. 12.9. Defaults to 0.'),
    }).strict(),
  }, async ({ name, type, fee_pct }) => {
    try {
      const created = await prisma.$transaction(async (tx) => {
        // add_sale/findPlatformByName look platforms up by name across every
        // type, so a name may exist only once per user, whatever its type.
        const existing = await tx.platform.findFirst({
          where: { user_id: userId, name: { equals: name, mode: 'insensitive' } },
        });
        if (existing) throw toolError(`A platform named "${existing.name}" (${existing.type}) already exists`);
        // Same defaults as POST /api/platforms: fee_pct_decimal is filled by
        // the database trigger, and a cashout takes the cash-out steps.
        const { result: platform } = await activityLog.trackSetupChange(tx, userId, {
          action: 'create', recordType: 'platform', source: 'assistant',
        }, () => tx.platform.create({
          data: { user_id: userId, name, type, fee_pct: fee_pct ?? 0, workflow_preset: statusTransitions.presetForType(type) },
        }));
        await recordChanges(tx, userId, 'Platform', platform.id, [
          { field: 'created', oldValue: null, newValue: `${platform.name} (${platform.type})` },
        ]);
        return platform;
      });
      await logWrite(userId, apiKeyId, 'add_platform', { name, type, fee_pct });
      return jsonResult({ id: created.id, name: created.name, type: created.type, fee_pct: toNum(created.fee_pct) });
    } catch (err) {
      return errorResult(err.message || 'Failed to add platform');
    }
  });

  // Payment methods. A card earns cash back (%) or points/miles (x per $1,
  // valued at the card's point_value_cents); either way profit totals use the
  // dollar rate. Cards picked from the card list (search_card_list) take their
  // rates from it and stay current on their own -- the same code the website
  // uses (services/linkedCards.js, services/cardRewards.js).
  const cleanCardName = (name = '') => name.replace(/[®™℠]/g, '').replace(/\s+/g, ' ').trim();

  const describeMethod = (m, byId) => {
    const linked = m.catalog_card_id && byId ? byId.get(m.catalog_card_id) : null;
    const points = m.reward_type === 'points';
    return {
      id: m.id,
      name: m.name,
      type: m.type,
      last4: m.last4 || null,
      ...(m.type === 'Credit' ? { statement_close_day: m.statement_close_day ?? null, payment_due_day: m.due_day ?? null } : {}),
      rewards: {
        type: points ? 'points' : 'cashback',
        earns: earnsText(m),
        effective_rate_pct: toNum(m.default_cashback_rate),
        ...(points ? {
          points_per_dollar: m.points_base_rate ?? 0,
          point_value_cents: m.point_value_cents ?? 1,
          program: m.rewards_label || null,
        } : {}),
      },
      store_rates: storeRates(m),
      card_list_match: linked ? linked.name : null,
      rates_kept_current: Boolean(m.catalog_card_id),
      perks: linked ? resellingPerks(linked.benefits) : [],
    };
  };
  const catalogIndexOrEmpty = () => getCatalogIndex(prisma).catch(() => new Map());

  // The reward fields an add/update call sends, checked for combinations that
  // don't make sense. card_id takes the rewards from the card list, so only a
  // point value may be given with it.
  function rewardBody({ card_id, reward_type, cashback_rate, points_per_dollar, point_value_cents, program }) {
    if (card_id) {
      if (reward_type || cashback_rate !== undefined || points_per_dollar !== undefined || program !== undefined) {
        throw toolError('card_id takes the rewards from the card list -- leave out reward_type, cashback_rate, points_per_dollar and program (point_value_cents is allowed)');
      }
      return { apply_catalog: true, catalog_card_id: card_id, point_value_cents };
    }
    const points = reward_type === 'points' || (reward_type === undefined && points_per_dollar !== undefined);
    if (points && cashback_rate !== undefined) throw toolError('A points card earns points_per_dollar, not cashback_rate');
    if (reward_type === 'cashback' && (points_per_dollar !== undefined || point_value_cents !== undefined || program !== undefined)) {
      throw toolError('points_per_dollar, point_value_cents and program are for points cards');
    }
    const body = {};
    if (reward_type || points) body.reward_type = points ? 'points' : 'cashback';
    if (cashback_rate !== undefined) body.default_cashback_rate = cashback_rate;
    if (points_per_dollar !== undefined) body.points_base_rate = points_per_dollar;
    if (point_value_cents !== undefined) body.point_value_cents = point_value_cents;
    if (program !== undefined) body.rewards_label = program;
    return body;
  }
  const catalogInput = (body) => withCatalogFields(prisma, body).catch((err) => {
    throw toolError(err.status === 400 ? `No card "${body.catalog_card_id}" in the card list -- use search_card_list to find its card_id` : err.message);
  });
  const rewardColumns = (input, rewards, existing = null) => ({
    reward_type: rewards.reward_type,
    points_base_rate: rewards.points_base_rate,
    point_value_cents: rewards.point_value_cents,
    default_cashback_rate: rewards.default_cashback_rate,
    rewards_label: input.rewards_label !== undefined ? (input.rewards_label || null) : (existing?.rewards_label ?? null),
    catalog_card_id: input.catalog_card_id !== undefined ? (input.catalog_card_id || null) : (existing?.catalog_card_id ?? null),
    catalog_applied: input.catalog_applied !== undefined ? input.catalog_applied : (existing?.catalog_applied ?? null),
    catalog_synced_at: input.catalog_synced_at !== undefined ? input.catalog_synced_at : (existing?.catalog_synced_at ?? null),
    category_rates: rewards.category_rates.length ? JSON.stringify(rewards.category_rates) : null,
  });

  const rewardArgs = {
    card_id: z.string().trim().min(1).max(120).optional().describe('A card_id from search_card_list: take this card\'s rewards from the card list and keep them current automatically.'),
    reward_type: z.enum(['cashback', 'points']).optional().describe('Without card_id: how the card earns. Points cards earn points/miles per $1.'),
    cashback_rate: z.number().min(0).max(100).optional().describe('Cash back percent, e.g. 2 for 2%.'),
    points_per_dollar: z.number().min(0).max(100).optional().describe('Points card: points earned per $1 on everything, e.g. 2 for 2x.'),
    point_value_cents: z.number().gt(0).max(100).optional().describe('Points card: what one point is worth to the user in cents (default 1). Profit totals count points at this value.'),
    program: z.string().trim().max(80).optional().describe('Points card: program name, e.g. "Membership Rewards points".'),
  };

  server.registerTool('list_store_accounts', {
    description: 'List your saved logins at each store (Settings > Data Setup > Accounts), e.g. two Amazon accounts. Use one as `account` on add_purchase, update_purchase or log_cashout_purchase. These are store logins, not cards -- cards are list_payment_methods.',
    inputSchema: {
      store: z.string().optional().describe('Only this store (by name, case-insensitive).'),
    },
  }, async ({ store }) => {
    try {
      const where = { user_id: userId };
      if (store && store.trim()) where.platform_id = (await findExistingStore(userId, store)).id;
      const accounts = await prisma.account.findMany({ where, include: { platform: { select: { name: true } } } });
      return jsonResult(accounts
        .map((a) => ({ id: a.id, store: a.platform?.name || null, name: a.name, username: a.username || null, email: a.email || null, status: a.status }))
        .sort((x, y) => String(x.store).localeCompare(String(y.store)) || x.name.localeCompare(y.name)));
    } catch (err) {
      return errorResult(err.message || 'Failed to list store accounts');
    }
  });

  server.registerTool('list_payment_methods', {
    description: 'Every saved card/account and how it earns: cash back % or points (points per $1, point value in cents, program) with the dollar-equivalent rate profit totals use, store-specific rates, whether its rates follow the card list automatically, and its perks that matter for reselling (purchase protection, shipping credits...).',
    inputSchema: {
      type: z.enum(['Credit', 'Debit']).optional().describe('Only credit cards, or only debit/prepaid.'),
    },
  }, async ({ type }) => {
    try {
      const stored = await prisma.paymentMethod.findMany({ where: { user_id: userId } });
      const methods = await autoUpdateFromCatalog(prisma, stored, userId);
      const byId = await catalogIndexOrEmpty();
      const isDebit = (m) => /debit|prepaid/i.test(m.type || '');
      return jsonResult(methods
        .filter((m) => !type || (type === 'Debit') === isDebit(m))
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((m) => describeMethod(m, byId)));
    } catch (err) {
      return errorResult(err.message || 'Failed to list payment methods');
    }
  });

  server.registerTool('search_card_list', {
    description: 'Search the built-in list of about 390 US credit cards (OpenCard DB, refreshed monthly) by name or issuer. Returns the card_id to pass to add_payment_method or update_payment_method, whether it earns points or cash back, its earn rates, annual fee and reselling perks.',
    inputSchema: {
      query: z.string().trim().min(2).max(80).describe('Card name and/or issuer, e.g. "sapphire preferred" or "amex gold".'),
      reward_type: z.enum(['points', 'cashback']).optional(),
      limit: z.number().int().min(1).max(25).optional().describe('Defaults to 10.'),
    },
  }, async ({ query, reward_type, limit }) => {
    try {
      const { cards } = await getCatalog(prisma);
      const words = query.toLowerCase().split(/\s+/).filter(Boolean);
      const haystack = (c) => cleanCardName(`${c.name} ${c.issuer}${c.issuer === 'American Express' ? ' amex' : ''}`).toLowerCase();
      const hits = cards
        .filter((c) => words.every((w) => haystack(c).includes(w)) && (!reward_type || c.reward_type === reward_type))
        .slice(0, limit ?? 10);
      return jsonResult(hits.map((c) => ({
        card_id: c.id,
        name: c.name,
        issuer: c.issuer,
        rewards: c.reward_type,
        program: c.reward_type === 'points' ? (c.rewards_label || null) : null,
        earns: catalogSummary(c),
        annual_fee: c.annual_fee,
        perks: resellingPerks(c.benefits),
      })));
    } catch (err) {
      return errorResult(err.message || 'Failed to search the card list');
    }
  });

  server.registerTool('add_payment_method', {
    description: 'Create a credit or debit card/account for logging purchases and expenses. Best: find the card with search_card_list and pass its card_id, so its rewards (points or cash back, store rates) come from the card list and stay current. Otherwise give cashback_rate, or reward_type "points" with points_per_dollar, point_value_cents and program. Debit cards usually earn nothing.',
    inputSchema: z.object({
      name: z.string().trim().min(1).max(100).optional().describe('Required unless card_id is given (then defaults to the card\'s name).'),
      type: z.enum(['Credit', 'Debit']),
      last4: z.string().regex(/^\d{4}$/, 'last4 must be exactly 4 digits').optional(),
      ...rewardArgs,
      include_store_rates: z.boolean().optional().describe('With card_id: add store rates from the card\'s bonus categories (default true).'),
    }).strict(),
  }, async (args) => {
    const { name, type, last4, include_store_rates } = args;
    try {
      const body = rewardBody(args);
      const input = body.apply_catalog
        ? await catalogInput({ ...body, include_store_rates, category_rates: [] })
        : body;
      const byId = await catalogIndexOrEmpty();
      const finalName = name || (args.card_id ? cleanCardName(byId.get(args.card_id)?.name || '') : '');
      if (!finalName) throw toolError('name is required');
      const rewards = resolveRewardFields(input, null);
      const created = await prisma.$transaction(async (tx) => {
        const existing = await tx.paymentMethod.findFirst({
          where: { user_id: userId, name: { equals: finalName, mode: 'insensitive' } },
        });
        if (existing) throw toolError(`A payment method named "${existing.name}" (${existing.type}) already exists`);
        // Same fields as POST /api/payment-methods; the _decimal twins are
        // filled by the database trigger.
        const { result: method } = await activityLog.trackSetupChange(tx, userId, {
          action: 'create', recordType: 'card', source: 'assistant',
        }, () => tx.paymentMethod.create({
          data: {
            user_id: userId, name: finalName, type, last4: last4 || null,
            ...rewardColumns(input, rewards),
            // A card added from the card list never needs the rework notice.
            rework_prompt_state: input.catalog_card_id ? 'switched' : null,
          },
        }));
        await recordChanges(tx, userId, 'PaymentMethod', method.id, [
          { field: 'created', oldValue: null, newValue: `${method.name} (${method.type})` },
        ]);
        return method;
      });
      await logWrite(userId, apiKeyId, 'add_payment_method', args);
      return jsonResult({ ...describeMethod(created, byId), cashback_rate: toNum(created.default_cashback_rate) });
    } catch (err) {
      return errorResult(err.message || 'Failed to add payment method');
    }
  });

  server.registerTool('update_payment_method', {
    description: 'Change a saved card: rename it, set last4, set the day its statement closes (statement_close_day) and its payment is due (payment_due_day), set what a point is worth (point_value_cents), switch it to a different card from search_card_list (card_id -- keeps its purchases, billing details and the user\'s own store rates), or set its rewards by hand (cashback_rate, or points_per_dollar/program). Changing the base rate by hand stops automatic rate updates for a card that follows the card list; changing only the point value does not.',
    inputSchema: z.object({
      payment_method: z.string().trim().min(1).max(100).describe('The saved card to change, by its current name.'),
      new_name: z.string().trim().min(1).max(100).optional(),
      last4: z.string().regex(/^\d{4}$/, 'last4 must be exactly 4 digits').optional(),
      statement_close_day: z.number().int().min(1).max(31).nullable().optional().describe('Credit cards: day of the month the statement closes. 29-31 mean the last day of a shorter month. null clears it.'),
      payment_due_day: z.number().int().min(1).max(31).nullable().optional().describe('Credit cards: day of the month the payment is due, the same way.'),
      ...rewardArgs,
    }).strict(),
  }, async (args) => {
    const { payment_method, new_name, last4, statement_close_day, payment_due_day } = args;
    const days = {
      ...(statement_close_day !== undefined ? { statement_close_day } : {}),
      ...(payment_due_day !== undefined ? { due_day: payment_due_day } : {}),
    };
    try {
      const existing = await findPaymentMethod(userId, payment_method);
      const body = rewardBody(args);
      if (Object.keys(days).length && existing.type !== 'Credit') throw toolError(`${existing.name} is not a credit card, so it has no statement or due day`);
      if (!new_name && !last4 && !Object.keys(days).length && !Object.keys(body).length) throw toolError('Nothing to change -- give new_name, last4, statement_close_day, payment_due_day, card_id, point_value_cents or a rate');
      let input = body;
      if (body.apply_catalog) {
        // The user's own store rates carry over; the old card's catalog rates
        // are replaced by the new card's.
        const ownRates = (JSON.parse(existing.category_rates || '[]') || []).filter((r) => r && r.source !== 'catalog');
        input = await catalogInput({ ...body, category_rates: ownRates });
      }
      const rewards = resolveRewardFields(input, existing);
      const updated = await prisma.$transaction(async (tx) => {
        if (new_name && new_name.toLowerCase() !== existing.name.toLowerCase()) {
          const clash = await tx.paymentMethod.findFirst({
            where: { user_id: userId, name: { equals: new_name, mode: 'insensitive' } },
          });
          if (clash) throw toolError(`A payment method named "${clash.name}" (${clash.type}) already exists`);
        }
        const data = {
          ...(new_name ? { name: new_name } : {}),
          ...(last4 ? { last4 } : {}),
          ...days,
          ...rewardColumns(input, rewards, existing),
          ...(input.catalog_card_id ? { rework_prompt_state: 'switched' } : {}),
        };
        const { result: count } = await activityLog.trackSetupChange(tx, userId, {
          action: 'edit', recordType: 'card', id: existing.id, source: 'assistant',
        }, async () => (await tx.paymentMethod.updateMany({ where: { id: existing.id, user_id: userId }, data })).count);
        if (!count) throw toolError('That payment method no longer exists');
        const fields = ['name', 'last4', 'statement_close_day', 'due_day', 'reward_type', 'points_base_rate', 'point_value_cents', 'default_cashback_rate', 'rewards_label', 'catalog_card_id'];
        const changes = fields
          .filter((f) => f in data && String(data[f] ?? '') !== String(existing[f] ?? ''))
          .map((f) => ({ field: f, oldValue: existing[f] ?? null, newValue: data[f] ?? null }));
        if (changes.length) await recordChanges(tx, userId, 'PaymentMethod', existing.id, changes);
        return tx.paymentMethod.findFirst({ where: { id: existing.id, user_id: userId } });
      });
      await logWrite(userId, apiKeyId, 'update_payment_method', args);
      return jsonResult(describeMethod(updated, await catalogIndexOrEmpty()));
    } catch (err) {
      return errorResult(err.message || 'Failed to update payment method');
    }
  });

  // ------------------------------------------------------------------ voids

  // Both void tools go through statusTransitions.applyTransition, the same
  // function the website's status-action routes use, so status, legacy status,
  // timestamps and the inventory restore behave identically. Nothing is ever
  // deleted.
  const confirmFlag = z.literal(true).describe('Must be true to confirm the void.');

  server.registerTool('void_sale', {
    description: 'Void a mistaken sale: marks it cancelled and puts its quantity back in stock.',
    inputSchema: z.object({
      sale_id: z.string().uuid(),
      reason: z.string().trim().min(1).max(500),
      confirm: confirmFlag,
    }).strict(),
  }, async ({ sale_id, reason, confirm }) => {
    try {
      const result = await prisma.$transaction(async (tx) => {
        const existing = await tx.sales.findUnique({ where: { id: sale_id }, include: { inventory: true } });
        if (!existing || existing.inventory.user_id !== userId) throw toolError('Sale not found or access denied');
        if (existing.voided_at) {
          throw toolError(`Sale was already voided on ${new Date(existing.voided_at).toISOString()}`);
        }
        if (!statusTransitions.isActionAllowed(existing, 'sale', 'void_sale')) {
          throw toolError(`This sale cannot be voided from its current status (${existing.workflow_status || existing.status || 'none'})`);
        }

        const transition = await statusTransitions.applyTransition(tx, 'sale', existing, 'void_sale', { user_id: userId });
        const updated = await tx.sales.update({ where: { id: sale_id }, data: { void_reason: reason } });
        // Shows in the user's Activity log, undoable like a void from the app.
        await activityLog.logStatus(tx, userId, 'sale', existing,
          { ...transition, data: { ...transition.data, void_reason: reason }, record: updated },
          { source: 'assistant' });
        await recordChanges(tx, userId, 'Sales', sale_id, [
          { field: 'voided', oldValue: null, newValue: new Date(updated.voided_at).toISOString() },
          { field: 'void_reason', oldValue: existing.void_reason ?? null, newValue: reason },
          { field: 'workflow_status', oldValue: transition.from, newValue: transition.to },
        ]);
        return { updated, restored: transition.restored };
      });
      await logWrite(userId, apiKeyId, 'void_sale', { sale_id, reason, confirm });
      return jsonResult({
        id: result.updated.id,
        status: result.updated.workflow_status,
        voided_at: new Date(result.updated.voided_at).toISOString(),
        void_reason: result.updated.void_reason,
        qty_restored: result.restored,
      });
    } catch (err) {
      return errorResult(err.message || 'Failed to void sale');
    }
  });

  const isClosedSale = (sale) => Boolean(sale.voided_at)
    || sale.workflow_status === 'CANCELLED'
    || String(sale.status || '').toUpperCase() === 'CANCELLED';

  server.registerTool('void_purchase', {
    description: 'Void a mistaken or cancelled purchase; its sales must be voided first. Set charged true when the store charged the card and refunded it (records the rest of the charge as one refund dated today); leave it out when the order was never charged (it then counts nowhere).',
    inputSchema: z.object({
      purchase_id: z.string().uuid(),
      reason: z.string().trim().min(1).max(500),
      charged: z.boolean().optional(),
      confirm: confirmFlag,
    }).strict(),
  }, async ({ purchase_id, reason, charged, confirm }) => {
    try {
      const updated = await prisma.$transaction(async (tx) => {
        const existing = await tx.inventory.findUnique({ where: { id: purchase_id } });
        if (!existing || existing.user_id !== userId) throw toolError('Purchase not found or access denied');
        if (existing.cancelled_at) {
          throw toolError(`Purchase was already cancelled on ${new Date(existing.cancelled_at).toISOString()}`);
        }
        if (!statusTransitions.isActionAllowed(existing, 'inventory', 'cancel')) {
          throw toolError(`This purchase cannot be voided from its current receiving status (${existing.receiving_status || 'none'}); only purchases not yet received can be cancelled`);
        }

        // The cancel transition is guarded only on receiving_status, which it
        // does not change, so claim the row on cancelled_at first: a second
        // concurrent void blocks here and then matches nothing. Taking the row
        // lock before reading the sales also means a concurrent add_sale has
        // either committed (and is seen below) or waits for this to finish.
        const claim = await tx.inventory.updateMany({
          where: { id: purchase_id, user_id: userId, cancelled_at: null },
          data: { qty_on_hand: { increment: 0 } },
        });
        if (claim.count !== 1) throw toolError('Purchase was already cancelled');

        const sales = await tx.sales.findMany({
          where: { inventory_id: purchase_id },
          select: { id: true, status: true, workflow_status: true, voided_at: true },
        });
        const live = sales.filter((s) => !isClosedSale(s));
        if (live.length) {
          throw toolError(`Purchase still has ${live.length} sale(s) that are not voided or cancelled; void them first: ${live.map((s) => s.id).join(', ')}`);
        }

        const { result: cancelled } = await cancelPurchase(tx, userId, existing, {
          charged: charged === true, source: 'assistant', voidReason: reason,
        });
        const transition = cancelled.transition;
        await recordChanges(tx, userId, 'Inventory', purchase_id, [
          { field: 'voided', oldValue: null, newValue: new Date(transition.record.cancelled_at).toISOString() },
          { field: 'void_reason', oldValue: existing.void_reason ?? null, newValue: reason },
        ]);
        return transition.record;
      });
      await logWrite(userId, apiKeyId, 'void_purchase', { purchase_id, reason, charged, confirm });
      return jsonResult({
        id: updated.id,
        item: updated.product_name,
        cancelled_at: new Date(updated.cancelled_at).toISOString(),
        cancel_kind: updated.cancel_kind,
        void_reason: updated.void_reason,
      });
    } catch (err) {
      return errorResult(err.message || 'Failed to void purchase');
    }
  });

  // ------------------------------------------------------------------ notes

  // Compact row shared by the note tools. `product` is the linked purchase's
  // product name (a sale's comes via its purchase).
  const noteRow = (note, product, withDeleted = false) => ({
    id: note.id,
    entity_type: note.entity_type,
    entity_id: note.entity_id,
    product: product ?? null,
    ...transactionNotes.serializeNote(note),
    ...(withDeleted ? { deleted_at: note.deleted_at ? new Date(note.deleted_at).toISOString() : null } : {}),
  });
  const noteProduct = async (note) => (await transactionNotes.findOwnedEntity(prisma, userId, note.entity_type, note.entity_id))?.product_name ?? null;

  // One Activity log entry, trimmed to what the assistant needs to read it
  // back to the user and to undo it.
  const activityJson = (e) => ({
    id: e.id,
    when: e.created_at ? new Date(e.created_at).toISOString() : null,
    kind: e.kind,
    record_type: e.record_type,
    record_id: e.record_id,
    item: e.detail?.product_name ?? null,
    action: e.detail?.action ?? null,
    ...(e.kind === 'status' ? { from: e.detail?.from ?? null, to: e.detail?.to ?? null } : {}),
    ...(e.kind && e.kind.startsWith('refund') && e.detail?.refund
      ? { refund_amount: toNum(e.detail.refund.amount), units_returned: e.detail.refund.quantity ?? 0 } : {}),
    is_undo: Boolean(e.detail?.undo),
    source: e.source,
    // available = can be undone now; undone / expired (older than 30 days) cannot.
    undo: e.undo_state,
    undo_until: e.undo_until ? new Date(e.undo_until).toISOString() : null,
  });
  const refundJson = (refund) => ({
    id: refund.id,
    purchase_id: refund.inventory_id ?? null,
    sale_id: refund.sale_id ?? null,
    amount: toNum(decimal(refund.amount).toDecimalPlaces(2)),
    units_returned: refund.quantity,
    date: toDateOnly(refund.date),
    note: refund.note ?? null,
  });
  const refundTarget = {
    purchase_id: z.string().uuid().optional().describe('The purchase, for money back from the store. Give this or sale_id, not both.'),
    sale_id: z.string().uuid().optional().describe('The sale, for money back to a buyer. Give this or purchase_id, not both.'),
  };

  server.registerTool('list_refunds', {
    description: 'List the refunds on one purchase or one sale, newest first.',
    inputSchema: z.object(refundTarget).strict(),
  }, async ({ purchase_id, sale_id }) => {
    try {
      const refunds = await listRefunds(userId, { inventory_id: purchase_id, sale_id });
      return jsonResult(refunds.map(refundJson));
    } catch (err) {
      return errorResult(err.message || 'Failed to list refunds');
    }
  });

  server.registerTool('add_refund', {
    description: 'Record a refund instead of deleting a transaction. On a purchase: money back from the store, lowering its cost. On a sale: money back to the buyer, lowering its revenue while fees and the label stay as costs. units_returned is how many units physically came back (0 for a price adjustment or when the item stays put): on a purchase they leave stock, on a sale they go back into stock.',
    inputSchema: z.object({
      ...refundTarget,
      amount: z.number().nonnegative().optional().describe('Refunded amount in dollars. For a sale, what you are actually out after any fee credit. Required unless full_refund is true.'),
      units_returned: z.number().int().min(0).optional().describe('Defaults to 0.'),
      full_refund: z.boolean().optional().describe('true to refund everything still refundable, worked out the same way as the website\'s "Returning everything" option: on a purchase, every unit still in stock at its price plus its share of the sales tax; on a sale, every unit the buyer still has at the price they paid. Leave out amount and units_returned.'),
      keep_items: z.boolean().optional().describe('With full_refund: the units stay where they are (you keep them, or the buyer does), so no stock moves.'),
      date: strictDate.describe('Day the refund happened (YYYY-MM-DD). On the Credit Card page a store refund is a credit in this month.'),
      note: z.string().max(2000).optional(),
    }).strict(),
  }, async ({ purchase_id, sale_id, amount, units_returned, full_refund, keep_items, date, note }) => {
    try {
      let refundAmount = amount;
      let quantity = units_returned;
      if (full_refund) {
        if (amount !== undefined || units_returned !== undefined) throw toolError('full_refund works out the amount and units itself -- leave out amount and units_returned');
        if (!purchase_id === !sale_id) throw toolError('Give purchase_id or sale_id, not both');
        const full = await fullRefund(userId, { inventory_id: purchase_id, sale_id }, { keep: Boolean(keep_items) });
        refundAmount = full.amount;
        quantity = full.quantity;
      } else {
        if (keep_items !== undefined) throw toolError('keep_items only goes with full_refund -- otherwise set units_returned (0 keeps them)');
        if (amount === undefined) throw toolError('amount is required unless full_refund is true');
      }
      const refund = await recordRefund(userId, { inventory_id: purchase_id, sale_id, amount: refundAmount, quantity, date, note }, { source: 'assistant' });
      await logWrite(userId, apiKeyId, 'add_refund', { purchase_id, sale_id, amount, units_returned, full_refund, keep_items, date, note });
      return jsonResult(refundJson(refund));
    } catch (err) {
      return errorResult(err.message || 'Failed to add refund');
    }
  });

  server.registerTool('delete_refund', {
    description: 'Remove a refund entered by mistake. Undoes it exactly: cost or revenue and stock go back. Refused if the returned units were sold again, or the sale has been cancelled, returned or disputed.',
    inputSchema: z.object({
      refund_id: z.string().uuid(),
      confirm: z.literal(true).describe('Must be true to confirm removing the refund.'),
    }).strict(),
  }, async ({ refund_id, confirm }) => {
    try {
      const refund = await removeRefund(userId, refund_id, { source: 'assistant' });
      await logWrite(userId, apiKeyId, 'delete_refund', { refund_id, confirm });
      return jsonResult({ deleted: true, ...refundJson(refund) });
    } catch (err) {
      return errorResult(err.message || 'Failed to delete refund');
    }
  });

  server.registerTool('list_activity', {
    description: 'The Activity log, newest first: purchases, sales and expenses added, edited or deleted, refunds added or removed, and status moves -- made on the website or by you (source "assistant"), or automatically by the app (source "email", "cashout", "carrier", "recurring" or "catalog"). Each entry says whether it can still be undone (the last 30 days, if nothing changed since).',
    inputSchema: {
      limit: z.number().int().min(1).max(100).optional().describe('Default 20.'),
      before: z.string().optional().describe('Paging: the next_before value from the previous call.'),
      source: z.enum([...activityLog.SOURCES, 'auto']).optional().describe('Only entries from one source; "auto" = every automatic one (email, cashout, carrier, recurring, catalog). Default: all.'),
    },
  }, async ({ limit, before, source }) => {
    try {
      const { entries, next_before } = await activityLog.listActivity(userId, { limit: limit ?? 20, before, source });
      return jsonResult({ entries: entries.map(activityJson), next_before: next_before ? new Date(next_before).toISOString() : null });
    } catch (err) {
      return errorResult(err.message || 'Failed to list activity');
    }
  });

  server.registerTool('undo_activity', {
    description: 'Undo one Activity log entry (from list_activity, or the activity_id a write tool returned): puts back exactly what that change did. Refused, with the reason, if it is older than 30 days, was already undone, or the record changed since -- nothing is guessed. The undo is itself logged, so it can be undone too. For an automatic entry (see list_activity source) it is a Revert: an email-made link or purchase is also unlinked so the next sync does not redo it, and a reverted delivery is not marked delivered again by the carrier check.',
    inputSchema: z.object({
      activity_id: z.string().uuid(),
      confirm: z.literal(true).describe('Must be true to confirm the undo.'),
    }).strict(),
  }, async ({ activity_id, confirm }) => {
    try {
      const { undone, entry } = await undoOrRevert(userId, activity_id, { source: 'assistant' });
      await logWrite(userId, apiKeyId, 'undo_activity', { activity_id, confirm });
      return jsonResult({ undone: activityJson(undone), undo_entry: entry ? activityJson(entry) : null });
    } catch (err) {
      return errorResult(err.message || 'Failed to undo');
    }
  });

  server.registerTool('add_note', {
    description: 'Add a dated note to one sale or purchase.',
    inputSchema: z.object({
      entity_type: z.enum(['sale', 'purchase']),
      entity_id: z.string().uuid().describe('The sale id or purchase id.'),
      body: z.string().min(1).max(2000),
      pinned: z.boolean().optional().describe('Pinned notes list first. Defaults to false.'),
    }).strict(),
  }, async ({ entity_type, entity_id, body, pinned }) => {
    try {
      const { note, product } = await prisma.$transaction((tx) => transactionNotes.createNote(
        tx, userId, { entity_type, entity_id, body, pinned, author: 'bot' }, 'mcp',
      ));
      await logWrite(userId, apiKeyId, 'add_note', { entity_type, entity_id, body, pinned });
      return jsonResult(noteRow(note, product));
    } catch (err) {
      return errorResult(err.message || 'Failed to add note');
    }
  });

  server.registerTool('list_notes', {
    description: 'List notes on sales and purchases, pinned first then newest, with optional filters.',
    inputSchema: z.object({
      entity_type: z.enum(['sale', 'purchase']).optional().describe('Use together with entity_id.'),
      entity_id: z.string().uuid().optional().describe('Use together with entity_type.'),
      product: z.string().min(1).optional().describe('Case-insensitive partial match on the product name.'),
      start_date: strictDate.optional().describe('YYYY-MM-DD, inclusive, on when the note was written.'),
      end_date: strictDate.optional().describe('YYYY-MM-DD, inclusive, on when the note was written.'),
      text: z.string().min(1).optional().describe('Case-insensitive search in the note text.'),
      limit: z.number().int().min(1).max(100).optional().describe('Default 20.'),
      include_deleted: z.boolean().optional().describe('Default false.'),
    }).strict(),
  }, async ({ entity_type, entity_id, product, start_date, end_date, text, limit, include_deleted }) => {
    try {
      if ((entity_type === undefined) !== (entity_id === undefined)) {
        throw Object.assign(new Error('entity_type and entity_id must be given together'), { toolError: true });
      }
      const where = { user_id: userId };
      if (!include_deleted) where.deleted_at = null;

      // Which product's shared ProductNote to return, if any.
      let productNoteName;
      if (entity_type) {
        const entity = await transactionNotes.requireOwnedEntity(prisma, userId, entity_type, entity_id);
        where.entity_type = entity_type;
        where.entity_id = entity_id;
        productNoteName = transactionNotes.normalizeProductName(entity.product_name);
      }
      if (product !== undefined) {
        const term = product.trim();
        if (!term) throw Object.assign(new Error('product cannot be blank'), { toolError: true });
        const invs = await prisma.inventory.findMany({
          where: { user_id: userId, product_name: { contains: term, mode: 'insensitive' } },
          select: { id: true, product_name: true },
        });
        const invIds = invs.map((i) => i.id);
        const sales = invIds.length
          ? await prisma.sales.findMany({ where: { inventory_id: { in: invIds } }, select: { id: true } })
          : [];
        where.AND = [{ OR: [
          { entity_type: 'purchase', entity_id: { in: invIds } },
          { entity_type: 'sale', entity_id: { in: sales.map((s) => s.id) } },
        ] }];
        if (productNoteName === undefined) {
          // Exact product name first; otherwise, if the partial match landed
          // on exactly one product, that product's shared note.
          productNoteName = transactionNotes.normalizeProductName(term);
          const exact = await prisma.productNote.findFirst({ where: { user_id: userId, product_name: productNoteName } });
          const distinct = [...new Set(invs.map((i) => transactionNotes.normalizeProductName(i.product_name)))];
          if (!exact && distinct.length === 1) productNoteName = distinct[0];
        }
      }
      if (start_date || end_date) {
        where.created_at = {};
        if (start_date) where.created_at.gte = new Date(`${start_date}T00:00:00.000Z`);
        if (end_date) where.created_at.lte = new Date(`${end_date}T23:59:59.999Z`);
      }
      if (text !== undefined) where.body = { contains: text, mode: 'insensitive' };

      const notes = await prisma.transactionNote.findMany({ where, orderBy: transactionNotes.ORDER, take: limit ?? 20 });
      const names = await transactionNotes.productNamesFor(prisma, userId, notes);
      const result = {};
      if (productNoteName !== undefined) {
        const record = await prisma.productNote.findFirst({ where: { user_id: userId, product_name: productNoteName } });
        result.product_note = record?.note ?? null;
      }
      result.notes = notes.map((n) => noteRow(n, names.get(`${n.entity_type}:${n.entity_id}`), include_deleted === true));
      return jsonResult(result);
    } catch (err) {
      return errorResult(err.message || 'Failed to list notes');
    }
  });

  server.registerTool('update_note', {
    description: 'Edit a note\'s text or pinned flag.',
    inputSchema: z.object({
      note_id: z.string().uuid(),
      body: z.string().min(1).max(2000).optional(),
      pinned: z.boolean().optional(),
    }).strict(),
  }, async ({ note_id, body, pinned }) => {
    try {
      if (body === undefined && pinned === undefined) {
        throw Object.assign(new Error('Provide body and/or pinned'), { toolError: true });
      }
      const note = await prisma.$transaction((tx) => transactionNotes.updateNote(tx, userId, note_id, { body, pinned }, 'mcp'));
      await logWrite(userId, apiKeyId, 'update_note', { note_id, body, pinned });
      return jsonResult(noteRow(note, await noteProduct(note)));
    } catch (err) {
      return errorResult(err.message || 'Failed to update note');
    }
  });

  server.registerTool('delete_note', {
    description: 'Soft-delete a note; list_notes with include_deleted still shows it.',
    inputSchema: z.object({
      note_id: z.string().uuid(),
    }).strict(),
  }, async ({ note_id }) => {
    try {
      const note = await prisma.$transaction((tx) => transactionNotes.deleteNote(tx, userId, note_id, 'mcp'));
      await logWrite(userId, apiKeyId, 'delete_note', { note_id });
      return jsonResult(noteRow(note, await noteProduct(note), true));
    } catch (err) {
      return errorResult(err.message || 'Failed to delete note');
    }
  });

  // ------------------------------------------------------------ attachments

  const attachmentRow = (a) => ({
    id: a.id,
    entity_type: a.entity_type,
    entity_id: a.entity_id,
    url: a.url,
    label: a.label ?? null,
    kind: a.kind ?? null,
    created_at: new Date(a.created_at).toISOString(),
  });
  // Best-effort guess when the caller leaves kind out.
  const inferAttachmentKind = (url, label) => {
    const parsed = new URL(url);
    if (parsed.hostname.toLowerCase() === 'mail.google.com') return 'gmail';
    const mentionsLabel = /label/i.test(url) || /label/i.test(label || '');
    if (parsed.pathname.toLowerCase().endsWith('.pdf') && mentionsLabel) return 'label';
    return 'other';
  };

  server.registerTool('add_attachment', {
    description: 'Attach a link (Gmail thread, receipt, shipping label) to one sale or purchase.',
    inputSchema: z.object({
      entity_type: z.enum(['sale', 'purchase']),
      entity_id: z.string().uuid().describe('The sale id or purchase id.'),
      url: z.string().max(2000).url().refine((value) => {
        try { return ['http:', 'https:'].includes(new URL(value).protocol); } catch { return false; }
      }, 'url must start with http:// or https://'),
      label: z.string().max(200).optional(),
      kind: z.enum(['gmail', 'receipt', 'label', 'other']).optional().describe('Inferred from the url when omitted.'),
    }).strict(),
  }, async ({ entity_type, entity_id, url, label, kind }) => {
    try {
      const resolvedKind = kind ?? inferAttachmentKind(url, label);
      const created = await prisma.$transaction(async (tx) => {
        const entity = await transactionNotes.findOwnedEntity(tx, userId, entity_type, entity_id);
        if (!entity) throw toolError(`${entity_type === 'sale' ? 'Sale' : 'Purchase'} not found or access denied`);
        const duplicate = await tx.attachment.findFirst({ where: { user_id: userId, entity_type, entity_id, url } });
        if (duplicate) throw toolError('That url is already attached to this record');
        const attachment = await tx.attachment.create({
          data: { user_id: userId, entity_type, entity_id, url, label: label ?? null, kind: resolvedKind },
        });
        await recordChanges(tx, userId, transactionNotes.TABLE_FOR[entity_type], entity_id, [
          { field: 'attachment_added', oldValue: null, newValue: url },
        ]);
        return attachment;
      });
      await logWrite(userId, apiKeyId, 'add_attachment', { entity_type, entity_id, url, label, kind });
      return jsonResult(attachmentRow(created));
    } catch (err) {
      return errorResult(err.message || 'Failed to add attachment');
    }
  });

  server.registerTool('list_attachments', {
    description: 'List attached links, newest first, optionally for one sale or purchase.',
    inputSchema: z.object({
      entity_type: z.enum(['sale', 'purchase']).optional().describe('Use together with entity_id.'),
      entity_id: z.string().uuid().optional().describe('Use together with entity_type.'),
      limit: z.number().int().min(1).max(100).optional().describe('Default 20.'),
    }).strict(),
  }, async ({ entity_type, entity_id, limit }) => {
    try {
      if ((entity_type === undefined) !== (entity_id === undefined)) {
        throw toolError('entity_type and entity_id must be given together');
      }
      const where = { user_id: userId };
      if (entity_type) {
        await transactionNotes.requireOwnedEntity(prisma, userId, entity_type, entity_id);
        where.entity_type = entity_type;
        where.entity_id = entity_id;
      }
      const rows = await prisma.attachment.findMany({ where, orderBy: { created_at: 'desc' }, take: limit ?? 20 });
      return jsonResult(rows.map(attachmentRow));
    } catch (err) {
      return errorResult(err.message || 'Failed to list attachments');
    }
  });

  // ----------------------------------------------------------- market value

  server.registerTool('set_market_value', {
    description: 'Set or clear (null) a purchase\'s current per-unit market value.',
    inputSchema: z.object({
      purchase_id: z.string().uuid(),
      market_value: z.number().min(0).max(999999999999.99).nullable().describe('Per unit. null clears it.'),
      market_source: z.string().max(100).optional().describe('e.g. "eBay sold comps".'),
      checked_at: strictDate.optional().describe('YYYY-MM-DD. Defaults to today.'),
    }).strict(),
  }, async ({ purchase_id, market_value, market_source, checked_at }) => {
    try {
      const today = await userToday();
      const updated = await prisma.$transaction(async (tx) => {
        const existing = await tx.inventory.findUnique({ where: { id: purchase_id } });
        if (!existing || existing.user_id !== userId) throw toolError('Purchase not found or access denied');

        // Clearing (null) clears all three fields; setting keeps the previous
        // source unless a new one is given.
        const clearing = market_value === null;
        const newValueStr = clearing ? null : decimal(market_value).toDecimalPlaces(2).toFixed(2);
        const newSource = clearing ? null : (market_source ?? existing.market_source ?? null);
        const newCheckedStr = clearing ? null : (checked_at ?? today);

        const hasOld = existing.market_value !== null && existing.market_value !== undefined;
        const oldValueStr = hasOld ? decimal(existing.market_value).toFixed(2) : null;
        const oldCheckedStr = existing.market_checked_at ? toDateOnly(existing.market_checked_at) : null;

        const data = {};
        const changes = [];
        if (oldValueStr !== newValueStr) {
          data.market_value = newValueStr;
          changes.push({ field: 'market_value', oldValue: oldValueStr, newValue: newValueStr });
        }
        if ((existing.market_source ?? null) !== newSource) {
          data.market_source = newSource;
          changes.push({ field: 'market_source', oldValue: existing.market_source ?? null, newValue: newSource });
        }
        if (oldCheckedStr !== newCheckedStr) {
          data.market_checked_at = newCheckedStr === null ? null : localNoon(newCheckedStr);
          changes.push({ field: 'market_checked_at', oldValue: oldCheckedStr, newValue: newCheckedStr });
        }
        if (!changes.length) return existing;
        const row = await tx.inventory.update({ where: { id: purchase_id }, data });
        await recordChanges(tx, userId, 'Inventory', purchase_id, changes);
        return row;
      });
      await logWrite(userId, apiKeyId, 'set_market_value', { purchase_id, market_value, market_source, checked_at });

      const qty = updated.qty_on_hand;
      const priced = updated.market_value !== null && updated.market_value !== undefined;
      const unrealized = priced ? decimal(updated.market_value).times(qty).minus(allocatedCost(updated, qty)) : null;
      return jsonResult({
        id: updated.id,
        item: updated.product_name,
        qty_on_hand: qty,
        market_value: priced ? toNum(decimal(updated.market_value)) : null,
        market_source: updated.market_source ?? null,
        market_checked_at: updated.market_checked_at ? toDateOnly(updated.market_checked_at) : null,
        unit_cost_basis: toNum(allocatedCost(updated, 1).toDecimalPlaces(2)),
        unrealized_profit: unrealized === null ? null : toNum(unrealized.toDecimalPlaces(2)),
      });
    } catch (err) {
      return errorResult(err.message || 'Failed to set market value');
    }
  });

  // ---------------------------------------------------- search and profit

  // A purchase is out of the product-level profit picture once cancelled by
  // either path (same test get_cashflow_summary uses for live stock).
  const isCancelledInventory = (inv) => Boolean(inv.cancelled_at)
    || inv.receiving_status === 'CANCELLED'
    || String(inv.status || '').toUpperCase() === 'CANCELLED';
  // Counts toward profit: realized by status and not voided.
  const countsAsRealized = (sale) => isRealizedSale(sale) && !sale.voided_at;
  const money2 = (d) => toNum(d.toDecimalPlaces(2));

  server.registerTool('search', {
    description: 'Search purchases, sales and notes by text, newest first.',
    inputSchema: z.object({
      query: z.string().min(1).max(200).describe('Case-insensitive substring: product, order number, tracking, store, platform, buyer, or note text.'),
      types: z.array(z.enum(['purchase', 'sale', 'note'])).min(1).optional().describe('Default all three.'),
      limit: z.number().int().min(1).max(50).optional().describe('Default 10.'),
    }).strict(),
  }, async ({ query, types, limit }) => {
    try {
      const term = query.trim().toLowerCase();
      if (!term) throw toolError('query cannot be blank');
      const want = new Set(types && types.length ? types : ['purchase', 'sale', 'note']);
      const hit = (...values) => values.some((v) => v !== null && v !== undefined && String(v).toLowerCase().includes(term));
      const rows = [];

      if (want.has('purchase')) {
        const inventories = await prisma.inventory.findMany({ where: { user_id: userId }, include: { vendor: true } });
        for (const inv of inventories) {
          if (!hit(inv.product_name, inv.order_number, inv.tracking_number, inv.vendor?.name)) continue;
          rows.push({
            sortKey: new Date(inv.purchase_date).getTime(),
            row: {
              id: inv.id,
              type: 'purchase',
              name: inv.product_name,
              date: toDateOnly(inv.purchase_date),
              amount: money2(batchCost(inv)),
              status: inv.cancelled_at ? 'CANCELLED' : (inv.receiving_status || inv.status || null),
              availability: inv.cancelled_at ? null : statusTransitions.availabilityLabel(inv),
            },
          });
        }
      }
      if (want.has('sale')) {
        const sales = await prisma.sales.findMany({
          where: { inventory: { user_id: userId } },
          include: { inventory: true, platform: true, buyer: true },
        });
        for (const s of sales) {
          if (!hit(s.inventory?.product_name, s.tracking_number, s.platform?.name, s.buyer?.name, s.inventory?.order_number)) continue;
          rows.push({
            sortKey: new Date(s.sale_date).getTime(),
            row: {
              id: s.id,
              type: 'sale',
              name: s.inventory?.product_name ?? null,
              date: toDateOnly(s.sale_date),
              amount: money2(saleEconomics(s.inventory, s).revenue),
              status: s.workflow_status || s.status || null,
            },
          });
        }
      }
      if (want.has('note')) {
        const notes = await prisma.transactionNote.findMany({ where: { user_id: userId, deleted_at: null } });
        for (const n of notes) {
          if (!hit(n.body)) continue;
          rows.push({
            sortKey: new Date(n.created_at).getTime(),
            row: {
              id: n.id,
              type: 'note',
              name: String(n.body).slice(0, 80),
              date: toDateOnly(n.created_at),
              amount: null,
              status: n.entity_type,
              parent_id: n.entity_id,
            },
          });
        }
      }

      rows.sort((a, b) => (b.sortKey || 0) - (a.sortKey || 0));
      const max = limit ?? 10;
      return jsonResult({ results: rows.slice(0, max).map((r) => r.row), truncated: rows.length > max });
    } catch (err) {
      return errorResult(err.message || 'Failed to search');
    }
  });

  // ------------------------------------------------- read-only bookkeeping
  // find_records, reconcile_transactions, list_all_costs, data_quality_report
  // and match_deposit only read: they load the user's rows once and hand them
  // to services/bookkeeping.js, which is pure. None of them logs a write.
  const loadBooks = () => prisma.inventory.findMany({
    where: { user_id: userId },
    include: {
      vendor: true,
      payment_method: { select: { id: true, name: true, type: true } },
      sales: {
        include: {
          platform: true,
          buyer: true,
          sale_shipping_payment_method: { select: { id: true, name: true, type: true } },
        },
      },
    },
  });
  const loadExpenses = () => prisma.expense.findMany({ where: { user_id: userId }, include: { payment_method: true } });
  const loadNotesByEntity = async () => {
    const notes = await prisma.transactionNote.findMany({ where: { user_id: userId, deleted_at: null } });
    const map = new Map();
    for (const n of notes) map.set(n.entity_id, [...(map.get(n.entity_id) || []), n.body]);
    return map;
  };

  server.registerTool('find_records', {
    description: 'Look up purchases, sales and expenses -- a quick duplicate check before add_purchase, add_sale or add_expense. '
      + 'query searches order numbers, tracking numbers (inbound or outbound), ASIN/UPC, product names and notes, and on expenses also vendor, description and external_id. '
      + 'Identifiers match ignoring case, spaces and dashes. There is no separate ASIN/UPC field, so those are found in product names and notes. '
      + 'amount and start_date/end_date narrow the results, or work on their own without a query. amount matches to the cent: an expense\'s amount, a purchase\'s receipt total or cost after refunds, a sale\'s price or net. '
      + 'Each row has its type and id (for an expense, the expense_id update_expense takes), status and payout_status (sales), and the linked purchase_id (sales) or sale_ids (purchases), plus matched_on saying which field hit. Read-only.',
    inputSchema: z.object({
      query: z.string().min(1).max(200).optional().describe('Needed unless you give amount, start_date or end_date.'),
      fields: z.array(z.enum(bookkeeping.FIND_FIELDS)).min(1).optional().describe('Which fields query searches. Default all. external_id, vendor and description exist on expenses only.'),
      types: z.array(z.enum(['purchase', 'sale', 'expense'])).min(1).optional().describe('Default all three.'),
      amount: z.number().nonnegative().optional().describe('Exact amount in dollars.'),
      start_date: strictDate.optional().describe('Inclusive: purchase, sale or expense date.'),
      end_date: strictDate.optional().describe('Inclusive.'),
      limit: z.number().int().min(1).max(100).optional().describe('Default 25.'),
    }).strict(),
  }, async ({ query, fields, types, amount, start_date, end_date, limit }) => {
    try {
      if (query !== undefined && !query.trim()) throw toolError('query cannot be blank');
      if (query === undefined && amount === undefined && !start_date && !end_date) throw toolError('Give a query, an amount, or a date range.');
      if (start_date && end_date && start_date > end_date) throw toolError('start_date must be on or before end_date');
      const want = types && types.length ? types : ['purchase', 'sale', 'expense'];
      const [inventories, expenses, notesByEntity] = await Promise.all([
        want.some((t) => t !== 'expense') ? loadBooks() : [],
        want.includes('expense') ? loadExpenses() : [],
        loadNotesByEntity(),
      ]);
      return jsonResult(bookkeeping.findRecords(inventories, {
        query, fields, types: want, notesByEntity, expenses, amount, startDate: start_date, endDate: end_date, limit: limit ?? 25,
      }));
    } catch (err) {
      return errorResult(err.message || 'Failed to find records');
    }
  });

  server.registerTool('get_profit_report', {
    description: 'Profit over a date range, in total and by month, buyer (the sale\'s marketplace/cashout), store, card or product. Use this instead of adding up list_sales. '
      + 'For the totals and each group: sale_count (sale records, one per item), units_sold (quantity sold; get_item_profit leaves out units a buyer returned), gross_revenue (price x qty), fees (platform fees on the sale), shipping (labels on the sale), refunds_to_buyers, net_revenue (gross_revenue - fees - shipping - refunds_to_buyers), cost_of_units_sold (purchase tax, purchase fees and inbound shipping already included), gross_profit (net_revenue - cost_of_units_sold), expenses (manual business expenses dated in the range), net_profit (gross_profit - expenses). '
      + 'realized_gross_profit is from sales paid or partly paid, unpaid_gross_profit from sales not paid yet; realized_net_profit = realized_gross_profit - expenses. A short-paid sale counts whole as realized. Card cashback is separate: cashback, net_profit_with_cashback, and realized_net_profit_with_cashback (cashback on the paid sales only). roi_pct is net_profit / cost_of_units_sold x 100 and roi_with_cashback_pct the same with cashback, null when nothing was spent. (get_item_profit\'s net_profit and roi_pct include cashback and no expenses.) '
      + 'Expenses go to their month (group_by month) or the card that paid them (group_by card). They don\'t belong to a buyer, store or product, so for those groupings, and for an expense with no card, they are only in the totals, as expenses and unallocated_expenses; group net_profit is then before them. '
      + 'date_basis sale_date (default) places a sale by its sale date; payout_date by the day it was paid, which leaves out unpaid sales (unpaid_excluded counts the ones sold in the range). Expenses always use their own date. '
      + 'Cancelled, returned and disputed sales are left out. With the default date_basis and include_unpaid, totals.net_revenue and totals.expenses equal get_cashflow_summary\'s period.sold and period.expenses for the same dates. Amounts are rounded once from exact sums, so a figure can differ by a cent from adding up rounded ones. warnings counts records in the report that need a look: sales with no cost, sales marked paid with no payout amount or date, and short-paid sales. Read-only.',
    inputSchema: z.object({
      start_date: strictDate.optional().describe('First day, included. Default: from the beginning.'),
      end_date: strictDate.optional().describe('Last day, included. Default: today.'),
      group_by: z.enum(PROFIT_GROUPS).optional().describe('Default month.'),
      date_basis: z.enum(DATE_BASES).optional().describe('Default sale_date.'),
      include_unpaid: z.boolean().optional().describe('Default true. false leaves unpaid sales out of every figure.'),
      include_zero_months: z.boolean().optional().describe('With group_by month, also list the months with nothing in them. Default false.'),
    }).strict(),
  }, async ({ start_date, end_date, group_by, date_basis, include_unpaid, include_zero_months }) => {
    try {
      const endDate = end_date || await userToday();
      if (start_date && start_date > endDate) throw toolError('start_date must be on or before end_date');
      const [sales, expenses] = await Promise.all([
        prisma.sales.findMany({
          where: { inventory: { user_id: userId } },
          include: { platform: true, inventory: { include: { vendor: true, payment_method: true } } },
        }),
        loadExpenses(),
      ]);
      return jsonResult(profitReport({ sales, expenses }, {
        startDate: start_date || null, endDate, groupBy: group_by, dateBasis: date_basis, includeUnpaid: include_unpaid, includeZeroMonths: include_zero_months,
      }));
    } catch (err) {
      return errorResult(err.message || 'Failed to build the profit report');
    }
  });

  server.registerTool('reconcile_transactions', {
    description: 'Match bank or card statement lines against the tracker. For each transaction, returns the best matches among manual expenses, purchase charges (the receipt total, or a tax/shipping/fee part charged on its own), sale shipping labels and platform fees, and payouts (one deposit = the sales sharing a payout date, account and reference). '
      + 'Amounts match on their absolute value, so the sign convention of your bank export does not matter; each match says direction "in" or "out". '
      + 'Tiers, best first: external_id (an expense already holds this transaction id), amount_date (same amount to the cent, date within tolerance), amount (same amount, date further off, up to 30 days), merchant (similar merchant, date within tolerance, amount within 10%). confidence is 0-1. '
      + 'Also returns unmatched_transactions, and unmatched_records: tracker charges and deposits in the statement\'s date range that no transaction matched. Read-only: records nothing.',
    inputSchema: z.object({
      transactions: z.array(z.object({
        id: z.string().max(200).optional().describe('Your bank/Copilot transaction id, echoed back.'),
        date: strictDate,
        amount: z.number(),
        merchant: z.string().max(300).optional(),
        account: z.string().max(200).optional(),
      }).strict()).min(1).max(500),
      tolerance_days: z.number().int().min(0).max(30).optional().describe('Default 3.'),
      max_matches: z.number().int().min(1).max(10).optional().describe('Matches returned per transaction. Default 3.'),
    }).strict(),
  }, async ({ transactions, tolerance_days, max_matches }) => {
    try {
      const [inventories, expenses] = await Promise.all([loadBooks(), loadExpenses()]);
      const txns = transactions.map((t) => ({ ...t, date: localNoon(t.date) }));
      const result = bookkeeping.reconcileTransactions(inventories, expenses, {
        transactions: txns, toleranceDays: tolerance_days ?? 3, maxMatches: max_matches ?? 3,
      });
      const echo = (t) => ({ ...t, date: toDateOnly(t.date) });
      return jsonResult({
        ...result,
        matched: result.matched.map((m) => ({ ...m, transaction: echo(m.transaction) })),
        unmatched_transactions: result.unmatched_transactions.map(echo),
      });
    } catch (err) {
      return errorResult(err.message || 'Failed to reconcile transactions');
    }
  });

  server.registerTool('list_all_costs', {
    description: 'Every cost in a date range, the same set the website\'s Expenses tab shows: manual expenses (source "expense"), costs entered on purchases -- sales tax, inbound shipping, purchase fees, and gift-card credit as a negative line (source "purchase") -- and costs on realized sales -- shipping labels and platform fees (source "sale"). '
      + 'Totals by month (YYYY-MM), by category (an older expense\'s free-text category as it was saved) and by source. Purchase and sale lines are already counted in profit (in cost and net), so do not add them again as expenses. Read-only.',
    inputSchema: z.object({
      start_date: strictDate.optional().describe('Inclusive.'),
      end_date: strictDate.optional().describe('Inclusive.'),
      include_lines: z.boolean().optional().describe('Default true. false returns only the totals.'),
    }).strict(),
  }, async ({ start_date, end_date, include_lines }) => {
    try {
      if (start_date && end_date && start_date > end_date) throw toolError('start_date must be on or before end_date');
      const [inventories, expenses] = await Promise.all([loadBooks(), loadExpenses()]);
      const result = bookkeeping.listAllCosts(inventories, expenses, { startDate: start_date, endDate: end_date });
      if (include_lines === false) delete result.lines;
      return jsonResult(result);
    } catch (err) {
      return errorResult(err.message || 'Failed to list costs');
    }
  });

  server.registerTool('data_quality_report', {
    description: 'Finds records that need attention, grouped by issue, each with ids: purchases missing an order number or inbound tracking; sales counted as paid with no payout date/amount (mark_sale_paid can backfill them); purchases whose total cost is $0 or less while a unit cost is set; one outbound tracking number on several sales; sales with no platform or buyer; possible duplicate purchases (same item, date, qty and unit cost); and sales whose notes contradict their payment state. '
      + 'Cancelled purchases and cancelled/returned/disputed sales are left out. These are prompts to check, not certain errors. Read-only.',
    inputSchema: z.object({
      issues: z.array(z.string()).min(1).optional().describe('Only these issue keys (see a full report for the names). Default all.'),
      max_items: z.number().int().min(1).max(500).optional().describe('Items listed per issue (count is always the full number). Default 50.'),
    }).strict(),
  }, async ({ issues, max_items }) => {
    try {
      const [inventories, notesByEntity] = await Promise.all([loadBooks(), loadNotesByEntity()]);
      const report = bookkeeping.dataQualityReport(inventories, { notesByEntity });
      const keep = issues && issues.length ? new Set(issues) : null;
      const unknown = keep ? [...keep].filter((k) => !report.issues[k]) : [];
      if (unknown.length) throw toolError(`Unknown issue key(s): ${unknown.join(', ')}. Valid: ${Object.keys(report.issues).join(', ')}`);
      const max = max_items ?? 50;
      const out = {};
      for (const [key, issue] of Object.entries(report.issues)) {
        if (keep && !keep.has(key)) continue;
        out[key] = { ...issue, items: issue.items.slice(0, max), truncated: issue.items.length > max };
      }
      return jsonResult({ issues: out, total_issues: Object.values(out).reduce((sum, i) => sum + i.count, 0) });
    } catch (err) {
      return errorResult(err.message || 'Failed to build the data quality report');
    }
  });

  server.registerTool('match_deposit', {
    description: 'Before recording a deposit: checks whether it is already recorded, and if not, suggests which unpaid sales it covers, so mark_sale_paid can be called with the right sale_ids. '
      + 'ALREADY RECORDED: payouts in the books that add up to the amount (to within $0.01) and, when date is given, were paid within date_window_days of it -- one recorded deposit, all one payer paid that day, a multi-item sale, a single sale, or a few of one day\'s sales when it had ten or fewer (match_reason says which). Sales that were part of a bigger deposit with its own payout_reference don\'t count: they are only mentioned in part_of_other_deposits. If there are any, possible_duplicate is true, warning says so, already_recorded lists them, and exact and closest are empty: sales that merely add up to the same amount are under unpaid_candidates. Don\'t record it again unless the user confirms it is a different deposit. '
      + 'OTHERWISE exact lists combinations of unpaid sales whose expected payout adds up to the deposit, one payer before several, then fewest sales, then oldest; only when there is none, closest lists the nearest sums with the difference. Each list has at most max_results combinations (default 5, at most 20), each of at most max_sales sales. '
      + 'Candidates are sales mark_sale_paid would accept -- unpaid, not cancelled/returned/disputed, at a payable status (or already PAID with no payment recorded) -- sold on or before the deposit date. Short-paid (partial) sales and sales not yet shipped are left out and counted under excluded. '
      + 'payer narrows everything, the already-recorded check included, to one buyer, cash-out or marketplace (payer_matched says which it took it for). It takes a name or the bank\'s own label, without numbers that change each time ("Coinflow", not "COINFLOW 9920"): a label is recognised once a payout_reference containing it was saved on a payout from that payer (payer_matched_by payout_reference), so save the bank text as payout_reference in mark_sale_paid. Recorded deposits near the date whose payout_reference is in payer but whose amount differs are listed in same_reference. platform does the same by marketplace/cashout name, and decides when both are given; account narrows the unpaid sales to the platforms that have paid into that account before (ignored if none have). Read-only: records nothing.',
    inputSchema: z.object({
      amount: z.number().positive(),
      date: strictDate.optional().describe('The day the deposit arrived. Give it whenever you know it: without it, any past payout of this amount counts as already recorded.'),
      payer: z.string().min(1).max(200).optional().describe('Who paid, as the bank line shows it: part of a buyer, cash-out or marketplace name, any case, e.g. "Tradepost", "EB", "EarnFromBuying", or the label on the bank line.'),
      date_window_days: z.number().int().min(0).max(30).optional().describe('How many days from date a recorded payout may be and still count as this deposit. Default 7.'),
      platform: z.string().max(200).optional(),
      account: z.string().max(200).optional(),
      max_sales: z.number().int().min(1).max(15).optional().describe('Most sales in one combination. Default 8.'),
      max_results: z.number().int().min(1).max(20).optional().describe('Most combinations in each list. Default 5.'),
    }).strict(),
  }, async ({ amount, date, payer, date_window_days, platform, account, max_sales, max_results }) => {
    try {
      const [sales, connections] = await Promise.all([
        prisma.sales.findMany({ where: { inventory: { user_id: userId } }, include: { inventory: true, platform: true, buyer: true } }),
        payer ? prisma.cashoutConnection.findMany({ where: { user_id: userId }, select: { provider: true, display_name: true, platform_id: true } }) : [],
      ]);
      return jsonResult(matchDeposit(sales, {
        amount, date, payer, platform, account, connections, windowDays: date_window_days ?? 7,
        maxSales: max_sales ?? 8, maxResults: max_results ?? 5, similarity: bookkeeping.similarity,
      }));
    } catch (err) {
      return errorResult(err.message || 'Failed to match the deposit');
    }
  });

  server.registerTool('get_item_profit', {
    description: 'Profit for one purchase, one sale, or every purchase of a product. net_profit = revenue - fees - shipping - refunds_to_buyers - cost_of_units_sold + cashback, over realized sales only. revenue is the gross sale price; refunds_to_buyers is money refunded on those sales; units a buyer returned are back in stock and not counted as sold; fees/shipping are sale-side; cost_of_units_sold already includes tax, purchase fees and inbound shipping (shown in purchase_fees_and_shipping); cashback is card cashback on the units sold.',
    inputSchema: z.object({
      purchase_id: z.string().uuid().optional(),
      sale_id: z.string().uuid().optional(),
      product: z.string().min(1).max(200).optional().describe('Exact product name, case-insensitive.'),
    }).strict(),
  }, async ({ purchase_id, sale_id, product }) => {
    try {
      const given = [purchase_id, sale_id, product].filter((v) => v !== undefined).length;
      if (given !== 1) throw toolError('Give exactly one of purchase_id, sale_id, or product');

      const zero = () => decimal(0);
      const totals = {
        units_bought: 0, units_sold: 0, units_on_hand: 0,
        total_cost: zero(), cost_of_units_sold: zero(), purchase_fees_and_shipping: zero(),
        revenue: zero(), fees: zero(), shipping: zero(), refunds: zero(), cashback: zero(),
        sales_count: 0, excluded_sales: 0,
      };
      // Realized sales only, priced with saleParts (shared with get_profit_report) so net_profit is the
      // same profit the analytics routes report. Each component is reported
      // on its own so the formula in the description adds up.
      const addSale = (inv, sale) => {
        if (!countsAsRealized(sale)) { totals.excluded_sales += 1; return; }
        const parts = saleParts(inv, sale);
        // Units the buyer kept, out of the units the batch kept after store returns.
        const kept = heldSaleQuantity(sale);
        const purchased = keptQuantity(inv);
        totals.units_sold += kept;
        totals.cost_of_units_sold = totals.cost_of_units_sold.plus(parts.cost);
        if (purchased > 0) {
          totals.purchase_fees_and_shipping = totals.purchase_fees_and_shipping.plus(
            decimal(inv.fees || 0).plus(decimal(inv.shipping_cost_inbound || 0)).times(kept).div(purchased),
          );
        }
        totals.revenue = totals.revenue.plus(parts.revenue);
        totals.fees = totals.fees.plus(parts.fees);
        totals.shipping = totals.shipping.plus(parts.shipping);
        totals.refunds = totals.refunds.plus(parts.refunds);
        totals.cashback = totals.cashback.plus(parts.cashback);
        totals.sales_count += 1;
      };
      const addPurchase = (inv) => {
        totals.units_bought += keptQuantity(inv);
        totals.units_on_hand += Number(inv.qty_on_hand) || 0;
        totals.total_cost = totals.total_cost.plus(batchCost(inv));
        for (const sale of inv.sales || []) addSale(inv, sale);
      };

      let scope;
      let productName;
      if (purchase_id) {
        scope = 'purchase';
        const inv = await prisma.inventory.findFirst({
          where: { id: purchase_id, user_id: userId },
          include: { vendor: true, payment_method: true, sales: true },
        });
        if (!inv) throw toolError('Purchase not found or access denied');
        productName = inv.product_name;
        addPurchase(inv);
      } else if (sale_id) {
        scope = 'sale';
        const sale = await prisma.sales.findUnique({
          where: { id: sale_id },
          include: { inventory: { include: { vendor: true, payment_method: true } } },
        });
        if (!sale || !sale.inventory || sale.inventory.user_id !== userId) throw toolError('Sale not found or access denied');
        const inv = sale.inventory;
        productName = inv.product_name;
        // One sale: its cost is the allocated cost of its own units.
        const qty = heldSaleQuantity(sale);
        totals.units_bought = qty;
        totals.units_on_hand = null;
        totals.total_cost = allocatedCost(inv, qty);
        addSale(inv, sale);
      } else {
        scope = 'product';
        const wanted = product.trim().toLowerCase();
        if (!wanted) throw toolError('product cannot be blank');
        const inventories = (await prisma.inventory.findMany({
          where: { user_id: userId },
          include: { vendor: true, payment_method: true, sales: true },
        })).filter((inv) => !isCancelledInventory(inv));
        const matched = inventories.filter((inv) => String(inv.product_name || '').trim().toLowerCase() === wanted);
        if (!matched.length) {
          const names = [...new Set(inventories.map((inv) => String(inv.product_name || '').trim()).filter(Boolean))];
          const words = wanted.split(/\s+/).filter((w) => w.length > 1);
          const suggestions = names.filter((name) => {
            const lower = name.toLowerCase();
            return lower.includes(wanted) || wanted.includes(lower) || words.some((w) => lower.includes(w));
          }).slice(0, 5);
          throw toolError(`No purchases of "${product.trim()}".${suggestions.length ? ` Did you mean: ${suggestions.join(', ')}` : ''}`);
        }
        productName = matched[0].product_name;
        for (const inv of matched) addPurchase(inv);
      }

      // Built from the rounded components so the published formula holds to
      // the cent (at most a cent off the unrounded analytics figure).
      const r = (d) => decimal(money2(d));
      const profitBeforeCashback = r(totals.revenue).minus(r(totals.fees)).minus(r(totals.shipping)).minus(r(totals.refunds)).minus(r(totals.cost_of_units_sold));
      const netProfit = profitBeforeCashback.plus(r(totals.cashback));
      return jsonResult({
        scope,
        product: productName,
        units_bought: totals.units_bought,
        units_sold: totals.units_sold,
        units_on_hand: totals.units_on_hand,
        availability: totals.units_on_hand === null ? null : statusTransitions.availabilityLabel({ qty_on_hand: totals.units_on_hand }),
        total_cost: money2(totals.total_cost),
        revenue: money2(totals.revenue),
        fees: money2(totals.fees),
        shipping: money2(totals.shipping),
        refunds_to_buyers: money2(totals.refunds),
        cost_of_units_sold: money2(totals.cost_of_units_sold),
        purchase_fees_and_shipping: money2(totals.purchase_fees_and_shipping),
        profit_before_cashback: money2(profitBeforeCashback),
        cashback: money2(totals.cashback),
        net_profit: money2(netProfit),
        roi_pct: totals.cost_of_units_sold.isZero() ? null : money2(netProfit.div(totals.cost_of_units_sold).times(100)),
        sales_count: totals.sales_count,
        excluded_sales: totals.excluded_sales,
      });
    } catch (err) {
      return errorResult(err.message || 'Failed to compute profit');
    }
  });

  server.registerTool('list_changes', {
    description: 'List recent field-level changes (edits, voids, new platforms/cards, notes, attachments, market value), newest first, for review or manual reversal via old_value.',
    inputSchema: z.object({
      limit: z.number().int().min(1).max(500).optional().describe('Omit to return every matching change.'),
      record_id: z.string().uuid().optional().describe('Limit to the change history of one sale or purchase.'),
    }).strict(),
  }, async ({ limit, record_id }) => {
    try {
      const where = { user_id: userId };
      if (record_id) where.record_id = record_id;
      const changes = await prisma.changeLog.findMany({
        where,
        orderBy: { created_at: 'desc' },
        ...(limit ? { take: limit } : {}),
      });
      return jsonResult(changes.map((c) => ({
        id: c.id,
        table: c.table_name,
        record_id: c.record_id,
        field: c.field,
        old_value: c.old_value,
        new_value: c.new_value,
        source: c.source,
        changed_at: c.created_at.toISOString(),
      })));
    } catch (err) {
      return errorResult(err.message || 'Failed to list changes');
    }
  });

  server.registerTool('list_cashout_deals', {
    description: 'List live deals from every connected cashout service. spread_vs_retail is payout minus retail, before tax, shipping or coupons -- not a guarantee of real profit. Raw payout/retail/vendor_limit_total are included so you can run your own math (e.g. spread x vendor_limit_total for total opportunity on one deal). Each item has its own payout, retail and spread_vs_retail: an ElectronicsBuyer deal\'s items (colors, sizes) can pay differently, and the deal\'s payout/retail are its best-paying item\'s. Use the item\'s prices for the item being bought. Each item\'s upc field may actually be a manufacturer model/part number -- see id_type. connections in the response shows when each cashout\'s data was last synced.',
    inputSchema: {
      category: z.enum(['all', 'above_retail', 'close_to_retail']).optional().describe('above_retail: spread > 0. close_to_retail: spread <= 0 or unknown retail. Default all.'),
      store: z.string().optional().describe('Filter to deals buyable at this retailer (case-insensitive, partial match).'),
      cashout: z.string().optional().describe('Filter to one connected cashout service by its display name (case-insensitive, partial match).'),
      search: z.string().optional().describe('Match against the deal name, or any item UPC or model number.'),
      include_expired: z.boolean().optional().describe('Default false.'),
      sort: z.enum(['profit_desc', 'payout_desc', 'ending_soon']).optional().describe('Default profit_desc.'),
      limit: z.number().int().min(1).max(200).optional(),
    },
  }, async ({ category, store, cashout, search, include_expired: includeExpired, sort, limit }) => {
    try {
      const { deals, connections } = await loadLiveCashoutDeals(userId);
      const query = (search || '').toLowerCase();
      const storeQuery = (store || '').toLowerCase();
      let filtered = deals.filter(({ deal, connection }) => {
        if (!includeExpired && deal.is_expired) return false;
        if (cashout && !cashoutMatches(connection, cashout)) return false;
        if (storeQuery && !deal.items.some((item) => item.stores.some((s) => s.name.toLowerCase().includes(storeQuery)))) return false;
        if (category === 'above_retail' && !(deal.spread_vs_retail && deal.spread_vs_retail.amount > 0)) return false;
        if (category === 'close_to_retail' && !(!deal.spread_vs_retail || deal.spread_vs_retail.amount <= 0)) return false;
        if (query) {
          const nameMatch = deal.name.toLowerCase().includes(query);
          const upcMatch = deal.items.some((item) => item.upc && item.upc.toLowerCase().includes(query));
          if (!nameMatch && !upcMatch) return false;
        }
        return true;
      }).map(({ deal }) => deal);

      filtered.sort((a, b) => {
        if (sort === 'payout_desc') return b.payout - a.payout;
        if (sort === 'ending_soon') {
          const da = a.days_left ?? Infinity, db = b.days_left ?? Infinity;
          return da - db;
        }
        return (b.spread_vs_retail?.amount ?? -Infinity) - (a.spread_vs_retail?.amount ?? -Infinity);
      });

      const total = filtered.length;
      if (limit) filtered = filtered.slice(0, limit);
      return jsonResult({
        deals: filtered,
        total,
        truncated: filtered.length < total,
        connections: connections.map(({ conn }) => ({
          cashout: cashoutName(conn),
          cashout_provider: conn.provider,
          synced_at: conn.lastSyncedAt || null,
        })),
      });
    } catch (err) {
      return errorResult(err.message || 'Failed to list cashout deals');
    }
  });

  server.registerTool('get_cashout_deal', {
    description: 'Look up one cashout deal right before buying. Reads the deals as they were last checked (up to 30 minutes ago for EB; up to 3 hours for Points4Days and a day for LA) and never forces a new check -- only the user can do that, with Sync now on the Cashout page. synced_at says when that cashout was last checked, from the same record list_cashout_connections.last_synced_at uses. fresh is false when the last refresh failed and older data is shown (stale_reason "fetch_failed", with error). If found is false, the deal has sold out, expired, or been pulled -- do not buy it.',
    inputSchema: { id: z.string().describe('The deal id from list_cashout_deals.') },
  }, async ({ id }) => {
    const connections = await cashoutService.listConnections(userId);
    for (const conn of connections) {
      let result;
      try {
        result = await cashoutService.fetchConnectionDeals(userId, conn.id);
      } catch {
        continue;
      }
      const match = (result.deals || []).find((d) => d.id === id);
      if (match) {
        // Re-read the connection rather than trust result.lastUpdated: this is
        // the same field list_cashout_connections.last_synced_at reads, so the
        // two can never disagree about when this cashout was last synced.
        const current = await cashoutService.getConnection(userId, conn.id);
        return jsonResult({
          found: true,
          fresh: !result.isStale,
          stale_reason: result.isStale ? 'fetch_failed' : null,
          ...(result.isStale && result.warning ? { error: result.warning } : {}),
          synced_at: current.last_synced_at ? current.last_synced_at.toISOString() : null,
          deal: presentDeal(match, conn),
        });
      }
    }
    return jsonResult({ found: false, reason: 'This deal is no longer listed by any connected cashout -- it may have sold out, expired, or been pulled.' });
  });

  server.registerTool('get_cashout_opportunity_summary', {
    description: 'Aggregate stats across every live cashout deal. estimated_opportunity_at_full_limit is only an estimate of the opportunity -- it ignores real all-in cost (tax, shipping, coupons) and the risk EB rejects a unit, so treat it as a ceiling, not a forecast. by_store.deals_available_at_store counts deals buyable at that store; one deal can be buyable at several stores, so these counts can add up to more than live_deal_count.',
    inputSchema: {},
  }, async () => {
    try {
      const { deals, connections } = await loadLiveCashoutDeals(userId);
      const live = deals.map((d) => d.deal).filter((deal) => !deal.is_expired && deal.available);
      const withSpread = live.filter((deal) => deal.spread_vs_retail);
      const aboveRetail = withSpread.filter((deal) => deal.spread_vs_retail.amount > 0);

      const best = withSpread.reduce((top, deal) => (
        !top || deal.spread_vs_retail.pct > top.spread_vs_retail.pct ? deal : top
      ), null);

      const opportunity = live.reduce((sum, deal) => (
        deal.spread_vs_retail && deal.vendor_limit_total
          ? sum + deal.spread_vs_retail.amount * deal.vendor_limit_total
          : sum
      ), 0);

      const byStoreCounts = new Map();
      for (const deal of live) {
        const stores = new Set(deal.items.flatMap((item) => item.stores.map((s) => s.name)));
        for (const store of stores) byStoreCounts.set(store, (byStoreCounts.get(store) || 0) + 1);
      }

      const byCashout = connections.map(({ conn, result }) => ({
        cashout: cashoutName(conn),
        cashout_provider: conn.provider,
        deal_count: (result.deals || []).filter((d) => !d.expiresAt || new Date(d.expiresAt).getTime() > Date.now()).length,
        status: conn.status,
      }));

      return jsonResult({
        live_deal_count: live.length,
        above_retail_count: aboveRetail.length,
        best_margin: best ? { deal_id: best.id, deal_name: best.name, amount: best.spread_vs_retail.amount, pct: best.spread_vs_retail.pct } : null,
        avg_margin_pct: withSpread.length ? Math.round((withSpread.reduce((sum, d) => sum + d.spread_vs_retail.pct, 0) / withSpread.length) * 100) / 100 : null,
        estimated_opportunity_at_full_limit: Math.round(opportunity * 100) / 100,
        by_store: [...byStoreCounts.entries()].map(([store, count]) => ({ store, deals_available_at_store: count })),
        by_cashout: byCashout,
      });
    } catch (err) {
      return errorResult(err.message || 'Failed to summarize cashout deals');
    }
  });

  server.registerTool('list_cashout_connections', {
    description: 'List this account\'s connected cashout services and whether each one is working.',
    inputSchema: {},
  }, async () => {
    const connections = await cashoutService.listConnections(userId);
    return jsonResult(connections.map((c) => ({
      id: c.id,
      provider: c.provider,
      // The name every other tool shows for it.
      cashout: cashoutName(c),
      cashout_provider: c.provider,
      display_name: c.displayName,
      status: c.status,
      last_synced_at: c.lastSyncedAt,
      last_error: c.lastError,
    })));
  });

  server.registerTool('list_cashout_commitments', {
    description: 'List this account\'s cashout commitments -- pledges already made to send units for a deal line item, at a price locked in regardless of later price changes. One row per purchase: buying more of an item already committed adds a row whose units are added to the same provider commitment when its tracking is added. quantity is that one purchase\'s units; provider_commitment_units_total is the units of the whole provider commitment, across every purchase in it (commitment_total is the old name for the same number; neither is money). '
      + 'Each row keeps what the deal was after it has ended: deal_name, item_name, item_identifiers (asin, upc, model, sku; null when the cashout never gave one), unit_payout (dollars per unit), locked_payout (the same, once committed; null while pending or withdrawn), expected_payout_total (unit_payout x quantity), and deal_expires_at with deal_expired. deal_expires_at is when the deal itself ends; no cashout gives an arrival deadline, so due_date is null: read deal_notes for one. deal_active says whether the deal was still listed when that cashout was last checked (null when its list was never saved). ship_to_address and delivery_restriction are read from deal_notes. purchase_id, order_number, sale_id, sale_status and payout_status are the logged purchase and its sale (null when none was logged). cashout is the name shown, cashout_provider the code (eb, la, p4d). '
      + '"committing" means a commit was started and not confirmed by the cashout yet; the Commitments page checks it. "pending" rows are logged but not committed yet; commit_error says why one couldn\'t be (e.g. limit reached -- contact the cashout). Read from our own records (which also carry tracking info the provider itself can\'t give back), not a live provider call.',
    inputSchema: {
      cashout: z.string().optional().describe('Filter to one connected cashout by display name or provider (case-insensitive, partial match).'),
      status: z.enum(['active', 'pending', 'withdrawn']).optional().describe('Omit for all.'),
    },
  }, async ({ cashout, status }) => {
    try {
      let connectionId;
      if (cashout) connectionId = (await resolveConnection(userId, cashout)).id;
      const records = await cashoutCommits.listLocalCommitments(userId, { connectionId, status, settle: false });
      const knownDeals = await cashoutService.lastKnownDeals(userId, [...new Set(records.map((r) => r.connection_id))]);
      return jsonResult(withSharedTotals(records, knownDeals));
    } catch (err) {
      return errorResult(err.message || 'Failed to list cashout commitments');
    }
  });

  server.registerTool('commit_cashout_deal', {
    description: 'Pledge units to a cashout deal line item -- a real, binding commitment: the cashout will pay the price locked in now even if it drops later, and expects you to send that many units. One commitment per item; committing to an item you\'re already committed to fails rather than creating a second one (to buy more of it, use log_cashout_purchase, which adds to it). This does not submit tracking or record a purchase -- see log_cashout_purchase for the combined action used when you already have a tracking number in hand.',
    inputSchema: {
      cashout: z.string().optional().describe('Which connected cashout, by display name or provider. Omit when only one is connected.'),
      deal_id: z.string().describe('The deal id from list_cashout_deals.'),
      item_id: z.string().describe('The item_id from that deal\'s items[] (list_cashout_deals / get_cashout_deal).'),
      quantity: z.number().int().min(1).describe('Units to commit. Capped by the item\'s vendor_limit and what\'s left on the deal.'),
    },
  }, async ({ cashout, deal_id, item_id, quantity }) => {
    try {
      const conn = await resolveConnection(userId, cashout);
      await requireCashoutWrites(apiKeyId);
      const record = await cashoutCommits.createCommitment(userId, conn.id, { dealId: deal_id, itemId: item_id, quantity });
      await logWrite(userId, apiKeyId, 'commit_cashout_deal', { cashout: cashoutName(conn), deal_id, item_id, quantity });
      return jsonResult(presentCommitment({ ...record, connection: conn }));
    } catch (err) {
      return errorResult(err.message || 'Failed to commit to this deal');
    }
  });

  server.registerTool('update_cashout_commitment', {
    description: 'Change the quantity of one purchase on a cashout commitment. When several purchases share the provider\'s commitment for an item, the provider\'s total moves by the difference. Must stay at least 1 -- use delete_cashout_commitment to take a purchase off.',
    inputSchema: {
      commitment_id: z.string().describe('The id from list_cashout_commitments / commit_cashout_deal (our own record id, not the provider\'s).'),
      quantity: z.number().int().min(1),
    },
  }, async ({ commitment_id, quantity }) => {
    try {
      await requireCashoutWrites(apiKeyId);
      const record = await cashoutCommits.updateCommitment(userId, commitment_id, { quantity });
      await logWrite(userId, apiKeyId, 'update_cashout_commitment', { commitment_id, quantity });
      return jsonResult(presentCommitment(record));
    } catch (err) {
      return errorResult(err.message || 'Failed to update this commitment');
    }
  });

  server.registerTool('delete_cashout_commitment', {
    description: 'Take a purchase off its cashout commitment. When other purchases share the provider\'s commitment for that item, it is lowered by this purchase\'s units; otherwise (or with all: true) the whole commitment is withdrawn and freed back to the deal immediately -- you can re-commit while the deal is still active. Local records are kept, marked withdrawn, not deleted, so purchases already logged keep their history.',
    inputSchema: {
      commitment_id: z.string().describe('The id from list_cashout_commitments / commit_cashout_deal.'),
      all: z.boolean().optional().describe('Withdraw the whole provider commitment, every purchase on it. Default false.'),
    },
  }, async ({ commitment_id, all }) => {
    try {
      await requireCashoutWrites(apiKeyId);
      const record = await cashoutCommits.deleteCommitment(userId, commitment_id, { all: Boolean(all) });
      await logWrite(userId, apiKeyId, 'delete_cashout_commitment', { commitment_id, all: Boolean(all) });
      return jsonResult(presentCommitment(record));
    } catch (err) {
      return errorResult(err.message || 'Failed to withdraw this commitment');
    }
  });

  server.registerTool('submit_cashout_tracking', {
    description: 'Submit inbound shipment tracking numbers to a cashout, on their own (not tied to a specific commitment on the provider\'s side -- it has no such link, only a free-text description). Each code must be 24 characters or fewer; the same codes submitted again within 14 days are rejected, and each account has an unpublished weekly cap -- on that specific error, do not retry automatically.',
    inputSchema: {
      cashout: z.string().optional().describe('Which connected cashout. Omit when only one is connected.'),
      tracking_codes: z.array(z.string()).min(1).describe('Tracking numbers, 24 characters or fewer each.'),
      description: z.string().describe('Brief note on what this shipment contains, e.g. the deal name.'),
      insured_value: z.number().min(200).max(1500).optional().describe('Declared insurance value in USD, $200-$1500. Omit to skip insurance.'),
    },
  }, async ({ cashout, tracking_codes: trackingCodes, description, insured_value: insuredValue }) => {
    try {
      const conn = await resolveConnection(userId, cashout);
      await requireCashoutWrites(apiKeyId);
      const result = await cashoutCommits.submitTracking(userId, conn.id, { trackingCodes, description, insuredValue });
      await logWrite(userId, apiKeyId, 'submit_cashout_tracking', { cashout: cashoutName(conn), tracking_codes: trackingCodes });
      return jsonResult({ received_tracking_codes: result?.received_tracking_codes || [] });
    } catch (err) {
      return errorResult(err.message || 'Failed to submit tracking');
    }
  });

  server.registerTool('list_cashout_tracking_submissions', {
    description: 'List tracking numbers previously submitted to a cashout, newest first. This is the provider\'s own record, not ours -- it has no link back to which commitment or purchase each one was for.',
    inputSchema: {
      cashout: z.string().optional().describe('Which connected cashout. Omit when only one is connected.'),
      limit: z.number().int().min(1).max(100).optional(),
      offset: z.number().int().min(0).optional(),
    },
  }, async ({ cashout, limit, offset }) => {
    try {
      const conn = await resolveConnection(userId, cashout);
      const result = await cashoutCommits.listTrackingSubmissions(userId, conn.id, { limit, offset });
      return jsonResult({ tracking_numbers: result?.tracking_numbers || [], total: result?.total ?? 0 });
    } catch (err) {
      return errorResult(err.message || 'Failed to list tracking submissions');
    }
  });

  // The cashout group (a Cashout platform) the sale goes to: the one named,
  // else the connection's linked one (null here), else the one whose name
  // matches the cashout's, the same preselect the Log Purchase form uses.
  const nameKey = (name) => String(name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  async function cashoutGroupFor(conn, wanted) {
    const groups = await prisma.platform.findMany({ where: { user_id: userId, type: 'Cashout' }, select: { id: true, name: true } });
    const listed = groups.map((g) => g.name).join(', ') || '(none yet: add one with add_platform, type Cashout)';
    if (wanted && wanted.trim()) {
      const match = groups.find((g) => g.id === wanted.trim()) || groups.find((g) => nameKey(g.name) === nameKey(wanted));
      if (!match) throw Object.assign(new Error(`No cashout group named "${wanted}". Cashout groups: ${listed}`), { toolError: true });
      return match;
    }
    if (conn.platformId) return null;
    for (const key of [conn.displayName, conn.provider].map(nameKey).filter(Boolean)) {
      const match = groups.find((g) => nameKey(g.name) === key);
      if (match) return match;
    }
    throw Object.assign(new Error(`${cashoutName(conn)} has no cashout group linked, so pass cashout_group: the group this sale goes to. Cashout groups: ${listed}. Nothing was saved or sent.`), { toolError: true });
  }

  const connectionOf = (conn) => ({ displayName: conn.displayName ?? conn.display_name, provider: conn.provider });

  server.registerTool('log_cashout_purchase', {
    description: 'Log a cashout item you bought: records the purchase and its sale to the cashout together (the same combined write as Log Purchase on the Cashout page). '
      + 'PAUSED FOR EB: committing to EB from the app is paused for now, so for EB this only records the purchase and sale (with the tracking number on the sale when given), creates no commitment and sends nothing to EB; the result has recordedOnly: true. The user commits and sends tracking on the EB site itself. LA and Points4Days were always recorded only. The two modes below apply only to a cashout whose committing is not paused. '
      + 'Two modes, picked by tracking_codes. '
      + 'WITH tracking_codes (it has shipped): commits to the deal line item with the provider, submits the tracking, then records the purchase and sale. If the commit itself is refused (deal closed, over the limit), nothing is written at all. If only the tracking submission fails, everything is still saved and tracking_error says why (retry with submit_cashout_tracking). '
      + 'WITHOUT tracking_codes (bought, not shipped yet): records the purchase and sale plus a "pending" commitment (see list_cashout_commitments), and sends nothing to the provider. Once it ships, call commit_cashout_purchase with that commitment_id and the tracking number. '
      + 'Buying more of an item already committed is allowed: the purchase and sale are their own records and, once it has tracking, the existing commitment is raised by this quantity; if the provider refuses that raise, they stay saved and pending, and not_committed says why (contact the cashout). '
      + 'order_number is stored on the purchase; the same order_number for the same deal_id + item_id is refused as a duplicate, naming the purchase it was already logged as. '
      + 'activity_id undoes the purchase, sale and pending commitment with undo_activity; a commitment already made with the provider is only unlinked by an undo (withdraw it with delete_cashout_commitment).',
    inputSchema: {
      cashout: z.string().optional().describe('Which connected cashout. Omit when only one is connected.'),
      deal_id: z.string().describe('The deal id from list_cashout_deals.'),
      item_id: z.string().describe('The item_id from that deal\'s items[].'),
      cashout_group: z.string().optional().describe('Which cashout group (a Cashout platform, by name or id) the sale goes to. Only needed when the cashout connection has no group linked and no group shares its name; the error then lists your groups. Overrides the linked group when given.'),
      deal_name: z.string().optional().describe('For your own purchase record and the tracking description; defaults to a generic label if omitted.'),
      item_name: z.string().optional().describe('Defaults to deal_name if omitted.'),
      quantity: z.number().int().min(1),
      tracking_codes: z.array(z.string()).optional().describe('Tracking numbers, 24 characters or fewer each. Give them only once the item has shipped: they commit to the cashout now. Omit (or pass []) to log it as pending and commit later with commit_cashout_purchase.'),
      order_number: z.string().max(100).optional().describe('The store\'s order number. Saved on the purchase and used to refuse logging the same order for the same deal item twice. Required when the store is Amazon and the user has email automation reading Amazon (3-7-7 digits, e.g. 111-1234567-1234567, from Your Orders > order details); the call is refused without it.'),
      insured_value: z.number().min(200).max(1500).optional().describe('Only used when tracking is sent now.'),
      store: z.string().describe('Where you actually bought it (an existing Vendor by name, case-insensitive).'),
      account: z.string().optional().describe('Optional: which of your saved accounts at that store you bought on -- name, username, email or id from list_store_accounts.'),
      payment_method: z.string().describe('Which saved payment method you used (by name).'),
      unit_cost: z.number().min(0).describe('What you actually paid per unit, including any coupon.'),
      tax_exempt: z.boolean().optional().describe('Default false.'),
      sales_tax: z.number().min(0).optional().describe('Total sales tax paid, default 0.'),
      cashback_rate: z.number().min(0).optional(),
      cashback_earned: z.number().min(0).optional(),
      unit_payout: z.number().min(0).describe('What the cashout will pay per unit -- the payout of the item bought (items[].payout from get_cashout_deal; an EB deal\'s items can pay differently). A pending purchase is repriced to the provider\'s payout when it is committed.'),
      purchase_date: z.string().optional().describe('YYYY-MM-DD, defaults to today.'),
      sale_date: z.string().optional().describe('YYYY-MM-DD, defaults to purchase_date.'),
      not_charged_yet: NOT_CHARGED_YET,
      card_charged_date: CARD_CHARGED_DATE,
    },
  }, async ({
    cashout, deal_id, item_id, cashout_group: cashoutGroup, deal_name, item_name, quantity, tracking_codes: trackingCodes, order_number: orderNumber, insured_value: insuredValue,
    store, account, payment_method, unit_cost: unitCost, tax_exempt: taxExempt, sales_tax: salesTax,
    cashback_rate: cashbackRate, cashback_earned: cashbackEarned, unit_payout: unitPayout, purchase_date: purchaseDate, sale_date: saleDate,
    not_charged_yet: notChargedYet, card_charged_date: cardChargedDate,
  }) => {
    try {
      const conn = await resolveConnection(userId, cashout);
      const firstTracking = (trackingCodes || []).map((code) => String(code || '').trim()).find(Boolean);
      await newCharge(payment_method, { purchase_date: purchaseDate, tracking_number: firstTracking }, { not_charged_yet: notChargedYet, card_charged_date: cardChargedDate });
      const wantsAccount = Boolean(account && account.trim());
      const vendor = wantsAccount ? await findExistingStore(userId, store) : await findOrCreateVendor(userId, store);
      const storeAccount = wantsAccount ? await findStoreAccount(userId, vendor, account) : null;
      const paymentMethod = await findPaymentMethod(userId, payment_method);
      const group = await cashoutGroupFor(conn, cashoutGroup);
      const sendsNow = (trackingCodes || []).some((code) => String(code || '').trim());
      // Without tracking nothing goes to the cashout, so the key needs no
      // cashout-write permission for it.
      if (sendsNow) await requireCashoutWrites(apiKeyId);
      const result = await logPurchase(userId, {
        connectionId: conn.id, dealId: deal_id, itemId: item_id, dealName: deal_name, itemName: item_name,
        quantity, trackingCodes, insuredValue, orderNumber,
        vendorId: vendor.id, accountId: storeAccount ? storeAccount.id : null, paymentMethodId: paymentMethod.id, unitCost, taxExempt, salesTax,
        cashbackRate, cashbackEarned, purchaseDate, unitPayout, saleDate, notChargedYet, cardChargedDate,
        platformId: group ? group.id : undefined,
        activitySource: 'assistant',
      });
      await logWrite(userId, apiKeyId, 'log_cashout_purchase', { cashout: cashoutName(conn), deal_id, item_id, cashout_group: cashoutGroup, quantity, tracking_codes: trackingCodes, order_number: orderNumber, store, account, not_charged_yet: notChargedYet, card_charged_date: cardChargedDate });
      const status = result.commitment?.status || null;
      // Something went to the cashout: a log-only entry, like the website's.
      const event = status === 'active'
        ? await logCashout(userId, 'log_purchase', result.commitment, { name: result.inventory.product_name, quantity })
        : null;
      return jsonResult({
        // committed: sent to the cashout; pending: logged, commit later with
        // commit_cashout_purchase; recorded: a cashout this app can't commit to.
        mode: status === 'active' ? 'committed' : status ? 'pending' : 'recorded',
        activity_id: result.activity?.id ?? null,
        commit_activity_id: event?.id ?? null,
        tracking_submitted: result.trackingSubmitted,
        tracking_error: result.trackingError,
        commitment: result.commitment ? presentCommitment({ ...result.commitment, connection: conn }) : null,
        purchase_id: result.inventory.id,
        ...chargeJson(result.inventory),
        order_number: result.inventory.order_number ?? null,
        account: storeAccount ? storeAccount.name : null,
        // Bought more of an item already committed: the commitment's new total.
        added_to_commitment: result.addedTo ?? null,
        // Saved, but the provider refused to commit it (e.g. limit reached).
        not_committed: result.commitError || null,
        sale_id: result.sale.id,
        cashout_group: group ? group.name : (conn.platformName || null),
      });
    } catch (err) {
      return errorResult(err.message || 'Failed to log this purchase');
    }
  });

  server.registerTool('commit_cashout_purchase', {
    description: 'PAUSED FOR EB: committing to EB from the app is paused for now, so for an EB purchase this refuses and nothing is sent; the user commits on the EB site itself. '
      + 'Commit a purchase that log_cashout_purchase saved as pending (logged without tracking), now that it has shipped: puts the first tracking number on its sale, commits to the deal item with the cashout at the cashout\'s payout right now (the sale is repriced if it changed), and submits the tracking. Moves the commitment from "pending" to "active". '
      + 'If the cashout refuses (deal closed, over the limit), the purchase, sale and tracking number stay saved, the commitment stays pending, and committed: false with commit_error says why -- try again later, or contact the cashout. If the cashout did not answer, the result is an error saying so: check list_cashout_commitments before trying again. '
      + 'A purchase marked not_charged_yet becomes charged, today or on card_charged_date. activity_id is the tracking-number edit on the sale (undoable); commit_activity_id is the log-only entry for the commit, which undo can\'t take back (use delete_cashout_commitment).',
    inputSchema: {
      commitment_id: z.string().optional().describe('The pending commitment\'s id (log_cashout_purchase\'s commitment.id, or list_cashout_commitments with status "pending"). Pass this or purchase_id.'),
      purchase_id: z.string().optional().describe('Or the purchase_id log_cashout_purchase returned.'),
      tracking_codes: z.array(z.string()).min(1).describe('Tracking numbers, 24 characters or fewer each. The first goes on the sale; all are sent to the cashout.'),
      insured_value: z.number().min(200).max(1500).optional().describe('Declared insurance value in USD, $200-$1500. Omit to skip insurance.'),
      card_charged_date: CARD_CHARGED_DATE,
    },
  }, async ({ commitment_id, purchase_id, tracking_codes: trackingCodes, insured_value: insuredValue, card_charged_date: cardChargedDate }) => {
    try {
      if (Boolean(commitment_id) === Boolean(purchase_id)) return errorResult('Pass commitment_id or purchase_id (one of them).');
      // Checked before anything is saved or sent.
      const codes = cashoutCommits.cleanTrackingCodes(trackingCodes);
      cashoutCommits.cleanInsuredValue(insuredValue);
      let record;
      if (commitment_id) {
        record = await prisma.cashoutCommitment.findFirst({ where: { id: commitment_id, user_id: userId }, include: { connection: { select: { provider: true, display_name: true } } } });
      } else {
        const sales = await prisma.sales.findMany({ where: { inventory_id: purchase_id, inventory: { user_id: userId } }, select: { id: true } });
        const rows = sales.length
          ? await prisma.cashoutCommitment.findMany({ where: { user_id: userId, sale_id: { in: sales.map((x) => x.id) } }, include: { connection: { select: { provider: true, display_name: true } } } })
          : [];
        record = rows.find((r) => r.status === 'pending' || r.status === 'committing') || rows[0];
      }
      if (!record) return errorResult('No cashout commitment found for that id. Pending purchases are listed by list_cashout_commitments with status "pending".');
      if (record.status === 'active') return errorResult('This purchase is already committed. To send another tracking number, use submit_cashout_tracking.');
      if (record.status === 'withdrawn') return errorResult('This commitment was withdrawn. Log the purchase again to commit it.');
      if (!record.sale_id) return errorResult('The sale for this purchase was deleted, so there is nothing to commit.');
      await requireCashoutWrites(apiKeyId);

      // The tracking number goes on the sale first, the same edit update_sale
      // makes; the commit reads it from there.
      const saleId = record.sale_id;
      const { activity } = await prisma.$transaction(async (tx) => track(tx, {
        action: 'edit', recordType: 'sale', recordId: saleId,
        refs: (t) => saleRefs(t, saleId),
      }, async () => {
        const existing = await tx.sales.findUnique({ where: { id: saleId } });
        // It ships now, so a purchase marked not charged yet is charged: on the
        // day given, else today (the Activity log's own step does that).
        if (cardChargedDate) {
          const purchase = await tx.inventory.findUnique({ where: { id: existing.inventory_id } });
          await tx.inventory.update({ where: { id: purchase.id }, data: await chargeChange(tx, userId, purchase, {}, { card_charged_date: cardChargedDate }) });
        }
        if (existing.tracking_number === codes[0]) return existing;
        const data = { ...trackingGateAndAdvance('sale', existing, codes[0], false), tracking_number: codes[0] };
        const changes = [{ field: 'tracking_number', oldValue: existing.tracking_number, newValue: codes[0] }];
        if (data.workflow_status) changes.push({ field: 'workflow_status', oldValue: existing.workflow_status, newValue: data.workflow_status });
        await tx.sales.update({ where: { id: saleId }, data });
        await recordChanges(tx, userId, 'Sales', saleId, changes);
        return tx.sales.findUnique({ where: { id: saleId } });
      }));
      await logWrite(userId, apiKeyId, 'commit_cashout_purchase', { commitment_id: record.id, tracking_codes: codes, insured_value: insuredValue, card_charged_date: cardChargedDate });

      const conn = connectionOf(record.connection);
      let done;
      try {
        done = await pendingCommit.commitPending(userId, record.id, { insuredValue, extraTrackingCodes: codes.slice(1) });
      } catch (err) {
        // No answer from the cashout: it may have gone through.
        if (err.ambiguous) return errorResult(err.message);
        const kept = await prisma.cashoutCommitment.findFirst({ where: { id: record.id } });
        return jsonResult({
          committed: false,
          commit_error: kept?.commit_error || err.message,
          commitment: kept ? presentCommitment({ ...kept, connection: conn }) : null,
          sale_id: saleId,
          activity_id: activity?.id ?? null,
          commit_activity_id: null,
        });
      }
      const event = await logCashout(userId, 'commit', done.commitment);
      return jsonResult({
        committed: true,
        commit_error: null,
        commitment: presentCommitment({ ...done.commitment, connection: conn }),
        sale_id: saleId,
        tracking_submitted: done.trackingSubmitted,
        // The user turned off "Send tracking" for this purchase: none was sent.
        tracking_skipped: done.trackingSkipped,
        tracking_error: done.trackingError,
        payout: done.payout,
        // Set when the cashout's payout had changed since it was logged.
        previous_payout: done.previousPayout,
        added_to_commitment: done.raisedTo ?? null,
        activity_id: activity?.id ?? null,
        commit_activity_id: event?.id ?? null,
      });
    } catch (err) {
      return errorResult(err.message || 'Failed to commit this purchase');
    }
  });

  return server;
}

router.post('/', async (req, res) => {
  await aiGuideReady;
  // The auth middleware already loaded the key; look it up only if it didn't.
  let guideVersion = req.apiKeyGuideVersion;
  if (guideVersion === undefined && req.apiKeyId) {
    const key = await prisma.apiKey.findFirst({ where: { id: req.apiKeyId, user_id: req.user.id } }).catch(() => null);
    guideVersion = key?.ai_guide_version ?? null;
  }
  const server = buildServer(req.user.id, req.apiKeyId, guideVersion ?? null);
  try {
    // enableJsonResponse: none of these tools stream partial results or
    // server notifications mid-call, so a single JSON response per request
    // is simpler for clients than SSE.
    const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
    res.on('close', () => {
      transport.close();
      server.close();
    });
  } catch (err) {
    console.error('[mcp] request failed:', err);
    require('../services/errorReports').recordServerError(err, req);
    if (!res.headersSent) {
      res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal server error' }, id: null });
    }
  }
});

// Stateless mode has no server-initiated stream and no session to terminate.
router.get('/', (req, res) => {
  res.status(405).json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed.' }, id: null });
});
router.delete('/', (req, res) => {
  res.status(405).json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed.' }, id: null });
});

module.exports = router;
