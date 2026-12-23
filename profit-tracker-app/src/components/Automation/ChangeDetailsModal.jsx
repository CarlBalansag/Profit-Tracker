import React, { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowRight, ExternalLink, Mail, X } from 'lucide-react';
import { useModalKeyboard } from '../../hooks/useModalKeyboard';
import { changeDetails } from '../../utils/changeDetails';
import { currentStatusText, hasRecordForm } from '../../utils/recordForm';
import RecordForm from './RecordForm';

// Details of one automatic change, laid out like the Review & link window:
// the email it came from on top, then each field it wrote, highlighted, with
// what it was before. Read from the change's own Activity snapshot.

const day = (iso) => (iso ? new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '');
const LINK = 'inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-md px-2 text-xs font-medium text-[var(--accent)] hover:bg-white/[0.05]';

// The email this change came from, as the Review & link window shows an
// order: store and number on top, the email's subject, and an Open link. Older
// emails for the same order fold under it.
function SourceEmail({ source }) {
  const emails = (source.emails || []).filter((m) => m.subject || m.url);
  const main = source.email || emails.at(-1);
  const others = emails.filter((m) => m !== main && m.subject !== main?.subject);
  return (
    <section aria-label="From your email" className="rounded-xl bg-white/[0.03] px-3.5 py-3">
      <div className="flex gap-3">
        <Mail size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-gray-500" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-gray-100">
            {[source.store, source.order_number].filter(Boolean).join(' ') || 'From your email'}
            {main?.sent_at && <span className="ml-2 text-xs font-normal text-gray-500">{day(main.sent_at)}</span>}
          </p>
          {main?.subject && <p className="mt-0.5 line-clamp-2 text-xs text-gray-400 [overflow-wrap:anywhere]">{main.subject}</p>}
          <div className="mt-1 flex flex-wrap gap-x-1 -ml-2">
            {main?.url && <a href={main.url} target="_blank" rel="noopener noreferrer" className={LINK}>Open email<span className="sr-only"> {main.subject} (new tab)</span><ExternalLink size={11} aria-hidden="true" /></a>}
            {source.store_url && <a href={source.store_url} target="_blank" rel="noopener noreferrer" className={LINK}>Order on {source.store}<ExternalLink size={11} aria-hidden="true" /></a>}
          </div>
        </div>
      </div>
      {others.length > 0 && (
        <details className="mt-2 border-t border-white/[0.05] pt-2">
          <summary className="cursor-pointer text-xs text-gray-500">{others.length === 1 ? '1 more email' : `${others.length} more emails`} for this order</summary>
          <ul className="mt-1.5 space-y-1">
            {others.map((m, i) => (
              <li key={`${m.sent_at}-${i}`} className="flex items-center gap-2 text-xs">
                <span className="min-w-0 flex-1 truncate text-gray-400" title={m.subject || undefined}>{m.subject || 'No subject'}</span>
                <span className="shrink-0 tabular-nums text-gray-500">{day(m.sent_at)}</span>
                {m.url && <a href={m.url} target="_blank" rel="noopener noreferrer" className={LINK}>Open<span className="sr-only"> {m.subject} (new tab)</span></a>}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

const BLANK = new Set(['—', '', null, undefined]);

// One field, the way Review & link shows a fill: highlighted, with what it was
// (or "blank") and what it is now.
function ChangedField({ row, removed }) {
  if (row.before === undefined) {
    return (
      <div className="grid grid-cols-[minmax(84px,auto)_1fr] items-baseline gap-x-3 rounded-lg border-l-2 border-transparent px-3 py-2">
        <dt className="text-xs text-gray-500">{row.label}</dt>
        <dd className={`min-w-0 whitespace-pre-line text-sm [overflow-wrap:anywhere] ${removed ? 'text-gray-500 line-through' : 'text-gray-200'}`}>{row.after}</dd>
      </div>
    );
  }
  const wasBlank = BLANK.has(row.before);
  return (
    <div className="grid grid-cols-[minmax(84px,auto)_1fr] items-baseline gap-x-3 rounded-lg border-l-2 border-[color:var(--accent)] bg-[var(--accent-bg)] px-3 py-2">
      <dt className="text-xs font-semibold text-[var(--dp-accent-text)]">{row.label}</dt>
      <dd className="min-w-0 text-sm">
        <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
          {wasBlank
            ? <span className="text-xs italic text-gray-500">blank</span>
            : <span className="text-gray-500 line-through decoration-gray-600 [overflow-wrap:anywhere]">{row.before}</span>}
          <ArrowRight size={12} aria-hidden="true" className="text-[var(--dp-accent-text)]" />
          <span className="whitespace-pre-line font-semibold text-[var(--dp-text-primary)] [overflow-wrap:anywhere]">{row.after}</span>
          <span className="sr-only">(was {wasBlank ? 'blank' : row.before}, now {row.after})</span>
        </span>
      </dd>
    </div>
  );
}

// A purchase made from an email with no item name: type one, or take a past
// purchase's name (same store, same price).
function NameForm({ purchase, busy, onName }) {
  const [name, setName] = useState('');
  const submit = (e) => { e.preventDefault(); if (name.trim()) onName(name.trim()); };
  return (
    <form onSubmit={submit} aria-label="Name this purchase" className="rounded-xl bg-[var(--accent-bg)] px-3 py-3">
      <label htmlFor="name-purchase" className="block text-sm font-semibold text-[var(--dp-text-primary)]">Name this purchase</label>
      <p className="text-xs text-gray-400">The email didn't say what was bought.</p>
      <div className="mt-2 flex gap-2">
        <input id="name-purchase" value={name} onChange={(e) => setName(e.target.value)} maxLength={200} placeholder="What was it?" className="min-w-0 flex-1 rounded-lg border border-[color:var(--dp-border)] bg-[var(--dp-card-bg)] px-3 py-2 text-base text-[var(--dp-text-primary)] placeholder-gray-600 focus:border-[var(--accent)] focus:outline-none sm:text-sm" />
        <button type="submit" disabled={busy || !name.trim()} className="page-btn page-btn-primary">Save</button>
      </div>
      {purchase.hints?.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {purchase.hints.map((h) => (
            <button key={h.name} type="button" disabled={busy} onClick={() => onName(h.name)} className="page-btn page-btn-secondary !h-8 !px-2.5 !text-xs max-w-full">
              <span className="truncate">Use “{h.name}”</span>
            </button>
          ))}
        </div>
      )}
    </form>
  );
}

const when = (iso) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

export default function ChangeDetailsModal({ entry, change, actions, why, onClose, onName, busy = false }) {
  const closeRef = useRef(null);
  const modalRef = useModalKeyboard(Boolean(entry), onClose, closeRef);
  if (!entry) return null;
  const { sections, note } = changeDetails(entry);
  const asForm = hasRecordForm(entry);
  const now = currentStatusText(entry);

  // Into the workspace root (as Cashout's modals do), above the sidebar and
  // with the theme's variables.
  const host = document.querySelector('.carbon-workspace, .glass-workspace') || document.body;
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-4" role="presentation">
      <div className="absolute inset-0 bg-[var(--dp-modal-backdrop)] backdrop-blur-xs" onClick={onClose} />
      <div
        ref={modalRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="change-details-title"
        className="relative flex max-h-[92vh] w-full flex-col rounded-t-2xl border border-[color:var(--dp-border)] bg-[var(--dp-card-bg)] text-[var(--dp-text-primary)] dp-elevated sm:max-w-2xl sm:rounded-2xl"
      >
        <div className="flex items-start justify-between gap-3 border-b border-[color:var(--dp-border)] px-5 pb-4 pt-5">
          <div className="min-w-0">
            <h2 id="change-details-title" className="text-base font-semibold">{change.title}</h2>
            <p className="mt-0.5 line-clamp-2 text-xs text-gray-500 [overflow-wrap:anywhere]">{[change.subject, when(entry.created_at)].filter(Boolean).join(' · ')}</p>
            <p className="mt-1 text-xs text-gray-500">{asForm ? "Highlighted fields are what this change wrote. Greyed-out parts weren't touched." : 'What this change did.'}</p>
          </div>
          <button ref={closeRef} type="button" aria-label="Close" onClick={onClose} className="-mr-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-gray-400 hover:text-[var(--dp-text-primary)]">
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {now && (
            <p className="rounded-xl bg-white/[0.03] px-3.5 py-2.5 text-sm text-gray-300">
              Now: <span className="font-semibold text-[var(--dp-text-primary)]">{now}</span>
            </p>
          )}
          {why && <p className="text-sm text-gray-300 [overflow-wrap:anywhere]">Why: {why}</p>}
          {entry.purchase?.placeholder && onName && <NameForm purchase={entry.purchase} busy={busy} onName={onName} />}
          {entry.email_source && <SourceEmail source={entry.email_source} />}
          {asForm && <RecordForm entry={entry} />}
          {!asForm && sections.map((section) => (
            <section key={section.title} aria-label={section.title}>
              <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-gray-500">{sections.length === 1 && !section.created && !section.removed ? 'What changed' : section.title}</h3>
              <dl className="space-y-0.5">
                {section.rows.map((row) => <ChangedField key={row.label} row={row} removed={section.removed} />)}
              </dl>
            </section>
          ))}
          {!asForm && !sections.length && <p className="text-sm text-gray-500">No field details were saved for this change.</p>}
          {note && <p className="text-xs text-gray-500">{note}</p>}
        </div>

        {actions && (
          <div className="flex justify-end gap-2 border-t border-[color:var(--dp-border)] px-5 py-3.5 pb-[max(0.875rem,env(safe-area-inset-bottom))]">
            {actions}
          </div>
        )}
      </div>
    </div>,
    host,
  );
}
