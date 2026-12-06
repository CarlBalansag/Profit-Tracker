// Received items read from LA / Points4Days, matched to the user's sales by
// tracking number. Pure functions: no database, no network.
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { toReceivedRow, buildUnits, matchRows, trackingKey } = require('../services/cashouts/receivedMatch');

const TRACKING = 'TBA335237415475';
let nextLine = 1;
const row = (over = {}) => ({
  line_id: String(nextLine++), receipt_id: '13905', created_on: '2026-10-12', item: 'Some item',
  qty: 1, unit_price: 270, commission: 2.5, status: 'RECEIVING', verified: true, void: false, paid: false,
  tracking_numbers: [TRACKING], ...over,
});
const sale = (id, over = {}) => ({
  id, quantity: 1, refunded_qty: 0, unit_price: 270, sale_group_id: null, workflow_status: 'OUTBOUND', paid_at: null,
  inventory: { purchase_date: new Date('2026-10-01T12:00:00.000Z'), tracking_number: TRACKING }, ...over,
});

describe('matchRows', () => {
  it('matches one row to one sale on 5 of 5', () => {
    const units = buildUnits([sale('s1')]);
    const out = matchRows([row()], units);
    expect(out.rows[0]).toMatchObject({
      state: 'matched', score: 5, unitKey: units[0].key, saleId: 's1', problem: null,
      checks: { tracking: true, oneSale: true, quantity: true, price: true, date: true },
    });
    expect(out.units[0]).toMatchObject({ key: units[0].key, received: 1, quantity: 1, complete: true, allCertain: true });
  });

  it('fits a two-colour box to one multi-item sale by price and quantity', () => {
    const units = buildUnits([
      sale('s1', { unit_price: 42.5, sale_group_id: 'g1' }),
      sale('s2', { unit_price: 42.5, sale_group_id: 'g1' }),
    ]);
    expect(units).toHaveLength(1);
    expect(units[0].saleIds).toEqual(['s1', 's2']);
    const out = matchRows([row({ unit_price: 42.5 }), row({ unit_price: 42.5 })], units);
    expect(out.rows.map((r) => r.state)).toEqual(['matched', 'matched']);
    expect(out.rows.map((r) => r.saleId)).toEqual(['s1', 's2']);
    expect(out.units[0]).toMatchObject({ received: 2, quantity: 2, complete: true, allCertain: true });
  });

  it('box split across two sales: each row goes to the sale with its price', () => {
    const units = buildUnits([sale('a', { unit_price: 270 }), sale('b', { unit_price: 98 })]);
    const out = matchRows([row({ unit_price: 98 }), row({ unit_price: 270 })], units);
    expect(out.rows.map((r) => [r.state, r.saleId])).toEqual([['matched', 'b'], ['matched', 'a']]);
    expect(out.units.every((u) => u.complete && u.allCertain)).toBe(true);
  });

  it('two separate sales with the same tracking and price are ambiguous', () => {
    const units = buildUnits([sale('a'), sale('b')]);
    const out = matchRows([row(), row()], units);
    for (const r of out.rows) {
      expect(r).toMatchObject({ state: 'ambiguous', score: 4, unitKey: null, saleId: null });
      expect(r.checks.oneSale).toBe(false);
      expect(r.problem).toBe('Two sales with this tracking number match; pick one.');
    }
    expect(out.units.every((u) => !u.complete && u.received === 0)).toBe(true);
  });

  it('wrong price is a mismatch that says both prices', () => {
    const units = buildUnits([sale('s1', { unit_price: 270 })]);
    const out = matchRows([row({ unit_price: 262 })], units);
    const [r] = out.rows;
    expect(r.state).toBe('mismatch');
    expect(r.checks.price).toBe(false);
    expect(r.score).toBe(4);
    expect(r.problem).toContain('$262.00');
    expect(r.problem).toContain('$270.00');
    expect(out.units[0]).toMatchObject({ complete: false, allCertain: false });
  });

  it('more received than sold fails quantity', () => {
    const units = buildUnits([sale('s1', { quantity: 1 })]);
    const out = matchRows([row({ qty: 2 })], units);
    expect(out.rows[0]).toMatchObject({ state: 'mismatch', score: 4, problem: 'Received 2, your sale has 1.' });
    expect(out.rows[0].checks.quantity).toBe(false);
    expect(out.units[0].complete).toBe(false);
  });

  it('more received than sold across rows fails quantity on every row of that price', () => {
    const units = buildUnits([sale('s1', { quantity: 1 })]);
    const out = matchRows([row(), row()], units);
    expect(out.rows.map((r) => r.checks.quantity)).toEqual([false, false]);
    expect(out.rows[0].problem).toBe('Received 2, your sale has 1.');
  });

  it('refunded units are not counted as sold', () => {
    const units = buildUnits([sale('s1', { quantity: 2, refunded_qty: 1 })]);
    expect(units[0].lines[0].quantity).toBe(1);
    const out = matchRows([row({ qty: 2 })], units);
    expect(out.rows[0].checks.quantity).toBe(false);
  });

  it('less received waits: matched, unit not complete', () => {
    const units = buildUnits([sale('s1', { quantity: 2 })]);
    const out = matchRows([row({ qty: 1 })], units);
    expect(out.rows[0]).toMatchObject({ state: 'matched', score: 5 });
    expect(out.units[0]).toMatchObject({ received: 1, quantity: 2, complete: false, allCertain: true });
  });

  it('received before the purchase date fails the date check', () => {
    const units = buildUnits([sale('s1')]);
    const out = matchRows([row({ created_on: '2026-09-30' })], units);
    expect(out.rows[0]).toMatchObject({ state: 'mismatch', score: 4 });
    expect(out.rows[0].checks.date).toBe(false);
    expect(out.units[0].allCertain).toBe(false);
  });

  it('a missing received date fails the date check; a Date object is compared by day', () => {
    const units = buildUnits([sale('s1')]);
    expect(matchRows([row({ created_on: null })], units).rows[0].checks.date).toBe(false);
    const sameDay = matchRows([row({ created_on: new Date('2026-10-01T00:00:00.000Z') })], units);
    expect(sameDay.rows[0].state).toBe('matched');
  });

  it('no candidate sale is unmatched', () => {
    const out = matchRows([row()], []);
    expect(out.rows[0]).toMatchObject({
      state: 'unmatched', score: 0, unitKey: null, saleId: null, problem: 'No sale has this tracking number.',
    });
    expect(out.units).toEqual([]);
  });

  it('a sale with no price yet skips the price check', () => {
    for (const price of [null, 0]) {
      const units = buildUnits([sale('s1', { unit_price: price })]);
      expect(units[0].lines[0].price).toBeNull();
      const out = matchRows([row({ unit_price: 123.45 })], units);
      expect(out.rows[0]).toMatchObject({ state: 'matched', score: 5 });
      expect(out.units[0].complete).toBe(true);
    }
  });

  it('prices within a cent pass (saved Decimal-like values compared in cents)', () => {
    const units = buildUnits([sale('s1', { unit_price: 42.5 })]);
    const out = matchRows([row({ unit_price: { toString: () => '42.51' } })], units);
    expect(out.rows[0].state).toBe('matched');
  });

  it('tracking compared without case or spaces', () => {
    expect(trackingKey('  tba 3352 37415475 ')).toBe('TBA335237415475');
    expect(trackingKey(null)).toBe('');
  });
});

describe('buildUnits', () => {
  it('keeps stand-alone sales as one unit each, with day-only purchase dates and paid flag', () => {
    const units = buildUnits([sale('b'), sale('a', { paid_at: new Date(), workflow_status: 'PAID' })]);
    expect(units.map((u) => u.saleIds)).toEqual([['a'], ['b']]);
    expect(units[0].lines[0]).toEqual({ saleId: 'a', quantity: 1, price: 270, purchaseDate: '2026-10-01', status: 'PAID', paid: true });
  });
});

// The fixture row the import tests use (values made up).
const tableRow = (over) => ({
  f_id: 12140, f_receipt: 13905, f_item: 'AMZ-ECHO-DOT-5-CHARCOAL', f_upc: '840080503653', f_model: 'B09B8V1LZ3',
  f_qty: 4, f_price: 39.99, f_commission: 2.51, f_total_price: 42.5, f_ext_total: 170, f_ext_expense: 0, f_net_total: 170,
  f_created: 'Mon Oct 12 2026 12:51:21 -0700', f_tracking: 'tba335237415475', f_paid: null, f_void: 0, f_verified: 1, f_status: 'RECEIVING',
  ...over,
});

describe('toReceivedRow', () => {
  it('maps a table row as the site shows it', () => {
    expect(toReceivedRow(tableRow())).toEqual({
      line_id: '12140', receipt_id: '13905', created_on: '2026-10-12', item: 'AMZ-ECHO-DOT-5-CHARCOAL',
      qty: 4, unit_price: 42.5, commission: 2.51, status: 'RECEIVING', verified: true, void: false, paid: false,
      tracking_numbers: ['TBA335237415475'],
    });
  });

  it('reads a voided line as void', () => {
    expect(toReceivedRow(tableRow({ f_void: 1 })).void).toBe(true);
  });

  it('reads the paid column as paid only when it holds a value', () => {
    expect(toReceivedRow(tableRow({ f_paid: '11/19/2026' })).paid).toBe(true);
    for (const empty of [null, '', 0, '0', 'false', ' ']) expect(toReceivedRow(tableRow({ f_paid: empty })).paid).toBe(false);
  });

  it('returns null without a line ID', () => {
    expect(toReceivedRow(tableRow({ f_id: null }))).toBeNull();
    expect(toReceivedRow(tableRow({ f_id: undefined }))).toBeNull();
    expect(toReceivedRow(null)).toBeNull();
  });
});
