import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import EmailDealSearch from './EmailDealSearch';

const conn = { id: 'c1', provider: 'eb', displayName: 'EB' };
const data = { results: [{ connection: conn, deals: [
  { id: '1', name: 'Echo Show 8', retail: 34.99, items: [{ id: 'i1', name: 'Echo Show 8 Charcoal' }] },
  { id: '2', name: 'Echo Spot', retail: 33.0, items: [{ id: 'i2', name: 'Echo Spot Black' }] },
  { id: '3', name: 'Fire TV Cube', retail: 79.99, items: [] },
  { id: '4', name: 'Echo Pop', retail: 34.99, items: [] },
] }] };
vi.mock('../../hooks/useApi', () => ({
  useCashoutDeals: () => ({ data, isLoading: false, error: null }),
  useCashoutProviders: () => ({ data: [{ id: 'eb', name: 'ElectronicsBuyer' }] }),
}));
afterEach(cleanup);

describe('EmailDealSearch', () => {
  it('shows the deals whose price fits when the empty box is tapped', () => {
    render(<EmailDealSearch connectionId="c1" total={349.9} qty={10} onPick={vi.fn()} />);
    fireEvent.focus(screen.getByRole('combobox'));
    expect(screen.getAllByText(/\$34\.99 × 10 = \$349\.90/)).toHaveLength(2);
    expect(screen.queryByText('Fire TV Cube')).not.toBeInTheDocument();
  });

  it('searches every deal item by name and hands the pick back', () => {
    const onPick = vi.fn();
    render(<EmailDealSearch connectionId="c1" total={12} qty={10} onPick={onPick} />);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'Ech' } });
    expect(screen.getByText('Echo Show 8 Charcoal')).toBeInTheDocument();
    expect(screen.getByText('Echo Spot Black')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Echo Spot Black'));
    expect(onPick).toHaveBeenCalledTimes(1);
    const [deal, item] = onPick.mock.calls[0];
    expect(deal).toMatchObject({ id: '2', connectionId: 'c1', connectionName: 'EB' });
    expect(item).toMatchObject({ id: 'i2' });
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('says so when nothing matches', () => {
    render(<EmailDealSearch connectionId="c1" total={null} qty={null} onPick={vi.fn()} />);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'zzz' } });
    expect(screen.getByText(/No deal item matches/)).toBeInTheDocument();
  });

  it('lists a deal with no items disabled, in the fit list and in typed results', () => {
    const onPick = vi.fn();
    render(<EmailDealSearch connectionId="c1" total={349.9} qty={10} onPick={onPick} />);
    fireEvent.focus(screen.getByRole('combobox'));
    const row = screen.getByText('Echo Pop').closest('button');
    expect(row).toBeDisabled();
    expect(within(row).getByText('No items to log')).toBeInTheDocument();
    fireEvent.click(row);
    expect(onPick).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'pop' } });
    expect(screen.getByText('Echo Pop').closest('button')).toBeDisabled();
  });

  it('closes the list a moment after the box loses focus, so a tap elsewhere in the window lands first', () => {
    vi.useFakeTimers();
    try {
      const onClose = vi.fn();
      render(<><EmailDealSearch connectionId="c1" total={349.9} qty={10} onPick={vi.fn()} /><button type="button" onClick={onClose}>Close</button></>);
      const box = screen.getByRole('combobox');
      fireEvent.focus(box);
      expect(screen.getByRole('listbox')).toBeInTheDocument();
      fireEvent.blur(box, { relatedTarget: null });
      // Still open while the tap finishes, so nothing has moved under it.
      expect(screen.getByRole('listbox')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Close' }));
      expect(onClose).toHaveBeenCalledTimes(1);
      act(() => { vi.advanceTimersByTime(300); });
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
      // Coming back to the box before then keeps it open.
      fireEvent.focus(box);
      fireEvent.blur(box, { relatedTarget: null });
      fireEvent.focus(box);
      act(() => { vi.advanceTimersByTime(300); });
      expect(screen.getByRole('listbox')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});
