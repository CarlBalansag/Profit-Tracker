import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import DashboardGoalsCard from './DashboardGoalsCard';
import GoalCard from './GoalCard';
import GoalGroupCard from './GoalGroupCard';
import { goalName, neededText, formatValue, byUrgency, groupGoals } from './goalMeta';
import { fireEvent } from '@testing-library/react';

afterEach(cleanup);

const goal = (over) => ({
  id: over.id || Math.random().toString(36).slice(2),
  metric: 'netProfit', name: null, target: 2000, repeat: 'month', active: true,
  start_date: null, end_date: null, payment_method_id: null, reward: null, reward_value: null, stock_days: null,
  ...over,
  progress: {
    unit: 'money', from: '2026-11-01', to: '2026-11-30', current: 1340, remaining: 660, pct: 67, pace_pct: 97,
    days_total: 30, days_left: 2, per_day: 330, status: 'risk', ...over.progress,
  },
});

const cardBonus = goal({
  id: 'ink', metric: 'cardSpend', target: 8000, repeat: null, start_date: '2026-10-01', end_date: '2026-12-31',
  payment_method_name: 'Ink Business Preferred', reward: '90,000 points', reward_value: 1125,
  progress: { current: 5420, remaining: 2580, pct: 67.8, pace_pct: 63, days_left: 33, per_day: 78.18, status: 'on' },
});
const profit = goal({ id: 'profit' });
const stock = goal({ id: 'stock', metric: 'oldStock', target: 20, stock_days: 60, progress: { unit: 'count', current: 12, remaining: 8, pct: 60, status: 'ahead', per_day: 0.25 } });
const done = goal({ id: 'payouts', metric: 'cashoutPayouts', target: 3000, progress: { current: 3120, remaining: 0, pct: 104, status: 'done' } });
const tax = goal({ id: 'tax', metric: 'taxSetAside', name: 'Q4 estimated tax', target: 4000, progress: { current: 2600, remaining: 1400, pct: 65, status: 'behind' } });

describe('goal wording', () => {
  it('names goals by what they track when they have no name', () => {
    expect(goalName(cardBonus)).toBe('Ink Business Preferred welcome bonus');
    expect(goalName(profit)).toBe('Net profit this month');
    expect(goalName(stock)).toBe('Sell items on hand 60+ days');
    expect(goalName(tax)).toBe('Q4 estimated tax');
  });

  it('says what each day needs, or what is left, in the goal\'s own unit', () => {
    expect(neededText(cardBonus)).toBe('$78 a day');
    expect(neededText(stock)).toBe('8 items to go');
    expect(neededText(done)).toBe('Goal reached');
    expect(formatValue(stock, 1)).toBe('1 item');
  });

  it('puts the goals that need you most first', () => {
    expect(byUrgency([done, stock, cardBonus, profit, tax]).map((g) => g.id)).toEqual(['profit', 'tax', 'ink', 'stock', 'payouts']);
  });
});

describe('Goals page card', () => {
  it('shows the target, status, what is needed, days left and the bonus', () => {
    render(<GoalCard goal={cardBonus} cards={[]} onEdit={vi.fn()} onUpdateProgress={vi.fn()} />);
    const card = screen.getByRole('article');
    expect(within(card).getByText('Ink Business Preferred welcome bonus')).toBeInTheDocument();
    expect(within(card).getByText('On pace')).toBeInTheDocument();
    expect(within(card).getByText('of $8,000')).toBeInTheDocument();
    expect(within(card).getByText('$78 a day')).toBeInTheDocument();
    expect(within(card).getByText('33 days left')).toBeInTheDocument();
    expect(card).toHaveTextContent('Earns 90,000 points (about $1,125)');
    expect(within(card).getByRole('img', { name: /68% done, 63% of the time gone/ })).toBeInTheDocument();
    expect(within(card).queryByRole('button', { name: /Update/ })).toBeNull(); // only custom goals
  });
});

describe('Dashboard goals card', () => {
  it('shows the most urgent goal in full and the next three as rings', () => {
    const onNavigate = vi.fn();
    render(<DashboardGoalsCard goals={[done, stock, cardBonus, profit, tax]} onNavigate={onNavigate} />);
    const section = screen.getByRole('region', { name: 'Goals' });
    // At risk with 2 days left comes first.
    expect(within(section).getByText('Net profit this month')).toBeInTheDocument();
    expect(within(section).getByText('At risk')).toBeInTheDocument();
    const rings = within(section).getAllByRole('listitem');
    expect(rings.map((r) => r.textContent)).toEqual([
      expect.stringContaining('Q4 estimated tax'),
      expect.stringContaining('Ink Business Preferred welcome bonus'),
      expect.stringContaining('Sell items on hand 60+ days'),
    ]);
    within(section).getByRole('button', { name: /View all/ }).click();
    expect(onNavigate).toHaveBeenCalled();
  });

  it('leaves out paused goals and shows nothing when there are none left', () => {
    const { container } = render(<DashboardGoalsCard goals={[{ ...profit, active: false }]} onNavigate={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('skips old-format goals with no progress (a browser cache from before the update) instead of crashing', () => {
    const old = { id: 'old', metric: 'netProfit', target_30d: 2500, active: true };
    const { container } = render(<DashboardGoalsCard goals={[old]} onNavigate={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('Repeating goals of one type', () => {
  const week = goal({ id: 'w', repeat: 'week', target: 10, progress: { current: 419, pct: 4190, status: 'done' } });
  const year = goal({ id: 'y', repeat: 'year', target: 1000 });
  const month = goal({ id: 'm', repeat: 'month', target: 100 });

  it('share one card, week then month then year; card bonuses and named goals stay on their own', () => {
    const groups = groupGoals([year, cardBonus, week, tax, month]);
    expect(groups.map((g) => g.goals.map((x) => x.id))).toEqual([['w', 'm', 'y'], ['ink'], ['tax']]);
  });

  it('shows a row per period that opens that goal for editing', () => {
    const onEdit = vi.fn();
    render(<GoalGroupCard goals={[week, month, year]} onEdit={onEdit} />);
    expect(screen.getByRole('heading', { name: 'Net profit' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Edit Net profit this month' }));
    expect(onEdit).toHaveBeenCalledWith(month);
    expect(screen.getAllByRole('button', { name: /^Edit Net profit/ })).toHaveLength(3);
  });

  it('shows a reached goal on the Dashboard as a check, not a huge percent', () => {
    render(<DashboardGoalsCard goals={[profit, week]} onNavigate={vi.fn()} />);
    expect(screen.queryByText('4190%')).not.toBeInTheDocument();
    expect(screen.getByText('Done', { selector: '.sr-only' })).toBeInTheDocument();
  });
});

describe('Dashboard goals card paging', () => {
  it('shows three goals at a time and pages to the rest by swipe or arrow', () => {
    const others = Array.from({ length: 5 }, (_, i) => goal({ id: `g${i}`, name: `Goal ${i}`, progress: { status: 'on' } }));
    render(<DashboardGoalsCard goals={[profit, ...others]} onNavigate={vi.fn()} />);
    expect(screen.getByText('Goal 0')).toBeInTheDocument();
    expect(screen.queryByText('Goal 3')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next goals page' }));
    expect(screen.getByText('Goal 3')).toBeInTheDocument();
    expect(screen.queryByText('Goal 0')).not.toBeInTheDocument();
    const list = screen.getByText('Goal 3').closest('ul');
    fireEvent.touchStart(list, { touches: [{ clientX: 50, clientY: 10 }] });
    fireEvent.touchEnd(list, { changedTouches: [{ clientX: 200, clientY: 12 }] });
    expect(screen.getByText('Goal 0')).toBeInTheDocument();
  });

  it('has no pager when three or fewer other goals', () => {
    render(<DashboardGoalsCard goals={[profit, cardBonus, stock]} onNavigate={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Next goals page' })).not.toBeInTheDocument();
  });
});
