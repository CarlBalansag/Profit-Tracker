// The frame the two bill dialogs share. Outside the page and above the tiles
// view's card sheet, which it can open from (`data-bill-dialog` keeps Escape
// from closing both).
import React from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { useModalKeyboard } from '../../hooks/useModalKeyboard';

export const LABEL = 'block text-xs font-medium text-[var(--dp-text-secondary)] mb-1.5';
// 16px text on phones so iOS doesn't zoom into the field.
export const FIELD = 'w-full rounded-lg border border-[color:var(--dp-border)] bg-[var(--dp-card-bg)] px-3 py-2 text-base sm:text-sm text-[var(--dp-text-primary)] placeholder-[color:var(--dp-text-muted)] focus:outline-none focus:border-[var(--dp-accent)]';
export const Optional = () => <span className="text-[var(--dp-text-muted)]">(optional)</span>;

export default function BillDialog({ title, subtitle, error, pending, saveLabel, onSave, onClose, children }) {
  const dismiss = () => { if (!pending) onClose(); };
  const ref = useModalKeyboard(true, dismiss);
  const host = document.querySelector('.carbon-workspace, .glass-workspace') || document.body;
  return createPortal(
    <div data-bill-dialog className="fixed inset-0 z-[90] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-[var(--dp-modal-backdrop)] backdrop-blur-xs" onClick={dismiss} />
      <form ref={ref} noValidate role="dialog" aria-modal="true" aria-labelledby="bill-dialog-title" onSubmit={(e) => { e.preventDefault(); e.stopPropagation(); if (!pending) onSave(); }}
        className="relative z-10 flex max-h-[calc(100dvh-2rem)] w-full max-w-md flex-col rounded-2xl border border-[color:var(--dp-border)] bg-[var(--dp-card-bg)] text-[var(--dp-text-primary)] dp-elevated">
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[color:var(--dp-border)] px-5 py-3">
          <div className="min-w-0">
            <h2 id="bill-dialog-title" className="text-base font-semibold">{title}</h2>
            <p className="truncate text-xs text-[var(--dp-text-secondary)]">{subtitle}</p>
          </div>
          <button type="button" aria-label="Close" onClick={dismiss} disabled={pending} className="page-btn page-btn-secondary page-btn-icon shrink-0"><X size={16} /></button>
        </div>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {children}
        </div>
        <div className="shrink-0 border-t border-[color:var(--dp-border)] px-5 py-3">
          {error && <p role="alert" className="mb-3 rounded-lg bg-[var(--dp-red-bg)] px-3 py-2 text-sm text-[var(--dp-red-text)]">{error}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" className="page-btn page-btn-secondary" onClick={dismiss} disabled={pending}>Cancel</button>
            <button type="submit" className="page-btn page-btn-primary" disabled={pending}>{pending ? 'Saving…' : saveLabel}</button>
          </div>
        </div>
      </form>
    </div>,
    host,
  );
}
