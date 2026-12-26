import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import TransactionDetailsProvider from './TransactionDetailsProvider';
import ItemNameButton from '../UI/ItemNameButton';
import { TransactionDetailsContext } from '../../context/TransactionDetailsContext';

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn(), invalidateInventory: vi.fn() }));

vi.mock('../../hooks/useApi', () => ({
  inventoryQuery: () => ({ queryKey: ['inventory'] }),
  apiFetch: mocks.apiFetch,
  usePlatforms: () => ({ data: [{ id: 'p1', name: 'EB' }] }),
  usePaymentMethods: () => ({ data: [] }),
  useBuyers: () => ({ data: [] }),
  useInvalidate: () => ({ inventory: mocks.invalidateInventory, all: vi.fn() }),
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
// The window itself is tested on its own; here only what it's opened with.
vi.mock('../TransactionDetailModal', () => ({
  default: ({ row, onClose, onSaved, platforms }) => (
    <div role="dialog" aria-label="Transaction details">
      <span data-testid="row">{JSON.stringify({ rawId: row.rawId, saleId: row.saleId, isSale: row.isSale, product: row.product })}</span>
      <span data-testid="platforms">{platforms.length}</span>
      <button type="button" onClick={onSaved}>Save</button>
      <button type="button" onClick={onClose}>Close</button>
    </div>
  ),
}));

const purchase = {
  id: 'inv1', product_name: 'Echo Dot', qty_purchased: 2, qty_on_hand: 1, unit_purchase_cost: 20,
  sales_tax: 0, shipping_cost_inbound: 0,
  sales: [{ id: 's1', quantity: 1, unit_price: 40, status: 'SOLD', workflow_status: 'OUTBOUND' }],
};

const mount = (ui, { cached } = {}) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  if (cached) client.setQueryData(['inventory'], cached);
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter><TransactionDetailsProvider>{ui}</TransactionDetailsProvider></MemoryRouter>
    </QueryClientProvider>,
  );
};
const openedRow = () => JSON.parse(screen.getByTestId('row').textContent);

afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('ItemNameButton', () => {
  it('is plain text when nothing can open it', () => {
    render(<ItemNameButton inventoryId="inv1">Echo Dot</ItemNameButton>);
    expect(screen.getByText('Echo Dot')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('is plain text without a purchase id', () => {
    render(<TransactionDetailsContext.Provider value={vi.fn()}><ItemNameButton>Echo Dot</ItemNameButton></TransactionDetailsContext.Provider>);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('opens the exact purchase and sale, and leaves the row\'s own click alone', () => {
    const open = vi.fn();
    const rowClick = vi.fn();
    render(
      <TransactionDetailsContext.Provider value={open}>
        <div onClick={rowClick}><ItemNameButton inventoryId="inv1" saleId="s1">Echo Dot</ItemNameButton></div>
      </TransactionDetailsContext.Provider>,
    );
    const button = screen.getByRole('button', { name: 'Echo Dot' });
    expect(button).toHaveAttribute('aria-haspopup', 'dialog');
    fireEvent.click(button);
    expect(open).toHaveBeenCalledWith({ inventoryId: 'inv1', saleId: 's1' });
    expect(rowClick).not.toHaveBeenCalled();
  });
});

describe('TransactionDetailsProvider', () => {
  it('opens the window with the row built from the loaded inventory list', async () => {
    mount(<ItemNameButton inventoryId="inv1" saleId="s1">Echo Dot</ItemNameButton>, { cached: [purchase] });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Echo Dot' }));
    await screen.findByRole('dialog');
    expect(openedRow()).toEqual({ rawId: 'inv1', saleId: 's1', isSale: true, product: 'Echo Dot' });
    expect(screen.getByTestId('platforms')).toHaveTextContent('1');
    expect(mocks.apiFetch).not.toHaveBeenCalled();
  });

  it('opens a purchase (no sale) as the purchase', async () => {
    mount(<ItemNameButton inventoryId="inv1">Echo Dot</ItemNameButton>, { cached: [purchase] });
    fireEvent.click(screen.getByRole('button', { name: 'Echo Dot' }));
    await screen.findByRole('dialog');
    expect(openedRow()).toMatchObject({ rawId: 'inv1', saleId: null, isSale: false });
  });

  it('loads just that purchase when no page has the list yet', async () => {
    mocks.apiFetch.mockResolvedValue(new Response(JSON.stringify(purchase)));
    mount(<ItemNameButton inventoryId="inv1" saleId="s1">Echo Dot</ItemNameButton>);
    fireEvent.click(screen.getByRole('button', { name: 'Echo Dot' }));
    await waitFor(() => expect(screen.getByRole('dialog')).toBeInTheDocument());
    expect(mocks.apiFetch).toHaveBeenCalledWith('/api/inventory/inv1');
    expect(openedRow()).toMatchObject({ rawId: 'inv1', saleId: 's1', isSale: true });
  });

  it('says so and stays closed when the purchase is gone', async () => {
    const { toast } = await import('sonner');
    mocks.apiFetch.mockResolvedValue(new Response('{}', { status: 404 }));
    mount(<ItemNameButton inventoryId="gone">Old item</ItemNameButton>);
    fireEvent.click(screen.getByRole('button', { name: 'Old item' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('That item no longer exists.'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('refreshes the inventory after a save and closes', async () => {
    mount(<ItemNameButton inventoryId="inv1">Echo Dot</ItemNameButton>, { cached: [purchase] });
    fireEvent.click(screen.getByRole('button', { name: 'Echo Dot' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Save' }));
    expect(mocks.invalidateInventory).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
