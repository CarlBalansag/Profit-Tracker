// Shared building blocks for the Add Transaction and Record Sale forms, so the
// two look and behave the same: labelled fields with inline errors, money
// inputs, a quantity stepper, tabs, section titles and the saved screen.
import React, { useEffect, useId, useRef, useState } from 'react';
import { inputCls } from '../../utils/formHelpers';
import { Minus, Plus } from 'lucide-react';

// A label for whatever control is inside, plus that control's error once the
// form is submitted with it empty or out of range. `required` text replaces the
// browser's generic "Please fill out this field."
export const Field = ({ label, children, className, tip, requiredText, hint, serverError }) => {
  const generatedId = useId();
  const errorId = `${generatedId}-error`;
  const wrapperRef = useRef(null);
  const labelRef = useRef(null);
  const [error, setError] = useState('');

  // Fields hold anything from a plain input to a wrapped or swapped control, so
  // the label links to whichever real control is inside after each render.
  const shownError = error || serverError || '';
  useEffect(() => {
    const control = wrapperRef.current?.querySelector('input:not([type="hidden"]), select, textarea');
    if (!control) {
      labelRef.current?.removeAttribute('for');
      return undefined;
    }
    control.id ||= generatedId;
    if (labelRef.current) labelRef.current.htmlFor = control.id;
    const onInvalid = () => setError(
      control.validity.valueMissing && requiredText ? requiredText : control.validationMessage,
    );
    const onEdit = () => { if (control.validity.valid) setError(''); };
    control.addEventListener('invalid', onInvalid);
    control.addEventListener('input', onEdit);
    control.addEventListener('change', onEdit);
    if (shownError) {
      control.setAttribute('aria-invalid', 'true');
      control.setAttribute('aria-describedby', errorId);
    } else {
      control.removeAttribute('aria-invalid');
      if (control.getAttribute('aria-describedby') === errorId) control.removeAttribute('aria-describedby');
    }
    return () => {
      control.removeEventListener('invalid', onInvalid);
      control.removeEventListener('input', onEdit);
      control.removeEventListener('change', onEdit);
    };
  });

  return (
    <div ref={wrapperRef} className={className}>
      {tip ? (
        <div className="flex items-center gap-1.5 mb-1.5">
          <label ref={labelRef} className="pt-label">{label}</label>
          {tip}
        </div>
      ) : (
        <label ref={labelRef} className="pt-label mb-1.5">{label}</label>
      )}
      {children}
      {shownError
        ? <p id={errorId} className="pt-field-error">{shownError}</p>
        : hint && <p className="pt-field-hint">{hint}</p>}
    </div>
  );
};

export const MoneyInput = ({ name, value, onChange, placeholder = '0.00', required, min, ariaLabel, readOnly, className = '' }) => (
  <div className="relative">
    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500 text-sm pointer-events-none">$</span>
    <input
      type="number" inputMode="decimal" step="0.01" name={name}
      value={value} onChange={onChange} placeholder={placeholder}
      required={required} min={min} aria-label={ariaLabel} readOnly={readOnly}
      className={`${inputCls()} pl-7 tabular-nums ${readOnly ? 'text-gray-500' : ''} ${className}`}
    />
  </div>
);

// − [ n ] +  with named buttons. `onStep(±1)` for the buttons, `onInput(e)` for typing.
export const QtyStepper = ({ value, onStep, onInput, min = 1, max, label = 'quantity', name }) => {
  const n = parseInt(value, 10) || min;
  return (
    <div className="pt-stepper">
      <button type="button" aria-label={`Fewer (${label})`} onClick={() => onStep(-1)} disabled={n <= min}>
        <Minus className="w-3.5 h-3.5" />
      </button>
      <input
        type="number" inputMode="numeric" name={name} value={value} min={min} max={max}
        onChange={onInput}
        className="w-full min-w-0 bg-transparent px-1 py-2 text-sm text-white text-center tabular-nums focus:outline-none [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
      />
      <button type="button" aria-label={`More (${label})`} onClick={() => onStep(1)} disabled={max != null && n >= max}>
        <Plus className="w-3.5 h-3.5" />
      </button>
    </div>
  );
};

// Underlined tabs whose marker slides to the chosen one. Arrow keys move along.
export const SlideTabs = ({ tabs, value, onChange, label }) => {
  const index = Math.max(0, tabs.findIndex(t => t.id === value));
  const refs = useRef([]);
  const move = (to) => {
    const next = (to + tabs.length) % tabs.length;
    onChange(tabs[next].id);
    refs.current[next]?.focus();
  };
  return (
    <div role="tablist" aria-label={label} className="pt-tabs" style={{ '--tab-count': tabs.length, '--tab-index': index }}>
      {tabs.map((tab, i) => (
        <button
          key={tab.id}
          ref={el => { refs.current[i] = el; }}
          type="button"
          role="tab"
          aria-selected={tab.id === value}
          tabIndex={tab.id === value ? 0 : -1}
          onClick={() => onChange(tab.id)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowRight') { e.preventDefault(); move(i + 1); }
            if (e.key === 'ArrowLeft') { e.preventDefault(); move(i - 1); }
          }}
        >
          {tab.label}
        </button>
      ))}
      <span aria-hidden="true" className="pt-tabs-ink" />
    </div>
  );
};

export const SectionTitle = ({ icon: Icon, children, aside }) => (
  <div className="flex items-center gap-2">
    {Icon && <Icon className="pt-section-icon w-4 h-4" aria-hidden="true" />}
    <h2 className="dp-form-section-title">{children}</h2>
    {aside}
  </div>
);

// One line of a money summary: label on the left, figure on the right.
export const SumRow = ({ label, value, tone, strong }) => (
  <div className={`flex justify-between items-baseline gap-3 ${strong ? 'font-semibold' : ''}`}>
    <span className={strong ? 'text-gray-200' : 'text-gray-400'}>{label}</span>
    <span className={`tabular-nums text-right ${tone === 'plus' ? 'text-emerald-400' : tone === 'gain' ? 'pt-gain' : tone === 'loss' ? 'pt-loss' : tone === 'minus' ? 'text-gray-300' : strong ? 'text-white' : 'text-gray-200'}`}>{value}</span>
  </div>
);

// Shown in place of the form once it saved: what was saved and what it came
// to, then the next step. Undo stays on the toast.
export const SaveResult = ({ title, detail, rows = [], primaryLabel, onPrimary, secondaryLabel, onSecondary }) => {
  const primaryRef = useRef(null);
  useEffect(() => { primaryRef.current?.focus({ preventScroll: true }); }, []);
  return (
    <div className="pt-result card" role="status">
      <svg className="pt-result-check" viewBox="0 0 48 48" aria-hidden="true">
        <circle cx="24" cy="24" r="21" />
        <path d="M15 24.5l6 6 12-13" />
      </svg>
      <h2 className="text-lg font-semibold text-white">{title}</h2>
      {detail && <p className="text-sm text-gray-400 mt-1 [overflow-wrap:break-word]">{detail}</p>}
      {rows.length > 0 && (
        <div className="pt-result-rows">
          {rows.map(row => <SumRow key={row.label} {...row} />)}
        </div>
      )}
      <div className="pt-result-actions">
        <button ref={primaryRef} type="button" onClick={onPrimary} className="page-btn page-btn-primary pt-press">{primaryLabel}</button>
        <button type="button" onClick={onSecondary} className="page-btn page-btn-secondary pt-press">{secondaryLabel}</button>
      </div>
    </div>
  );
};
