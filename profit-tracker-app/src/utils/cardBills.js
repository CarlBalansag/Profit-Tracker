// Wording and bar widths for card bills. The money itself comes worked out from
// the server (services/cardBills.js, the same numbers the MCP tools give).
import { formatDollars } from './money';

export const day = (date) => (date ? new Date(`${date}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : null);

export const ALLOCATIONS = { reselling: 'Reselling', personal: 'Personal', mixed: 'Mixed' };

export function billPill(bill) {
  if (!bill) return null;
  if (bill.status === 'unconfigured') return { label: 'Unconfigured', tone: 'none' };
  if (bill.statement_balance === 0) return { label: '$0 Statement', tone: 'green' };
  if (bill.status === 'paid') return { label: 'Paid', tone: 'green' };
  if (bill.status === 'partial') return { label: 'Partial', tone: 'amber' };
  // The card's ledger uses the same words (CardLedger.jsx).
  if (bill.status === 'assumed_paid') return { label: 'Assumed paid', tone: 'none' };
  if (bill.status === 'nothing_owed') return { label: 'No reselling owed', tone: 'none' };
  return { label: 'Unpaid', tone: 'red' };
}

export function cycleText(bill) {
  if (bill.statement_balance === 0) return `Statement $0 — nothing due ${day(bill.due_date)}`;
  return [bill.statement_close_date && `Closes ${day(bill.statement_close_date)}`, bill.due_date && `Due ${day(bill.due_date)}`].filter(Boolean).join(' · ');
}

export function progressText(bill) {
  const { statement_balance: balance, amount_paid: paid, remaining_due: left } = bill;
  if (balance === null) return paid > 0 ? `${formatDollars(paid)} paid` : null;
  // Below zero the card owes the user, after payments that went over too.
  if (left < 0) return `-${formatDollars(-left)} credit`;
  if (balance === 0) return null;
  if (left === 0) return `${formatDollars(paid)} paid in full`;
  if (bill.status === 'paid') return `Marked paid · ${formatDollars(paid)} of ${formatDollars(balance)} recorded`;
  return `${formatDollars(paid)} paid · ${formatDollars(left)} left of ${formatDollars(balance)}`;
}

// The bar's parts as a share of the statement, shrunk to fit when overpaid.
export function barParts(bill) {
  if (!(bill.statement_balance > 0)) return [];
  const whole = Math.max(bill.statement_balance, bill.amount_paid);
  return [
    { key: 'reselling', label: 'Reselling', amount: bill.reselling_paid },
    { key: 'personal', label: 'Personal', amount: bill.personal_paid },
    { key: 'other', label: 'Mixed or not said', amount: bill.unallocated_paid },
  ].filter((p) => p.amount > 0).map((p) => ({ ...p, width: (p.amount / whole) * 100 }));
}

// Whether a paid mark can be taken off by hand: payments that cover the bill
// keep it paid whatever the mark says.
export const markedByHand = (bill) => Boolean(bill?.marked_paid_in_todo && (bill.remaining_due === null || bill.remaining_due > 0));
