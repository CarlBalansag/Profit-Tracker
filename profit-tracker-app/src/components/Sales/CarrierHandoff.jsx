import React, { useState } from 'react';
import { ArrowRight, Check, Pencil, Repeat } from 'lucide-react';
import { toast } from 'sonner';
import { apiFetch, useInvalidate } from '../../hooks/useApi';
import { carrierTrackingUrl } from '../../utils/carrier';
import { inputCls } from '../../utils/formHelpers';
import { handoffNumber, handoffSteps } from '../../utils/handoff';

const LINK = 'flex w-fit items-center gap-1 text-xs font-medium text-[var(--dp-accent-text)] hover:underline';
const HINT = 'Some labels start with FedEx or DHL and finish with USPS. Enter the USPS number from the same label.';

// The second number in a form (Record Sale, Edit Transaction): a link until it
// is needed. `boxLabel` tells the fields apart when there are several boxes.
export function HandoffInput({ value, onChange, boxLabel = '' }) {
  const [open, setOpen] = useState(Boolean(value));
  const suffix = boxLabel ? `, ${boxLabel}` : '';
  if (!open && !value) {
    return (
      <button type="button" onClick={() => setOpen(true)} className={LINK} data-handoff-open>
        <Repeat className="w-3 h-3" aria-hidden="true" /> Changes carrier?{boxLabel && <span className="sr-only">{suffix}</span>}
      </button>
    );
  }
  return (
    <div className="space-y-1">
      <input
        type="text"
        value={value}
        maxLength={100}
        onChange={(e) => onChange(e.target.value)}
        aria-label={`Second carrier's tracking number${suffix}`}
        placeholder="Then: USPS number on the same label"
        className={`${inputCls()} w-full min-w-0 tabular-nums`}
      />
      <p className="text-xs text-gray-400">{HINT}</p>
    </div>
  );
}

// One box of a saved sale: its two steps, or a way to say it changes carrier.
// slot 0 is the sale's first box. Saving on one item of a sale changes it on
// every item, as with the boxes themselves.
export default function CarrierHandoff({ sale, slot = 0 }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const invalidate = useInvalidate();
  const steps = handoffSteps(sale, slot);
  const boxName = slot ? `, box ${slot + 1}` : '';

  const start = () => { setDraft(handoffNumber(sale, slot) || ''); setEditing(true); };
  const save = async () => {
    if (saving) return;
    const same = (a, b) => (a || '').replace(/[\s-]/g, '').toUpperCase() === (b || '').replace(/[\s-]/g, '').toUpperCase();
    const own = [sale.tracking_number, ...(sale.extra_tracking_numbers || [])];
    if (draft.trim() && same(draft, own[slot])) {
      toast.error("That's the number this box already has. Enter the second carrier's number from the same label.");
      return;
    }
    // The server makes that box and this one a single box.
    const joined = draft.trim() ? own.findIndex((number, i) => i !== slot && same(draft, number)) : -1;
    setSaving(true);
    try {
      const count = 1 + (sale.extra_tracking_numbers || []).length;
      const numbers = Array.from({ length: count }, (_, i) => (i === slot ? draft.trim() : handoffNumber(sale, i) || ''));
      const res = await apiFetch(`/api/sales/${sale.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ handoff_tracking_numbers: numbers }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `HTTP ${res.status}`);
      }
      invalidate.inventory();
      invalidate.sales();
      invalidate.dashboard();
      toast.success(joined > 0 ? `Second carrier saved. That number was box ${joined + 1}, so the two are now one box.`
        : draft.trim() ? 'Second carrier saved.' : 'Second carrier removed.');
      setEditing(false);
    } catch (err) {
      toast.error(`Couldn't save the second carrier: ${err.message}`);
    } finally {
      setSaving(false);
    }
  };

  if (editing) {
    return (
      <div className="mt-2 space-y-1.5" onClick={(e) => e.stopPropagation()}>
        <input
          type="text"
          aria-label={`Second carrier's tracking number${boxName}`}
          placeholder="Then: USPS number on the same label"
          value={draft}
          maxLength={100}
          disabled={saving}
          onChange={(e) => setDraft(e.target.value)}
          className={`${inputCls()} !h-8 !py-1 text-xs font-mono w-full min-w-0`}
        />
        <p className="text-xs text-gray-400">{HINT}{steps ? ' Leave it empty to remove it.' : ''}</p>
        <div className="flex flex-wrap items-center gap-1.5">
          <button type="button" onClick={save} disabled={saving || (!steps && !draft.trim())} className="page-btn page-btn-primary page-btn-sm pt-press">
            <Check className="w-3.5 h-3.5" aria-hidden="true" /> Save
          </button>
          <button type="button" onClick={() => setEditing(false)} disabled={saving} className="page-btn page-btn-secondary page-btn-sm pt-press">
            Cancel
          </button>
        </div>
      </div>
    );
  }

  if (!steps) {
    return (
      <button type="button" onClick={(e) => { e.stopPropagation(); start(); }} className={`mt-1.5 ${LINK}`}>
        <Repeat className="w-3 h-3" aria-hidden="true" /> Changes carrier?{boxName && <span className="sr-only">{boxName}</span>}
      </button>
    );
  }

  const url = carrierTrackingUrl(steps.to, steps.second);
  const dot = (done) => <span aria-hidden="true" className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${done ? 'bg-emerald-400' : 'bg-gray-500'}`} />;
  return (
    <div className="mt-2 w-full" onClick={(e) => e.stopPropagation()}>
      <div className="flex items-center gap-1.5 text-xs text-gray-300">
        <span className="flex items-center gap-1 font-medium">{steps.from} <ArrowRight className="w-3 h-3" aria-label="then" /> {steps.to}</span>
        <button
          type="button"
          aria-label={`Edit second carrier${boxName}`}
          title="Edit second carrier"
          onClick={start}
          className="p-1 rounded text-gray-500 hover:text-white hover:bg-white/10 shrink-0"
        >
          <Pencil className="w-3 h-3" />
        </button>
      </div>
      <ol className="mt-0.5 space-y-0.5 text-xs text-gray-400" aria-label={`Carriers${boxName}`}>
        <li className="flex items-start gap-1.5">{dot(steps.handed || steps.firstText === 'Delivered')}<span>{steps.from} · {steps.firstText}</span></li>
        <li className="flex items-start gap-1.5">
          {dot(steps.secondText === 'Delivered')}
          <span className="min-w-0">
            {steps.to}{' '}
            {url
              ? <a href={url} target="_blank" rel="noreferrer" className="text-gray-300 tabular-nums break-all hover:underline">{steps.second}</a>
              : <span className="text-gray-300 tabular-nums break-all">{steps.second}</span>}
            {' '}<span className={steps.secondText === 'Delivered' ? 'pt-gain' : ''}>· {steps.secondText}</span>
          </span>
        </li>
      </ol>
    </div>
  );
}
