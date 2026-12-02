import { useMemo } from 'react';
import { usePlatforms } from './useApi';
import { multiAccountStoreIds, shownAccountName } from '../utils/storeAccounts';

// Returns (accountName, storeId) => the name to show, or null. The name shows
// only when the store has two or more accounts, so an Amazon order says which
// login it was bought on while a one-account store stays uncluttered.
export function useShownAccount() {
  const { data: platforms } = usePlatforms();
  const multi = useMemo(() => multiAccountStoreIds(platforms), [platforms]);
  return (name, storeId) => shownAccountName(name, storeId, multi);
}
