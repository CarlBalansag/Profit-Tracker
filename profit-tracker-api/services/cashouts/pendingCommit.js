// Committing a purchase that Log Purchase saved before it shipped.
//
// Log Purchase with no tracking number writes the purchase and sale plus a
// "pending" CashoutCommitment row, and sends nothing to the provider. Once the
// sale gets a tracking number (Statuses, Shipping, an edit), the app asks
// whether to commit now. That confirm is the only thing that calls the
// provider: adding tracking never commits on its own.
//
// The commit uses the provider's payout at that moment, not the one from when
// the purchase was logged, and the sale's price follows it. If the deal has
// closed, nothing is committed and the row stays pending.
//
// Buying more of an item already committed: the provider keeps one commitment
// per item, so the first purchase to be committed creates it and each later
// one raises it by its own quantity. If the provider refuses (limit reached,
// deal closed), the purchase stays logged and pending, with a note saying so
// (commit_error) -- it can be tried again later.
//
// Two switches per purchase, both on unless turned off in Commitments:
//   auto_commit off -- the user already committed on the cashout's own
//     site. Adding tracking marks the purchase committed here (linked to the
//     cashout's commitment for the item when it can be found) and commits
//     nothing.
//   send_tracking off -- the tracking number is never sent to the cashout,
//     on commit or afterwards.
const prisma = require('../../prisma');
const {
  connectionAndAdapter, commitWithProvider, findProviderCommit, recoverStuck, sendNewTracking,
  cleanTrackingCode, cleanInsuredValue, cleanQuantity,
  activeGroupFor, withItemLock, setProviderQuantity, refusedNote, isRefusal,
} = require('./commits');
const { fetchConnectionDeals, COMMIT_CHECK_MAX_AGE_MS } = require('./service');
const { dealClosedReason } = require('./dealEnds');
const { itemPrices } = require('./dealPresenter');
const { dealDetails } = require('./dealDetails');
const { appCommitsPaused } = require('./appCommits');
const { CONNECTION_NAME_SELECT } = require('./connectionSelect');

const fail = (status, message) => Object.assign(new Error(message), { status });

async function loadPending(userId, commitmentId) {
  const record = await prisma.cashoutCommitment.findFirst({
    where: { id: commitmentId, user_id: userId },
    // The store account the purchase was bought on, for the commit prompt.
    include: { connection: { select: CONNECTION_NAME_SELECT }, sale: { include: { inventory: { include: { account: { select: { name: true } } } } } } },
  });
  if (!record) throw fail(404, 'Commitment not found or access denied');
  return record;
}

// The deal and item as the provider lists them now, or why they can't be used.
async function currentOffer(userId, record) {
  let deals;
  let isStale;
  let warning;
  try {
    ({ deals, isStale, warning } = await fetchConnectionDeals(userId, record.connection_id, { maxAgeMs: COMMIT_CHECK_MAX_AGE_MS }));
  } catch (err) {
    return { available: false, reason: `Couldn't load today's deals: ${err.message}` };
  }
  if (isStale) return { available: false, reason: `Couldn't load today's deals${warning ? `: ${warning}` : '.'}` };
  const deal = (deals || []).find((d) => String(d.id) === record.external_deal_id);
  const item = deal?.items?.find((i) => String(i.id) === record.external_item_id);
  if (!deal || !item) return { available: false, reason: 'This deal is no longer listed.' };
  const closed = dealClosedReason(deal);
  if (closed) return { available: false, reason: closed, deal, item };
  if (item.remainingPercentage === 0) return { available: false, reason: 'This item is full.', deal, item };
  // The item's own payout: EB can pay each of a deal's items differently.
  return { available: true, deal, item, payout: itemPrices(deal, item).payout || null };
}

// For the confirm screen: what would be committed, at what payout.
async function previewPending(userId, commitmentId) {
  let record = await loadPending(userId, commitmentId);
  if (record.status === 'committing') {
    await recoverStuck(userId, record);
    record = await loadPending(userId, commitmentId);
  }
  if (record.status !== 'pending') throw fail(409, 'This purchase has already been committed.');
  const offer = await currentOffer(userId, record);
  const group = await activeGroupFor(record.connection_id, record.external_item_id, { exceptId: record.id });
  return {
    id: record.id,
    // Already committed for this item: this purchase raises that commitment.
    adds_to: group ? { committed: group.total, new_total: group.total + record.quantity } : null,
    commit_error: record.commit_error || null,
    cashout: record.connection?.display_name || record.connection?.provider || 'the cashout',
    deal_name: offer.deal?.name || null,
    // EB's own name for the item it will commit to (it names the color), not
    // the purchase's product name, which can be edited.
    item_name: offer.item?.name || record.sale?.inventory?.product_name || null,
    quantity: record.quantity,
    account: record.sale?.inventory?.account?.name || null,
    tracking_number: record.sale?.tracking_number || null,
    send_tracking: record.send_tracking !== false,
    logged_payout: record.sale ? Number(record.sale.unit_price) : null,
    current_payout: offer.available ? offer.payout : null,
    available: offer.available,
    reason: offer.available ? null : offer.reason,
  };
}

// extraTrackingCodes: more numbers for the same purchase (the sale holds only
// one), sent right after the sale's own number once the commit went through.
async function commitPending(userId, commitmentId, { insuredValue, extraTrackingCodes = [] } = {}) {
  let record = await loadPending(userId, commitmentId);
  if (record.status === 'committing') {
    await recoverStuck(userId, record);
    record = await loadPending(userId, commitmentId);
  }
  if (record.status === 'committing') throw fail(409, 'This purchase is already being committed.');
  if (record.status !== 'pending') throw fail(409, 'This purchase has already been committed.');
  if (appCommitsPaused(record.connection?.provider)) {
    throw fail(409, `Committing to ${record.connection?.display_name || 'this cashout'} from the app is paused for now, so nothing was committed. Commit on their site, then use Mark committed.`);
  }
  if (record.auto_commit === false) {
    throw fail(409, `"Commit to ${record.connection?.display_name || 'the cashout'}" is turned off for this purchase, so nothing was committed. Turn it back on in Cashout > Commitments to commit it from here.`);
  }
  if (!record.sale) throw fail(409, 'The sale for this purchase was deleted, so there is nothing to commit.');
  if (!String(record.sale.tracking_number || '').trim()) throw fail(400, 'Add a tracking number to the sale before committing.');
  // Checked before anything is sent.
  const tracking = cleanTrackingCode(record.sale.tracking_number);
  const insured = cleanInsuredValue(insuredValue);
  const quantity = cleanQuantity(record.quantity);
  const cashout = record.connection?.display_name || record.connection?.provider || 'The cashout';

  const offer = await currentOffer(userId, record);
  if (!offer.available) {
    // A closed or delisted deal is kept on the purchase as its reason; a
    // failed lookup isn't (it may just be a blip).
    if (offer.deal || /no longer listed/.test(offer.reason)) {
      await prisma.cashoutCommitment.update({
        where: { id: record.id },
        data: { commit_error: `${offer.reason} This purchase is logged but not committed. Contact ${cashout} about these units, or move the sale to another cashout.` },
      });
    }
    throw fail(409, `${offer.reason} Nothing was committed; the sale stays marked not committed.`);
  }

  const ctx = await connectionAndAdapter(userId, record.connection_id);

  return withItemLock(record.connection_id, record.external_item_id, async () => {
    // Claim the row first, so a double click or a second tab can't commit twice.
    // updated_at is set so a crash mid-way can be told apart from a slow commit.
    const claim = await prisma.cashoutCommitment.updateMany({
      where: { id: record.id, user_id: userId, status: 'pending' },
      data: { status: 'committing', updated_at: new Date() },
    });
    if (claim.count !== 1) throw fail(409, 'This purchase is already being committed.');

    const group = await activeGroupFor(record.connection_id, record.external_item_id, { exceptId: record.id });
    let externalId;
    let ownQuantity = quantity;
    try {
      if (group) {
        // Raise the item's commitment by this purchase's units.
        await setProviderQuantity(userId, ctx, {
          externalId: group.externalId, total: group.total + quantity, commitmentId: record.id, action: 'raise',
        });
        externalId = group.externalId;
      } else {
        const { preview } = await commitWithProvider(userId, ctx, {
          dealId: record.external_deal_id, itemId: record.external_item_id, quantity, commitmentId: record.id,
        });
        externalId = preview.id;
        ownQuantity = preview.quantity ?? quantity;
      }
    } catch (err) {
      // No answer from the provider: the row stays "committing" (so nothing can
      // send it twice) until the provider is asked again and the row follows it.
      if (err.ambiguous) throw err;
      // The provider said no: kept as a pending purchase with the reason.
      const refused = err.refused || isRefusal(err);
      const note = refused ? refusedNote(cashout, quantity, err.message, { raise: Boolean(group) }) : null;
      await prisma.cashoutCommitment.update({
        where: { id: record.id },
        data: { status: 'pending', ...(note ? { commit_error: note } : {}) },
      });
      throw note ? Object.assign(fail(err.status || 409, note), { refused: true }) : err;
    }
    // The commitment is real on the provider's side from here, so it's saved
    // before anything else can fail. If this save fails, the row stays
    // "committing" and is settled from the provider's own record later.
    try {
      await prisma.cashoutCommitment.update({
        where: { id: record.id },
        data: {
          status: 'active', external_commitment_id: externalId, quantity: ownQuantity, commit_error: null,
          // The payout locked in now, and what the deal and item are.
          ...Object.fromEntries(Object.entries(dealDetails(offer.deal, offer.item)).filter(([, value]) => value)),
          ...(offer.payout ? { unit_payout: offer.payout } : {}),
        },
      });
    } catch (err) {
      throw fail(500, `${ctx.conn.display_name || 'The cashout'} accepted the commit, but saving it here failed (${err.message}). It will show as committed once the app checks with ${ctx.conn.display_name || 'the cashout'} again; don't commit it a second time.`);
    }

    let trackingSubmitted = false;
    let trackingShared = false;
    let trackingError = null;
    const trackingSkipped = record.send_tracking === false;
    if (!trackingSkipped) try {
      // Same box as an item already committed: its tracking is already with the
      // cashout, so it isn't sent a second time.
      const sent = await sendNewTracking(userId, ctx, {
        codes: [tracking],
        description: `${offer.deal.name || 'Cashout deal'} x${quantity}`,
        insuredValue: insured,
        commitmentId: record.id,
      });
      trackingShared = sent.shared.length > 0;
      trackingSubmitted = true;
    } catch (err) {
      trackingError = err.message;
    }

    const payoutChanged = Boolean(offer.payout) && Number(record.sale.unit_price) !== offer.payout;
    const saved = await prisma.$transaction(async (tx) => ({
      commitment: await tx.cashoutCommitment.update({
        where: { id: record.id },
        data: {
          tracking_codes: trackingSubmitted ? [tracking] : [],
          tracking_submitted_at: trackingSubmitted ? new Date() : null,
          tracking_error: trackingError,
        },
      }),
      sale: payoutChanged
        ? await tx.sales.update({ where: { id: record.sale.id }, data: { unit_price: offer.payout } })
        : await tx.sales.findUnique({ where: { id: record.sale.id } }),
    }));
    const { sale } = saved;
    let { commitment } = saved;

    const extras = (extraTrackingCodes || []).filter((code) => code && code !== tracking);
    if (trackingSubmitted && extras.length) {
      try {
        await sendNewTracking(userId, ctx, {
          codes: extras,
          description: `${offer.deal.name || 'Cashout deal'} x${quantity}`,
          insuredValue: insured,
          commitmentId: record.id,
        });
      } catch (err) {
        trackingError = err.message;
        await prisma.cashoutCommitment.update({ where: { id: record.id }, data: { tracking_error: trackingError } });
      }
      commitment = await prisma.cashoutCommitment.findFirst({ where: { id: record.id } });
    }

    return {
      commitment,
      sale,
      trackingSubmitted,
      // "Send tracking" is off for this purchase: nothing was sent.
      trackingSkipped,
      trackingShared,
      trackingError,
      payout: offer.payout,
      previousPayout: payoutChanged ? Number(record.sale.unit_price) : null,
      // Added to a commitment the item already had: its new total.
      raisedTo: group ? group.total + quantity : null,
    };
  });
}

// For the sale routes: the pending commitment to offer, when a sale has just
// been given a tracking number and is still waiting to be committed.
// With "Commit to <cashout>" off there's nothing to offer: the purchase is
// marked committed by the user instead, and the route's next check offers the
// tracking send (unless that's off too).
async function pendingForSale(saleId) {
  const record = await prisma.cashoutCommitment.findFirst({ where: { sale_id: saleId, status: 'pending' }, include: { connection: { select: CONNECTION_NAME_SELECT } } });
  if (!record) return null;
  if (record.auto_commit === false) {
    await markCommittedByUser(record);
    return null;
  }
  // Paused (appCommits.js): nothing to offer, the user commits on the cashout's site.
  if (appCommitsPaused(record.connection?.provider)) return null;
  return { commitment_id: record.id };
}

// The user committed this purchase on the cashout's own site. Marked active
// without anything sent there. It's linked to the cashout's commitment for
// the item when one can be found (the one other purchases here already
// share, or the cashout's own list), so withdrawing and lowering still reach
// it; otherwise it's kept unlinked.
async function markCommittedByUser(record) {
  return withItemLock(record.connection_id, record.external_item_id, async () => {
    const group = await activeGroupFor(record.connection_id, record.external_item_id, { exceptId: record.id });
    let externalId = group?.externalId || null;
    if (!externalId) {
      try {
        const ctx = await connectionAndAdapter(record.user_id, record.connection_id, { write: false });
        const found = await findProviderCommit(ctx.adapter, ctx.rawKey, { dealId: record.external_deal_id, itemId: record.external_item_id });
        if (found.known && found.commit) {
          const taken = await prisma.cashoutCommitment.findFirst({ where: { external_commitment_id: found.commit.id, status: 'active' } });
          if (!taken) externalId = found.commit.id;
        }
      } catch {
        // Couldn't ask the cashout: kept unlinked.
      }
    }
    await prisma.cashoutCommitment.updateMany({
      where: { id: record.id, status: 'pending' },
      data: { status: 'active', external_commitment_id: externalId, commit_error: null },
    });
    return prisma.cashoutCommitment.findFirst({ where: { id: record.id } });
  });
}

// Commitments' "Mark committed": a purchase with "Commit to <cashout>" off
// that already had its tracking number when the box was turned off.
async function markCommitted(userId, commitmentId) {
  const record = await loadPending(userId, commitmentId);
  if (record.status !== 'pending') throw fail(409, 'This purchase is already committed.');
  if (record.auto_commit !== false && !appCommitsPaused(record.connection?.provider)) throw fail(409, `Turn off "Commit to ${record.connection?.display_name || 'the cashout'}" first, or press Commit to commit it from here.`);
  const updated = await markCommittedByUser(record);
  if (updated?.status !== 'active') throw fail(409, 'This purchase changed meanwhile. Reload and try again.');
  return updated;
}

// Commitments' two checkboxes on a purchase that isn't committed yet.
async function setSwitches(userId, commitmentId, body = {}) {
  const data = {};
  for (const key of ['auto_commit', 'send_tracking']) {
    if (body[key] === undefined) continue;
    if (typeof body[key] !== 'boolean') throw fail(400, `${key} must be true or false.`);
    data[key] = body[key];
  }
  if (!Object.keys(data).length) throw fail(400, 'Nothing to change.');
  const record = await loadPending(userId, commitmentId);
  if (record.status !== 'pending') throw fail(409, 'This purchase is already committed, so these can no longer be changed.');
  const updated = await prisma.cashoutCommitment.updateMany({ where: { id: record.id, user_id: userId, status: 'pending' }, data });
  if (updated.count !== 1) throw fail(409, 'This purchase changed meanwhile. Reload and try again.');
  return prisma.cashoutCommitment.findFirst({ where: { id: record.id } });
}

// For the purchase routes: a purchase that just got a tracking number, whose
// sale is still waiting to be committed and has no tracking of its own. The
// package may be shipping straight from the store to the cashout, or to the
// user first, so the client asks which before anything is copied or committed.
async function pendingForPurchase(inventoryId, trackingNumber) {
  const sales = await prisma.sales.findMany({ where: { inventory_id: inventoryId } });
  const untracked = sales.filter((s) => !s.tracking_number).map((s) => s.id);
  if (!untracked.length) return null;
  const record = await prisma.cashoutCommitment.findFirst({
    where: { sale_id: { in: untracked }, status: 'pending' },
    include: { connection: { select: CONNECTION_NAME_SELECT } },
  });
  if (!record || appCommitsPaused(record.connection?.provider)) return null;
  return {
    commitment_id: record.id,
    ask_direct: {
      sale_id: record.sale_id,
      tracking_number: trackingNumber,
      cashout: record.connection?.display_name || record.connection?.provider || 'the cashout',
    },
  };
}

// A tracking number that is new or changed, or null.
const newTracking = (next, previous) => {
  const value = String(next || '').trim();
  return value && value !== String(previous || '').trim() ? value : null;
};

module.exports = { previewPending, commitPending, pendingForSale, pendingForPurchase, newTracking, setSwitches, markCommittedByUser, markCommitted };
