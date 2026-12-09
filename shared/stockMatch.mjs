// Matches the names of items in stock to cash-out deals and other groups'
// offers. Used by the app (Inventory > My cash-outs) and the API (Inventory >
// Other cash-outs), so both tabs agree on what counts as a match.
//
// Purchases have no UPC, only the name the user typed, so most matching is by
// name and is a best guess:
//   id      a UPC, model or part number of the deal appears in the item's name
//   model   both names share a model-number-like word ("MFHP4LL", "82XB00C2US")
//   name    enough of the item's words are in the deal's name
// The level says how sure we are: 'strong' or 'possible' (shown as "Possible
// match", for the user to judge). Anything weaker isn't a match.

const STOP_WORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'with', 'w', 'for', 'of', 'in', 'on', 'to', 'by', 'from',
  'new', 'brand', 'only', 'free', 'included', 'includes', 'version', 'us', 'usa',
]);

// Words that make one product a different model of another. When only one of
// two names has one, they are likely different products.
const VARIANT_WORDS = new Set([
  'pro', 'max', 'plus', 'mini', 'ultra', 'lite', 'se', 'slim', 'digital', 'disc', 'oled',
  'bundle', 'refurbished', 'renewed', 'xl', 'air', 'fe',
]);

// Words that make a product an accessory for another ("PS5 controller" is not
// a PS5). Only one of two names having one counts heavily against a match.
const ACCESSORY_WORDS = new Set([
  'controller', 'dualsense', 'case', 'cover', 'charger', 'cable', 'adapter', 'drive', 'stand',
  'mount', 'protector', 'dock', 'sleeve', 'keyboard', 'pencil', 'skin',
]);

// Short forms people type for products that deals spell out.
const ALIASES = [
  [/\bps5\b/g, 'playstation 5'],
  [/\bps4\b/g, 'playstation 4'],
];

const STRONG = 0.8;
const POSSIBLE = 0.6;

const hasDigit = (t) => /\d/.test(t);

// Lower-case words of a name, with sizes joined to their unit ("512 GB" ->
// "512gb", 15.6" -> "15.6in") so they compare as one word.
export function nameTokens(name) {
  let text = String(name || '').toLowerCase()
    .replace(/[™®©]/g, ' ')
    .replace(/&/g, ' and ')
    .replace(/(\d)\s*(?:"|”|″|-?inch(?:es)?\b|in\b)/g, '$1in ')
    .replace(/(\d)\s*(gb|tb|mb|hz|mm|w|mah)\b/g, '$1$2');
  for (const [pattern, replacement] of ALIASES) text = text.replace(pattern, replacement);
  return text
    .split(/[^a-z0-9.]+/)
    .map((t) => t.replace(/^\.+|\.+$/g, ''))
    .filter((t) => t && !STOP_WORDS.has(t));
}

// A UPC, model or part number in compact form: letters and digits only.
export const compactId = (value) => String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');

// Looks like an identifier rather than a word: a 8-14 digit code, or 5+
// characters mixing letters and digits ("mfhp4lla", "82xb00c2us").
const isIdLike = (t) => /^\d{8,14}$/.test(t) || (t.length >= 5 && /\d/.test(t) && /[a-z]/.test(t) && !/^\d+(gb|tb|mb|hz|mm|in|mah)$/.test(t));

// Identifier-like words in a name, each written as one compact word.
export function nameIds(name) {
  return String(name || '').split(/\s+/).map(compactId).filter(isIdLike);
}

// Prepares a candidate once, so a long list can be matched against many items.
// names: the deal's names (item name, deal title, ...); ids: its UPCs, model
// and part numbers.
export function prepareCandidate({ names = [], ids = [] }) {
  const cleanNames = names.filter(Boolean);
  return {
    tokenSets: cleanNames.map((n) => new Set(nameTokens(n))),
    ids: new Set(ids.map(compactId).filter(isIdLike)),
    nameIds: new Set(cleanNames.flatMap(nameIds)),
  };
}

// The text score of an item's words against one name's words, 0..1.
function textScore(itemTokens, otherTokens) {
  const a = new Set(itemTokens);
  if (a.size === 0 || otherTokens.size === 0) return 0;
  let shared = 0;
  for (const t of a) if (otherTokens.has(t)) shared += 1;
  if (shared === 0 || (a.size > 1 && shared < 2)) return 0;
  const coverage = shared / a.size;
  const dice = (2 * shared) / (a.size + otherTokens.size);
  let score = 0.8 * coverage + 0.2 * dice;

  // A number in the item's name that the deal doesn't have counts against it,
  // more so when the deal has a different number (256gb vs 128gb, 3 vs 4).
  const otherHasOwnNumber = [...otherTokens].some((t) => hasDigit(t) && !a.has(t));
  for (const t of a) {
    if (hasDigit(t) && !otherTokens.has(t)) score -= otherHasOwnNumber ? 0.2 : 0.08;
  }
  // "Pro" on one side only usually means a different product.
  for (const t of VARIANT_WORDS) if (a.has(t) !== otherTokens.has(t)) score -= 0.15;
  const accessory = (set) => [...ACCESSORY_WORDS].some((t) => set.has(t));
  if (accessory(a) !== accessory(otherTokens)) score -= 0.3;
  // A one- or two-word name ("iPad") matches too much to be sure.
  if (a.size <= 2 && dice < 0.4) score = Math.min(score, STRONG - 0.01);
  return Math.max(0, Math.min(1, score));
}

// How well an item name matches a prepared candidate:
// { score, level: 'strong'|'possible', how: 'id'|'model'|'name' } or null.
export function scoreMatch(itemName, candidate) {
  const itemIds = nameIds(itemName);
  if (itemIds.some((id) => candidate.ids.has(id))) return { score: 1, level: 'strong', how: 'id' };
  if (itemIds.some((id) => candidate.nameIds.has(id))) return { score: 0.95, level: 'strong', how: 'model' };
  const tokens = nameTokens(itemName);
  let best = 0;
  for (const set of candidate.tokenSets) best = Math.max(best, textScore(tokens, set));
  if (best >= STRONG) return { score: best, level: 'strong', how: 'name' };
  if (best >= POSSIBLE) return { score: best, level: 'possible', how: 'name' };
  return null;
}

// The candidates that match an item name, best first. `candidates` are
// { prepared, ... } objects (prepared from prepareCandidate). When any match
// is strong, the possible ones are left out: they are nearly always a
// different version of the same product.
export function matchName(itemName, candidates) {
  const out = [];
  for (const candidate of candidates) {
    const match = scoreMatch(itemName, candidate.prepared);
    if (match) out.push({ candidate, ...match });
  }
  const strong = out.filter((m) => m.level === 'strong');
  return (strong.length ? strong : out).sort((x, y) => y.score - x.score);
}
