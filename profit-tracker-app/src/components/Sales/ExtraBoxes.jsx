import React, { useState } from 'react';
import { Package, Pencil, Plus, X, Check, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { apiFetch, useInvalidate } from '../../hooks/useApi';
import { detectCarrier, carrierTrackingUrl } from '../../utils/carrier';
import { inputCls } from '../../utils/formHelpers';
import { trackingResultText } from '../../utils/trackingStatus';
import CarrierHandoff from './CarrierHandoff';

// A sale shipped in more than one box: the boxes beyond its first tracking
// number, each with what its last carrier check said, and a way to add,
// change or remove them. The sale counts as delivered once every box is.
// Saving on one item of a sale changes the boxes on every item of it.
// Every box, the first included, can also change carrier on the way
// (CarrierHandoff).
// With onCheckBox (the Shipping page) each box gets its own Check Status;
// checkingBox is the number being checked right now.
export default function ExtraBoxes({ sale, onCheckBox, checkingBox = null, checkDisabled = false }) {
  const extras = sale.extra_tracking_numbers || [];
  const info = sale.extra_tracking_info || {};
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(extras);
  const [saving, setSaving] = useState(false);
  const invalidate = useInvalidate();

  if (!sale.tracking_number) return null;

  const start = () => { setDraft(extras.length ? extras : ['']); setEditing(true); };
  const save = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const res = await apiFetch(`/api/sales/${sale.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ extra_tracking_numbers: draft.map(d => d.trim()).filter(Boolean) }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `HTTP ${res.status}`);
      }
      invalidate.inventory();
      invalidate.sales();
      invalidate.dashboard();
      toast.success('Boxes saved.');
      setEditing(false);
    } catch (err) {
      toast.error(`Couldn't save the boxes: ${err.message}`);
    } finally {
      setSaving(false);
    }
  };

  if (editing) {
    return (
      <div className="mt-2 space-y-1.5" onClick={e => e.stopPropagation()}>
        <p className="text-xs text-gray-400">More boxes in this shipment</p>
        {draft.map((value, i) => (
          <div key={i} className="flex items-center gap-1.5">
            <input
              type="text"
              aria-label={`Tracking number, box ${i + 2}`}
              placeholder={`Box ${i + 2}`}
              value={value}
              disabled={saving}
              onChange={e => setDraft(draft.map((d, j) => (j === i ? e.target.value : d)))}
              className={`${inputCls()} !h-8 !py-1 text-xs font-mono min-w-0 flex-1`}
            />
            <button
              type="button"
              aria-label={`Remove box ${i + 2}`}
              disabled={saving}
              onClick={() => setDraft(draft.filter((_, j) => j !== i))}
              className="grid w-8 h-8 shrink-0 place-items-center rounded-lg border border-white/10 text-gray-400 hover:text-white hover:bg-white/5"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        ))}
        <div className="flex flex-wrap items-center gap-1.5">
          {draft.length < 20 && (
            <button type="button" onClick={() => setDraft([...draft, ''])} disabled={saving} className="page-btn page-btn-secondary page-btn-sm pt-press">
              <Plus className="w-3.5 h-3.5" aria-hidden="true" /> Add box
            </button>
          )}
          <button type="button" onClick={save} disabled={saving} className="page-btn page-btn-primary page-btn-sm pt-press">
            <Check className="w-3.5 h-3.5" aria-hidden="true" /> Save boxes
          </button>
          <button type="button" onClick={() => setEditing(false)} disabled={saving} className="page-btn page-btn-secondary page-btn-sm pt-press">
            Cancel
          </button>
        </div>
      </div>
    );
  }

  if (!extras.length) {
    return (
      <>
        <CarrierHandoff sale={sale} />
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); start(); }}
          className="mt-1.5 flex w-fit items-center gap-1 text-xs font-medium text-[var(--dp-accent-text)] hover:underline"
        >
          <Plus className="w-3 h-3" aria-hidden="true" /> Add another box
        </button>
      </>
    );
  }

  return (
    <>
    <CarrierHandoff sale={sale} />
    <div className="mt-2" onClick={e => e.stopPropagation()}>
      <div className="flex items-center gap-1.5">
        <Package className="w-3.5 h-3.5 text-gray-500" aria-hidden="true" />
        <p className="text-xs text-gray-400">{extras.length + 1} boxes in this shipment</p>
        <button
          type="button"
          aria-label="Edit boxes"
          title="Edit boxes"
          onClick={start}
          className="p-1 rounded text-gray-500 hover:text-white hover:bg-white/10 shrink-0"
        >
          <Pencil className="w-3 h-3" />
        </button>
      </div>
      <ul className="mt-1 space-y-1" aria-label="More boxes">
        {extras.map((n, i) => {
          const chip = detectCarrier(n);
          const url = carrierTrackingUrl(info[n]?.carrier || chip?.label, n);
          const status = info[n]?.trackable ? info[n].status : null;
          const checking = checkingBox === n;
          return (
            <li key={n} className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs">
              <span className="text-gray-500">Box {i + 2}</span>
              {url ? (
                <a href={url} target="_blank" rel="noreferrer" className="text-gray-300 tabular-nums break-all hover:underline">{n}</a>
              ) : (
                <span className="text-gray-300 tabular-nums break-all">{n}</span>
              )}
              <span className={status === 'Delivered' ? 'pt-gain' : 'text-gray-500'}>· {trackingResultText(info[n])}</span>
              {onCheckBox && (
                <button
                  type="button"
                  aria-label={`Check status of box ${i + 2}`}
                  title={checkDisabled ? 'Tracking check limit reached — try again later' : `Check status of box ${i + 2}`}
                  disabled={checking || checkDisabled}
                  onClick={() => onCheckBox(n)}
                  className="p-1 rounded text-gray-500 hover:text-white hover:bg-white/10 disabled:opacity-50 shrink-0"
                >
                  <RefreshCw className={`w-3 h-3 ${checking ? 'animate-spin' : ''}`} aria-hidden="true" />
                </button>
              )}
              <CarrierHandoff sale={sale} slot={i + 1} />
            </li>
          );
        })}
      </ul>
    </div>
    </>
  );
}
