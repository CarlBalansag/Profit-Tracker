import React, { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { StickyNote, X } from 'lucide-react';
import { useTransactionNoteCounts, useTransactionNotes } from '../hooks/useApi';
import { useModalKeyboard } from '../hooks/useModalKeyboard';
import TransactionNotesPanel from './TransactionNotesPanel';

/**
 * RecordNoteButton
 *
 * Note icon for one sale or purchase row. Notes written here belong to that
 * record only (TransactionNote), not to every row with the same name. The
 * dialog also shows, read-only, the notes on the linked records: the purchase
 * a sale came from, or the sales of a purchase.
 *
 * Props:
 *   entityType  'sale' | 'purchase'
 *   entityId    Sales.id or Inventory.id
 *   name        item name, for the dialog title and the button's label
 *   linked      [{ entityType, entityId, label }] records whose notes show read-only
 */
export default function RecordNoteButton({ entityType, entityId, name, linked = [] }) {
  const [open, setOpen] = useState(false);
  const { data: counts } = useTransactionNoteCounts();
  if (!entityType || !entityId) return null;

  const countOf = (type, id) => counts?.[type]?.[id] || 0;
  const own = countOf(entityType, entityId);
  const linkedWithNotes = linked.filter((l) => l.entityId && countOf(l.entityType, l.entityId) > 0);
  const linkedCount = linkedWithNotes.reduce((n, l) => n + countOf(l.entityType, l.entityId), 0);

  const label = own
    ? `Notes for ${name} (${own})`
    : linkedCount ? `Notes for ${name} (${linkedCount} on the linked ${entityType === 'sale' ? 'purchase' : 'sale'})` : `Add a note to ${name}`;

  return (
    <>
      <button
        type="button"
        aria-label={label}
        title={label}
        data-has-notes={own ? 'own' : linkedCount ? 'linked' : 'none'}
        onClick={(e) => { e.stopPropagation(); setOpen(true); }}
        className={`shrink-0 p-1.5 rounded-md transition-colors ${
          own || linkedCount
            ? 'text-amber-400 hover:text-amber-300 hover:bg-amber-500/10'
            : 'text-gray-600 hover:text-gray-400 hover:bg-white/10'
        }`}
      >
        <StickyNote aria-hidden="true" className={`w-3.5 h-3.5 ${own ? 'fill-amber-400/20' : ''}`} />
      </button>
      {open && (
        <RecordNotesDialog
          entityType={entityType}
          entityId={entityId}
          name={name}
          linked={linkedWithNotes}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

function RecordNotesDialog({ entityType, entityId, name, linked, onClose }) {
  const closeRef = useRef(null);
  const modalRef = useModalKeyboard(true, onClose, closeRef);
  const kind = entityType === 'sale' ? 'Sale' : 'Purchase';

  return createPortal(
    // Clicks inside must not reach the row underneath (some rows open on click).
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-4" role="presentation" onClick={(e) => e.stopPropagation()}>
      <div className="absolute inset-0 bg-[var(--dp-modal-backdrop)] backdrop-blur-xs" onClick={onClose} />
      <div
        ref={modalRef}
        className="relative flex max-h-[92vh] w-full flex-col rounded-t-2xl border border-[color:var(--dp-border)] bg-[var(--dp-card-bg)] text-[var(--dp-text-primary)] dp-elevated sm:max-w-lg sm:rounded-2xl"
      >
        <div className="flex items-start justify-between gap-3 border-b border-[color:var(--dp-border)] px-5 pb-3 pt-4">
          <div className="min-w-0">
            <h2 className="text-base font-semibold">{kind} notes</h2>
            <p className="mt-0.5 line-clamp-2 text-xs text-[var(--dp-text-muted)] [overflow-wrap:anywhere]">{name}</p>
          </div>
          <button ref={closeRef} type="button" aria-label="Close" onClick={onClose} className="-mr-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-gray-400 hover:text-[var(--dp-text-primary)]">
            <X size={16} aria-hidden="true" />
          </button>
        </div>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          <TransactionNotesPanel entityType={entityType} entityId={entityId} productName={name} showProductNote={false} />
          {linked.map((l) => <LinkedNotes key={`${l.entityType}:${l.entityId}`} {...l} />)}
        </div>
      </div>
    </div>,
    document.body,
  );
}

function LinkedNotes({ entityType, entityId, label }) {
  const { data: notes = [], isLoading, isError } = useTransactionNotes(entityType, entityId);
  return (
    <section aria-label={label} data-testid="linked-notes" className="rounded-xl border border-white/[0.06] bg-white/[0.02] p-4">
      <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[var(--dp-text-label,var(--dp-text-secondary))]">{label}</h3>
      <p className="text-[11px] text-[var(--dp-text-muted)]">Edit these from that {entityType === 'sale' ? 'sale' : 'purchase'}&apos;s row.</p>
      {isLoading ? (
        <p className="mt-2 text-xs text-[var(--dp-text-muted)]">Loading notes…</p>
      ) : isError ? (
        <p className="mt-2 text-xs text-[var(--dp-red-text)]">Couldn&apos;t load notes.</p>
      ) : (
        <ul className="mt-2 space-y-2">
          {notes.map((note) => (
            <li key={note.id} className="rounded-lg border border-[color:var(--dp-border)] bg-[var(--dp-card-bg)] px-3 py-2 text-sm text-[var(--dp-text-primary)] whitespace-pre-wrap break-words">
              {note.body}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
