// The Friends charts: one line per friend, grouped weekly bars and the
// where-they-buy bars, each with a plain table of its numbers.
import '@testing-library/jest-dom/vitest';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { PlaceBars, TrendChart, WeekBars } from './FriendsCharts';
import { signedMoney, money, todayKey, weeksOf } from './friendsFormat';

const days = (() => {
  const today = new Date();
  return Array.from({ length: 30 }, (_, i) => todayKey(new Date(today.getFullYear(), today.getMonth(), today.getDate() - 29 + i)));
})();
afterEach(cleanup);

const ramp = (step) => days.map((_, i) => i * step);
const lines = [
  { key: 'maya', label: 'Maya Chen', short: 'Maya', color: 'var(--dp-friend-1)', values: ramp(10) },
  { key: 'sam', label: 'Sam Ortiz', short: 'Sam', color: 'var(--dp-friend-2)', values: ramp(5) },
];

describe('TrendChart', () => {
  it('two friends with the same name both show without a key clash', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const lines = [
        { key: 'alex1', label: 'Alex Kim', short: 'Alex', color: 'var(--dp-friend-1)', values: ramp(2) },
        { key: 'alex2', label: 'Alex Kim', short: 'Alex', color: 'var(--dp-friend-2)', values: ramp(3) },
      ];
      render(<TrendChart label="Profit" lines={lines} days={days} />);
      fireEvent.keyDown(screen.getByRole('img', { name: /Profit/ }), { key: 'ArrowLeft' });
      expect(screen.getByRole('status')).toBeInTheDocument();
      expect(errors.mock.calls.flat().join(' ')).not.toMatch(/same key/);
    } finally {
      errors.mockRestore();
    }
  });

  it('draws one line per friend with its end label', () => {
    const { container } = render(<TrendChart label="Profit by friend" lines={lines} days={days} format={signedMoney} />);
    expect(container.querySelectorAll('path[data-line]')).toHaveLength(2);
    const chart = screen.getByRole('img', { name: 'Profit by friend' });
    expect(within(chart).getByText('Maya')).toBeInTheDocument();
    expect(within(chart).getByText('+$290')).toBeInTheDocument();
    expect(within(chart).getByText('Sam')).toBeInTheDocument();
    expect(within(chart).getByText('+$145')).toBeInTheDocument();
  });

  it('shows the hovered day', () => {
    render(<TrendChart label="Profit by friend" lines={lines} days={days} format={signedMoney} />);
    const chart = screen.getByRole('img', { name: 'Profit by friend' });
    fireEvent.keyDown(chart, { key: 'ArrowLeft' });
    const tip = screen.getByRole('status');
    expect(tip).toHaveTextContent('Today');
    fireEvent.keyDown(chart, { key: 'ArrowLeft' });
    expect(tip).toHaveTextContent('Yesterday');
    expect(tip).toHaveTextContent('Maya Chen');
    expect(tip).toHaveTextContent('+$280');
    expect(tip).toHaveTextContent('+$140');
    fireEvent.keyDown(chart, { key: 'Escape' });
    expect(screen.queryByRole('status')).toBeNull();
  });
});

describe('WeekBars', () => {
  it('draws a bar per series per week', () => {
    const weeks = weeksOf(days);
    const series = [
      { label: 'Spent', color: 'var(--dp-friend-neutral)', values: weeks.map((_, i) => 100 + i) },
      { label: 'Sales', color: 'var(--dp-friend-1)', values: weeks.map((_, i) => 200 + i) },
    ];
    const { container } = render(<WeekBars label="Spent and sales by week" weeks={weeks} series={series} format={money} />);
    expect(container.querySelectorAll('[data-bar]')).toHaveLength(10);
  });
});

describe('PlaceBars', () => {
  it('two places with the same name both show without a key clash', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      render(<PlaceBars label="Where they buy" rows={[{ name: 'Other', value: 300 }, { name: 'Other', value: 100 }]} color="var(--dp-friend-1)" format={money} />);
      expect(within(screen.getByRole('list', { name: 'Where they buy' })).getAllByRole('listitem')).toHaveLength(2);
      expect(errors.mock.calls.flat().join(' ')).not.toMatch(/same key/);
    } finally {
      errors.mockRestore();
    }
  });

  it('shows each place with its share', () => {
    render(<PlaceBars label="Where they buy" rows={[{ name: 'Target', value: 300 }, { name: 'Walmart', value: 100 }]} color="var(--dp-friend-1)" format={money} />);
    const list = screen.getByRole('list', { name: 'Where they buy' });
    expect(within(list).getByText('Target')).toBeInTheDocument();
    expect(within(list).getByText('75%')).toBeInTheDocument();
    expect(within(list).getByText('25%')).toBeInTheDocument();
    expect(within(list).getByText('$300')).toBeInTheDocument();
  });
});

describe('every chart has a table of its numbers', () => {
  it('trend and week bars', () => {
    const weeks = weeksOf(days);
    render(
      <>
        <TrendChart label="Profit by friend" lines={lines} days={days} format={signedMoney} />
        <WeekBars label="Spent and sales by week" weeks={weeks} series={[{ label: 'Spent', color: 'red', values: weeks.map(() => 50) }]} format={money} />
      </>,
    );
    const trend = screen.getByRole('table', { name: 'Profit by friend' });
    expect(within(trend).getAllByRole('row')).toHaveLength(31);
    expect(within(trend).getByRole('columnheader', { name: 'Maya Chen' })).toBeInTheDocument();
    const bars = screen.getByRole('table', { name: 'Spent and sales by week' });
    expect(within(bars).getAllByRole('row')).toHaveLength(6);
  });
});
