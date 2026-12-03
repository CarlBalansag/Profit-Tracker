import React, { useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { useModalKeyboard } from '../../hooks/useModalKeyboard';
import { displayLabel } from '../../data/statusWorkflow';
import { fieldsForAction } from '../../data/statusActions';

/**
 * Small generic form for the `requiresForm: true` actions other than mark_paid
 * (which has its own dedicated MarkPaidModal).
 *
 * The field list per action comes from data/statusActions.js `fieldsForAction`,
 * which is derived from what the server actually accepts.
 *
 * Saving the form IS the confirmation (the plan forbids a second "Are you
 * sure?" after a form), so when the registry marks a form action destructive the
 * consequence is shown inside the form instead of in a separate dialog.
 */

const initialValues = (fields, record) => {
  const values = {};
  for (const field of fields) {
    if (field.initial) values[field.name] = field.initial(record);
    else if (field.name === 'quantity') values[field.name] = String(Number(record?.quantity) || 0);
    else if (field.name === 'qty_on_hand') values[field.name] = String(Number(record?.qty_on_hand) || 0);
    else values[field.name] = '';
  }
  // A field worked out from another (a refund from the units back) starts
  // from that field's first value.
  for (const field of fields) {
    if (field.derive) values[field.name] = field.derive(values);
  }
  return values;
};

// A field with `showWhen` is shown, checked and sent only while it applies.
const visible = (field, values) => !field.showWhen || field.showWhen(values);

// A field's own option list, or the one derived from the values entered so far
// (the sale status list depends on the chosen workflow type).
const optionsOf = (field, values) => (field.optionsFor ? field.optionsFor(values) : field.options) || [];

const ActionFormModal = ({ open, action, label, kind, record, descriptor, consequence, busy = false, onSubmit, onClose }) => {
  const firstRef = useRef(null);
  const modalRef = useModalKeyboard(open, () => { if (!busy) onClose?.(); }, firstRef);
  const fields = useMemo(() => fieldsForAction(action, kind, record, descriptor), [action, kind, record, descriptor]);
  const [values, setValues] = useState(() => initialValues(fields, record));

  if (!open) return null;

  const shown = fields.filter((f) => visible(f, values));
  const missing = shown.some((f) => f.required && String(values[f.name] ?? '').trim() === '');
  const canSubmit = !missing && !busy;

  const submit = (event) => {
    event.preventDefault();
    if (!canSubmit) return;
    const payload = {};
    for (const field of shown) {
      const raw = String(values[field.name] ?? '').trim();
      if (raw === '') continue;
      payload[field.name] = field.type === 'number' ? Number(raw) : raw;
    }
    onSubmit?.(payload);
  };

  const fieldClass = 'w-full bg-[var(--dp-card-bg)] border border-[color:var(--dp-border)] rounded-lg px-2.5 py-1.5 text-sm text-[var(--dp-text-primary)] focus:outline-none focus:border-[var(--dp-accent)]';
  const labelClass = 'block text-[11px] uppercase font-semibold text-[var(--dp-text-secondary)] tracking-wider mb-1';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="presentation">
      <div className="absolute inset-0 bg-[var(--dp-modal-backdrop)] backdrop-blur-xs" onClick={() => { if (!busy) onClose?.(); }} />
      <form
        ref={modalRef}
        onSubmit={submit}
        role="dialog"
        aria-modal="true"
        aria-label={label || action}
        className="relative w-full max-w-sm rounded-2xl bg-[var(--dp-card-bg)] border border-[color:var(--dp-border)] dp-elevated flex flex-col text-[var(--dp-text-primary)]"
      >
        <div className="flex items-center justify-between px-5 pt-5 pb-4 border-b border-[color:var(--dp-border)]">
          <h2 className="text-base font-semibold text-[var(--dp-text-primary)]">{label || action}</h2>
          <button
            type="button"
            aria-label="Close"
            disabled={busy}
            onClick={onClose}
            className="text-[var(--dp-text-secondary)] hover:text-[var(--dp-text-primary)] transition-colors disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-5 py-4 space-y-3">
          {consequence && (
            <p className="text-xs text-amber-300/90 bg-amber-500/10 border border-amber-500/20 rounded-lg px-3 py-2 whitespace-pre-line">
              {consequence}
            </p>
          )}
          {shown.map((field, index) => {
            const id = `action-field-${field.name}`;
            const common = {
              id,
              ref: index === 0 ? firstRef : undefined,
              value: values[field.name] ?? '',
              // Changing a field that others derive their options from clears
              // those, so a status chosen for one workflow can never be submitted
              // against another.
              onChange: (e) => setValues((prev) => {
                const next = { ...prev, [field.name]: e.target.value };
                for (const dependent of fields) {
                  if (dependent.dependsOn === field.name) next[dependent.name] = dependent.derive ? dependent.derive(next) : '';
                }
                return next;
              }),
              className: fieldClass,
            };
            const optionLabel = field.optionLabel || displayLabel;
            return (
              <div key={field.name}>
                <label className={labelClass} htmlFor={id}>{field.label}</label>
                {field.type === 'select' ? (
                  <select {...common}>
                    <option value="">Select…</option>
                    {optionsOf(field, values).map((option) => (
                      <option key={option} value={option}>{optionLabel(option)}</option>
                    ))}
                  </select>
                ) : (
                  <input
                    {...common}
                    type={field.type}
                    min={field.min}
                    max={field.max}
                    step={field.type === 'number' ? (field.step ?? 1) : undefined}
                  />
                )}
                {field.hint && <p className="text-[11px] text-gray-600 mt-1">{field.hint}</p>}
              </div>
            );
          })}
        </div>

        <div className="flex justify-end gap-2 px-5 pb-5">
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="px-3 h-8 max-md:h-11 rounded-lg border border-white/10 text-xs font-medium text-gray-300 hover:bg-white/5 disabled:opacity-50 transition-colors"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={!canSubmit}
            className="px-3 h-8 max-md:h-11 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold disabled:opacity-50 transition-colors"
          >
            {busy ? 'Saving…' : 'Save'}
          </button>
        </div>
      </form>
    </div>
  );
};

export default ActionFormModal;
