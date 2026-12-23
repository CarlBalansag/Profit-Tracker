import { Lock } from 'lucide-react';

// Small pieces shared by the Friends screens.

export function NotShared({ className = '', label = 'Not shared' }) {
  return (
    <span className={`inline-flex items-center gap-1 whitespace-nowrap text-xs font-normal text-[var(--dp-text-label)] ${className}`}>
      <Lock className="h-3 w-3 shrink-0" aria-hidden="true" />
      {label}
    </span>
  );
}

// A number someone shares with you, or the lock when they don't.
export function Shared({ value, render = (v) => v, tone = '' }) {
  if (value === null || value === undefined) return <NotShared />;
  return <span className={`tabular-nums ${tone}`}>{render(value)}</span>;
}

export const DateTag = ({ children }) => (
  <span className="inline-flex whitespace-nowrap rounded-md border border-[color:var(--dp-border)] bg-[var(--dp-neutral-bg)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--dp-text-secondary)]">{children}</span>
);
