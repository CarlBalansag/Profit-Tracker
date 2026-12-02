import '@testing-library/jest-dom/vitest';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ItemNameButton from './ItemNameButton';
import { multiAccountStoreIds, shownAccountName } from '../../utils/storeAccounts';

// Amazon has two logins, Best Buy one: only Amazon items name their account.
const PLATFORMS = [
  { id: 'amz', accounts: [{ id: 'a1' }, { id: 'a2' }] },
  { id: 'bb', accounts: [{ id: 'b1' }] },
];
vi.mock('../../hooks/useApi', () => ({ usePlatforms: () => ({ data: PLATFORMS }) }));
afterEach(cleanup);

describe('which account names show', () => {
  const multi = multiAccountStoreIds(PLATFORMS);
  it('shows the name only for a store with two or more accounts', () => {
    expect(shownAccountName('Markuz', 'amz', multi)).toBe('Markuz');
    expect(shownAccountName('Main', 'bb', multi)).toBeNull();
  });
  it('shows nothing without an account or a store', () => {
    expect(shownAccountName(null, 'amz', multi)).toBeNull();
    expect(shownAccountName('Markuz', null, multi)).toBeNull();
  });
});

describe('ItemNameButton with an account', () => {
  it('adds the account after the name for a multi-account store', () => {
    const { container } = render(<ItemNameButton inventoryId="i1" account="Markuz" storeId="amz">Echo Dot</ItemNameButton>);
    expect(container.querySelector('[data-store-account]').textContent).toBe(' · Markuz');
    expect(container).toHaveTextContent('Echo Dot · Markuz');
  });
  it('shows just the name for a one-account store or no account', () => {
    const { container } = render(<>
      <ItemNameButton inventoryId="i1" account="Main" storeId="bb">TV</ItemNameButton>
      <ItemNameButton inventoryId="i2">Lamp</ItemNameButton>
    </>);
    expect(container.querySelector('[data-store-account]')).toBeNull();
  });
});
