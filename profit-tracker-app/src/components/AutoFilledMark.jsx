import React from 'react';

// A small green dot and a few words beside a field the app filled in for the
// person (from an order email). It goes away when they change the field.
export default function AutoFilledMark({ label = 'From email' }) {
  return (
    <span
      role="img"
      aria-label={label}
      className="ml-2 inline-flex items-center gap-1 whitespace-nowrap align-middle text-[11px] font-medium normal-case tracking-normal text-[var(--dp-green-text)]"
    >
      <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-[var(--dp-green-text)]" />
      <span aria-hidden="true">{label}</span>
    </span>
  );
}
