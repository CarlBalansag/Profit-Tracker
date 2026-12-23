// Display helpers for the Friends screens.
import { describe, expect, it } from 'vitest';
import { feedDayLabel } from './friendsFormat';

describe('feedDayLabel', () => {
  // Buy and sale dates are the calendar day the person typed, so Today and
  // Yesterday follow the viewer's own day, not UTC's.
  it('names today, yesterday, then the date, by the local day', () => {
    const now = new Date(2026, 11, 22, 15, 0);
    expect(feedDayLabel('2026-12-22', now)).toBe('Today');
    expect(feedDayLabel('2026-12-21', now)).toBe('Yesterday');
    expect(feedDayLabel('2026-12-20', now)).toBe('Sun, Dec 20');
    expect(feedDayLabel('2026-11-30', now)).toBe('Mon, Nov 30');
    expect(feedDayLabel('2027-01-01', new Date(2027, 0, 1, 9))).toBe('Today');
    expect(feedDayLabel('2026-12-31', new Date(2027, 0, 1, 9))).toBe('Yesterday');
  });

  it('late in the evening, today is still today', () => {
    expect(feedDayLabel('2026-12-22', new Date(2026, 11, 22, 23, 30))).toBe('Today');
    expect(feedDayLabel('2026-12-22', new Date(2026, 11, 23, 0, 30))).toBe('Yesterday');
  });
});
