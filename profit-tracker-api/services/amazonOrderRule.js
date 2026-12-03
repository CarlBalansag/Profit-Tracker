// New Amazon purchases need their order number when email automation reads
// Amazon, so the emails can link to them for certain. Applies only when a
// purchase is created (never on edit), and never to imports or purchases the
// email reader makes itself.
const { getSettings, storeOn } = require('./email/settings');
const { nameMatches } = require('./email/match');

const AMAZON_ORDER = /^\s*(\d{3})[\s-]?(\d{7})[\s-]?(\d{7})\s*$/;
const MESSAGE = 'Amazon purchases need the order number (Your Orders > order details, e.g. 111-1234567-1234567) because email automation reads your Amazon emails.';

// "111 1234567 1234567" -> "111-1234567-1234567"; null when it isn't 3-7-7.
function normalizeAmazonOrder(input) {
  const m = AMAZON_ORDER.exec(String(input ?? ''));
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

// "Email connected" = an account that is active or in error (still the user's
// to fix); a disconnected one doesn't read anything, so it doesn't count.
async function ruleApplies(prisma, userId, { vendorId, vendorName }) {
  let name = vendorName;
  if (name === undefined) {
    if (!vendorId) return false;
    const vendor = await prisma.platform.findFirst({ where: { id: vendorId, user_id: userId }, select: { name: true } });
    name = vendor?.name;
  }
  if (nameMatches('amazon', name) !== true) return false;
  if (!(await prisma.emailAccount.count({ where: { user_id: userId, status: { in: ['active', 'error'] } } }))) return false;
  const settings = await getSettings(prisma, userId);
  return storeOn(settings, 'amazon');
}

// Returns the order number to save. Throws a 400 when the rule applies and the
// number is missing or isn't 3-7-7; otherwise returns the input unchanged.
// Pass the store as vendorId, or as vendorName when it may not exist yet.
async function checkAmazonOrderNumber(prisma, userId, { vendorId, vendorName, orderNumber }) {
  if (!(await ruleApplies(prisma, userId, { vendorId, vendorName }))) return orderNumber;
  const normalized = normalizeAmazonOrder(orderNumber);
  if (!normalized) throw Object.assign(new Error(MESSAGE), { status: 400 });
  return normalized;
}

module.exports = { normalizeAmazonOrder, checkAmazonOrderNumber, AMAZON_ORDER_MESSAGE: MESSAGE };
