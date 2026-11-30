import React, { useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { useModalKeyboard } from '../../hooks/useModalKeyboard';
import { useMatchMedia } from '../../hooks/useMatchMedia';
import {
  MONTH_NAMES, isValidRange, monthCells, parseDay, quickRanges, rangeLabel, todayKey,
} from '../../utils/dateRange';

const WEEKDAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
const PANEL_WIDTH = 328;
const GAP = 8;

// Pick a start day, then an end day, then Apply. Opens under the Custom
// button on wider screens and as a sheet from the bottom on phones.
export default function DateRangePicker({ open, anchorRef, value, onApply, onClose, isGlass = false }) {
  if (!open) return null;
  return <PickerPanel anchorRef={anchorRef} value={value} onApply={onApply} onClose={onClose} isGlass={isGlass} />;
}

function PickerPanel({ anchorRef, value, onApply, onClose, isGlass }) {
  // Phones, and short screens (a phone on its side), get the bottom sheet.
  const isPhone = useMatchMedia('(max-width: 639px), (max-height: 500px)');
  const ref = useModalKeyboard(true, onClose);
  const today = todayKey();
  const startRange = isValidRange(value) ? value : null;
  const [draft, setDraft] = useState(startRange ? { ...startRange } : { from: null, to: null });
  const shown = parseDay(startRange?.to || today);
  const [view, setView] = useState({ y: shown.y, m: shown.m });
  const [pos, setPos] = useState(null);

  // Under the button, right edges lined up, kept inside the screen.
  useLayoutEffect(() => {
    if (isPhone) return undefined;
    const place = () => {
      const rect = anchorRef?.current?.getBoundingClientRect();
      if (!rect) { setPos({ top: 80, left: Math.max(GAP, window.innerWidth - PANEL_WIDTH - GAP), maxHeight: window.innerHeight - 96 }); return; }
      const left = Math.min(Math.max(GAP, rect.right - PANEL_WIDTH), window.innerWidth - PANEL_WIDTH - GAP);
      // Opens upward when there's more room above (a short, landscape screen).
      const below = window.innerHeight - rect.bottom - GAP * 2;
      const above = rect.top - GAP * 2;
      if (below < 420 && above > below) {
        setPos({ bottom: window.innerHeight - rect.top + GAP, left: Math.max(GAP, left), maxHeight: above });
      } else {
        setPos({ top: rect.bottom + GAP, left: Math.max(GAP, left), maxHeight: below });
      }
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [isPhone, anchorRef]);

  const pickDay = (key) => {
    setDraft((d) => {
      if (!d.from || d.to) return { from: key, to: null };
      if (key < d.from) return { from: key, to: null };
      return { from: d.from, to: key };
    });
  };
  const pickQuick = (range) => {
    setDraft({ ...range });
    const p = parseDay(range.to);
    setView({ y: p.y, m: p.m });
  };
  const moveMonth = (step) => setView(({ y, m }) => {
    const next = new Date(y, m + step, 1);
    return { y: next.getFullYear(), m: next.getMonth() };
  });

  const t = parseDay(today);
  const atLatestMonth = view.y > t.y || (view.y === t.y && view.m >= t.m);
  const finalRange = draft.from ? { from: draft.from, to: draft.to || draft.from } : null;
  const summary = !draft.from ? 'Pick a start day'
    : !draft.to ? `${rangeLabel(finalRange)} – pick an end day`
      : rangeLabel(finalRange);
  const apply = () => { if (finalRange) onApply(finalRange); };

  const host = document.querySelector('.carbon-workspace, .glass-workspace') || document.body;
  const panelClass = isPhone
    ? 'fixed inset-x-0 bottom-0 mx-auto max-w-[440px] rounded-t-[24px] pb-[max(1rem,env(safe-area-inset-bottom))]'
    : 'fixed rounded-[20px]';
  // The glass style's gold accent, with dark text on it.
  const glassColors = isGlass
    ? { '--dp-accent': '#d8a65a', '--dp-accent-solid': '#d8a65a', '--dp-accent-bg': 'rgba(216,166,90,0.14)', '--dp-accent-text': '#d8a65a', '--picker-on-accent': '#111315' }
    : null;
  const panelStyle = isPhone ? { ...glassColors } : {
    ...glassColors,
    top: pos ? pos.top : -9999, bottom: pos?.bottom, left: pos?.left ?? 0, width: PANEL_WIDTH, maxHeight: pos?.maxHeight,
  };

  return createPortal(
    <div className={`fixed inset-0 z-[60] ${isPhone ? 'bg-[var(--dp-modal-backdrop,rgba(0,0,0,0.45))]' : ''}`} onClick={onClose}>
      <div
        ref={ref}
        tabIndex={-1}
        data-testid="date-range-picker"
        onClick={(e) => e.stopPropagation()}
        className={`${panelClass} bg-[var(--dp-card-bg)] text-[var(--dp-text-primary)] dp-elevated border border-[color:var(--dp-border)] p-4 font-['Inter'] focus:outline-none`}
        style={panelStyle}
      >
        <div className="flex items-center justify-between gap-2 mb-3">
          <h2 className="text-[14px] font-semibold">Custom range</h2>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--dp-text-secondary)] hover:bg-[var(--dp-hover-bg)] hover:text-[var(--dp-text-primary)]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="grid grid-cols-2 gap-2 mb-3" role="group" aria-label="Quick picks">
          {quickRanges().map((q) => {
            const active = draft.from === q.range.from && draft.to === q.range.to;
            return (
              <button
                key={q.key}
                type="button"
                aria-pressed={active}
                onClick={() => pickQuick(q.range)}
                className={`rounded-full px-3 py-1.5 text-[12px] font-medium transition-colors ${active ? 'bg-[var(--dp-accent-bg)] text-[var(--dp-accent-text)] font-semibold' : 'bg-[var(--dp-bg)] text-[var(--dp-text-secondary)] hover:text-[var(--dp-text-primary)]'}`}
              >
                {q.label}
              </button>
            );
          })}
        </div>

        <div className="flex items-center justify-between mb-1">
          <button
            type="button"
            aria-label="Previous month"
            onClick={() => moveMonth(-1)}
            className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--dp-text-secondary)] hover:bg-[var(--dp-hover-bg)] hover:text-[var(--dp-text-primary)]"
          >
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
          </button>
          <p className="text-[13px] font-semibold" aria-live="polite">{MONTH_NAMES[view.m]} {view.y}</p>
          <button
            type="button"
            aria-label="Next month"
            onClick={() => moveMonth(1)}
            disabled={atLatestMonth}
            className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--dp-text-secondary)] hover:bg-[var(--dp-hover-bg)] hover:text-[var(--dp-text-primary)] disabled:opacity-30 disabled:pointer-events-none"
          >
            <ChevronRight className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="grid grid-cols-7 text-center text-[11px] font-medium text-[var(--dp-text-label)] mb-1" aria-hidden="true">
          {WEEKDAYS.map((w) => <span key={w} className="py-1">{w}</span>)}
        </div>
        <div className="grid grid-cols-7 gap-y-1" role="group" aria-label={`${MONTH_NAMES[view.m]} ${view.y}`}>
          {monthCells(view.y, view.m).map((key, i) => {
            if (!key) return <span key={`blank-${i}`} />;
            const day = Number(key.slice(8));
            const future = key > today;
            const rangeEnd = draft.to || draft.from;
            const isStart = key === draft.from;
            const isEnd = key === rangeEnd;
            const inside = draft.from && key > draft.from && key < rangeEnd;
            const edge = isStart || isEnd;
            const { y, m } = parseDay(key);
            // The band runs between the two ends: half a cell behind each end.
            const spans = draft.to && draft.to !== draft.from;
            const band = 'var(--dp-accent-bg)';
            const cellStyle = inside ? { background: band }
              : spans && isStart ? { background: `linear-gradient(to right, transparent 50%, ${band} 50%)` }
                : spans && isEnd ? { background: `linear-gradient(to left, transparent 50%, ${band} 50%)` }
                  : undefined;
            return (
              <div key={key} className="flex justify-center" style={cellStyle}>
                <button
                  type="button"
                  disabled={future}
                  aria-pressed={Boolean(edge || inside)}
                  onClick={() => pickDay(key)}
                  className={`h-11 w-full max-w-11 rounded-xl text-[13px] tabular-nums transition-colors disabled:opacity-25 disabled:pointer-events-none ${edge ? 'bg-[var(--dp-accent)] text-[var(--picker-on-accent,#ffffff)] font-semibold' : key === today ? 'text-[var(--dp-accent-text)] font-semibold hover:bg-[var(--dp-hover-bg)]' : 'hover:bg-[var(--dp-hover-bg)]'}`}
                >
                  <span aria-hidden="true">{day}</span>
                  <span className="sr-only">{`${MONTH_NAMES[m]} ${day}, ${y}`}</span>
                </button>
              </div>
            );
          })}
        </div>

        <p className="mt-3 text-[12px] text-[var(--dp-text-secondary)] min-h-[1.25rem]" data-testid="range-summary">{summary}</p>
        <div className="mt-3 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={() => setDraft({ from: null, to: null })}
            disabled={!draft.from}
            className="rounded-full px-4 py-2 text-[13px] font-medium text-[var(--dp-text-secondary)] hover:bg-[var(--dp-hover-bg)] hover:text-[var(--dp-text-primary)] disabled:opacity-40"
          >
            Clear
          </button>
          <button
            type="button"
            onClick={apply}
            disabled={!finalRange}
            className="rounded-full bg-[var(--dp-accent)] px-5 py-2 text-[13px] font-semibold text-[var(--picker-on-accent,#ffffff)] transition-opacity hover:opacity-90 disabled:opacity-40"
          >
            Apply
          </button>
        </div>
      </div>
    </div>,
    host,
  );
}
