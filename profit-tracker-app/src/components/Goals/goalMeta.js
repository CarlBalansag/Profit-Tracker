import { CreditCard, TrendingUp, DollarSign, ShoppingBag, Landmark, Package, Target, Receipt, PencilLine } from 'lucide-react';
import { formatWholeDollars } from '../../utils/money';

// Every kind of goal: its name, icon, what it counts, and the short line the
// goal builder shows for it.
export const GOAL_TYPES = [
  { metric: 'cardSpend', label: 'Card welcome bonus', short: 'Card bonus', icon: CreditCard, group: 'cards', hint: 'Spend an amount on one card by a deadline' },
  { metric: 'netProfit', label: 'Net profit', short: 'Net profit', icon: TrendingUp, group: 'money', hint: 'Make a profit by a date or every month' },
  { metric: 'totalRevenue', label: 'Sales revenue', short: 'Revenue', icon: DollarSign, group: 'money', hint: 'Sell an amount, after fees' },
  { metric: 'unitsSold', label: 'Units sold', short: 'Units sold', icon: ShoppingBag, group: 'money', hint: 'Sell a number of items' },
  { metric: 'cashoutPayouts', label: 'Cashout payouts', short: 'Cashout payouts', icon: Landmark, group: 'money', hint: 'Get paid an amount from cashouts' },
  { metric: 'oldStock', label: 'Clear old stock', short: 'Old stock', icon: Package, group: 'stock', hint: 'Sell items that have sat too long' },
  { metric: 'roi', label: 'ROI floor', short: 'ROI', icon: Target, group: 'money', hint: 'Keep your return at or above a level' },
  { metric: 'taxSetAside', label: 'Tax set-aside', short: 'Tax set-aside', icon: Receipt, group: 'taxes', hint: 'Put money aside for estimated taxes' },
  { metric: 'custom', label: 'Custom', short: 'Custom', icon: PencilLine, group: 'other', hint: 'Track anything; you update it yourself' },
];
export const typeOf = (metric) => GOAL_TYPES.find((t) => t.metric === metric) || GOAL_TYPES[GOAL_TYPES.length - 1];

export const FILTERS = [
  ['all', 'All'], ['cards', 'Cards'], ['money', 'Profit & sales'], ['stock', 'Stock'], ['taxes', 'Taxes'], ['other', 'Custom'],
];

export const REPEAT_LABEL = { week: 'Every week', month: 'Every month', quarter: 'Every quarter', year: 'Every year' };
const PERIOD_NAME = { week: 'this week', month: 'this month', quarter: 'this quarter', year: 'this year' };

// Status: words, and the theme colours for its pill and its progress bar.
export const STATUS = {
  done: { label: 'Done', text: 'var(--dp-green-text)', bg: 'var(--dp-green-bg)', bar: 'var(--dp-green-text)' },
  ahead: { label: 'Ahead', text: 'var(--dp-green-text)', bg: 'var(--dp-green-bg)', bar: 'var(--dp-green-text)' },
  on: { label: 'On pace', text: 'var(--dp-info-text)', bg: 'var(--dp-info-bg)', bar: 'var(--dp-info-text)' },
  behind: { label: 'Behind', text: 'var(--dp-warning-text)', bg: 'var(--dp-warning-bg)', bar: 'var(--dp-warning-text)' },
  risk: { label: 'At risk', text: 'var(--dp-red-text)', bg: 'var(--dp-red-bg)', bar: 'var(--dp-red-text)' },
  missed: { label: 'Missed', text: 'var(--dp-red-text)', bg: 'var(--dp-red-bg)', bar: 'var(--dp-red-text)' },
  upcoming: { label: 'Not started', text: 'var(--dp-text-secondary)', bg: 'var(--dp-hover-bg)', bar: 'var(--dp-text-label)' },
  no_target: { label: 'No target', text: 'var(--dp-text-secondary)', bg: 'var(--dp-hover-bg)', bar: 'var(--dp-text-label)' },
};

// Most urgent first: the order the Dashboard card and the summary use.
const URGENCY = { risk: 0, behind: 1, on: 2, ahead: 3, upcoming: 4, missed: 5, done: 6, no_target: 7 };
export const byUrgency = (goals) => [...goals].sort((a, b) =>
  (URGENCY[a.progress?.status] ?? 9) - (URGENCY[b.progress?.status] ?? 9)
  || (a.progress?.days_left ?? 999) - (b.progress?.days_left ?? 999));

// A goal's value in its own unit: $1,234, 12 items, 13.2%.
export function formatValue(goal, value) {
  if (value === null || value === undefined) return '—';
  const unit = goal.progress?.unit;
  if (unit === 'percent') return `${Number(value).toFixed(1)}%`;
  if (unit === 'count') {
    const n = Math.round(Number(value) * 100) / 100;
    if (goal.metric === 'unitsSold' || goal.metric === 'oldStock') return `${n.toLocaleString('en-US')} ${n === 1 ? 'item' : 'items'}`;
    return n.toLocaleString('en-US');
  }
  return formatWholeDollars(value);
}

// The goal's own name, or one made from its type.
export function goalName(goal, cards = []) {
  if (goal.name) return goal.name;
  const type = typeOf(goal.metric);
  if (goal.metric === 'cardSpend') {
    const card = goal.payment_method_name || cards.find((c) => c.id === goal.payment_method_id)?.name;
    return card ? `${card} welcome bonus` : 'Card welcome bonus';
  }
  if (goal.metric === 'oldStock') return `Sell items on hand ${goal.stock_days || 60}+ days`;
  if (goal.metric === 'roi') return `Keep ROI at ${goal.target}% or more`;
  if (goal.repeat) return `${type.label} ${PERIOD_NAME[goal.repeat]}`;
  return type.label;
}

// "Needed" line: what each remaining day needs, or what's left.
export function neededText(goal) {
  const p = goal.progress || {};
  if (p.status === 'done') return 'Goal reached';
  if (p.status === 'missed') return `Ended ${formatValue(goal, p.remaining)} short`;
  if (p.status === 'upcoming') return `Starts ${shortDate(p.from)}`;
  if (goal.metric === 'roi') return `${Math.max(0, goal.target - p.current).toFixed(1)} points to go`;
  if (p.unit === 'money' && p.per_day != null) return `${formatWholeDollars(p.per_day)} a day`;
  return `${formatValue(goal, p.remaining)} to go`;
}

export function daysLeftText(goal) {
  const p = goal.progress || {};
  if (p.status === 'upcoming') return `${p.days_total} days`;
  if (!p.days_left) return 'Ended';
  return p.days_left === 1 ? 'Last day' : `${p.days_left} days left`;
}

export const shortDate = (key) => (key
  ? new Date(`${key}T00:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
  : '');

// When a goal runs, in words: "Every month", "Oct 1 – Jan 1".
export function whenText(goal) {
  if (goal.repeat) return REPEAT_LABEL[goal.repeat];
  return `${shortDate(goal.start_date)} – ${shortDate(goal.end_date)}`;
}

// Repeating goals of one type (net profit every week, month and year) share a
// card on the Goals page, one row per period. Everything else gets its own card.
const PERIOD_ORDER = { week: 0, month: 1, quarter: 2, year: 3 };
const STANDALONE = new Set(['cardSpend', 'custom']);
export function groupGoals(goals) {
  const out = [];
  const groups = new Map();
  for (const goal of goals) {
    if (!goal.repeat || goal.name || STANDALONE.has(goal.metric)) { out.push({ key: goal.id, goals: [goal] }); continue; }
    const key = [goal.metric, goal.stock_days ?? '', goal.include_expenses ? 'x' : '', goal.active === false ? 'p' : ''].join('|');
    if (!groups.has(key)) { const item = { key, goals: [] }; groups.set(key, item); out.push(item); }
    groups.get(key).goals.push(goal);
  }
  for (const item of out) item.goals.sort((a, b) => (PERIOD_ORDER[a.repeat] ?? 9) - (PERIOD_ORDER[b.repeat] ?? 9));
  return out;
}

// "This week", "This month"… for a row in a shared card.
export const periodTitle = (goal) => (goal.repeat ? `This ${goal.repeat}` : goalName(goal));
