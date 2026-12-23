// Manual expense categories -- the same list the website's Expenses tab
// offers (profit-tracker-app/src/pages/Expenses.jsx CATEGORIES and
// LEGACY_CATEGORIES); keep the two in step. Expense.category is a plain
// string, so the MCP tools turn a label or a loose spelling ("proxies",
// "Software / Tools") into the stored code, and refuse anything else.
const MANUAL_EXPENSE_CATEGORIES = [
  { value: 'CREDIT_CARD_FEE', label: 'Credit Card Fee' },
  { value: 'MEMBERSHIP', label: 'Membership' },
  { value: 'SHIPPING_SUPPLIES', label: 'Shipping Supplies' },
  { value: 'SOFTWARE', label: 'Software / Tools' },
  { value: 'PROXY', label: 'Proxies', aliases: ['proxies', 'proxy service', 'proxy services'] },
  { value: 'OTHER', label: 'Other' },
];
// Retired: still on older expenses, not offered for new ones.
const LEGACY_EXPENSE_CATEGORIES = [
  { value: 'PLATFORM_FEE', label: 'Platform Fee (old)', aliases: ['platform fee', 'fee', 'fees'] },
  { value: 'SHIPPING', label: 'Shipping (old)' },
];

const squash = (text) => String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
const codeIn = (list, text) => {
  const key = squash(text);
  return list.find((c) => squash(c.value) === key || squash(c.label) === key || (c.aliases || []).some((a) => squash(a) === key))?.value || null;
};

// A known category's code (retired ones included), or the input trimmed when
// it is not one of them.
function normalizeExpenseCategory(input) {
  if (input === undefined) return undefined;
  const text = String(input ?? '').trim();
  if (!text) return null;
  return codeIn([...MANUAL_EXPENSE_CATEGORIES, ...LEGACY_EXPENSE_CATEGORIES], text) || text;
}

// The category to save: one of the current ones, or null when blank. `current`
// is what the expense already has, which an edit may keep even if retired.
function expenseCategoryToSave(input, current = null) {
  const category = normalizeExpenseCategory(input);
  if (!category || category === normalizeExpenseCategory(current)) return category;
  if (codeIn(MANUAL_EXPENSE_CATEGORIES, category)) return category;
  const hint = category === 'SHIPPING' ? ' Boxes, tape and labels stock are SHIPPING_SUPPLIES; a sale\'s own shipping label goes on that sale (update_sale).'
    : category === 'PLATFORM_FEE' ? ' A sale\'s platform fee goes on that sale (update_sale); any other fee is CREDIT_CARD_FEE or OTHER.' : '';
  throw Object.assign(new Error(`"${String(input).trim()}" is not an expense category. Use one of ${MANUAL_EXPENSE_CATEGORIES.map((c) => c.value).join(', ')}.${hint}`), { status: 400 });
}

// What a list shows: always a category on the lists above (or null). Other
// text saved before the lists existed reads as OTHER, with the text itself in
// `stored` so nothing is hidden.
function shownExpenseCategory(value) {
  const category = normalizeExpenseCategory(value) ?? null;
  if (!category || codeIn([...MANUAL_EXPENSE_CATEGORIES, ...LEGACY_EXPENSE_CATEGORIES], category)) return { category, stored: null };
  return { category: 'OTHER', stored: category };
}

module.exports = { MANUAL_EXPENSE_CATEGORIES, LEGACY_EXPENSE_CATEGORIES, normalizeExpenseCategory, expenseCategoryToSave, shownExpenseCategory };
