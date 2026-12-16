// The small pieces both Automation layouts draw: a change's icon, its
// outcome, and the Check / Undo buttons.
import React from 'react';
import { Check, RotateCcw } from 'lucide-react';
import { canUndo, confirmedVia, lookOf, takenBack, undoLabel } from '../../utils/automationShared';

// The kind's icon in its tinted square.
export function KindIcon({ kind, faded = false, size = 'h-9 w-9' }) {
  const look = lookOf(kind);
  const Icon = look.icon;
  return (
    <span className={`flex ${size} shrink-0 items-center justify-center rounded-lg ${faded ? 'opacity-50' : ''}`} style={{ background: look.bg }}>
      <Icon size={16} style={{ color: look.color }} aria-hidden="true" />
    </span>
  );
}

// How a change was confirmed (You checked it, All look right...) or Reverted.
export function Outcome({ entry }) {
  if (entry.review_state === 'confirmed') {
    return (
      <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--dp-green-bg)] px-2 py-0.5 text-[11px] font-semibold text-[var(--dp-green-text)]">
        <Check size={11} aria-hidden="true" />{confirmedVia(entry)}
      </span>
    );
  }
  if (takenBack(entry)) return <span className="shrink-0 rounded-full bg-white/5 px-2 py-0.5 text-[11px] font-semibold text-gray-400">{entry.review_via === 'repair' ? 'Reverted by a later sync' : 'Reverted'}</span>;
  return null;
}

// 44px on touch screens. h-/w- (not min-h) so index.css's button min-height can't shrink it.
const ICON_BTN = 'flex h-9 w-9 pointer-coarse:h-11 pointer-coarse:w-11 shrink-0 items-center justify-center rounded-lg border transition-colors disabled:opacity-40';

// The two answers to a change: it looks right, or undo it.
// In Done only Undo is offered (the check mark is already given).
export function CheckUndo({ entry, what, kind, busy, onConfirm, onUndo }) {
  return (
    <span className="flex shrink-0 items-center gap-1.5">
      {onConfirm && <button
        type="button"
        disabled={busy}
        onClick={(e) => { e.stopPropagation(); onConfirm(entry); }}
        aria-label={`Looks right: ${what}`}
        title="Looks right"
        className={`${ICON_BTN} border-[color:var(--dp-border)] text-[var(--dp-green-text)] hover:bg-[var(--dp-green-bg)]`}
      >
        <Check size={16} aria-hidden="true" />
      </button>}
      {canUndo(entry) && (
        <button
          type="button"
          disabled={busy}
          onClick={(e) => { e.stopPropagation(); onUndo(entry, kind); }}
          aria-label={`${undoLabel(kind)}: ${what}`}
          title={undoLabel(kind)}
          className={`${ICON_BTN} border-[color:var(--dp-border)] text-gray-400 hover:bg-white/[0.05] hover:text-[var(--dp-text-primary)]`}
        >
          <RotateCcw size={15} aria-hidden="true" />
        </button>
      )}
    </span>
  );
}

// A purchase made from an email with no item name: names the user has given
// past purchases from the same store at the same price, one tap each.
export function NameHints({ entry, busy, onName }) {
  const { hints = [] } = entry.purchase || {};
  const store = entry.email_source?.store;
  return (
    <div className="mt-2 rounded-lg bg-white/[0.03] px-2.5 py-2" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()} role="presentation">
      <p className="text-xs text-gray-400">
        {hints.length ? `No item name in the email. You've bought these${store ? ` at ${store}` : ''} for the same price:` : 'No item name in the email. Open it, or name the purchase in Details.'}
      </p>
      {hints.length > 0 && (
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {hints.map((h) => (
            <button key={h.name} type="button" disabled={busy} onClick={() => onName(entry, h.name)} className="page-btn page-btn-secondary !h-8 !px-2.5 !text-xs max-w-full">
              <span className="truncate">Use “{h.name}”</span>
              {h.times > 1 && <span className="shrink-0 tabular-nums text-gray-500">{h.times}×</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
