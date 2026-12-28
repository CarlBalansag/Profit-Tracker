// When a purchase was charged to its credit card. Most are charged the day they
// are bought; some stores charge only when the order ships (pre-orders, back
// orders). Two columns say so:
//   not_charged_yet    true while the store hasn't charged the card
//   card_charged_date  the day it was charged, when that isn't purchase_date
//
// Everything about cards (statements, balances, net to pay, limits, card goals,
// bank matching) goes by chargeDate() and leaves isUncharged() purchases out.
// Stock, sales and profit go by purchase_date and never look at these.
//
// The one rule for turning it off: an order that has shipped has been charged.
// So once a purchase is Inbound or On Hand, has a tracking number, or its sale
// went out (a cash-out order sent straight there), it is charged that day
// unless a charge date was given. The rule runs in three places that between
// them see every write: chargeChange (forms and tools that set the fields),
// applyTransition (status actions) and settleShipped (anything the Activity log
// tracks, sales included).
const statusTransitions = require('./statusTransitions');

const requestError = (message) => Object.assign(new Error(message), { status: 400, toolError: true });
const NOT_SET = Object.freeze({ not_charged_yet: false, card_charged_date: null });
const PRE_SHIPMENT = ['PRE_ORDER', 'PURCHASED'];
// Steps of a sale whose item has left the store's hands. Paid is one only where
// the money follows the item (a cash-out, a local handover): a marketplace
// buyer can pay for a pre-order.
const SALE_ON_ITS_WAY = ['OUTBOUND', 'DELIVERED_TO_AUTHENTICATOR', 'AUTHENTICATING', 'DELIVERED_TO_PROVIDER', 'SCANNED_IN', 'HANDED_OVER', 'WAITING_FOR_PAYMENT'];

const isoDay = (date) => new Date(date).toISOString().slice(0, 10);
const noon = (day) => new Date(`${day}T12:00:00.000Z`);

function isPreShipment(inv = {}) {
  if (inv.tracking_number) return false;
  const step = inv.receiving_status || statusTransitions.legacyReceivingPatch(inv.status || 'PURCHASED').receiving_status;
  return PRE_SHIPMENT.includes(step);
}
const PAID_AFTER_HANDOVER = ['CASHOUT', 'DIRECT_LOCAL'];
const saleShipped = (sale) => Boolean(sale.tracking_number) || SALE_ON_ITS_WAY.includes(sale.workflow_status)
  || (sale.workflow_status === 'PAID' && (PAID_AFTER_HANDOVER.includes(sale.workflow_type) || Boolean(sale.delivered_at)));
const SALE_COLUMNS = Object.freeze({ id: true, inventory_id: true, tracking_number: true, workflow_type: true, workflow_status: true, delivered_at: true });
// Whether a saved purchase, or any sale of it, has shipped.
const hasShipped = async (client, inv) => !isPreShipment(inv)
  || (await client.sales.findMany({ where: { inventory_id: inv.id }, select: SALE_COLUMNS })).some(saleShipped);

// Checked against the status too, so an order that shipped without its flag
// being cleared still counts: a charge is never hidden.
const isUncharged = (inv = {}) => inv.not_charged_yet === true && isPreShipment(inv);
const chargeDate = (inv) => inv.card_charged_date
  ?? (inv.not_charged_yet === true ? inv.receiving_status_changed_at : null)
  ?? inv.purchase_date;

// A Prisma `where` for purchases charged in a date range. A little too wide
// (flagged rows all come back): filter with chargedIn. It uses AND, so it can
// sit beside COUNTING_PURCHASE_WHERE, which has an OR of its own.
const chargedWhere = (range) => ({
  AND: [{ OR: [{ card_charged_date: range }, { card_charged_date: null, purchase_date: range }, { not_charged_yet: true }] }],
});
const chargedIn = (inv, from, toExclusive) => {
  if (isUncharged(inv)) return false;
  const at = new Date(chargeDate(inv));
  return at >= from && at < toExclusive;
};

// Today in the user's own time zone, stored like every other picked day.
async function userToday(client, userId, now = new Date()) {
  const { userDays } = require('./cardLedger'); // cardLedger reads this file
  return (await userDays(client, userId))(now);
}
// Never before the purchase date: one saved without a time zone can already be
// tomorrow on a US evening.
const notBefore = (day, inv) => (inv.purchase_date ? [day, isoDay(inv.purchase_date)].sort()[1] : day);
const todayFor = async (client, userId, inv, now) => noon(notBefore(await userToday(client, userId, now), inv));
const charged = async (client, userId, inv, now) => ({
  not_charged_yet: false,
  card_charged_date: inv.card_charged_date ?? await todayFor(client, userId, inv, now),
});
// The latest day a user can say it was charged: today, or where they never
// saved a time zone, today anywhere (UTC+14).
async function latestDay(client, userId) {
  const saved = await client.notificationSettings.findUnique({ where: { user_id: userId }, select: { timezone: true } });
  return saved?.timezone ? userToday(client, userId) : isoDay(Date.now() + 14 * 60 * 60 * 1000);
}

// For a status action on a purchase: what to add to its write. A cancel the
// store never charged for clears both, so it is never left waiting.
async function transitionPatch(client, userId, record, data, now) {
  if (record.not_charged_yet !== true) return {};
  if (data.cancel_kind === 'not_charged') return { ...NOT_SET };
  if (data.cancel_kind === 'refunded' || !isPreShipment({ ...record, ...data })) return charged(client, userId, record, now);
  return {};
}

// For a refund from the store: it was charged by the day of the refund.
async function refundPatch(client, userId, record, refundDate) {
  if (record.not_charged_yet !== true) return {};
  const today = await userToday(client, userId);
  const day = [today, isoDay(refundDate)].sort()[0];
  return { not_charged_yet: false, card_charged_date: noon(notBefore(day, record)) };
}

// The two fields as an add or edit should save them, checked. `existing` is the
// saved purchase (null for a new one), `changes` the other columns about to be
// written, `input` what was sent: undefined means "not said".
async function chargeChange(client, userId, existing, changes, input) {
  const flag = input.not_charged_yet === undefined || input.not_charged_yet === null
    ? undefined : input.not_charged_yet === true || input.not_charged_yet === 'true';
  const date = input.card_charged_date === '' ? null : input.card_charged_date;
  const before = existing || {};
  const waiting = before.not_charged_yet === true;
  const unchanged = existing ? {} : { ...NOT_SET };
  if (!flag && !date && !waiting && !before.card_charged_date) return unchanged;

  const after = { ...before, ...changes };
  const card = after.payment_method_id
    ? await client.paymentMethod.findFirst({ where: { id: after.payment_method_id, user_id: userId }, select: { type: true } }) : null;
  if (card?.type !== 'Credit') {
    // Moving it off a credit card clears both; a form still sends the old values.
    const moved = existing && changes.payment_method_id !== undefined && changes.payment_method_id !== before.payment_method_id;
    const sameDate = date && before.card_charged_date && isoDay(date) === isoDay(before.card_charged_date);
    if ((flag && !(moved && waiting)) || (date && !(moved && sameDate))) {
      throw requestError('Only a purchase on a credit card can be marked not charged yet or have a card charge date.');
    }
    return { ...NOT_SET };
  }
  if (flag && date) throw requestError('Mark it not charged yet or give the day it was charged, not both.');

  const shipped = flag && existing ? await hasShipped(client, after) : !isPreShipment(after);
  if (flag && !waiting) {
    if (shipped) throw requestError('This order already shipped, so it can\'t be marked not charged yet.');
    if (after.cancelled_at || Number(after.refunded_amount) > 0) throw requestError('This order was cancelled or refunded, so it can\'t be marked not charged yet.');
  }
  if (flag && !shipped) return waiting ? {} : { not_charged_yet: true, card_charged_date: null };

  const ordered = after.purchase_date ? isoDay(after.purchase_date) : null;
  if (date) {
    const day = typeof date === 'string' ? date.slice(0, 10) : isoDay(date);
    const real = /^\d{4}-\d{2}-\d{2}$/.test(day) && !Number.isNaN(Date.parse(day)) && isoDay(day) === day;
    if (!real) throw requestError('card_charged_date must be a real date (YYYY-MM-DD).');
    const latest = await latestDay(client, userId);
    if (day > latest) throw requestError('The card charge date can\'t be in the future. Leave it marked not charged yet until it posts.');
    if (ordered && day < ordered && ordered <= latest && day !== await userToday(client, userId)) throw requestError('The card charge date can\'t be before the purchase date.');
    return { not_charged_yet: false, card_charged_date: noon(notBefore(day, after)) };
  }
  if (waiting) return flag === false || shipped ? charged(client, userId, after) : {};
  if (date === null) return { ...NOT_SET };
  const moved = ordered && before.purchase_date && ordered !== isoDay(before.purchase_date);
  if (moved && before.card_charged_date && isoDay(before.card_charged_date) < ordered) {
    throw requestError('The purchase date can\'t be after the day the card was charged. Change the card charge date too.');
  }
  return unchanged;
}

// Locks the purchases behind these sales that settleShipped may charge. Call it
// before writing the sales: everything locks a purchase before its sales, and
// the other way round two saves could block each other.
async function lockWaiting(tx, userId, saleIds) {
  if (!saleIds?.length) return;
  const waiting = await tx.inventory.findMany({ where: { user_id: userId, not_charged_yet: true }, select: { id: true } });
  if (!waiting.length) return;
  const theirs = await tx.sales.findMany({ where: { inventory_id: { in: waiting.map((inv) => inv.id) } }, select: { id: true, inventory_id: true } });
  const ids = [...new Set(theirs.filter((s) => saleIds.includes(s.id)).map((s) => s.inventory_id))].sort();
  for (const id of ids) await tx.$queryRaw`SELECT id FROM "Inventory" WHERE id = ${id} FOR UPDATE`;
}

// Charges every purchase among these records that has shipped but is still
// marked not charged yet. Runs inside the caller's transaction, after its own
// writes. Returns the rows as they were, for the Activity entry.
async function settleShipped(tx, userId, { inventory = [], sales = [] }, { now } = {}) {
  if (!inventory.length && !sales.length) return [];
  const waiting = await tx.inventory.findMany({ where: { user_id: userId, not_charged_yet: true } });
  if (!waiting.length) return [];
  const theirs = await tx.sales.findMany({
    where: { inventory_id: { in: waiting.map((inv) => inv.id) } }, select: SALE_COLUMNS,
  });
  const settled = [];
  for (const inv of waiting) {
    const own = theirs.filter((s) => s.inventory_id === inv.id);
    if (!inventory.includes(inv.id) && !own.some((s) => sales.includes(s.id))) continue;
    if (isPreShipment(inv) && !own.some(saleShipped)) continue;
    const claim = await tx.inventory.updateMany({ where: { id: inv.id, user_id: userId, not_charged_yet: true }, data: await charged(tx, userId, inv, now) });
    if (claim.count === 1) settled.push(inv);
  }
  return settled;
}

const CHARGE_FIELDS = ['not_charged_yet', 'card_charged_date'];
// What isUncharged and chargeDate read, for a query that selects columns.
const CHARGE_COLUMNS = Object.freeze({
  not_charged_yet: true, card_charged_date: true, purchase_date: true, status: true, receiving_status: true, receiving_status_changed_at: true, tracking_number: true,
});

module.exports = { CHARGE_FIELDS, CHARGE_COLUMNS, isPreShipment, isUncharged, chargeDate, chargedWhere, chargedIn, chargeChange, transitionPatch, refundPatch, todayFor, hasShipped, lockWaiting, settleShipped };
