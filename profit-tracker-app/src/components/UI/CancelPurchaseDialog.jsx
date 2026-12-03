import React, { useRef } from 'react';
import { X } from 'lucide-react';
import { useModalKeyboard } from '../../hooks/useModalKeyboard';

/**
 * Cancelling a purchase asks one thing: did the store charge you?
 *   Not charged -> the order never happened: no stock, counts nowhere.
 *   Charged     -> the rest of the charge is recorded as a refund dated today.
 * The server does the work (services/cancelPurchase.js); this only asks.
 *
 * Props: open, record (for the product name), busy, onChoose(charged), onClose.
 */
const CancelPurchaseDialog = ({ open, record, busy = false, onChoose, onClose }) => {
  const firstRef = useRef(null);
  const modalRef = useModalKeyboard(open, () => { if (!busy) onClose?.(); }, firstRef);
  if (!open) return null;
  const name = record?.product_name || record?.name || '';
  const choice = 'w-full min-h-11 rounded-lg px-3 py-2 text-sm font-medium text-left transition-colors disabled:opacity-50';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="presentation">
      <div className="absolute inset-0 bg-[var(--dp-modal-backdrop)] backdrop-blur-xs" onClick={() => { if (!busy) onClose?.(); }} />
      <div
        ref={modalRef}
        role="dialog"
        aria-modal="true"
        aria-label="Cancel purchase"
        className="relative w-full max-w-sm rounded-2xl bg-[var(--dp-card-bg)] border border-[color:var(--dp-border)] dp-elevated flex flex-col text-[var(--dp-text-primary)]"
      >
        <div className="flex items-start justify-between gap-3 px-5 pt-5 pb-4 border-b border-[color:var(--dp-border)]">
          <div className="min-w-0">
            <h2 className="text-base font-semibold">Were you charged?</h2>
            {name && <p className="text-xs text-[var(--dp-text-secondary)] line-clamp-2 break-words">{name}</p>}
          </div>
          <button
            type="button"
            aria-label="Close"
            disabled={busy}
            onClick={onClose}
            className="-mr-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[var(--dp-text-secondary)] hover:text-[var(--dp-text-primary)] disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-5 py-4 space-y-2">
          <button
            ref={firstRef}
            type="button"
            disabled={busy}
            onClick={() => onChoose?.(false)}
            className={`${choice} bg-indigo-600 hover:bg-indigo-500 text-white`}
          >
            I wasn&apos;t charged
          </button>
          <p className="text-xs text-[var(--dp-text-secondary)] px-1 pb-1">It leaves every total and your stock, and can&apos;t be sold.</p>
          <button
            type="button"
            disabled={busy}
            onClick={() => onChoose?.(true)}
            className={`${choice} border border-[color:var(--dp-border)] hover:bg-[var(--dp-hover-bg)]`}
          >
            I was charged — record the refund
          </button>
          <p className="text-xs text-[var(--dp-text-secondary)] px-1">The rest of the charge is recorded as a refund dated today, so your card shows both.</p>
        </div>

        <div className="flex justify-end px-5 pb-5">
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="px-3 h-8 max-md:h-11 rounded-lg border border-white/10 text-xs font-medium text-gray-300 hover:bg-white/5 disabled:opacity-50 transition-colors"
          >
            Go back
          </button>
        </div>
      </div>
    </div>
  );
};

export default CancelPurchaseDialog;
