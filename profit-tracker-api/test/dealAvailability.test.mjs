import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { dealClosedReason } = require('../services/cashouts/dealEnds');
const { isLive } = require('../services/cashouts/dealAlerts');

const open = { id: '1', payout: 100, status: 'active', expiresAt: null };

describe('dealClosedReason', () => {
  it('is null for a deal still taking units, or one listed before availability existed', () => {
    expect(dealClosedReason({ ...open, available: true })).toBeNull();
    expect(dealClosedReason(open)).toBeNull();
  });

  it('names a full deal, a locked one, and a closed or ended one', () => {
    expect(dealClosedReason({ ...open, available: false, capacity: { full: true } })).toBe('This deal is full.');
    expect(dealClosedReason({ ...open, available: false, capacity: { locked: true } })).toBe('Commitments are locked for this deal.');
    expect(dealClosedReason({ ...open, status: 'closed' })).toBe('This deal has closed.');
    expect(dealClosedReason({ ...open, expiresAt: '2000-01-01T00:00:00.000Z' })).toBe('This deal has closed.');
    expect(dealClosedReason({ ...open, available: false })).toBe('This deal has closed.');
  });
});

describe('deal alerts only for deals taking units', () => {
  it('skips a deal that is not available', () => {
    expect(isLive({ ...open, available: false })).toBe(false);
    expect(isLive(open)).toBe(true);
    expect(isLive({ ...open, available: true })).toBe(true);
  });
});
