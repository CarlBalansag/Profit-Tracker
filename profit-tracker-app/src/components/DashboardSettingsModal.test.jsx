import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_DASHBOARD_SETTINGS } from '../data/dashboardRegistry';
import DashboardSettingsModal from './DashboardSettingsModal';

afterEach(cleanup);

const renderSettings = () => render(
  <DashboardSettingsModal
    settings={DEFAULT_DASHBOARD_SETTINGS}
    onClose={vi.fn()}
    onSave={vi.fn()}
  />
);

describe('DashboardSettingsModal quick-info explanations', () => {
  it('explains Net Profit in plain language and names excluded expenses', () => {
    renderSettings();

    fireEvent.click(screen.getAllByTitle('About Net Profit')[0]);

    expect(screen.getByText(/gross profit plus the cashback earned/i)).toBeInTheDocument();
    expect(screen.getByText(/subscriptions, rent, or supplies/i)).toBeInTheDocument();
  });

  it('explains ROI with a per-dollar example', () => {
    renderSettings();

    fireEvent.click(screen.getByTitle('About ROI'));

    expect(screen.getByText(/25% ROI means you made \$0\.25 for every \$1\.00/i)).toBeInTheDocument();
    expect(screen.getByText(/not an average of each sale/i)).toBeInTheDocument();
  });

  it('explains the Waiting for Payment card', () => {
    renderSettings();

    fireEvent.click(screen.getByTitle('About Waiting for Payment'));

    expect(screen.getByText(/payment has not arrived yet, at their expected payout/i)).toBeInTheDocument();
  });
});

describe('DashboardSettingsModal options', () => {
  const save = () => {
    const onSave = vi.fn();
    render(<DashboardSettingsModal settings={DEFAULT_DASHBOARD_SETTINGS} onClose={vi.fn()} onSave={onSave} />);
    return () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
      return onSave.mock.calls[0][0];
    };
  };

  it('lists the current pipeline steps, not the retired ones, and saves a hidden step', () => {
    const saved = save();
    const steps = screen.getByRole('group', { name: 'Pipeline steps' });
    expect(within(steps).getByRole('button', { name: /Completed/ })).toHaveAttribute('aria-pressed', 'true');
    expect(within(steps).queryByRole('button', { name: /Shipped Out|Listed|Cancelled/ })).not.toBeInTheDocument();

    fireEvent.click(within(steps).getByRole('button', { name: /Completed/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Always show' }));

    expect(saved().pipeline).toEqual({ hiddenSteps: ['PAID'], emptySteps: 'never' });
  });

  it('saves the Recent Sales rows and which sales to show', () => {
    const saved = save();
    fireEvent.click(within(screen.getByRole('group', { name: 'Rows' })).getByRole('button', { name: '20' }));
    fireEvent.click(screen.getByRole('button', { name: 'Only unpaid' }));

    expect(saved().recentSales).toEqual({ rows: 20, show: 'unpaid' });
  });

  it('hides the To-Do card, and has no placeholder areas', () => {
    const saved = save();
    expect(screen.queryByText('Future Dashboard Areas')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Hide To-Do' }));

    expect(saved().dashboardSections.find(s => s.id === 'todo').visible).toBe(false);
  });
});
