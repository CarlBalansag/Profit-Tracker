import { useEffect, useRef } from 'react';

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

let dialogIdCount = 0;

// Open dialogs, oldest first. Only the last one answers Escape and Tab, so a
// form opened from another window closes by itself and not with that window.
const openDialogs = [];

// Most modal forms put a <label> beside its field without connecting them, and
// fields come and go as a form changes. Linking them here covers every modal.
function linkFieldLabels(dialog) {
  dialog.querySelectorAll('label:not([for])').forEach((label) => {
    if (label.querySelector('input, select, textarea')) return;
    const controls = label.parentElement?.querySelectorAll('input:not([type="hidden"]), select, textarea');
    if (controls?.length !== 1) return;
    controls[0].id ||= `dialog-field-${++dialogIdCount}`;
    label.htmlFor = controls[0].id;
  });
}

function getFocusable(container) {
  if (!container) return [];
  return Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR)).filter(
    (el) => el.offsetParent !== null
  );
}

/**
 * Shared modal keyboard lifecycle: Escape-to-close, a Tab focus trap contained
 * within the modal, initial focus on open, and focus restoration on close.
 *
 * `onClose` is called as-is on Escape -- pass a guarded handler (e.g. one that
 * no-ops while a save is in flight) when the modal needs to block dismissal.
 *
 * By default, initial focus goes to the first focusable element in the modal
 * (often a close button). Pass `initialFocusRef` to focus a specific element
 * instead (e.g. a name field) -- do not also set focus yourself from the
 * caller, since a second, independently-timed focus call races this one and
 * leaves keystrokes landing on whatever had focus first.
 *
 * Returns a ref to attach to the modal's outermost focusable container.
 */
export function useModalKeyboard(isOpen, onClose, initialFocusRef) {
  const containerRef = useRef(null);
  const previouslyFocused = useRef(null);

  // Callers often pass an inline `onClose` (e.g. one that checks a `saving`
  // flag), which is a new function identity every render. Reading it through
  // a ref -- instead of putting it in the effect's dependency array -- keeps
  // the lifecycle effect below from tearing down and re-running (and so
  // re-stealing focus) on every keystroke-triggered re-render of the modal.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!isOpen) return undefined;

    previouslyFocused.current = document.activeElement;

    // Every modal goes through this hook, so this is where they get announced as
    // dialogs and named after their own heading.
    const dialog = containerRef.current;
    if (dialog) {
      if (!dialog.hasAttribute('role')) dialog.setAttribute('role', 'dialog');
      dialog.setAttribute('aria-modal', 'true');
      if (!dialog.hasAttribute('aria-label') && !dialog.hasAttribute('aria-labelledby')) {
        const heading = dialog.querySelector('h1, h2, h3');
        if (heading) {
          heading.id ||= `dialog-title-${++dialogIdCount}`;
          dialog.setAttribute('aria-labelledby', heading.id);
        }
      }
      linkFieldLabels(dialog);
    }
    const fieldObserver = dialog && new MutationObserver(() => linkFieldLabels(dialog));
    fieldObserver?.observe(dialog, { childList: true, subtree: true });

    const focusTimer = setTimeout(() => {
      const preferred = initialFocusRef?.current;
      const [first] = getFocusable(containerRef.current);
      (preferred || first || containerRef.current)?.focus();
    }, 0);

    openDialogs.push(containerRef);
    const handleKeyDown = (e) => {
      if (openDialogs.filter((ref) => ref === containerRef || ref.current).at(-1) !== containerRef) return;
      if (e.key === 'Escape') {
        e.stopPropagation();
        onCloseRef.current?.();
        return;
      }
      if (e.key !== 'Tab') return;

      const focusable = getFocusable(containerRef.current);
      if (focusable.length === 0) return;

      const first = focusable[0];
      const last = focusable[focusable.length - 1];

      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      clearTimeout(focusTimer);
      fieldObserver?.disconnect();
      document.removeEventListener('keydown', handleKeyDown, true);
      openDialogs.splice(openDialogs.indexOf(containerRef), 1);
      const restore = previouslyFocused.current;
      if (restore && typeof restore.focus === 'function' && document.contains(restore)) {
        restore.focus();
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- onClose is read via onCloseRef, not a dependency; see comment above.
  }, [isOpen]);

  return containerRef;
}
