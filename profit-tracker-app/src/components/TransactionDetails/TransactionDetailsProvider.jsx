import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import TransactionDetailModal from '../TransactionDetailModal';
import { apiFetch, inventoryQuery, useBuyers, useInvalidate, usePaymentMethods, usePlatforms } from '../../hooks/useApi';
import { TransactionDetailsContext } from '../../context/TransactionDetailsContext';
import { findTransactionRow, transactionRow } from '../../utils/transactionRow';

// The window itself, mounted only while open. The row comes from the inventory
// list when a page already loaded it, else from the one purchase.
function OpenDetails({ target, onClose }) {
  const queryClient = useQueryClient();
  const invalidate = useInvalidate();
  const { data: platforms = [] } = usePlatforms();
  const { data: paymentMethods = [] } = usePaymentMethods();
  const { data: buyers = [] } = useBuyers();
  // Read once: the window keeps the row it opened with, like on Transactions.
  const [listed] = useState(() => findTransactionRow(queryClient.getQueryData(inventoryQuery().queryKey), target));
  const single = useQuery({
    queryKey: ['inventory', 'detail-row', String(target.inventoryId)],
    queryFn: async () => {
      const res = await apiFetch(`/api/inventory/${target.inventoryId}`);
      if (!res.ok) throw new Error(res.status === 404 ? 'That item no longer exists.' : 'Could not open the details.');
      return res.json();
    },
    enabled: !listed,
    retry: false,
  });
  const fetched = useMemo(() => (single.data ? transactionRow(single.data, target.saleId) : null), [single.data, target.saleId]);
  const row = listed || fetched;

  const failed = single.isError ? (single.error?.message || 'Could not open the details.') : null;
  useEffect(() => {
    if (!failed) return;
    toast.error(failed);
    onClose();
  }, [failed, onClose]);

  if (!row || failed) return null;
  return (
    <TransactionDetailModal
      row={row}
      platforms={platforms}
      paymentMethods={paymentMethods}
      buyers={buyers}
      onClose={onClose}
      onSaved={invalidate.inventory}
    />
  );
}

// Lets any list open the detail window Transactions uses, for the exact
// purchase or sale tapped. Leaving the page closes it.
export default function TransactionDetailsProvider({ children }) {
  const { pathname } = useLocation();
  const [target, setTarget] = useState(null);
  const open = useCallback(({ inventoryId, saleId = null } = {}) => {
    if (!inventoryId) return;
    setTarget({ inventoryId, saleId, pathname, key: Date.now() });
  }, [pathname]);
  const close = useCallback(() => setTarget(null), []);
  const showing = target && target.pathname === pathname ? target : null;

  return (
    <TransactionDetailsContext.Provider value={open}>
      {children}
      {showing && <OpenDetails key={showing.key} target={showing} onClose={close} />}
    </TransactionDetailsContext.Provider>
  );
}
