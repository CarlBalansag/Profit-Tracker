import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useQueryClient } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { toast } from 'sonner';
import { apiFetch, useInvalidate } from '../../hooks/useApi';
import { useModalKeyboard } from '../../hooks/useModalKeyboard';
import { toastWithUndo } from '../../utils/undoToast';
import { money } from './todoMeta';

const SKIP = 'skip';
const day = (value) => (value ? new Date(value).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : '');

async function send(path, options) {
  const response = await apiFetch(path, options);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || body.message || `Request failed (${response.status})`);
  return body;
}

function filledText({ filled, skipped }) {
  const parts = [];
  if (filled) parts.push(`Filled ${filled} ${filled === 1 ? 'sale' : 'sales'}`);
  if (skipped) parts.push(`skipped ${skipped}`);
  return parts.length ? `${parts.join(', ')}.` : 'Nothing left to fill.';
}

// "Look at each": the sales this item covers, each with the place's card, a
// different debit card, or Skip. One Save for all of them.
function PaidToReview({ entry, onClose, onSaved }) {
  const modalRef = useModalKeyboard(true, onClose);
  const platformId = entry.paid_to.platform_id;
  const [data, setData] = useState(null);
  const [choices, setChoices] = useState({});
  const [saving, setSaving] = useState(false);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    let live = true;
    send(`/api/todos/paid-to/${encodeURIComponent(platformId)}`)
      .then((body) => {
        if (!live) return;
        setData(body);
        const start = body.card?.id || body.cards[0]?.id || SKIP;
        setChoices(Object.fromEntries(body.sales.map((sale) => [sale.id, start])));
      })
      .catch((err) => { toast.error(err.message); closeRef.current(); });
    return () => { live = false; };
  }, [platformId]);

  const save = async () => {
    setSaving(true);
    try {
      const entries = Object.entries(choices);
      const body = await send(`/api/todos/paid-to/${encodeURIComponent(platformId)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fills: entries.filter(([, card]) => card !== SKIP).map(([sale_id, payment_method_id]) => ({ sale_id, payment_method_id })),
          skip: entries.filter(([, card]) => card === SKIP).map(([id]) => id),
        }),
      });
      onSaved(body);
      onClose();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  };

  const host = document.querySelector('.carbon-workspace, .glass-workspace') || document.body;
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-4" role="presentation">
      <div className="absolute inset-0 bg-[var(--dp-modal-backdrop)] backdrop-blur-xs" onClick={() => !saving && onClose()} />
      <div
        ref={modalRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="paid-to-title"
        className="relative flex max-h-[92vh] w-full flex-col rounded-t-2xl border border-[color:var(--dp-border)] bg-[var(--dp-card-bg)] text-[var(--dp-text-primary)] dp-elevated sm:max-w-lg sm:rounded-2xl"
      >
        <div className="flex items-start justify-between gap-3 border-b border-[color:var(--dp-border)] px-5 pb-4 pt-5">
          <div className="min-w-0">
            <h2 id="paid-to-title" className="break-words text-base font-semibold">Paid to: {data?.platform.name || '…'}</h2>
            <p className="mt-1 text-xs text-[var(--dp-text-secondary)]">Pick where each payout went. Skip leaves it blank and stops asking.</p>
          </div>
          <button type="button" aria-label="Close" onClick={onClose} className="-mr-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[var(--dp-text-secondary)] hover:text-[var(--dp-text-primary)]">
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-3">
          {!data ? <p className="py-6 text-sm text-[var(--dp-text-secondary)]">Loading…</p>
            : data.sales.length === 0 ? <p className="py-6 text-sm text-[var(--dp-text-secondary)]">Nothing left to fill.</p>
              : (
                <ul className="divide-y divide-[color:var(--dp-border)]">
                  {data.sales.map((sale) => (
                    <li key={sale.id} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between">
                      <div className="min-w-0">
                        <p className="line-clamp-2 break-words text-sm">{sale.qty > 1 ? `${sale.qty} × ` : ''}{sale.item}</p>
                        <p className="text-xs text-[var(--dp-text-secondary)]">
                          {[sale.paid_amount != null && money(sale.paid_amount), `paid ${day(sale.paid_at)}`].filter(Boolean).join(' · ')}
                        </p>
                      </div>
                      <select
                        aria-label={`Paid to for ${sale.item}, paid ${day(sale.paid_at)}`}
                        value={choices[sale.id] || SKIP}
                        onChange={(e) => setChoices((c) => ({ ...c, [sale.id]: e.target.value }))}
                        className="min-h-[44px] w-full shrink-0 rounded-lg border border-[color:var(--dp-border)] bg-[var(--dp-input-bg,transparent)] px-3 text-base sm:w-48 sm:text-sm"
                      >
                        {data.cards.map((card) => <option key={card.id} value={card.id}>{card.name}</option>)}
                        <option value={SKIP}>Skip</option>
                      </select>
                    </li>
                  ))}
                </ul>
              )}
          {data && data.total > data.sales.length && (
            <p className="pt-2 text-xs text-[var(--dp-text-secondary)]">Showing {data.sales.length} of {data.total}. Save, then open it again for the rest.</p>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[color:var(--dp-border)] px-5 py-3">
          <button type="button" onClick={onClose} className="page-btn page-btn-secondary">Cancel</button>
          <button type="button" onClick={save} disabled={saving || !data?.sales.length} className="page-btn page-btn-primary">
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    </div>,
    host,
  );
}

// Fill all / Look at each on a "Fill Paid to" To-Do (services/todos.js paidToItems).
export default function PaidToActions({ entry }) {
  const qc = useQueryClient();
  const invalidate = useInvalidate();
  const [busy, setBusy] = useState(false);
  const [reviewing, setReviewing] = useState(false);

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['todos'] });
    invalidate.all?.();
  };
  const done = (body) => {
    toastWithUndo(filledText(body), body.activity_id, refresh);
    refresh();
  };

  const fillAll = async () => {
    setBusy(true);
    try {
      done(await send(`/api/todos/paid-to/${encodeURIComponent(entry.paid_to.platform_id)}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ all: true }),
      }));
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button type="button" disabled={busy} onClick={fillAll} className="page-btn page-btn-primary !h-9 !px-3 !text-xs">
        <span aria-hidden="true">{busy ? 'Filling…' : 'Fill all'}</span>
        <span className="sr-only">Fill all: {entry.title}</span>
      </button>
      <button type="button" disabled={busy} onClick={() => setReviewing(true)} className="page-btn page-btn-secondary !h-9 !px-3 !text-xs">
        Look at each
      </button>
      {reviewing && <PaidToReview entry={entry} onClose={() => setReviewing(false)} onSaved={done} />}
    </>
  );
}
