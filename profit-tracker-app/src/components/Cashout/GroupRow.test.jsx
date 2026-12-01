import React from 'react';
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import GroupRow, { StorePill } from './GroupRow';

afterEach(cleanup);

const FUTURE = new Date(Date.now() + 19 * 24 * 60 * 60 * 1000 + 60 * 1000).toISOString();
const offer = (extra = {}) => ({
  id: '1', connectionId: 'c1', connectionName: 'Points4Days', payout: 601, status: 'active',
  dealUrl: 'https://www.points4days.com/f/it@deals/x', expiresAt: FUTURE,
  capacity: { pct: 45.6, committed: null, total: null, full: false, locked: false, userLimit: 52 },
  ...extra,
});

describe('GroupRow', () => {
  it('links the whole row to the group deal page in a new tab, with time left, name and payout', () => {
    render(<GroupRow offer={offer()} retail={599} />);
    const link = screen.getByRole('link', { name: 'Open on Points4Days' });
    expect(link).toHaveAttribute('href', 'https://www.points4days.com/f/it@deals/x');
    expect(link).toHaveAttribute('target', '_blank');
    expect(screen.getByText('19d')).toBeInTheDocument();
    expect(screen.getByText('Points4Days')).toBeInTheDocument();
    expect(screen.getByText('$601.00')).toHaveClass('text-emerald-400');
  });

  it('shows a payout below retail in red', () => {
    render(<GroupRow offer={offer({ payout: 590 })} retail={599} />);
    expect(screen.getByText('$590.00')).toHaveClass('text-rose-400');
  });

  it('opens the fill popover from the ring without the ring being part of the link', () => {
    render(<GroupRow offer={offer()} retail={599} />);
    const ring = screen.getByRole('button', { name: '45% taken' });
    expect(screen.getByRole('link', { name: 'Open on Points4Days' }).contains(ring)).toBe(false);
    fireEvent.click(ring);
    const popover = screen.getByRole('tooltip');
    expect(popover).toHaveTextContent('45% taken');
    expect(popover).toHaveTextContent('Up to 52 per person');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  it('has no ring when nothing about the fill is known', () => {
    render(<GroupRow offer={offer({ capacity: { pct: null, committed: null, total: null, full: false, locked: false, userLimit: null } })} retail={599} />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('has no ring, not an empty one, when only a per-person limit is known', () => {
    render(<GroupRow offer={offer({ capacity: { pct: null, committed: null, total: null, full: false, locked: false, userLimit: 52 } })} retail={599} />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('shows units wanted for a group with only a total', () => {
    render(<GroupRow offer={offer({ capacity: { pct: null, committed: null, total: 3000, full: false, locked: false, userLimit: null } })} retail={599} />);
    fireEvent.click(screen.getByRole('button', { name: '3,000 units wanted' }));
    expect(screen.getByRole('tooltip')).toHaveTextContent('3,000 units wanted');
  });

  it('dims a group that is no longer taking units', () => {
    const { container } = render(<GroupRow offer={offer({ available: false, capacity: { pct: 100, committed: null, total: null, full: true, locked: false, userLimit: null } })} retail={599} />);
    expect(container.firstChild).toHaveClass('opacity-60');
    expect(screen.getByRole('button', { name: 'Full' })).toBeInTheDocument();
  });

  it('says Expired once the end date has passed', () => {
    render(<GroupRow offer={offer({ expiresAt: new Date(Date.now() - 60000).toISOString() })} retail={599} />);
    expect(screen.getByText('Expired')).toBeInTheDocument();
  });

  it('is plain text with no link when the group has no deal page', () => {
    render(<GroupRow offer={offer({ dealUrl: null })} retail={599} />);
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });
});

describe('StorePill', () => {
  it('names the store and links to it', () => {
    render(<StorePill link={{ name: 'Target', url: 'https://target.com/x', label: 'Buy at Target' }} />);
    const link = screen.getByRole('link', { name: 'Buy at Target' });
    expect(link).toHaveAttribute('href', 'https://target.com/x');
    expect(link).toHaveTextContent('Target');
  });
});
