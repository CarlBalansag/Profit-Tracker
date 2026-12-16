// Layout A: one line per change, newest first, grouped by day. The item is the
// headline, what happened is under it, and Check / Revert sit on the right.
// Tapping the row opens Details.
import React from 'react';
import { formatMoney } from '../../utils/money';
import { CheckUndo, KindIcon, NameHints, Outcome } from './AutomationBits';
import { canUndo, dayKey, dayLabel, isOpen, reasonText, takenBack, timeOf } from '../../utils/automationShared';

function Row({ entry, change, providerNames, busy, onConfirm, onUndo, onDetails, onName }) {
  const what = `${change.title}, ${change.subject}`;
  const undone = takenBack(entry);
  return (
    <li data-activity={entry.id}>
      <div
        role="button"
        tabIndex={0}
        onClick={() => onDetails(entry, change)}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onDetails(entry, change); } }}
        aria-label={`Details: ${what}`}
        className="flex cursor-pointer items-start gap-3 px-4 py-3 transition-colors hover:bg-white/[0.03] focus-visible:bg-white/[0.04] focus-visible:outline-none"
      >
        <KindIcon kind={change.kind} faded={undone} />
        <div className="min-w-0 flex-1">
          <p className={`line-clamp-2 text-sm font-semibold [overflow-wrap:anywhere] ${undone ? 'text-gray-500 line-through decoration-gray-600' : 'text-[var(--dp-text-primary)]'}`}>
            {change.subject}
          </p>
          <p className="mt-0.5 text-[13px] text-gray-300">
            {change.title}
            {change.amount != null && <span className={`ml-1.5 font-semibold tabular-nums ${change.kind === 'paid' ? 'text-[var(--dp-green-text)]' : 'text-gray-300'}`}>${formatMoney(change.amount)}</span>}
          </p>
          <p className="mt-0.5 truncate text-xs text-gray-500"><span className="tabular-nums">{timeOf(entry.created_at)}</span> · {reasonText(entry, providerNames)}</p>
          {!isOpen(entry) && <div className="mt-1.5 flex"><Outcome entry={entry} /></div>}
          {entry.purchase?.placeholder && !undone && onName && <NameHints entry={entry} busy={busy} onName={onName} />}
        </div>
        {isOpen(entry)
          ? <CheckUndo entry={entry} what={what} kind={change.kind} busy={busy} onConfirm={onConfirm} onUndo={onUndo} />
          : canUndo(entry) && <CheckUndo entry={entry} what={what} kind={change.kind} busy={busy} onUndo={onUndo} />}
      </div>
    </li>
  );
}

export default function AutomationListView({ rows, providerNames, busy, onConfirm, onUndo, onDetails, onName }) {
  // Newest first, each day once.
  const sorted = [...rows].sort((a, b) => new Date(b.entry.created_at) - new Date(a.entry.created_at));
  const days = [];
  const byDay = new Map();
  for (const row of sorted) {
    const key = dayKey(row.entry.created_at);
    if (!byDay.has(key)) { const day = { key, label: dayLabel(row.entry.created_at), rows: [] }; byDay.set(key, day); days.push(day); }
    byDay.get(key).rows.push(row);
  }
  return days.map((day) => (
    <section key={day.key} aria-label={day.label}>
      <h2 className="mb-2 px-1 text-[11px] font-semibold uppercase tracking-wider text-gray-500">{day.label}</h2>
      <ul className="divide-y divide-white/[0.06] overflow-hidden rounded-xl border border-[color:var(--dp-border)] bg-[var(--dp-card-bg)]">
        {day.rows.map(({ entry, change }) => (
          <Row key={entry.id} entry={entry} change={change} providerNames={providerNames} busy={busy} onConfirm={onConfirm} onUndo={onUndo} onDetails={onDetails} onName={onName} />
        ))}
      </ul>
    </section>
  ));
}
