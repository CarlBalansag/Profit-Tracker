// "Paid to" defaults: a marketplace or cash-out can name the debit card its
// payouts land on (Platform.payout_payment_method_id). When a payment is
// recorded on a sale with no Paid to, the sale gets that card's name in
// payout_account. A Paid to that was given always wins, and a sale that
// already has one is never changed.

// Older cards were saved with types like "Debit Card"; the card form reads any
// type with "debit" in it as a debit card, and so does Paid to.
const DEBIT_TYPE = { contains: 'debit', mode: 'insensitive' };
const isDebitType = (type) => /debit/i.test(type || '');

const fail = (status, message) => Object.assign(new Error(message), { status });

// platform id -> card name, for the given platforms of this user that have one.
// A card no longer a debit card isn't used.
async function paidToNames(client, userId, platformIds) {
  const ids = [...new Set(platformIds.filter(Boolean))];
  if (!ids.length) return new Map();
  const platforms = await client.platform.findMany({
    where: { id: { in: ids }, user_id: userId },
    select: { id: true, payout_payment_method_id: true },
  });
  const cardIds = [...new Set(platforms.map((p) => p.payout_payment_method_id).filter(Boolean))];
  if (!cardIds.length) return new Map();
  const cards = await client.paymentMethod.findMany({ where: { id: { in: cardIds }, user_id: userId, type: DEBIT_TYPE }, select: { id: true, name: true } });
  const nameOf = new Map(cards.map((c) => [c.id, c.name]));
  return new Map(platforms.filter((p) => nameOf.has(p.payout_payment_method_id)).map((p) => [p.id, nameOf.get(p.payout_payment_method_id)]));
}

async function paidToName(client, userId, platformId) {
  return (await paidToNames(client, userId, [platformId])).get(platformId) || null;
}

// Checks a card picked as a Paid to: one of this user's debit cards. Returns
// the card. Only places you sell to (marketplaces, cash-outs) take one.
async function checkPayoutCard(client, userId, cardId, platformType) {
  if (platformType === 'Vendor') throw fail(400, 'Only a marketplace or cash-out has a Paid to card.');
  const card = await client.paymentMethod.findFirst({ where: { id: cardId, user_id: userId } });
  if (!card) throw fail(400, 'Card not found.');
  if (!isDebitType(card.type)) throw fail(400, 'Paid to must be a debit card.');
  return card;
}

module.exports = { paidToNames, paidToName, checkPayoutCard, DEBIT_TYPE, isDebitType };
