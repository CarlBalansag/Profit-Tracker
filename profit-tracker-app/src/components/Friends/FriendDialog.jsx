import { X } from 'lucide-react';
import { useModalKeyboard } from '../../hooks/useModalKeyboard';

// The frame both Friends dialogs share. The title and footer stay put; only
// the body scrolls, so on a short screen (phone landscape, keyboard open) the
// close button and Done never leave the screen.
export default function FriendDialog({ title, onClose, footer, initialFocusRef, children }) {
  const modalRef = useModalKeyboard(true, onClose, initialFocusRef);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="presentation">
      <div className="absolute inset-0 bg-[var(--dp-modal-backdrop)] backdrop-blur-xs" onClick={onClose} />
      <div
        ref={modalRef}
        role="dialog"
        aria-modal="true"
        className="relative flex w-full max-w-lg flex-col rounded-2xl border border-[color:var(--dp-border)] bg-[var(--dp-card-bg)] text-[var(--dp-text-primary)] dp-elevated"
      >
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[color:var(--dp-border)] px-5 py-3">
          <h2 className="min-w-0 break-words text-base font-semibold text-[var(--dp-text-primary)]">{title}</h2>
          <button type="button" aria-label="Close" onClick={onClose} className="-mr-2 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[var(--dp-text-secondary)] transition-colors hover:bg-[var(--dp-hover-bg)] hover:text-[var(--dp-text-primary)]">
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
        <div className="modal-scrollbar min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">{children}</div>
        {footer && <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-[color:var(--dp-border)] px-5 py-3">{footer}</div>}
      </div>
    </div>
  );
}
