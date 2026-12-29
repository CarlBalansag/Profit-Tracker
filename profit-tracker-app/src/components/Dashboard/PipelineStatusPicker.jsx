import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, X } from 'lucide-react';
import { apiFetch, useInvalidate } from '../../hooks/useApi';
import { useRecordActions } from '../../hooks/useRecordActions';
import { useModalKeyboard } from '../../hooks/useModalKeyboard';
import { toastWithUndo } from '../../utils/undoToast';
import { toast } from 'sonner';
import { pickerLabel, pickerOptions, SELL_STEPS } from '../../utils/pipelineStatus';
import { formatMoney } from '../../utils/money';

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

// Moving a sale to Completed: says what it sold for and to whom, and asks the
// day it was paid and how much arrived. The amount starts at what the sale (and
// anything sold with it) should pay out after fees, asked from the server.
function CompleteSaleModal({ item, busy, onConfirm, onClose }) {
  const dateRef = useRef(null);
  const modalRef = useModalKeyboard(true, () => { if (!busy) onClose(); }, dateRef);
  const [date, setDate] = useState(today);
  const [amount, setAmount] = useState('');
  const [payout, setPayout] = useState(null); // { expected, count } | { failed: true }
  const typed = useRef(false);
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const response = await apiFetch(`/api/sales/${item.saleId}/complete`);
        if (!response.ok) throw new Error('failed');
        const body = await response.json();
        if (!active) return;
        setPayout(body);
        if (!typed.current) setAmount(body.expected);
      } catch { if (active) setPayout({ failed: true }); }
    })();
    return () => { active = false; };
  }, [item.saleId]);
  const amountValid = /^\d{1,10}(\.\d{1,2})?$/.test(amount);
  const ready = Boolean(date) && amountValid && !busy;
  const others = (payout?.count || 1) - 1;
  const total = Number(item.value || 0);
  // Drawn on the page itself: the item list it opens from animates its
  // height and clips what overflows it.
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="presentation">
      <div className="absolute inset-0 bg-[var(--dp-modal-backdrop)] backdrop-blur-xs" onClick={() => { if (!busy) onClose(); }} />
      <form
        ref={modalRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="complete-sale-title"
        onSubmit={(e) => { e.preventDefault(); if (ready) onConfirm(date, amount); }}
        className="relative w-full max-w-sm overflow-y-auto rounded-2xl border border-[color:var(--dp-border)] bg-[var(--dp-card-bg)] p-5 shadow-xl"
      >
        <div className="flex items-start justify-between gap-3">
          <h2 id="complete-sale-title" className="text-base font-semibold text-[var(--dp-text-primary)]">Mark as completed?</h2>
          <button type="button" aria-label="Close" onClick={onClose} disabled={busy} className="-mr-1 -mt-1 flex h-9 w-9 items-center justify-center rounded-lg text-[var(--dp-text-secondary)] hover:bg-[var(--dp-hover-bg)]">
            <X size={16} aria-hidden="true" />
          </button>
        </div>
        <p className="mt-2 text-sm text-[var(--dp-text-secondary)]">
          <span className="font-semibold text-[var(--dp-text-primary)]">{item.name}{item.quantity > 1 ? ` ×${item.quantity}` : ''}</span>
          {' '}sold{item.party ? ` to ${item.party}` : ''} for{' '}
          <span className="font-semibold tabular-nums text-[var(--dp-text-primary)]">${formatMoney(total)}</span>.
        </p>
        <label className="mt-4 block text-[11px] font-semibold uppercase tracking-wider text-[var(--dp-text-secondary)]" htmlFor="complete-sale-date">Paid on</label>
        <input
          id="complete-sale-date"
          ref={dateRef}
          type="date"
          required
          value={date}
          max={today()}
          onChange={(e) => setDate(e.target.value)}
          className="mt-1 h-10 w-full rounded-lg border border-[color:var(--dp-border)] bg-[var(--dp-bg)] px-2.5 text-base text-[var(--dp-text-primary)] focus:border-[var(--dp-accent)] focus:outline-none sm:text-sm"
        />
        <label className="mt-3 block text-[11px] font-semibold uppercase tracking-wider text-[var(--dp-text-secondary)]" htmlFor="complete-sale-amount">Amount received ($)</label>
        <input
          id="complete-sale-amount"
          type="number"
          inputMode="decimal"
          step="0.01"
          min="0"
          required
          value={amount}
          onChange={(e) => { typed.current = true; setAmount(e.target.value); }}
          aria-describedby="complete-sale-amount-hint"
          className="mt-1 h-10 w-full rounded-lg border border-[color:var(--dp-border)] bg-[var(--dp-bg)] px-2.5 text-base tabular-nums text-[var(--dp-text-primary)] focus:border-[var(--dp-accent)] focus:outline-none sm:text-sm"
        />
        <p id="complete-sale-amount-hint" className="mt-1 text-xs text-[var(--dp-text-secondary)]">
          {payout?.failed ? "Couldn't work out the expected payout. Enter what you received."
            : !payout ? 'Working out the expected payout…'
              : `Expected after fees: $${formatMoney(Number(payout.expected))}. Change it if you received something else.`}
        </p>
        {others > 0 && (
          <p className="mt-2 text-xs text-[var(--dp-text-secondary)]">It was sold together with {others} other {others === 1 ? 'item' : 'items'}. This amount covers all of them, and they are marked completed too.</p>
        )}
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" onClick={onClose} disabled={busy} className="page-btn page-btn-secondary">Cancel</button>
          <button type="submit" disabled={!ready} className="page-btn page-btn-primary">
            <Check size={14} aria-hidden="true" /> Completed
          </button>
        </div>
      </form>
    </div>,
    document.body,
  );
}

/**
 * The status dropdown and check mark at the end of a pipeline item's row.
 * Nothing changes until the check mark is pressed; every change shows a toast
 * with Undo.
 */
export default function PipelineStatusPicker({ item, onNavigate }) {
  const [next, setNext] = useState(item.status);
  const [completing, setCompleting] = useState(false);
  const [paying, setPaying] = useState(false);
  const invalidate = useInvalidate();
  const isSale = item.kind !== 'stock';
  const { runAction, loading } = useRecordActions({
    kind: isSale ? 'sale' : 'inventory',
    record: { id: isSale ? item.saleId : item.inventoryId },
  });
  const busy = loading || paying;
  const changed = next !== item.status;
  const what = `${item.name}${item.quantity > 1 ? ` ×${item.quantity}` : ''}`;

  const confirm = async () => {
    if (!changed || busy) return;
    if (!isSale && SELL_STEPS.includes(next)) {
      onNavigate?.('/add-sale', { state: { inventoryId: item.inventoryId } });
      return;
    }
    if (isSale && next === 'PAID') { setCompleting(true); return; }
    const label = `${what} moved to ${pickerLabel(next)}`;
    const done = isSale
      ? await runAction('correct_status', { workflow_status: next, workflow_type: item.workflow }, { label })
      : await runAction('correct_status', { receiving_status: next }, { label });
    if (!done) setNext(item.status);
  };

  const complete = async (paidDate, amount) => {
    setPaying(true);
    try {
      const response = await apiFetch(`/api/sales/${item.saleId}/complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paid_date: paidDate, amount }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || `Request failed (${response.status})`);
      setCompleting(false);
      invalidate.all();
      const others = (body.count || 1) - 1;
      toastWithUndo(`${what}${others > 0 ? ` and ${others} more` : ''} marked completed — done.`, body.activity_id, invalidate.all);
    } catch (err) {
      toast.error(`Could not mark it completed: ${err.message}`);
    } finally {
      setPaying(false);
    }
  };

  return (
    <span className="flex w-full shrink-0 items-center gap-1.5 sm:w-auto">
      <select
        value={next}
        onChange={(e) => setNext(e.target.value)}
        disabled={busy}
        aria-label={`Status of ${what}`}
        className="h-8 min-w-0 flex-1 rounded-lg sm:max-w-[10.5rem] sm:flex-none border border-[color:var(--dp-border)] bg-[var(--dp-card-bg)] px-2 text-base text-[var(--dp-text-primary)] focus:border-[var(--dp-accent)] focus:outline-none disabled:opacity-50 pointer-coarse:h-11 sm:text-[12px]"
      >
        {pickerOptions(item).map((status) => (
          <option key={status} value={status}>
            {pickerLabel(status)}{!isSale && SELL_STEPS.includes(status) ? ' (record sale)' : ''}
          </option>
        ))}
      </select>
      <button
        type="button"
        onClick={confirm}
        disabled={!changed || busy}
        aria-label={`Save status of ${what}`}
        title={changed ? 'Save this status' : 'Pick a different status first'}
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[color:var(--dp-border)] text-[var(--dp-green-text)] transition-colors hover:bg-[var(--dp-green-bg)] disabled:opacity-35 disabled:hover:bg-transparent pointer-coarse:h-11 pointer-coarse:w-11"
      >
        <Check size={16} aria-hidden="true" />
      </button>
      {completing && <CompleteSaleModal item={item} busy={paying} onConfirm={complete} onClose={() => { setCompleting(false); setNext(item.status); }} />}
    </span>
  );
}
