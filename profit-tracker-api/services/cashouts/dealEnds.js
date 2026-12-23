// When a commitment's deal ends, kept on the commitment so the To-Do list can
// warn before it does (services/todos.js) without asking the provider. The
// provider only gives a deal's end with its live deal list, so it's saved
// when a purchase is logged or committed, and refreshed for open commitments
// whenever that list is fetched.
const prisma = require('../../prisma');
const { missingDetails } = require('./dealDetails');

const OPEN = ['pending', 'committing', 'active'];

// The deal's end as a Date, or null when the provider gives none (LA and P4D
// don't) or it isn't a real date.
function dealEndOf(deal) {
  if (!deal?.expiresAt) return null;
  const end = new Date(deal.expiresAt);
  return Number.isNaN(end.getTime()) ? null : end;
}

// Bring the saved end up to date on this connection's open commitments, and
// fill in the deal and item names of ones that have none (dealDetails.js).
// Best effort: the deal list still loads if this fails.
async function syncDealEnds(userId, connectionId, deals) {
  const byId = new Map((deals || []).map((deal) => [String(deal.id), deal]));
  const open = await prisma.cashoutCommitment.findMany({
    where: { user_id: userId, connection_id: connectionId, status: { in: OPEN } },
    select: {
      id: true, external_deal_id: true, external_item_id: true, deal_expires_at: true,
      deal_name: true, item_name: true, item_upc: true, item_model: true, item_sku: true, item_asin: true, deal_notes: true,
    },
  });
  let changed = 0;
  for (const row of open) {
    const deal = byId.get(String(row.external_deal_id));
    if (!deal) continue;
    const end = dealEndOf(deal);
    const data = {
      ...missingDetails(row, deal),
      ...(end && row.deal_expires_at?.getTime() !== end.getTime() ? { deal_expires_at: end } : {}),
    };
    if (!Object.keys(data).length) continue;
    await prisma.cashoutCommitment.update({ where: { id: row.id }, data });
    changed += 1;
  }
  return changed;
}

// Why a listed deal can't take a commitment now, or null when it can. A deal
// cached before cashouts sent `available` counts as taking units.
function dealClosedReason(deal, now = Date.now()) {
  const ended = deal.expiresAt && new Date(deal.expiresAt).getTime() <= now;
  if (deal.status !== 'active' || ended) return 'This deal has closed.';
  if (deal.available !== false) return null;
  if (deal.capacity?.full) return 'This deal is full.';
  if (deal.capacity?.locked) return 'Commitments are locked for this deal.';
  return 'This deal has closed.';
}

module.exports = { dealEndOf, syncDealEnds, dealClosedReason };
