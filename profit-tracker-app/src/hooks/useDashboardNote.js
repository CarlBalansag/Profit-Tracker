import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch } from './useApi';

// The Dashboard note: saved per user on the server so it follows them between
// phone and laptop. Typing saves on its own after a short pause. A copy (and
// any text not yet saved) is kept in this browser too, so a failed save, a
// closed tab or no signal never loses what was typed: it is sent again next time.
//
// Every save names the version it was typed on. If another device saved in
// between, the server refuses and the dialog asks which text to keep.

const PATH = '/api/dashboard-note';
export const DASHBOARD_NOTE_SAVE_DELAY_MS = 800;
export const DASHBOARD_NOTE_MAX_LENGTH = 20000;

// "Edited 5 min ago", or a date once it's older than a day.
export function editedLabel(iso, now = Date.now()) {
  if (!iso) return null;
  const at = new Date(iso);
  const minutes = Math.floor((now - at.getTime()) / 60000);
  if (minutes < 1) return 'Edited just now';
  if (minutes < 60) return `Edited ${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `Edited ${hours} h ago`;
  const sameYear = at.getFullYear() === new Date(now).getFullYear();
  return `Edited ${at.toLocaleDateString([], { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) })}, ${at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
}

const storageKey = (userId) => `dashboard_note:${userId}`;
const EMPTY = { body: '', updated_at: null };

function readLocal(userId) {
  if (!userId) return null;
  try {
    const parsed = JSON.parse(localStorage.getItem(storageKey(userId)) || 'null');
    if (!parsed || typeof parsed !== 'object') return null;
    const saved = parsed.saved && typeof parsed.saved.body === 'string' ? parsed.saved : EMPTY;
    const draft = typeof parsed.draft === 'string' ? parsed.draft : saved.body;
    return { saved, draft };
  } catch {
    return null;
  }
}

function writeLocal(userId, saved, draft) {
  if (!userId) return;
  try {
    localStorage.setItem(storageKey(userId), JSON.stringify({ saved, draft }));
  } catch {
    // Storage full or blocked: the server copy is still the real one.
  }
}

export function useDashboardNote(userId) {
  const [local] = useState(() => readLocal(userId));
  const [saved, setSaved] = useState(local?.saved || EMPTY);
  const [draft, setDraftState] = useState(local?.draft ?? '');
  // loading | idle | saving | saved | error | conflict
  const [status, setStatus] = useState('loading');
  const [conflict, setConflict] = useState(null);
  const [loaded, setLoaded] = useState(false);

  const savedRef = useRef(saved);
  const draftRef = useRef(draft);
  const inFlight = useRef(false);
  const again = useRef(false);
  const timer = useRef(null);
  const statusRef = useRef(status);
  statusRef.current = status;

  const applySaved = useCallback((next) => {
    savedRef.current = next;
    setSaved(next);
    writeLocal(userId, next, draftRef.current);
  }, [userId]);

  const save = useCallback(async ({ force = false } = {}) => {
    clearTimeout(timer.current);
    if (inFlight.current) { again.current = true; return; }
    const text = draftRef.current;
    if (!force && text === savedRef.current.body) return;
    inFlight.current = true;
    setStatus('saving');
    let retry = false;
    let conflicted = false;
    try {
      const res = await apiFetch(PATH, {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(force ? { body: text, force: true } : { body: text, base_updated_at: savedRef.current.updated_at }),
      });
      const payload = await res.json().catch(() => null);
      if (res.ok && payload?.note) {
        applySaved(payload.note);
        setConflict(null);
        // More was typed while this save was on its way.
        retry = draftRef.current !== payload.note.body;
        setStatus(retry ? 'idle' : 'saved');
      } else if (res.status === 409 && payload?.note) {
        conflicted = true;
        setConflict(payload.note);
        setStatus('conflict');
      } else {
        setStatus('error');
      }
    } catch {
      setStatus('error');
    } finally {
      inFlight.current = false;
    }
    const more = retry || again.current;
    again.current = false;
    if (more && !conflicted) save();
  }, [applySaved]);

  // Load the server copy. Text typed here but never saved stays as the draft
  // and is saved over the version it was typed on (a conflict if that changed).
  useEffect(() => {
    if (!userId) return undefined;
    let cancelled = false;
    apiFetch(PATH, { credentials: 'include' })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error('load failed'))))
      .then((payload) => {
        if (cancelled || !payload?.note) return;
        const server = payload.note;
        const hasUnsaved = draftRef.current !== savedRef.current.body;
        if (!hasUnsaved) {
          draftRef.current = server.body;
          setDraftState(server.body);
          applySaved(server);
          setStatus('idle');
        } else if (server.updated_at === savedRef.current.updated_at) {
          setStatus('idle');
        } else {
          setConflict(server);
          setStatus('conflict');
        }
        setLoaded(true);
      })
      .catch(() => {
        if (cancelled) return;
        // Show what this browser has; saving retries when the user types.
        setStatus('error');
        setLoaded(true);
      });
    return () => { cancelled = true; };
  }, [userId, applySaved]);

  // Autosave after a pause in typing.
  useEffect(() => {
    // After a failed save, the next keystroke (or coming back online) retries,
    // not a loop every few hundred ms.
    if (!loaded || ['conflict', 'saving', 'error'].includes(status)) return undefined;
    if (draft === saved.body) return undefined;
    timer.current = setTimeout(() => save(), DASHBOARD_NOTE_SAVE_DELAY_MS);
    return () => clearTimeout(timer.current);
  }, [draft, saved.body, loaded, status, save]);

  // Back online after a failed save: try again.
  useEffect(() => {
    const onOnline = () => { if (statusRef.current === 'error') save(); };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [save]);

  const setDraft = useCallback((text) => {
    const next = text.slice(0, DASHBOARD_NOTE_MAX_LENGTH);
    draftRef.current = next;
    setDraftState(next);
    writeLocal(userId, savedRef.current, next);
    if (statusRef.current === 'saved' || statusRef.current === 'error') setStatus('idle');
  }, [userId]);

  // Save now (closing the dialog) instead of waiting for the pause.
  const flush = useCallback(() => {
    if (statusRef.current === 'conflict') return;
    if (draftRef.current !== savedRef.current.body) save();
  }, [save]);

  const resolveConflict = useCallback((choice) => {
    const theirs = conflict;
    if (!theirs) return;
    if (choice === 'theirs') {
      draftRef.current = theirs.body;
      setDraftState(theirs.body);
      applySaved(theirs);
      setConflict(null);
      setStatus('saved');
      return;
    }
    if (choice === 'both') {
      const mine = draftRef.current;
      const merged = theirs.body && mine ? `${theirs.body}\n\n${mine}` : (theirs.body || mine);
      draftRef.current = merged.slice(0, DASHBOARD_NOTE_MAX_LENGTH);
      setDraftState(draftRef.current);
      applySaved(theirs);
      setConflict(null);
      setStatus('idle');
      save();
      return;
    }
    // 'mine': replace the other device's text with this one.
    setConflict(null);
    save({ force: true });
  }, [conflict, applySaved, save]);

  return {
    draft,
    setDraft,
    savedAt: saved.updated_at,
    hasNote: draft.trim().length > 0,
    status,
    conflict,
    dirty: draft !== saved.body,
    flush,
    retry: () => save(),
    resolveConflict,
  };
}
