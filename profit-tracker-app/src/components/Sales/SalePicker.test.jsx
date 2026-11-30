// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import SalePicker from './SalePicker';
import { addDays, localToday } from '../../utils/returnWindow';

afterEach(cleanup);

const today = localToday();
const daysAgo = (n) => new Date(Date.parse(today) - n * 86400000).toISOString().slice(0, 10);

const item = (id, name, qty, cost, { store = 'Target', ago = 10, returnIn = null } = {}) => ({
  id,
  product_name: name,
  qty_on_hand: qty,
  qty_purchased: qty,
  unit_purchase_cost: cost,
  purchase_date: daysAgo(ago),
  return_by_date: returnIn == null ? null : addDays(today, returnIn),
  vendor: { name: store },
});

const stock = [
  item('m1', 'Topps Chrome Mega', 4, 76.87, { ago: 20 }),
  item('m2', 'Topps Chrome Mega', 6, 75.41, { ago: 40, store: 'Walmart' }),
  item('b1', 'M18 Battery', 1, 99, { store: 'Home Depot', ago: 120, returnIn: 5 }),
];

const renderPicker = (props = {}) => {
  const onSelect = vi.fn();
  const utils = render(
    <MemoryRouter>
      <SalePicker inventory={stock} isLoading={false} onSelect={onSelect} searchQuery="" onSearch={() => {}} {...props} />
    </MemoryRouter>,
  );
  return { onSelect, ...utils };
};

describe('Record Sale picker grouped by product', () => {
  it('shows one card per product with the total in stock and the batch count', () => {
    renderPicker();
    expect(screen.getAllByText('Topps Chrome Mega')).toHaveLength(1);
    const mega = screen.getByRole('button', { name: /Topps Chrome Mega/ });
    expect(mega).toHaveTextContent('10');
    expect(mega).toHaveTextContent('2 batches');
    expect(mega).toHaveTextContent('$75.41–$76.87');
    expect(screen.getByTestId('stock-line')).toHaveTextContent('11 units in stock');
  });

  it('opens a product with several batches and picks the batch that was tapped', () => {
    const { onSelect } = renderPicker();
    const mega = screen.getByRole('button', { name: /Topps Chrome Mega/ });
    expect(mega).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(mega);
    expect(mega).toHaveAttribute('aria-expanded', 'true');
    expect(onSelect).not.toHaveBeenCalled();
    const list = screen.getByRole('list', { name: /Batches of Topps Chrome Mega/ });
    const batches = within(list).getAllByRole('button');
    expect(batches).toHaveLength(2);
    // Oldest batch first.
    expect(batches[0]).toHaveTextContent('Walmart');
    fireEvent.click(batches[1]);
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: 'm1' }));
  });

  it('goes straight to the form for a product with one batch', () => {
    const { onSelect } = renderPicker();
    const battery = screen.getByRole('button', { name: /M18 Battery/ });
    expect(battery).not.toHaveAttribute('aria-expanded');
    fireEvent.click(battery);
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: 'b1' }));
  });

  it('marks long-held stock and filters by return soon, age and store', () => {
    renderPicker();
    expect(screen.getByText('120 days held')).toHaveClass('is-old');
    fireEvent.click(screen.getByRole('button', { name: /Return soon/ }));
    expect(screen.queryByText('Topps Chrome Mega')).not.toBeInTheDocument();
    expect(screen.getByText('M18 Battery')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Walmart/ }));
    expect(screen.getByRole('button', { name: /Topps Chrome Mega/ })).toHaveTextContent('6');
    expect(screen.queryByText('M18 Battery')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Held 90\+ days/ }));
    expect(screen.getByText('M18 Battery')).toBeInTheDocument();
    expect(screen.queryByText('Topps Chrome Mega')).not.toBeInTheDocument();
  });

  it('says when the search matches nothing', () => {
    renderPicker({ searchQuery: 'zzz' });
    expect(screen.getByText(/No in-stock item matches/)).toBeInTheDocument();
  });
});
