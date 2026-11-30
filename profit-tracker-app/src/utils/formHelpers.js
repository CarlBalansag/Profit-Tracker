// Helpers for the Add Transaction and Record Sale forms (components/UI/FormBits.jsx).
import { useRef } from 'react';

// Each control in a Field gets the theme's input look. `accent` is kept for
// callers that still pass one; focus uses the theme's accent everywhere.
// eslint-disable-next-line no-unused-vars
export const inputCls = (accent) =>
  'pt-input w-full bg-white/[0.02] border border-white/10 rounded-lg px-3 py-2 text-sm text-white focus:outline-none transition-colors';

// The form's submit found an empty or invalid field: no browser bubble (it
// lands under the sticky header); move to the first one instead. Each Field
// shows its own message.
export const useFirstInvalidFocus = () => {
  const busy = useRef(false);
  return (e) => {
    e.preventDefault();
    if (busy.current) return;
    busy.current = true;
    requestAnimationFrame(() => { busy.current = false; });
    const control = e.target;
    control.focus({ preventScroll: true });
    const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    control.scrollIntoView?.({ block: 'center', behavior: still ? 'auto' : 'smooth' });
  };
};

