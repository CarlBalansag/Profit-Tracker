import { anyStatusLabel } from '../data/statusWorkflow';
import { rowTrackingNumbers } from './transactionColumns';

// The Transactions search: every detail a row carries, so a store name, a
// tracking number off a box or an order number finds the record. A sale row
// carries its purchase's store, order # and tracking number, so searching
// those brings up the purchase and its sales together.

// The hint names at most this many fields, each cut to this many characters.
const HINT_FIELDS = 2;
const HINT_LENGTH = 40;

// Case and accents never matter: "pokemon" finds "Pokémon".
export const fold = (text) => String(text ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
// Tracking and order numbers are typed with or without spaces and dashes.
const squash = (folded) => folded.replace(/[\s-]/g, '');

// [label, column it shows in, row key]. Matched by exact cents, sign ignored,
// so a loss of -$12.50 is found by "12.50".
const AMOUNTS = [
  ['Unit cost', 'unitCost', 'rawCost'],
  ['Cost', 'cost', 'cost'],
  ['Unit price', 'retail', 'rawSale'],
  ['Sale', 'sale', 'sale'],
  ['Fees', 'commission', 'fees'],
  ['Cashback', 'cashback', 'cashback'],
  ['Profit', 'profit', 'profit'],
  ['Tax', 'tax', 'tax'],
  ['Shipping', 'shipping', 'shipping'],
];

// Built once per row when the data loads, not on every keystroke. `column` is
// the Transactions column that shows the field on this row (null: none does).
export function buildSearchIndex(row) {
  const fields = [];
  const add = (label, column, value, { id = false } = {}) => {
    const shown = String(value ?? '').trim();
    if (!shown) return;
    const text = fold(shown);
    fields.push({ label, column, value: shown, text, compact: id ? squash(text) : null, cents: null });
  };
  add('Product', 'product', row.product);
  add('Store', 'vendor', row.vendor);
  add('Place sold', 'platform', row.platform);
  add('Buyer', 'buyer', row.buyer);
  add('Store account', 'account', row.account);
  add('Order #', 'orderNumber', row.orderNumber, { id: true });
  rowTrackingNumbers(row).forEach((number) => add('Tracking', 'tracking', number, { id: true }));
  // A sale's Tracking column shows its own numbers, not the purchase's.
  if (row.isSale) add('Purchase tracking', null, row.tracking_number, { id: true });
  add('Payment', 'payment', row.payment);
  add('Category', 'category', row.category);
  const status = row.displayStatus || row.status;
  if (status) add('Status', 'status', anyStatusLabel(status));
  add('Payout account', 'payoutAccount', row.payoutAccount);
  add('Notes', 'notes', row.notes);
  for (const [label, column, key] of AMOUNTS) {
    const amount = Math.abs(Number(row[key]));
    if (!Number.isFinite(amount) || amount === 0) continue;
    fields.push({ label, column, value: `$${amount.toFixed(2)}`, text: '', compact: null, cents: Math.round(amount * 100) });
  }
  return fields;
}

// A word is an amount only with a "." or "$" in it, so "12" doesn't match
// every $12 on the page.
const MONEY = /^-?\d+(\.\d{1,2})?$/;

export function parseSearch(query) {
  const words = String(query ?? '').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return null;
  return {
    words: words.map((word) => {
      const text = fold(word);
      const plain = word.replace(/[$,]/g, '');
      const money = /[.$]/.test(word) && MONEY.test(plain);
      return { text, compact: squash(text), cents: money ? Math.round(Math.abs(Number(plain)) * 100) : null };
    }),
    compact: squash(fold(query)),
  };
}

const wordHits = (fields, word) => fields.filter((field) =>
  (word.text && field.text.includes(word.text))
  || (field.compact && word.compact && field.compact.includes(word.compact))
  || (word.cents !== null && field.cents === word.cents));

// Every word must match some field. Failing that, the whole query (spaces and
// dashes dropped) may be one tracking or order number. Returns the matching
// fields per word, or null when the row doesn't match.
export function matchRow(fields, parsed) {
  const groups = parsed.words.map((word) => wordHits(fields, word));
  if (groups.every((group) => group.length)) return groups;
  const ids = parsed.compact ? fields.filter((field) => field.compact && field.compact.includes(parsed.compact)) : [];
  return ids.length ? [ids] : null;
}

const shorten = (value) => (value.length > HINT_LENGTH ? `${value.slice(0, HINT_LENGTH - 1)}…` : value);

// What to tell someone looking at the row: the fields that matched words
// nothing visible on the row explains. Null when the row shows why it's there.
export function matchHint(matched, isShown) {
  if (!matched) return null;
  const parts = [];
  for (const group of matched) {
    if (!group.length || group.some((field) => field.column && isShown(field.column))) continue;
    const part = `${group[0].label} ${shorten(group[0].value)}`;
    if (!parts.includes(part)) parts.push(part);
    if (parts.length === HINT_FIELDS) break;
  }
  return parts.length ? parts.join(' · ') : null;
}
