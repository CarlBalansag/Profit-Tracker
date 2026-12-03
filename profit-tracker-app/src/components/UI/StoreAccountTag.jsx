import React from 'react';
import { useShownAccount } from '../../hooks/useShownAccount';

// " · AccountName" after an item's name, muted. Nothing when it shouldn't show.
export default function StoreAccountTag({ name, storeId, className = '' }) {
  const shown = useShownAccount()(name, storeId);
  if (!shown) return null;
  return (
    <span data-store-account title={`${shown} (store account)`} className={`text-[var(--dp-text-muted)] font-normal ${className}`}>
      {` · ${shown}`}
    </span>
  );
}
