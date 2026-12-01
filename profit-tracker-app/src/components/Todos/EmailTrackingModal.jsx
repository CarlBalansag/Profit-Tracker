import React from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { X } from 'lucide-react';
import { useModalKeyboard } from '../../hooks/useModalKeyboard';
import { openTodoLink } from '../../utils/todoLink';
import EmailTrackingActions from './EmailTrackingActions';

// Open on "Amazon Shipped · Add Tracking Number": the order in full and the
// tracking box, without leaving the To-Do list.
export default function EmailTrackingModal({ entry, onClose }) {
  const navigate = useNavigate();
  const modalRef = useModalKeyboard(true, onClose);
  const t = entry.email_tracking;
  const facts = [
    ['Order', t.order_number ? `#${t.order_number}` : null],
    ['Amazon account', t.account],
    ['What you logged', t.items],
    [t.cashout ? 'Cash-out' : 'Ships to', t.cashout ? `${t.cashout}${t.ship_to ? ` (${t.ship_to})` : ''}` : t.ship_to],
    ['Arriving', t.arriving],
  ].filter(([, value]) => value);
  const host = document.querySelector('.carbon-workspace, .glass-workspace') || document.body;
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-4" role="presentation">
      <div className="absolute inset-0 bg-[var(--dp-modal-backdrop)] backdrop-blur-xs" onClick={onClose} />
      <div
        ref={modalRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="email-tracking-title"
        className="relative flex max-h-[92vh] w-full flex-col rounded-t-2xl border border-[color:var(--dp-border)] bg-[var(--dp-card-bg)] text-[var(--dp-text-primary)] dp-elevated sm:max-w-lg sm:rounded-2xl"
      >
        <div className="flex items-start justify-between gap-3 border-b border-[color:var(--dp-border)] px-5 pb-4 pt-5">
          <h2 id="email-tracking-title" className="min-w-0 break-words text-base font-semibold">{entry.title}</h2>
          <button type="button" aria-label="Close" onClick={onClose} className="-mr-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[var(--dp-text-secondary)] hover:text-[var(--dp-text-primary)]">
            <X size={16} aria-hidden="true" />
          </button>
        </div>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          <dl className="space-y-2 text-sm">
            {facts.map(([label, value]) => (
              <div key={label} className="flex flex-col gap-0.5 sm:flex-row sm:gap-3">
                <dt className="shrink-0 text-xs text-[var(--dp-text-secondary)] sm:w-32 sm:pt-0.5">{label}</dt>
                <dd className="min-w-0 break-words">{value}</dd>
              </div>
            ))}
          </dl>
          <p className="text-xs text-[var(--dp-text-secondary)]">Amazon’s email has no tracking number. Copy it from the order on Amazon (signed in to this account) and it goes on every purchase linked to this order.</p>
          <EmailTrackingActions entry={entry} onSaved={onClose} autoFocus />
        </div>
        {entry.link && (
          <div className="flex flex-wrap justify-end gap-2 border-t border-[color:var(--dp-border)] px-5 py-4">
            <button type="button" onClick={() => { onClose(); openTodoLink(navigate, entry.link); }} className="page-btn page-btn-secondary">See the email order</button>
          </div>
        )}
      </div>
    </div>,
    host,
  );
}
