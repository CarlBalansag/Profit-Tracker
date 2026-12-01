import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import OrderSorting from './OrderSorting';

vi.mock('../../hooks/useApi', () => ({
  useCashoutConnections: () => ({ data: [{ id: 'c1', provider: 'ellie', displayName: 'EB' }, { id: 'c2', provider: 'la', displayName: 'LA' }] }),
}));
afterEach(cleanup);

describe('OrderSorting tracking To-Dos', () => {
  const save = { mutate: vi.fn() };
  beforeEach(() => vi.clearAllMocks());

  it('defaults to cash-out orders only, and a missing setting reads the same', () => {
    render(<OrderSorting automation={{ cashoutNames: [], personalNames: [] }} save={save} />);
    expect(screen.getByLabelText('Ask for tracking numbers on')).toHaveValue('cashout');
  });

  it('shows the saved choice and saves a change either way', () => {
    render(<OrderSorting automation={{ trackingTodos: 'all', cashoutNames: [], personalNames: [] }} save={save} />);
    const select = screen.getByLabelText('Ask for tracking numbers on');
    expect(select).toHaveValue('all');
    expect(screen.getByRole('option', { name: 'Cash-out orders only' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'All Amazon orders' })).toBeInTheDocument();
    fireEvent.change(select, { target: { value: 'cashout' } });
    expect(save.mutate).toHaveBeenCalledWith({ trackingTodos: 'cashout' });
  });
});

describe('OrderSorting name lists', () => {
  const save = { mutate: vi.fn() };
  beforeEach(() => vi.clearAllMocks());

  it('adds a cash-out ship-to name, CSG to EB', () => {
    render(<OrderSorting automation={{ cashoutNames: [], personalNames: [] }} save={save} />);
    expect(screen.getByText('Ship-to names for cash-outs')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Ship-to name for a cash-out'), { target: { value: 'CSG' } });
    fireEvent.change(screen.getByLabelText('Cash-out'), { target: { value: 'c1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add cash-out name' }));
    expect(save.mutate).toHaveBeenCalledWith({ cashoutNames: [{ name: 'CSG', connectionId: 'c1' }] });
  });

  it('does not add a cash-out name with no cash-out chosen or no name', () => {
    render(<OrderSorting automation={{ cashoutNames: [], personalNames: [] }} save={save} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add cash-out name' }));
    fireEvent.change(screen.getByLabelText('Ship-to name for a cash-out'), { target: { value: 'CSG' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add cash-out name' }));
    expect(save.mutate).not.toHaveBeenCalled();
  });

  it('removes a cash-out name and keeps the rest', () => {
    render(<OrderSorting automation={{ cashoutNames: [{ name: 'CSG', connectionId: 'c1' }, { name: 'Bob', connectionId: 'c2' }], personalNames: [] }} save={save} />);
    expect(screen.getByText('CSG')).toBeInTheDocument();
    // The cash-out's name from the connections API (displayName), not its provider id.
    expect(screen.getByText('→ EB')).toBeInTheDocument();
    expect(screen.getByLabelText('Cash-out')).toHaveTextContent('EBLA');
    fireEvent.click(screen.getByRole('button', { name: 'Remove CSG' }));
    expect(save.mutate).toHaveBeenCalledWith({ cashoutNames: [{ name: 'Bob', connectionId: 'c2' }] });
  });

  it('long chip names wrap to two lines, readable without hover (no title-only text)', () => {
    const long = 'Warehouse receiving department name';
    render(<OrderSorting automation={{ cashoutNames: [{ name: long, connectionId: 'c1' }], personalNames: [long] }} save={save} />);
    for (const el of screen.getAllByText(long)) {
      expect(el).toHaveClass('line-clamp-2');
      expect(el).not.toHaveClass('truncate');
      expect(el).not.toHaveAttribute('title');
    }
  });

  it('adds a personal ship-to name', () => {
    render(<OrderSorting automation={{ cashoutNames: [], personalNames: ['Ann'] }} save={save} />);
    fireEvent.change(screen.getByLabelText('Personal ship-to name'), { target: { value: 'Nick' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add personal name' }));
    expect(save.mutate).toHaveBeenCalledWith({ personalNames: ['Ann', 'Nick'] });
  });

  it('ignores a personal name already listed and removes one', () => {
    render(<OrderSorting automation={{ cashoutNames: [], personalNames: ['Ann'] }} save={save} />);
    fireEvent.change(screen.getByLabelText('Personal ship-to name'), { target: { value: 'ann' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add personal name' }));
    expect(save.mutate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Remove Ann' }));
    expect(save.mutate).toHaveBeenCalledWith({ personalNames: [] });
  });
});
