// Which store account an order came from. The user's accounts each have their
// own email address and the order emails are forwarded, so the address an email
// was sent to (the order's `recipient`) names the account. An account counts
// only when the user, the address (any case) and the platform name all match;
// two candidates are a guess, so the order stays empty.
const { nameMatches } = require('./match');

// Returns how many orders were given an account. An account that no longer
// matches is cleared; nothing here throws for missing accounts.
async function assignStoreAccounts(prisma, userId, orderIds) {
  const ids = [...new Set(orderIds || [])];
  if (!ids.length) return 0;
  const orders = await prisma.emailOrder.findMany({
    where: { user_id: userId, id: { in: ids }, OR: [{ recipient: { not: null } }, { store_account_id: { not: null } }] },
    select: { id: true, merchant: true, recipient: true, store_account_id: true },
  });
  if (!orders.length) return 0;
  const accounts = await prisma.account.findMany({
    where: { user_id: userId, email: { not: null } },
    select: { id: true, email: true, platform: { select: { name: true } } },
  });
  const byEmail = new Map();
  for (const a of accounts) {
    const key = String(a.email).trim().toLowerCase();
    if (!key) continue;
    byEmail.set(key, [...(byEmail.get(key) || []), a]);
  }
  let set = 0;
  for (const o of orders) {
    const found = o.recipient
      ? (byEmail.get(String(o.recipient).trim().toLowerCase()) || []).filter((a) => nameMatches(o.merchant, a.platform?.name) === true)
      : [];
    const next = found.length === 1 ? found[0].id : null;
    if (next === o.store_account_id) continue;
    await prisma.emailOrder.update({ where: { id: o.id }, data: { store_account_id: next } });
    if (next) set += 1;
  }
  return set;
}

module.exports = { assignStoreAccounts };
