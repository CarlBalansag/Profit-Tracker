// What both Automation layouts share: how each kind of change looks, what
// Revert says before it happens, and dates in short words.
import { BadgeDollarSign, Link2, PenLine, Plus, Truck, TriangleAlert, UserRound } from 'lucide-react';

export const KIND_LOOK = {
  paid: { icon: BadgeDollarSign, color: 'var(--dp-green-text)', bg: 'var(--dp-green-bg)' },
  shipping: { icon: Truck, color: 'var(--dp-info-text)', bg: 'var(--dp-info-bg)' },
  link: { icon: Link2, color: 'var(--dp-neutral-text)', bg: 'var(--dp-neutral-bg)' },
  created: { icon: Plus, color: 'var(--dp-accent-text)', bg: 'var(--dp-accent-bg)' },
  details: { icon: PenLine, color: 'var(--dp-neutral-text)', bg: 'var(--dp-neutral-bg)' },
  problem: { icon: TriangleAlert, color: 'var(--dp-warning-text)', bg: 'var(--dp-warning-bg)' },
  sorted: { icon: UserRound, color: 'var(--dp-neutral-text)', bg: 'var(--dp-neutral-bg)' },
};
export const lookOf = (kind) => KIND_LOOK[kind] || KIND_LOOK.details;

// What Undo does, said before it happens.
const UNDO_TEXT = {
  link: "Unlink this order and put back anything it filled in? It won't be linked again on its own.",
  created: "Delete this record made from the email? It won't be added again on its own.",
  sorted: 'Bring this order back as business? It goes back to your orders, and your To-Do can add it.',
};
export const undoText = (kind) => UNDO_TEXT[kind] || 'Put this back the way it was?';
export const undoLabel = (kind) => (kind === 'sorted' ? "It's business" : 'Revert');

export const isOpen = (entry) => !entry.review_state && !entry.undone_at;
// Open changes, and ones already marked as looking right (Done), can still be
// undone within Undo's window. Ones already undone can't.
// The sync's own repair (taking back an On Hand) isn't offered: undoing it would
// put the cash-out item On Hand again. Undo the cash-out delivery instead.
// A step the record has since moved past isn't either: only its latest step
// can be taken back.
export const canUndo = (entry) => !takenBack(entry) && entry.review_via !== 'repair' && entry.review_via !== 'replaced' && entry.detail?.action !== 'carrier_problem' && (entry.kind === 'event' || entry.undo_state === 'available');
export const takenBack = (entry) => entry.review_state === 'rejected' || Boolean(entry.undone_at);

// How a change in Done was marked as looking right.
const VIA_TEXT = { one: 'You checked it', all: 'All look right', link: 'You linked it', repair: 'Fixed by a later sync', replaced: 'Moved on since' };
export const confirmedVia = (entry) => VIA_TEXT[entry.review_via] || 'Looks right';

export const dayKey = (iso) => new Date(iso).toDateString();
export function dayLabel(iso) {
  const d = new Date(iso);
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  if (dayKey(d) === dayKey(today)) return 'Today';
  if (dayKey(d) === dayKey(yesterday)) return 'Yesterday';
  return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric' });
}
export const timeOf = (iso) => new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

// Where an email change came from, in a few words: "Points4Days receipt 218246".
function emailText(entry) {
  const s = entry.email_source;
  if (!s) return 'From your email';
  const noun = { payout: 'receipt', check: 'check' }[s.email?.kind] || 'order';
  const ref = s.order_number ? `${noun} ${String(s.order_number).replace(/^CHECK\s*/i, '#')}` : null;
  return [s.store, ref].filter(Boolean).join(' ') || 'From your email';
}

const cap = (text) => (text ? text[0].toUpperCase() + text.slice(1) : text);
const shortWhen = (iso) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

// Why an automatic change happened, in a few words. providerNames maps a
// cash-out id ('p4d') to the site's name.
export function reasonText(entry, providerNames = {}) {
  const d = entry.detail || {};
  const r = d.reason || {};
  switch (entry.source) {
    case 'carrier': {
      const carrier = r.carrier || 'The carrier';
      if (d.action === 'carrier_problem') return `${carrier} reports a problem`;
      return `${carrier} says delivered ${shortWhen(r.delivered_at || entry.created_at)}`;
    }
    case 'cashout': {
      const site = providerNames[d.provider] || d.provider || 'The cash-out site';
      // The sync only moves a sale when all five checks pass.
      return `${site} received items: all 5 checks passed`;
    }
    case 'recurring':
      return `${cap(r.frequency) || 'A'} recurring expense: ${r.name || entry.detail?.product_name || ''}`.trim();
    case 'catalog':
      return `The card list changed ${r.card_name || 'a card'}`;
    default:
      return emailText(entry);
  }
}
