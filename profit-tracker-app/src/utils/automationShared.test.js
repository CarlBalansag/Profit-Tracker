import { describe, expect, it } from 'vitest';
import { canUndo, reasonText, undoLabel, undoText } from './automationShared';

const names = { p4d: 'Points4Days' };
const entry = (source, detail, over = {}) => ({ source, kind: 'status', undo_state: 'available', created_at: '2026-12-16T20:00:00Z', detail, ...over });

describe('reasonText', () => {
  it('carrier: delivered with the carrier date, or a problem', () => {
    const reason = { kind: 'carrier', carrier: 'UPS', carrier_status: 'Delivered', delivered_at: '2026-12-16T14:14:00' };
    expect(reasonText(entry('carrier', { action: 'mark_delivered', reason }))).toBe('UPS says delivered Dec 16, 2:14 PM');
    expect(reasonText(entry('carrier', { action: 'carrier_problem', reason: { kind: 'carrier', carrier: 'FedEx', carrier_status: 'Exception' } }, { kind: 'event' }))).toBe('FedEx reports a problem');
  });
  it('cashout: names the site, falls back to the id', () => {
    const d = { action: 'receipt_received', provider: 'p4d', received_line_ids: ['1', '2'] };
    expect(reasonText(entry('cashout', d), names)).toBe('Points4Days received items: all 5 checks passed');
    expect(reasonText(entry('cashout', { ...d, provider: 'zz' }), names)).toBe('zz received items: all 5 checks passed');
    expect(reasonText(entry('cashout', { action: 'receipt_received', provider: 'p4d' }), names)).toBe('Points4Days received items: all 5 checks passed');
  });
  it('recurring and catalog', () => {
    expect(reasonText(entry('recurring', { reason: { kind: 'recurring', name: 'Netflix', frequency: 'monthly' } }, { kind: 'change' }))).toBe('Monthly recurring expense: Netflix');
    expect(reasonText(entry('catalog', { reason: { kind: 'catalog', card_name: 'Chase Freedom' } }, { kind: 'change' }))).toBe('The card list changed Chase Freedom');
  });
  it('email keeps its text', () => {
    expect(reasonText(entry('email', {}))).toBe('From your email');
    expect(reasonText(entry('email', {}, { email_source: { store: 'Points4Days', order_number: '218246', email: { kind: 'payout' } } }))).toBe('Points4Days receipt 218246');
  });
});

describe('revert wording and rules', () => {
  it('says Revert and asks the general question', () => {
    expect(undoLabel('shipping')).toBe('Revert');
    expect(undoText('shipping')).toBe('Put this back the way it was?');
  });
  it('a carrier problem cannot be reverted', () => {
    expect(canUndo(entry('carrier', { action: 'carrier_problem' }, { kind: 'event' }))).toBe(false);
    expect(canUndo(entry('carrier', { action: 'mark_delivered' }))).toBe(true);
  });
});
