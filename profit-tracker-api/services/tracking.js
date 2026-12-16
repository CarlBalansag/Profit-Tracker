const ups = require('./carriers/ups');
const fedex = require('./carriers/fedex');
const usps = require('./carriers/usps');
const statusTransitions = require('./statusTransitions');
const activityLog = require('./activityLog');
const { isDeliveryReverted } = require('./deliveryRevert');

// Carrier lookups can cost money once real credentials are configured, so
// checks are capped per user regardless of which item/side they're for.
const TRACK_LIMIT = 10;
const TRACK_WINDOW_MS = 60 * 60 * 1000;

// Reuses the generic durable rate-limit bucket already used for auth attempts
// (profit-tracker-api/routes/firebaseAuth.js) — a plain key/count/expiry row, namespaced
// here so it doesn't collide with the hashed auth-attempt keys.
async function checkTrackingRateLimit(prisma, userId) {
  const now = Date.now();
  const windowIndex = Math.floor(now / TRACK_WINDOW_MS);
  const key = `track:${userId}:${windowIndex}`;
  const expires_at = new Date((windowIndex + 1) * TRACK_WINDOW_MS);
  await prisma.authAttemptBucket.deleteMany({ where: { expires_at: { lt: new Date(now) } } });
  const bucket = await prisma.authAttemptBucket.upsert({
    where: { key },
    create: { key, expires_at },
    update: { count: { increment: 1 } },
  });
  const remaining = Math.max(0, TRACK_LIMIT - bucket.count);
  if (bucket.count > TRACK_LIMIT) {
    return { allowed: false, remaining: 0, resetAt: expires_at, retryAfterSeconds: Math.ceil((expires_at.getTime() - now) / 1000) };
  }
  return { allowed: true, remaining, resetAt: expires_at };
}

// Kept in sync with the client-side chip detector in
// profit-tracker-app/src/utils/carrier.js — this copy is the source of truth for
// which carrier's API gets called.
function detectCarrier(trackingNumber) {
  if (!trackingNumber) return null;
  const tn = trackingNumber.trim();
  if (/^TBA[0-9]+$/i.test(tn)) return 'Amazon';
  if (/^1Z[0-9A-Z]{16}$/i.test(tn)) return 'UPS';
  // USPS's numeric prefixes are checked before FedEx's generic digit-count
  // rule below, since e.g. a 22-digit "94..." number matches both patterns.
  if (/^(94|93|92|95)[0-9]{18,20}$/.test(tn)) return 'USPS';
  if (/^(70|14|23|03)[0-9]{14}$/.test(tn)) return 'USPS';
  if (/^[A-Z]{2}[0-9]{9}[A-Z]{2}$/.test(tn)) return 'USPS';
  if (/^[0-9]{12}$/.test(tn) || /^[0-9]{15}$/.test(tn) || /^[0-9]{20}$/.test(tn) || /^[0-9]{22}$/.test(tn)) return 'FedEx';
  if (/^JD[0-9A-Z]+$/i.test(tn)) return 'DHL';
  if (/^[0-9]{10}$/.test(tn)) return 'DHL';
  if (/^C[0-9]{14}$/.test(tn)) return 'OnTrac';
  return null;
}

const LIVE_CARRIERS = {
  UPS: ups,
  FedEx: fedex,
  USPS: usps,
};

// Calls the matching carrier API and returns a normalized tracking_info shape.
// Never throws — carrier/API failures are represented as trackable: false so
// callers can always persist the result and show something useful.
// `clients` is injectable so tests can substitute fake carrier clients.
async function refreshTracking(trackingNumber, clients = LIVE_CARRIERS) {
  const checkedAt = new Date().toISOString();
  const carrier = detectCarrier(trackingNumber);

  if (!carrier) return { carrier: null, trackable: false, reason: 'unrecognized', checkedAt };

  const client = clients[carrier];
  if (!client) return { carrier, trackable: false, reason: 'not_configured', checkedAt };
  if (!client.isConfigured()) return { carrier, trackable: false, reason: 'not_configured', checkedAt };

  try {
    const { status, events, deliveredAt, estimatedDelivery } = await client.trackByNumber(trackingNumber);
    return { carrier, trackable: true, status, events, deliveredAt, estimatedDelivery, checkedAt };
  } catch (err) {
    if (err.restricted) return { carrier, trackable: false, reason: 'restricted', checkedAt };
    // The carrier asked us to slow down: say so, with how long if it told us.
    if (err.status === 429) {
      console.warn(`[tracking] ${carrier} rate limited, retry after ${Number(err.retryAfter) || 'unknown'} seconds`);
      return { carrier, trackable: false, reason: 'rate_limited', retryAfterSeconds: Number(err.retryAfter) || null, checkedAt };
    }
    // Logged (not just swallowed into the generic "error" reason) so a real
    // failure — bad credentials, sandbox-vs-production mismatch, carrier
    // outage — is diagnosable from server logs instead of a dead end.
    console.error(`[tracking] ${carrier} lookup failed:`, err.status ? `HTTP ${err.status} —` : '', err.message);
    return { carrier, trackable: false, reason: 'error', checkedAt };
  }
}

// The normalized "it arrived" value every carrier client maps its own wording
// onto (services/carriers/*.js normalizeStatus).
const DELIVERED_STATUS = 'Delivered';

/**
 * One carrier request per physical package.
 *
 * Several Inventory and/or Sales rows owned by the same user can legitimately
 * share one tracking number -- one inbound box holding several purchases, or an
 * outbound package relabelled onto a sale. The plan requires a manual check to
 * spend one carrier request for the package, not one per row, so this checks
 * once and writes the normalized result to every matching row inside a single
 * transaction: a partial failure must not leave one row holding a carrier
 * result the others never got.
 *
 * A purchase shipped straight to a cash-out (droppedAtCashout) is never put
 * On Hand by a delivery; its cash-out sale still moves to Delivered to Provider.
 *
 * Rows the carrier reports delivered also take their mark_delivered transition
 * in the same transaction. That is gated by statusTransitions.SYSTEM_ACTION_FROM,
 * so a repeated or late check is idempotent and can never move a row backward,
 * and a carrier error or unknown status changes no business status at all.
 *
 * The legacy `status` column is deliberately not touched here: a manual carrier
 * check does not advance it today either, and no live screen reads the new
 * columns yet, so this adds the new-column advance without changing what any
 * current screen shows.
 *
 * `clients` is passed straight through to refreshTracking for tests.
 */
// Purchases whose package went straight to a cash-out, not to the user, so
// "delivered" must not put them On Hand (their cash-out sale is what was
// delivered). Same rule as the email automation: a cash-out sale on the
// purchase carries this tracking number, or the store's order email for
// this tracking number ships to another state than the user's home state.
const stateOf = (shipTo) => (String(shipTo || '').match(/,\s*([A-Z]{2})$/) || [])[1] || null;
async function droppedAtCashout(prisma, userId, trackingNumber, inventoryRows, saleRows) {
  const ids = new Set(saleRows.filter((s) => s.workflow_type === 'CASHOUT').map((s) => s.inventory_id));
  if (ids.size === inventoryRows.length || !prisma.emailOrder) return ids;
  const { getSettings } = require('./email/settings');
  const { homeState } = await getSettings(prisma, userId);
  if (!homeState) return ids;
  const orders = await prisma.emailOrder.findMany({
    where: { user_id: userId, tracking_numbers: { has: trackingNumber }, ship_to: { not: null } },
    select: { ship_to: true },
  });
  if (orders.some((o) => stateOf(o.ship_to) && stateOf(o.ship_to) !== homeState)) {
    for (const row of inventoryRows) ids.add(row.id);
  }
  return ids;
}

// A sale shipped in several boxes: every box beyond the first has been
// delivered (per its last check). A sale with one box always passes.
function extraBoxesDelivered(sale) {
  const extras = sale.extra_tracking_numbers || [];
  const info = sale.extra_tracking_info || {};
  return extras.every((n) => info[n]?.trackable && info[n]?.status === DELIVERED_STATUS);
}

// Checks each extra box of a sale with the carrier and stores the result on
// every sale of this user shipped with the same first box (the items of one
// sale share their boxes).
// Only stores box results; it moves nothing, so there is no source to log.
async function refreshExtraBoxes(prisma, userId, sale, clients) {
  const info = { ...(sale.extra_tracking_info || {}) };
  for (const n of sale.extra_tracking_numbers || []) {
    info[n] = clients ? await refreshTracking(n, clients) : await refreshTracking(n);
  }
  await prisma.sales.updateMany({
    where: { tracking_number: sale.tracking_number, inventory: { user_id: userId } },
    data: { extra_tracking_info: info },
  });
  return info;
}

// Checks one extra box of a sale on its own (the box's own Check Status).
// The result goes on every sale of this user shipped with the same first box,
// each keeping its other boxes' results. When that box was the last one not
// yet delivered and the first box's last check said Delivered, the sale is
// marked delivered too, same as the full check does.
async function refreshOneExtraBox({ prisma, userId, sale, boxNumber, clients, source = 'web' }) {
  const result = clients ? await refreshTracking(boxNumber, clients) : await refreshTracking(boxNumber);
  const saleRows = await prisma.sales.findMany({
    where: { tracking_number: sale.tracking_number, inventory: { user_id: userId } },
  });
  return prisma.$transaction(async (tx) => {
    const updated = { box_info: result, sales: [], advanced: [] };
    for (const row of saleRows) {
      const extra_tracking_info = { ...(row.extra_tracking_info || {}), [boxNumber]: result };
      await tx.sales.update({ where: { id: row.id }, data: { extra_tracking_info } });
      let record = { ...row, extra_tracking_info };
      const firstDelivered = Boolean(row.tracking_info?.trackable) && row.tracking_info?.status === DELIVERED_STATUS;
      const eligible = statusTransitions.SYSTEM_ACTION_FROM.sale.mark_delivered.includes(row.workflow_status)
        && !(source !== 'web' && isDeliveryReverted('sale', row));
      if (firstDelivered && eligible && extraBoxesDelivered(record)) {
        const deliveredAt = result.deliveredAt || result.checkedAt;
        const done = await statusTransitions.applyTransition(
          tx, 'sale', row, 'mark_delivered', { delivered_at: deliveredAt, user_id: userId },
        );
        await activityLog.logStatus(tx, userId, 'sale', row, done, {
          source,
          extra: { reason: { kind: 'carrier', carrier: result.carrier ?? null, tracking_number: boxNumber, carrier_status: result.status ?? null, delivered_at: deliveredAt } },
        });
        record = { ...done.record, extra_tracking_info };
        updated.advanced.push({ kind: 'sale', id: row.id, from: done.from, to: done.to });
      }
      updated.sales.push(record);
    }
    return updated;
  });
}

// `trackingInfo` (an answer already fetched, e.g. by the noon check) is used
// instead of a lookup. `source` is who asked: 'web' for a press of Check Status,
// 'carrier' for the background check. Automatic sources leave a record whose
// delivery the user reverted (isDeliveryReverted) alone: it still gets the new
// tracking_info but is not moved. Each move is logged in Activity in the same
// transaction, so it shows up with an Undo.
async function refreshSharedTracking({ prisma, userId, trackingNumber, clients, source = 'web', trackingInfo }) {
  // Every row of either kind that this one carrier request answers for.
  const [inventoryRows, saleRows] = await Promise.all([
    prisma.inventory.findMany({ where: { user_id: userId, tracking_number: trackingNumber } }),
    prisma.sales.findMany({ where: { tracking_number: trackingNumber, inventory: { user_id: userId } } }),
  ]);

  const tracking_info = trackingInfo
    || (clients ? await refreshTracking(trackingNumber, clients) : await refreshTracking(trackingNumber));

  const delivered = Boolean(tracking_info.trackable) && tracking_info.status === DELIVERED_STATUS;
  const deliveredAt = delivered ? (tracking_info.deliveredAt || tracking_info.checkedAt) : null;
  const toCashout = delivered && inventoryRows.length
    ? await droppedAtCashout(prisma, userId, trackingNumber, inventoryRows, saleRows)
    : new Set();

  return prisma.$transaction(async (tx) => {
    const updated = { tracking_info, inventory: [], sales: [], advanced: [] };
    const kinds = [
      { kind: 'inventory', rows: inventoryRows, model: tx.inventory, statusField: 'receiving_status', bucket: 'inventory' },
      { kind: 'sale', rows: saleRows, model: tx.sales, statusField: 'workflow_status', bucket: 'sales' },
    ];

    for (const { kind, rows, model, statusField, bucket } of kinds) {
      for (const row of rows) {
        await model.update({ where: { id: row.id }, data: { tracking_info } });
        let record = { ...row, tracking_info };
        const eligible = statusTransitions.SYSTEM_ACTION_FROM[kind].mark_delivered.includes(row[statusField])
          && !(kind === 'inventory' && toCashout.has(row.id))
          && !(kind === 'inventory' && source !== 'web' && row.cancelled_at)
          && !(kind === 'sale' && !extraBoxesDelivered(row))
          && !(source !== 'web' && isDeliveryReverted(kind, row));
        if (delivered && eligible) {
          const result = await statusTransitions.applyTransition(
            tx, kind, row, 'mark_delivered', { delivered_at: deliveredAt, user_id: userId },
          );
          await activityLog.logStatus(tx, userId, kind, row, result, {
            source,
            extra: { reason: { kind: 'carrier', carrier: tracking_info.carrier ?? null, tracking_number: trackingNumber, carrier_status: tracking_info.status ?? null, delivered_at: deliveredAt } },
          });
          record = { ...result.record, tracking_info };
          updated.advanced.push({ kind, id: row.id, from: result.from, to: result.to });
        }
        updated[bucket].push(record);
      }
    }
    return updated;
  });
}

module.exports = { detectCarrier, refreshTracking, checkTrackingRateLimit, refreshSharedTracking, refreshExtraBoxes, refreshOneExtraBox, extraBoxesDelivered, LIVE_CARRIERS };
