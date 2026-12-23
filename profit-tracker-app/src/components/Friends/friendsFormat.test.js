// Display helpers for the Friends screens.
import { describe, expect, it } from 'vitest';
import { feedDayLabel, friendColor, runningTotals, todayKey, weeksOf } from './friendsFormat';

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

describe('30-day helpers', () => {
  it('todayKey is the viewer’s own day', () => {
    expect(todayKey(new Date(2026, 11, 22, 23, 30))).toBe('2026-12-22');
    expect(todayKey(new Date(2026, 0, 5, 0, 5))).toBe('2026-01-05');
  });

  it('weeksOf splits the 30 days into 7, 7, 7, 7 and 2', () => {
    const days = Array.from({ length: 30 }, (_, i) => new Date(Date.UTC(2026, 10, 23 + i)).toISOString().slice(0, 10));
    const weeks = weeksOf(days);
    expect(weeks.map((w) => w.days.length)).toEqual([7, 7, 7, 7, 2]);
    expect(weeks[0]).toMatchObject({ from: '2026-11-23', to: '2026-11-29', label: 'Nov 23–29', short: 'Nov 23', tiny: '11/23' });
    expect(weeks[1].label).toBe('Nov 30–Dec 6');
    expect(weeks[4]).toMatchObject({ from: '2026-12-21', to: '2026-12-22', tiny: '12/21' });
  });

  it('runningTotals adds up as it goes', () => {
    expect(runningTotals([1, -2, 5])).toEqual([1, -1, 4]);
    expect(runningTotals([])).toEqual([]);
  });

  it('friendColor names the theme colour, wrapping after eight', () => {
    expect(friendColor(1)).toBe('var(--dp-friend-1)');
    expect(friendColor(8)).toBe('var(--dp-friend-8)');
    expect(friendColor(9)).toBe('var(--dp-friend-1)');
    expect(friendColor(null)).toBe('var(--dp-friend-1)');
  });
});
