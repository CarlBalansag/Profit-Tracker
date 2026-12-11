// Add Transaction: a store marked "Tax-exempt purchases" ticks Tax Exempt,
// a store that isn't leaves it off, and the person's own choice sticks.
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import AddTransaction from './AddTransaction';

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('../hooks/useApi', () => ({
  apiFetch: mocks.apiFetch,
  usePlatforms: () => ({ data: [
    { id: 'bb', name: 'Best Buy', type: 'Vendor', tax_exempt_place: true },
    { id: 'tgt', name: 'Target', type: 'Vendor', tax_exempt_place: false },
  ] }),
  usePaymentMethods: () => ({ data: [] }),
  useBuyers: () => ({ data: [] }),
  useProductNames: () => ({ data: [] }),
  useRecentTransaction: () => ({ data: null }),
  useProductNote: () => ({ data: null }),
  useProductNoteMutations: () => ({ upsert: { mutate: vi.fn() }, remove: { mutate: vi.fn() } }),
  useInvalidate: () => ({ all: vi.fn() }),
}));

const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const store = () => document.querySelector('select[name="vendor_id"]');
const pick = (id) => fireEvent.change(store(), { target: { name: 'vendor_id', value: id } });
const box = () => screen.getByRole('checkbox', { name: /Tax Exempt/ });
const open = () => render(<MemoryRouter initialEntries={['/add-transaction']}><AddTransaction /></MemoryRouter>);

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  mocks.apiFetch.mockImplementation(() => Promise.resolve(json({})));
});
afterEach(cleanup);

describe('Tax Exempt follows the store setting', () => {
  it('ticks for an exempt store, says why, and unticks on a store that is not', () => {
    open();
    expect(box()).not.toBeChecked();
    pick('bb');
    expect(box()).toBeChecked();
    expect(screen.getByText("Best Buy's setting")).toBeInTheDocument();
    pick('tgt');
    expect(box()).not.toBeChecked();
    expect(screen.queryByText("Best Buy's setting")).not.toBeInTheDocument();
  });

  it("keeps the person's own choice when the store changes", () => {
    open();
    pick('bb');
    fireEvent.click(box());
    expect(box()).not.toBeChecked();
    pick('tgt');
    pick('bb');
    expect(box()).not.toBeChecked();
    expect(screen.queryByText("Best Buy's setting")).not.toBeInTheDocument();
  });

  it('a draft at an exempt store with the box unticked by hand stays unticked', () => {
    localStorage.clear();
    open();
    pick('bb');
    fireEvent.click(box());
    cleanup();
    open();
    expect(store()).toHaveValue('bb');
    expect(box()).not.toBeChecked();
  });
});
