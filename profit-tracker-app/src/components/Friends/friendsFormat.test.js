// Display helpers for the Friends screens.
import { describe, expect, it } from 'vitest';
import { feedDayLabel } from './friendsFormat';

describe('feedDayLabel', () => {
  it('names today, yesterday, then the date, in UTC days', () => {
    const now = new Date('2026-12-22T15:00:00Z');
    expect(feedDayLabel('2026-12-22', now)).toBe('Today');
    expect(feedDayLabel('2026-12-21', now)).toBe('Yesterday');
    expect(feedDayLabel('2026-12-20', now)).toBe('Sun, Dec 20');
    expect(feedDayLabel('2026-11-30', now)).toBe('Mon, Nov 30');
    // 01:00 UTC on the 23rd is still the 22nd in the US, but Friends days are UTC.
    expect(feedDayLabel('2026-12-22', new Date('2026-12-23T01:00:00Z'))).toBe('Yesterday');
  });
});
