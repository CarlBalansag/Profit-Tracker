import { describe, expect, it } from 'vitest';
import { barParts, billPill, markedByHand, progressText } from './cardBills';

const bill = (over) => ({ statement_balance: 100, amount_paid: 0, remaining_due: 100, status: 'unpaid', reselling_paid: 0, personal_paid: 0, unallocated_paid: 0, ...over });

describe('card bill wording', () => {
  it('says what is paid and left, including overpaid and marked by hand', () => {
    expect(progressText(bill({ amount_paid: 40, remaining_due: 60, status: 'partial' }))).toBe('$40.00 paid · $60.00 left of $100.00');
    expect(progressText(bill({ amount_paid: 100, remaining_due: 0, status: 'paid' }))).toBe('$100.00 paid in full');
    expect(progressText(bill({ amount_paid: 130, remaining_due: -30, status: 'paid' }))).toBe('-$30.00 credit');
    expect(progressText(bill({ amount_paid: 40, remaining_due: 60, status: 'paid' }))).toBe('Marked paid · $40.00 of $100.00 recorded');
    expect(progressText(bill({ statement_balance: null, remaining_due: null, amount_paid: 25 }))).toBe('$25.00 paid');
    expect(progressText(bill({ statement_balance: null, remaining_due: null }))).toBeNull();
  });

  it('keeps the bar inside its width when a bill is overpaid', () => {
    const parts = barParts(bill({ amount_paid: 200, reselling_paid: 150, unallocated_paid: 50, remaining_due: -100 }));
    expect(parts.map((p) => [p.key, p.width])).toEqual([['reselling', 75], ['other', 25]]);
    expect(barParts(bill({ statement_balance: -5, amount_paid: 10, reselling_paid: 10 }))).toEqual([]);
  });

  it('labels each state and knows a mark the payments do not cover', () => {
    expect(['unpaid', 'partial', 'paid', 'unconfigured'].map((status) => billPill(bill({ status })).label)).toEqual(['Unpaid', 'Partial', 'Paid', 'Unconfigured']);
    expect(['assumed_paid', 'nothing_owed'].map((status) => billPill(bill({ status, statement_balance: null })))).toEqual([{ label: 'Assumed paid', tone: 'none' }, { label: 'No reselling owed', tone: 'none' }]);
    expect(markedByHand(bill({ marked_paid_in_todo: true, remaining_due: null }))).toBe(true);
    expect(markedByHand(bill({ marked_paid_in_todo: true, remaining_due: 60 }))).toBe(true);
    expect(markedByHand(bill({ marked_paid_in_todo: true, remaining_due: 0 }))).toBe(false);
    expect(markedByHand(bill({ marked_paid_in_todo: false }))).toBe(false);
  });
});
