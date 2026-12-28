// Text shared by every layout: money, labels, due dates.
import { day } from '../../utils/cardBills';
import { formatDollars } from '../../utils/money';

export const money = (v) => (v === null || v === undefined ? null : formatDollars(v));

// Store refunds can take a balance below zero: the card then owes the user.
export const balanceText = (v) => (v <= -0.005 ? `${money(-v)} credit` : money(v));

export const NONE = '—';

export const cardLabel = (card) => [card.name, card.last4 && `ending in ${card.last4}`].filter(Boolean).join(', ');

export const subtitle = (card) => [card.last4 && `•••• ${card.last4}`, card.issuer].filter(Boolean).join(' · ') || 'Issuer unknown';

// Why a card has no utilization, or null when it has one.
export const limitText = (card) => ({ none: 'No limit set', check: 'Check limit' }[card.limitStatus] ?? null);

// Orders the store hasn't charged to the card yet.
export const unchargedText = (card) => `${card.unchargedCount} order${card.unchargedCount === 1 ? '' : 's'}, charged when shipped`;

export const rangeText = (cycle) => `${day(cycle.start_date)} – ${day(cycle.end_date)}`;

// What is left on the entered statement, or that none was entered.
export const statementText = (card) => {
  const s = card.statement;
  if (!s) return { value: 'Not entered', hint: null };
  if (s.remaining_due < 0) return { value: balanceText(s.remaining_due), hint: `statement ${balanceText(s.balance)}` };
  if (s.paid) return { value: s.balance > 0 ? 'Paid' : '$0.00', hint: s.balance > 0 ? `statement ${money(s.balance)}` : 'nothing due' };
  return { value: money(s.remaining_due), hint: [`due ${day(s.due_date)}`, s.amount_paid > 0 && `${money(s.amount_paid)} of ${money(s.balance)} paid`].filter(Boolean).join(' · ') };
};

// "$956.48 left", or how far past the limit the card is.
export const availableText = (card, word = 'left') => {
  if (card.available === null) return limitText(card) ?? 'No limit set';
  return card.available < 0 ? `${money(-card.available)} over limit` : `${money(card.available)} ${word}`;
};

export const utilText = (pct) => (pct === null ? null : pct > 999 ? 'Over 999%' : `${pct < 10 && pct > 0 ? pct.toFixed(1) : Math.round(pct)}%`);

export const dueText = (card) => {
  if (card.dueInDays === null) return null;
  if (card.billPaid) return `Paid · due ${card.dueLabel}`;
  if (card.dueInDays === 0) return 'Due today';
  return card.dueInDays === 1 ? 'Due tomorrow' : `Due in ${card.dueInDays} days`;
};
