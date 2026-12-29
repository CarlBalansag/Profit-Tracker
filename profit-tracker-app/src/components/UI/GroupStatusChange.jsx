import React, { useMemo, useState } from 'react';
import { Check, X } from 'lucide-react';
import { toast } from 'sonner';
import { apiFetch, useInvalidate } from '../../hooks/useApi';
import { useModalKeyboard } from '../../hooks/useModalKeyboard';
import { toastWithUndo } from '../../utils/undoToast';
import { displayLabel } from '../../data/statusWorkflow';
import { QUICK_STATUS_FIELD, isActionStatus, quickStatusOptions } from '../../data/statusActions';
import { groupStatusPlan } from '../../data/groupStatusChange';
import { expectedPayout } from '../../../../shared/finance.mjs';
import MarkPaidModal from './MarkPaidModal';

/**
 * "Change all" for one package: every purchase (or every sale) sharing a
 * tracking number goes to one status in one go. Each item keeps its own
 * status dropdown; this is an extra control on the package, not a replacement.
 *
 * Same rules as the per-item QuickStatusSelect: options are the statuses these
 * records can take (never Cancelled/Returned/Disputed, which have their own
 * actions), and picking a value only arms it -- Apply opens a confirmation
 * that says how many change and which stay as they are. The server applies it
 * all or none, skips what can't take it, and logs one entry with one Undo.
 * Paid opens the payment form instead: one payout, split over the package.
 *
 * Props:
 *   records         the package's records, all of one kind, with allowed_actions.
 *   kind            'inventory' | 'sale'.
 *   trackingNumber  the shared tracking number.
 */

const SELECT = 'min-w-0 flex-1 h-7 max-md:h-11 rounded-lg bg-[#0d0d18] border border-white/10 px-2 text-xs max-md:text-base text-gray-200 focus:outline-none focus:border-indigo-500/50 disabled:opacity-50 transition-colors';
const APPLY = 'flex items-center justify-center w-7 h-7 max-md:w-11 max-md:h-11 shrink-0 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white transition-colors';
const PATH = { inventory: '/api/inventory/tracking-status', sale: '/api/sales/tracking-status' };

const GroupStatusChange = ({ records, kind, trackingNumber, className = '' }) => {
  const [value, setValue] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const invalidate = useInvalidate();
  const modalRef = useModalKeyboard(confirming && !(kind === 'sale' && value === 'PAID'), () => { if (!saving) setConfirming(false); });

  const field = QUICK_STATUS_FIELD[kind];
  // Statuses any of them could take, in the order the lists themselves use.
  const options = useMemo(() => {
    const seen = [];
    for (const record of records || []) {
      const correctable = (record.allowed_actions || []).some((entry) => entry.action === 'correct_status' && !entry.initial);
      if (!correctable) continue;
      for (const status of quickStatusOptions(kind, record)) {
        if (!isActionStatus(status) && !seen.includes(status)) seen.push(status);
      }
    }
    return seen;
  }, [records, kind]);

  const plan = useMemo(() => (value ? groupStatusPlan(records || [], kind, value) : null), [records, kind, value]);

  if (!field || !trackingNumber || (records || []).length < 2 || options.length === 0) return null;

  const label = value ? displayLabel(value) : '';
  const count = plan?.change.length || 0;

  // Paid with at least one sale to pay: the payment form is the confirmation.
  const paying = kind === 'sale' && value === 'PAID' && count > 0;
  // In whole cents, so the sum never drifts.
  const expected = paying
    ? (plan.change.reduce((cents, sale) => cents + Math.round((expectedPayout(sale) || 0) * 100), 0) / 100).toFixed(2)
    : '';

  const save = async (payment) => {
    if (saving || !count) return;
    setSaving(true);
    // A payout is only for the sales it was worked out for.
    const sent = payment ? plan.change : records;
    const stay = payment ? plan.skip.length : 0;
    try {
      const response = await apiFetch(PATH[kind], {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tracking_number: trackingNumber, ids: sent.map((record) => record.id), status: value, ...(payment || {}) }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || `Request failed (${response.status})`);
      invalidate.inventory();
      invalidate.sales();
      invalidate.dashboard();
      // Not a react-query mutation, so the To-Do badges are refreshed here.
      invalidate.todos();
      const changed = body.changed?.length || 0;
      const skipped = (body.skipped?.length || 0) + stay;
      const message = changed
        ? `${changed} ${changed === 1 ? 'item' : 'items'} changed to ${label}${skipped ? `, ${skipped} left as they were` : ''}.`
        : `Nothing changed: none of them could go to ${label}.`;
      if (changed) toastWithUndo(message, body.activity_id, invalidate.all);
      else toast.error(message);
      setConfirming(false);
      setValue('');
    } catch (err) {
      toast.error(`Couldn't change them: ${err.message}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className={`flex items-center gap-1.5 ${className}`} onClick={(event) => event.stopPropagation()}>
      <select
        aria-label={`Change all ${records.length} with this tracking`}
        value={value}
        disabled={saving}
        onChange={(event) => setValue(event.target.value)}
        className={SELECT}
      >
        <option value="">{`Change all ${records.length} to…`}</option>
        {options.map((status) => (
          <option key={status} value={status}>{displayLabel(status)}</option>
        ))}
      </select>
      {value && (
        <button
          type="button"
          aria-label={`Change all to ${label}`}
          title={`Change all to ${label}`}
          disabled={saving}
          onClick={() => setConfirming(true)}
          className={APPLY}
        >
          <Check className="w-3.5 h-3.5" />
        </button>
      )}

      {confirming && paying && (
        <MarkPaidModal
          open
          expected={expected}
          note={`One payout for ${count} ${count === 1 ? 'sale' : 'sales'} with this tracking, split between them.${plan.skip.length ? ` ${plan.skip.length} ${plan.skip.length === 1 ? 'stays as it is' : 'stay as they are'}.` : ''}`}
          busy={saving}
          onSubmit={save}
          onClose={() => setConfirming(false)}
        />
      )}
      {confirming && plan && !paying && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="presentation">
          <div className="absolute inset-0 bg-[var(--dp-modal-backdrop)] backdrop-blur-xs" onClick={() => { if (!saving) setConfirming(false); }} />
          <div
            ref={modalRef}
            role="dialog"
            aria-modal="true"
            aria-label="Change all with this tracking"
            className="relative w-full max-w-sm text-left rounded-2xl bg-[var(--dp-card-bg)] border border-[color:var(--dp-border)] dp-elevated flex flex-col text-[var(--dp-text-primary)] overflow-y-auto"
          >
            <div className="flex items-start justify-between gap-3 px-5 pt-5 pb-4 border-b border-[color:var(--dp-border)]">
              <h2 className="text-base font-semibold">
                {count
                  ? `Change ${count === records.length ? 'all ' : ''}${count} ${count === 1 ? 'item' : 'items'} with this tracking to ${label}?`
                  : `None of these can go to ${label}`}
              </h2>
              <button
                type="button"
                aria-label="Close"
                disabled={saving}
                onClick={() => setConfirming(false)}
                className="text-[var(--dp-text-secondary)] hover:text-[var(--dp-text-primary)] transition-colors disabled:opacity-40"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="px-5 py-4 space-y-2 text-sm text-[var(--dp-text-secondary)]">
              <p className="tabular-nums break-all">{trackingNumber}</p>
              {count > 0 && <p>Only the status changes. Prices, fees and profit stay as they are, and you can undo it.</p>}
              {plan.skip.length > 0 && (
                <div data-skip-list>
                  <p className="font-medium text-[var(--dp-text-primary)]">
                    {plan.skip.length} {plan.skip.length === 1 ? 'stays' : 'stay'} as {plan.skip.length === 1 ? 'it is' : 'they are'}:
                  </p>
                  <ul className="mt-1 space-y-1">
                    {plan.skip.map(({ record, name, reason }) => (
                      <li key={record.id} className="text-xs">
                        <span className="line-clamp-2 break-words text-[var(--dp-text-primary)]">{name}</span>
                        <span>{reason}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
            <div className="flex flex-wrap justify-end gap-2 px-5 pb-5">
              <button type="button" disabled={saving} onClick={() => setConfirming(false)} className="page-btn page-btn-secondary page-btn-sm pt-press">
                Go back
              </button>
              {count > 0 && (
                <button type="button" disabled={saving} onClick={() => save()} className="page-btn page-btn-primary page-btn-sm pt-press">
                  <Check className="w-3.5 h-3.5" aria-hidden="true" />
                  {saving ? 'Changing…' : `Change ${count}`}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default GroupStatusChange;
