// Per-user email automation switches (decision D3), kept with the other
// preferences in User.accounting_preferences under "emailAutomation".
// Everything automatic is logged in Activity with Undo.
const { SENDERS } = require('./config');
const DEFAULTS = {
  linkMatches: true,        // link sure matches and fill blank fields
  updateShipping: true,     // shipped/delivered and tracking on purchases (E5)
  returnReminders: true,    // return windows as To-Do items (E5)
  cashoutPayouts: true,     // cash-out receipts move sales to Waiting for Payment; a check asks on the To-Do to mark them paid
  homeState: null,          // "CA": Amazon orders shipped to another state count as resale
  personalWords: [],        // words that make an order personal ("Purina")
  enabledStores: [],        // stores the user turned on (READY_STORES only); none to start, Amazon included
  cashoutNames: [],         // [{ name, connectionId }]: Amazon ship-to names that are for that cash-out
  personalNames: [],        // Amazon ship-to names that are personal
  trackingTodos: 'cashout', // 'cashout' | 'all': which purchases ask for tracking on the To-Do
};

const cleanNames = (list) => [...new Set((Array.isArray(list) ? list : []).map((w) => (typeof w === 'string' ? w.trim().slice(0, 60) : '')).filter(Boolean))].slice(0, 50);

// The senders email automation can read for now. Every other built-in store,
// carrier and cash-out site (Points4Days payouts too) stays off and is never
// searched or read until it's ready.
const READY_STORES = ['amazon'];
const storeOn = (settings, key) => READY_STORES.includes(key) && (settings?.enabledStores || []).includes(key);
// Built-in sender keys not to search or read for this user.
const storesOff = (settings) => SENDERS.filter((s) => !storeOn(settings, s.key)).map((s) => s.key);

function parse(raw) {
  try { return typeof raw === 'string' ? JSON.parse(raw) || {} : raw || {}; } catch { return {}; }
}

async function getSettings(prisma, userId) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { accounting_preferences: true } });
  return { ...DEFAULTS, ...(parse(user?.accounting_preferences).emailAutomation || {}) };
}

async function saveSettings(prisma, userId, changes) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { accounting_preferences: true } });
  const prefs = parse(user?.accounting_preferences);
  const next = { ...DEFAULTS, ...(prefs.emailAutomation || {}) };
  for (const key of Object.keys(DEFAULTS)) if (typeof DEFAULTS[key] === 'boolean' && typeof changes[key] === 'boolean') next[key] = changes[key];
  if (changes.homeState === null || (typeof changes.homeState === 'string' && /^[A-Za-z]{2}$/.test(changes.homeState))) next.homeState = changes.homeState ? changes.homeState.toUpperCase() : null;
  if (Array.isArray(changes.personalWords)) {
    next.personalWords = [...new Set(changes.personalWords.map((w) => String(w).trim().slice(0, 40)).filter(Boolean))].slice(0, 50);
  }
  if (Array.isArray(changes.enabledStores)) next.enabledStores = [...new Set(changes.enabledStores.filter((k) => READY_STORES.includes(k)))];
  delete next.disabledStores; // the old "turned off" list: every store now starts off
  if (Array.isArray(changes.personalNames)) next.personalNames = cleanNames(changes.personalNames);
  if (changes.trackingTodos === 'cashout' || changes.trackingTodos === 'all') next.trackingTodos = changes.trackingTodos;
  if (Array.isArray(changes.cashoutNames)) {
    const entries = changes.cashoutNames
      .map((e) => ({ name: typeof e?.name === 'string' ? e.name.trim().slice(0, 60) : '', connectionId: typeof e?.connectionId === 'string' ? e.connectionId : '' }))
      .filter((e) => e.name && e.connectionId);
    const owned = new Set((await prisma.cashoutConnection.findMany({
      where: { user_id: userId, id: { in: [...new Set(entries.map((e) => e.connectionId))] } }, select: { id: true },
    })).map((c) => c.id));
    const seen = new Set();
    next.cashoutNames = entries.filter((e) => {
      const key = e.name.toLowerCase();
      if (!owned.has(e.connectionId) || seen.has(key)) return false;
      seen.add(key);
      return true;
    }).slice(0, 50);
  }
  await prisma.user.update({ where: { id: userId }, data: { accounting_preferences: JSON.stringify({ ...prefs, emailAutomation: next }) } });
  return next;
}

module.exports = { getSettings, saveSettings, DEFAULTS, READY_STORES, storeOn, storesOff };
