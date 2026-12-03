import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import EmailStoreSwitches from './EmailStoreSwitches';

const save = { mutate: vi.fn() };
let automation;
vi.mock('../../hooks/useApi', () => ({
  useEmailRules: () => ({ data: { stores: [
    { key: 'amazon', label: 'Amazon', ready: true }, { key: 'walmart', label: 'Walmart', ready: false }, { key: 'bestbuy', label: 'Best Buy', ready: false },
  ] } }),
  useEmailAutomation: () => ({ data: automation }),
  useEmailOrderMutations: () => ({ automation: save }),
}));
afterEach(cleanup);

describe('EmailStoreSwitches', () => {
  beforeEach(() => { vi.clearAllMocks(); automation = { enabledStores: [] }; });

  it('only Amazon has a switch, and it starts off; the other stores are listed as coming later', () => {
    render(<EmailStoreSwitches />);
    expect(screen.getByText('Stores to read')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Amazon' })).not.toBeChecked();
    expect(screen.queryByRole('checkbox', { name: 'Walmart' })).not.toBeInTheDocument();
    expect(screen.getByText(/Coming later: Walmart, Best Buy/)).toBeInTheDocument();
  });

  it('turning Amazon on saves it in enabledStores', () => {
    render(<EmailStoreSwitches />);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Amazon' }));
    expect(save.mutate).toHaveBeenCalledWith({ enabledStores: ['amazon'] });
  });

  it('turning Amazon off again removes it', () => {
    automation = { enabledStores: ['amazon'] };
    render(<EmailStoreSwitches />);
    expect(screen.getByRole('checkbox', { name: 'Amazon' })).toBeChecked();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Amazon' }));
    expect(save.mutate).toHaveBeenCalledWith({ enabledStores: [] });
  });
});
