import { describe, expect, it } from 'vitest';
import { canWaitForCharge, chargePayload } from './cardCharge';

const credit = { type: 'Credit' };

describe('Not charged yet: when it can be ticked', () => {
  it.each([['Pre Order', true], ['PURCHASED', true], ['SHIPPED_IN', false], ['DELIVERED', false], ['On Hand', false], ['SOLD', false], ['CANCELLED', false]])('%s: %s', (status, can) => {
    expect(canWaitForCharge({ card: credit, status })).toBe(can);
  });
  it('needs a credit card and no tracking number', () => {
    expect(canWaitForCharge({ card: { type: 'Debit' }, status: 'PURCHASED' })).toBe(false);
    expect(canWaitForCharge({ card: undefined, status: 'PURCHASED' })).toBe(false);
    expect(canWaitForCharge({ card: credit, status: 'PURCHASED', tracking: ' 1Z ' })).toBe(false);
    expect(canWaitForCharge({ card: credit, status: 'PURCHASED', tracking: '  ' })).toBe(true);
  });
});

describe('Not charged yet: what a save sends', () => {
  const base = { card: credit, canWait: true, waiting: false, date: '' };
  it('a tick that is hidden, or on another kind of card, is not sent as on', () => {
    expect(chargePayload(base)).toEqual({ not_charged_yet: false, card_charged_date: null });
    expect(chargePayload({ ...base, waiting: true })).toEqual({ not_charged_yet: true, card_charged_date: null });
    expect(chargePayload({ ...base, waiting: true, canWait: false })).toEqual({ not_charged_yet: false, card_charged_date: null });
    expect(chargePayload({ ...base, card: { type: 'Debit' }, date: '2026-12-02' })).toEqual({ not_charged_yet: false, card_charged_date: null });
  });
  it('an edit that did not touch them sends neither', () => {
    expect(chargePayload({ ...base, waiting: true, saved: { waiting: true, date: '' } })).toEqual({});
    expect(chargePayload({ ...base, date: '2026-12-02', saved: { waiting: false, date: '2026-12-02' } })).toEqual({});
    expect(chargePayload({ ...base, date: '2026-12-02', saved: { waiting: true, date: '' } })).toEqual({ not_charged_yet: false, card_charged_date: '2026-12-02' });
  });
});
