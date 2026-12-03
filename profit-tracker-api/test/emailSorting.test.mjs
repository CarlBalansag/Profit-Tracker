// Sorting Amazon orders by who they ship to (name lists) and by category words.
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { sortOrder } = require('../services/email/sorting.js');

const order = (over) => ({ merchant: 'amazon', ship_to: null, ship_name: null, items: [], ...over });
const base = { homeState: 'CA', personalWords: [], personalNames: [], cashoutNames: [], cashoutLabels: {}, pastNames: [] };

describe('sorting Amazon orders by name', () => {
  it('a cash-out name means cashout, with the connection and its label', () => {
    const opts = { ...base, cashoutNames: [{ name: 'csg', connectionId: 'c1' }], cashoutLabels: { c1: 'EB' } };
    expect(sortOrder(order({ ship_name: 'CSG' }), opts)).toEqual({ leaning: 'cashout', cashoutConnectionId: 'c1', reason: 'Ships to CSG (EB)' });
  });
  it('leaves the label off when the connection has none', () => {
    const opts = { ...base, cashoutNames: [{ name: 'csg', connectionId: 'c1' }] };
    expect(sortOrder(order({ ship_name: 'CSG' }), opts)).toEqual({ leaning: 'cashout', cashoutConnectionId: 'c1', reason: 'Ships to CSG' });
  });
  it('a personal name means personal', () => {
    expect(sortOrder(order({ ship_name: 'Nick' }), { ...base, personalNames: ['nick'] })).toMatchObject({ leaning: 'personal', reason: 'Ships to Nick' });
  });
  it('a name in both lists is a cash-out', () => {
    const opts = { ...base, personalNames: ['csg'], cashoutNames: [{ name: 'CSG', connectionId: 'c1' }] };
    expect(sortOrder(order({ ship_name: 'CSG' }), opts).leaning).toBe('cashout');
  });
  it('matches the whole name or its start up to a non-letter, any case', () => {
    const kind = (ship_name, opts) => sortOrder(order({ ship_name }), { ...base, ...opts }).leaning;
    expect(kind('Sam4521', { personalNames: ['sam'] })).toBe('personal');
    expect(kind('sam4521', { personalNames: ['Sam4521'] })).toBe('personal');
    expect(kind('  Nick ', { personalNames: ['nick'] })).toBe('personal');
    expect(kind('XYZ #1234', { cashoutNames: [{ name: 'XYZ', connectionId: 'c1' }] })).toBe('cashout');
    expect(kind('CSG - Bob', { cashoutNames: [{ name: 'csg', connectionId: 'c1' }] })).toBe('cashout');
    // Not at a letter: a longer word is another name.
    expect(kind('Sam4521', { personalNames: ['Sa'] })).toBe('ask');
    expect(kind('CSGO Fan', { cashoutNames: [{ name: 'CSG', connectionId: 'c1' }] })).toBe('ask');
    expect(kind('Nicklaus', { personalNames: ['Nick'] })).toBe('ask');
    expect(kind('Not Sam', { personalNames: ['sam'] })).toBe('ask');
  });
  it('the longest matching keyword wins', () => {
    const cashoutNames = [{ name: 'CSG', connectionId: 'A' }, { name: 'CSG2', connectionId: 'B' }];
    expect(sortOrder(order({ ship_name: 'CSG2 LLC' }), { ...base, cashoutNames })).toMatchObject({ leaning: 'cashout', cashoutConnectionId: 'B' });
    expect(sortOrder(order({ ship_name: 'CSG LLC' }), { ...base, cashoutNames })).toMatchObject({ cashoutConnectionId: 'A' });
    expect(sortOrder(order({ ship_name: 'CSG2 LLC' }), { ...base, cashoutNames: [...cashoutNames].reverse() })).toMatchObject({ cashoutConnectionId: 'B' });
    expect(sortOrder(order({ ship_name: 'Sam4521' }), { ...base, personalNames: ['Sam', 'Sam4521'] }).leaning).toBe('personal');
  });
  it('personal words match an Amazon category', () => {
    expect(sortOrder(order({ items: [{ name: 'Pet Supplies', category: true }] }), { ...base, personalWords: ['pet'] })).toMatchObject({ leaning: 'personal' });
  });
  it('the home state no longer sets Amazon orders aside or sends them away', () => {
    expect(sortOrder(order({ ship_name: 'Someone', ship_to: 'SACRAMENTO, CA', items: [{ name: 'Pet Supplies', category: true }] }), base)).toEqual({ leaning: 'ask', reason: null });
    expect(sortOrder(order({ ship_name: 'Someone', ship_to: 'MIDDLETOWN, DE', items: [{ name: 'Jewelry', category: true }] }), base)).toEqual({ leaning: 'ask', reason: null });
  });
  it('names are for Amazon only', () => {
    const opts = { ...base, cashoutNames: [{ name: 'csg', connectionId: 'c1' }] };
    expect(sortOrder(order({ merchant: 'bestbuy', ship_name: 'CSG' }), opts).leaning).toBe('ask');
  });
});
