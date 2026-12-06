import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { useModalKeyboard } from '../../hooks/useModalKeyboard';
import { DEFAULT_STATUSES_CARDS, STATUSES_CARD_OPTIONS } from '../../data/statusesSettings';

// Each switch saves as soon as it is flipped, so the cards behind the dialog
// change right away and there is no Save button to miss.
export default function StatusesSettingsModal({ settings, onChange, onClose }) {
  const modalRef = useModalKeyboard(true, onClose);
  const cards = settings.cards;
  const isDefault = STATUSES_CARD_OPTIONS.every((option) => cards[option.key] === DEFAULT_STATUSES_CARDS[option.key]);
  const flip = (key) => onChange({ ...settings, cards: { ...cards, [key]: !cards[key] } });
  const host = document.querySelector('.carbon-workspace, .glass-workspace') || document.body;

  return createPortal(
    <div
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4 text-left"
      onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}
    >
      <div
        ref={modalRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="statuses-settings-title"
        className="w-full sm:max-w-md overflow-y-auto rounded-t-2xl sm:rounded-2xl border border-[color:var(--dp-border)] bg-[var(--dp-card-bg)] p-4 sm:p-5 text-sm shadow-xl"
      >
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <h2 id="statuses-settings-title" className="text-base font-semibold text-[var(--dp-text-primary)]">Statuses settings</h2>
            <p className="mt-0.5 text-xs text-[var(--dp-text-secondary)]">What each card shows. Changes save right away.</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="-mr-1.5 -mt-1.5 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-[var(--dp-text-label)] hover:bg-[var(--dp-hover-bg)] hover:text-[var(--dp-text-primary)]"
          >
            <X size={16} />
          </button>
        </div>

        <p className="mt-4 mb-1 text-[11px] font-bold uppercase tracking-widest text-[var(--dp-text-label)]">Card details</p>
        <ul className="divide-y divide-[color:var(--dp-border)]">
          {STATUSES_CARD_OPTIONS.map((option) => {
            const on = cards[option.key];
            return (
              <li key={option.key} className="flex items-center gap-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <p id={`statuses-opt-${option.key}`} className="text-sm text-[var(--dp-text-primary)]">{option.label}</p>
                  <p id={`statuses-opt-${option.key}-note`} className="text-xs text-[var(--dp-text-secondary)] break-words">{option.note}</p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={on}
                  aria-labelledby={`statuses-opt-${option.key}`}
                  aria-describedby={`statuses-opt-${option.key}-note`}
                  onClick={() => flip(option.key)}
                  className="inline-flex h-11 w-14 shrink-0 items-center justify-center rounded-lg"
                >
                  {/* The track is 28px; the button around it is a 44px tap target. */}
                  <span
                    aria-hidden="true"
                    className="relative block h-7 w-12 rounded-full border border-[color:var(--dp-border-hover)] transition-colors"
                    style={{ background: on ? 'var(--dp-accent-solid)' : 'var(--dp-hover-bg)' }}
                  >
                    <span className="absolute top-[3px] block h-5 w-5 rounded-full bg-white shadow transition-[left]" style={{ left: on ? 24 : 3 }} />
                  </span>
                </button>
              </li>
            );
          })}
        </ul>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            disabled={isDefault}
            onClick={() => onChange({ ...settings, cards: { ...DEFAULT_STATUSES_CARDS } })}
            className="page-btn page-btn-secondary page-btn-sm"
          >
            Reset to default
          </button>
          <button type="button" onClick={onClose} className="page-btn page-btn-primary page-btn-sm">Done</button>
        </div>
      </div>
    </div>,
    host,
  );
}
