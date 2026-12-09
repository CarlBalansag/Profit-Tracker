import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, Check, Loader2, NotebookPen, X } from 'lucide-react';
import { useModalKeyboard } from '../../hooks/useModalKeyboard';
import { useDashboardNote, editedLabel, DASHBOARD_NOTE_MAX_LENGTH } from '../../hooks/useDashboardNote';

// Ticks while the dialog is open so "Edited 2 min ago" stays true.
function useNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(id);
  }, []);
  return now;
}

function SaveState({ note, now }) {
  const { status, savedAt, dirty } = note;
  if (status === 'saving' || (dirty && status === 'idle')) {
    return (
      <span className="inline-flex items-center gap-1.5 text-[var(--dp-text-secondary)]">
        <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" /> Saving…
      </span>
    );
  }
  if (status === 'error') {
    return (
      <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1 text-[var(--dp-red-text)]">
        <span className="inline-flex items-center gap-1.5">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          {dirty ? 'Not saved yet. Kept on this device.' : 'Could not reach the server.'}
        </span>
        {dirty && (
          <button type="button" onClick={note.retry} className="font-semibold text-[var(--dp-accent-text)] underline underline-offset-2">
            Try again
          </button>
        )}
      </span>
    );
  }
  if (status === 'loading') return <span className="text-[var(--dp-text-secondary)]">Loading…</span>;
  const edited = editedLabel(savedAt, now);
  return (
    <span className="inline-flex items-center gap-1.5 text-[var(--dp-text-secondary)]">
      {savedAt && <Check className="h-3.5 w-3.5 text-[var(--dp-green-text)]" aria-hidden="true" />}
      {savedAt ? `Saved · ${edited}` : 'Saves as you type'}
    </span>
  );
}

function ConflictBanner({ conflict, onResolve }) {
  return (
    <div role="alert" className="mt-3 rounded-xl border border-[color:var(--dp-border-hover)] bg-[var(--dp-warning-bg)] p-3 text-sm">
      <p className="font-semibold text-[var(--dp-warning-text)]">Changed on another device</p>
      <p className="mt-0.5 text-xs text-[var(--dp-text-secondary)]">
        Your notes were saved somewhere else ({editedLabel(conflict.updated_at)?.replace(/^Edited /, '').toLowerCase()}) while you were typing here.
      </p>
      {conflict.body && (
        <p className="mt-2 line-clamp-3 whitespace-pre-wrap break-words rounded-lg bg-[var(--dp-card-bg)] px-2.5 py-2 text-xs text-[var(--dp-text-primary)]">
          {conflict.body}
        </p>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" onClick={() => onResolve('both')} className="page-btn page-btn-primary page-btn-sm">Keep both</button>
        <button type="button" onClick={() => onResolve('mine')} className="page-btn page-btn-secondary page-btn-sm">Keep this one</button>
        <button type="button" onClick={() => onResolve('theirs')} className="page-btn page-btn-secondary page-btn-sm">Use the other</button>
      </div>
    </div>
  );
}

export function NotesDialog({ note, onClose }) {
  const textareaRef = useRef(null);
  const now = useNow();
  const close = () => {
    note.flush();
    onClose();
  };
  // Desk: start typing right away. Phone: don't throw the keyboard over the
  // notes before the user has read them.
  const [typeFirst] = useState(() => window.matchMedia?.('(pointer: fine)').matches ?? true);
  const modalRef = useModalKeyboard(true, close, typeFirst ? textareaRef : undefined);
  useEffect(() => {
    const el = textareaRef.current;
    if (typeFirst && el) el.setSelectionRange(el.value.length, el.value.length);
  }, [typeFirst]);
  const host = document.querySelector('.carbon-workspace, .glass-workspace') || document.body;
  const remaining = DASHBOARD_NOTE_MAX_LENGTH - note.draft.length;

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-[var(--dp-modal-backdrop)] p-0 text-left backdrop-blur-sm sm:items-center sm:p-4"
      onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}
    >
      <div
        ref={modalRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="dashboard-notes-title"
        className="flex w-full flex-col rounded-t-2xl border border-[color:var(--dp-border)] bg-[var(--dp-card-bg)] p-4 shadow-xl sm:max-w-xl sm:rounded-2xl sm:p-5"
      >
        <div className="flex items-start gap-3">
          <span aria-hidden="true" className="mt-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--dp-accent-bg)] text-[var(--dp-accent-text)]">
            <NotebookPen className="h-[18px] w-[18px]" />
          </span>
          <div className="min-w-0 flex-1">
            <h2 id="dashboard-notes-title" className="text-base font-semibold text-[var(--dp-text-primary)]">Notes</h2>
            <p className="mt-0.5 text-xs text-[var(--dp-text-secondary)]">Only you can see these. They follow you to every device.</p>
          </div>
          <button
            type="button"
            onClick={close}
            aria-label="Close notes"
            className="-mr-1.5 -mt-1.5 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-[var(--dp-text-label)] hover:bg-[var(--dp-hover-bg)] hover:text-[var(--dp-text-primary)]"
          >
            <X size={16} />
          </button>
        </div>

        {note.conflict && <ConflictBanner conflict={note.conflict} onResolve={note.resolveConflict} />}

        <label htmlFor="dashboard-notes-text" className="sr-only">Your notes</label>
        <textarea
          id="dashboard-notes-text"
          ref={textareaRef}
          value={note.draft}
          onChange={(event) => note.setDraft(event.target.value)}
          onBlur={note.flush}
          maxLength={DASHBOARD_NOTE_MAX_LENGTH}
          placeholder={'Things to remember…\nWhich store had the TVs, who still owes you, what to restock.'}
          spellCheck
          className="mt-4 min-h-[min(220px,38dvh)] w-full flex-1 resize-y rounded-xl border border-[color:var(--dp-border)] bg-[var(--dp-dash-well,var(--dp-hover-bg))] px-3.5 py-3 text-base leading-relaxed text-[var(--dp-text-primary)] placeholder:text-[var(--dp-text-muted)] placeholder:opacity-70 focus:border-[color:var(--dp-accent)] focus:outline-none focus:ring-2 focus:ring-[var(--dp-accent-bg)] sm:min-h-[min(300px,38dvh)] sm:text-sm"
        />

        <div className="mt-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 text-xs">
          <p aria-live="polite" className="min-w-0 flex-1">
            <SaveState note={note} now={now} />
            {remaining < 1000 && (
              <span className="ml-2 text-[var(--dp-warning-text)]">{remaining.toLocaleString()} characters left</span>
            )}
          </p>
          <button type="button" onClick={close} className="page-btn page-btn-primary page-btn-sm">Done</button>
        </div>
      </div>
    </div>,
    host,
  );
}

// The Dashboard header's Notes button, with a dot once there's something
// written. `className` styles it to match the header it sits in. The note and
// the open dialog live on the page (not here), so the button can move between
// header slots (a phone turned sideways) without closing the dialog.
export function NotesButton({ note, onOpen, className = '', dotClassName = 'bg-[var(--dp-accent)]' }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={note.hasNote ? 'Notes (has notes)' : 'Notes'}
      aria-haspopup="dialog"
      title="Notes"
      className={`relative ${className}`}
    >
      <NotebookPen className="h-4 w-4" aria-hidden="true" />
      {note.hasNote && (
        <span
          aria-hidden="true"
          data-testid="dashboard-notes-dot"
          className={`pointer-events-none absolute right-1.5 top-1.5 h-2 w-2 rounded-full ring-2 ring-[var(--dp-card-bg)] ${dotClassName}`}
        />
      )}
    </button>
  );
}

// Button and dialog together, for a page with one fixed spot for the button.
export default function DashboardNotes({ userId, className }) {
  const note = useDashboardNote(userId);
  const [open, setOpen] = useState(false);
  return (
    <>
      <NotesButton note={note} onOpen={() => setOpen(true)} className={className} />
      {open && <NotesDialog note={note} onClose={() => setOpen(false)} />}
    </>
  );
}
