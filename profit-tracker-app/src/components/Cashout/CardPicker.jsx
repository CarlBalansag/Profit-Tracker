import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, CreditCard } from 'lucide-react';

const POPOVER_WIDTH = 256;

// "Cards" on Cashout deals: tick any of your saved cards to see what each
// deal makes with it, under Best Card. Opens below the button, toward the
// side with room, so it stays on screen on a phone.
export default function CardPicker({ cards, selectedIds, onChange, className = '' }) {
  const [open, setOpen] = useState(false);
  const [alignRight, setAlignRight] = useState(false);
  const rootRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const close = (event) => { if (!rootRef.current?.contains(event.target)) setOpen(false); };
    const escape = (event) => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      rootRef.current?.querySelector('button')?.focus();
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  const toggleOpen = () => {
    if (!open && rootRef.current) {
      const rect = rootRef.current.getBoundingClientRect();
      setAlignRight(rect.left + POPOVER_WIDTH > window.innerWidth - 8);
    }
    setOpen((value) => !value);
  };

  const toggleCard = (id) => {
    onChange(selectedIds.includes(id) ? selectedIds.filter((x) => x !== id) : [...selectedIds, id]);
  };

  const count = selectedIds.filter((id) => cards.some((card) => card.id === id)).length;

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        aria-expanded={open}
        aria-haspopup="true"
        onClick={toggleOpen}
        className={`${className} max-md:text-base inline-flex items-center gap-1.5 ${count ? '!border-[color:var(--dp-accent)]' : ''}`}
      >
        <CreditCard size={13} aria-hidden="true" />
        {count ? `Cards (${count})` : 'Cards'}
        <ChevronDown size={13} aria-hidden="true" className={`transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div
          role="group"
          aria-label="Cards to compare"
          style={{ width: POPOVER_WIDTH, maxWidth: 'calc(100vw - 1rem)' }}
          className={`absolute top-full mt-2 z-30 rounded-xl border border-[color:var(--dp-border)] bg-[var(--dp-card-bg)] p-1 shadow-xl ${alignRight ? 'right-0' : 'left-0'}`}
        >
          <p className="px-3 pt-2 pb-1.5 text-[12px] text-[var(--dp-text-label)]">
            See each deal&apos;s profit with these cards, under Best Card.
          </p>
          {cards.length === 0 ? (
            <p className="px-3 pb-2.5 text-xs text-[var(--dp-text-secondary)]">No saved cards yet.</p>
          ) : (
            <div className="max-h-72 overflow-y-auto">
              {cards.map((card) => {
                const checked = selectedIds.includes(card.id);
                return (
                  <label
                    key={card.id}
                    className="flex min-h-[44px] cursor-pointer items-center gap-2.5 rounded-lg px-3 py-2 text-sm text-[var(--dp-text-primary)] hover:bg-[var(--dp-hover-bg)]"
                  >
                    <input type="checkbox" checked={checked} onChange={() => toggleCard(card.id)} className="sr-only peer" />
                    <span
                      aria-hidden="true"
                      className={`flex h-4 w-4 flex-shrink-0 items-center justify-center rounded border peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--dp-accent)] ${checked ? 'border-[color:var(--dp-accent)] bg-[var(--dp-accent)] text-white' : 'border-[color:var(--dp-border)]'}`}
                    >
                      {checked && <Check size={11} strokeWidth={3} />}
                    </span>
                    <span className="min-w-0 truncate">{card.last4 ? `${card.name} (${card.last4})` : card.name}</span>
                  </label>
                );
              })}
            </div>
          )}
          {count > 0 && (
            <div className="mt-1 border-t border-[color:var(--dp-border)] pt-1">
              <button
                type="button"
                onClick={() => onChange([])}
                className="block min-h-[44px] w-full rounded-lg px-3 py-2 text-left text-sm text-[var(--dp-text-secondary)] hover:bg-[var(--dp-hover-bg)]"
              >
                Clear
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
