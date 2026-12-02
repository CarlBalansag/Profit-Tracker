// Whether a purchase counts toward money totals and stock. One rule, in two
// shapes: a JS predicate for rows already loaded, and a Prisma `where`
// fragment for loaders that filter in the query. A cancelled order the store
// never charged for must not count anywhere; one that was charged and refunded
// counts like any return (its refund row nets it to zero).
import { beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import * as shared from '../../shared/finance.mjs';

const require = createRequire(import.meta.url);
const harness = require('../../qa/harness.cjs');
const api = require('../services/decimalFinance.js');

beforeEach(() => harness.reset());

const when = new Date('2026-11-20T12:00:00Z');
const cases = [
  ['a normal purchase', {}, true],
  ['a normal purchase with a receiving step', { status: 'PURCHASED', receiving_status: 'ON_HAND' }, true],
  ['a cancel you were not charged for', { cancelled_at: when, cancel_kind: 'not_charged' }, false],
  ['a cancel that was charged and refunded', { cancelled_at: when, cancel_kind: 'refunded' }, true],
  ['an old cancel action awaiting review', { cancelled_at: when }, false],
  ['an old dropdown cancel', { status: 'CANCELLED' }, false],
  ['an old dropdown cancel in lower case', { status: 'cancelled' }, false],
  ['an old receiving-status cancel', { receiving_status: 'CANCELLED' }, false],
];

describe('countsAsPurchase', () => {
  for (const [name, inv, expected] of cases) {
    it(`${expected ? 'counts' : 'drops'} ${name}`, () => {
      expect(api.countsAsPurchase(inv)).toBe(expected);
      expect(shared.countsAsPurchase(inv)).toBe(expected);
    });
  }
});

describe('COUNTING_PURCHASE_WHERE', () => {
  it('selects exactly the purchases the predicate counts', async () => {
    // Upper-case legacy values are what the app writes; the lower-case case is
    // a predicate-only safety net, so it is left out of the query comparison.
    const seeded = cases.filter(([, inv]) => inv.status !== 'cancelled');
    harness.db.inventory = seeded.map(([name, inv], index) => ({
      id: `inv-${index}`, user_id: harness.ids.user, product_name: name, status: 'PURCHASED', receiving_status: null,
      cancelled_at: null, cancel_kind: null, ...inv,
    }));
    const rows = await harness.prisma.inventory.findMany({ where: { user_id: harness.ids.user, ...api.COUNTING_PURCHASE_WHERE } });
    const expected = seeded.map(([, , counts], index) => (counts ? `inv-${index}` : null)).filter(Boolean);
    expect(rows.map((r) => r.id).sort()).toEqual(expected.sort());
  });
});

describe('isAwaitingCancelReview', () => {
  it('flags old cancels with no cancel_kind only', () => {
    expect(api.isAwaitingCancelReview({ status: 'CANCELLED' })).toBe(true);
    expect(api.isAwaitingCancelReview({ receiving_status: 'CANCELLED' })).toBe(true);
    expect(api.isAwaitingCancelReview({ cancelled_at: when })).toBe(true);
    expect(api.isAwaitingCancelReview({ cancelled_at: when, cancel_kind: 'not_charged' })).toBe(false);
    expect(api.isAwaitingCancelReview({ status: 'PURCHASED' })).toBe(false);
  });
});
