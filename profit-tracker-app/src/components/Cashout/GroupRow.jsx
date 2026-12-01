import React, { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, ChevronRight } from 'lucide-react';
import { formatMoney } from '../../utils/money';
import { capacityFill, capacityLines, isDealExpired, isOfferOpen, storeLogoUrl, timeLeftLabel } from '../../utils/cashoutDeals';

const POPOVER_WIDTH = 224;

// How full a group's commitment cap is, as a small ring. Tap or click (hover
// too, on a mouse) for the details. It sits beside the row's link, never
// inside it, so tapping it on a phone doesn't open the group's page.
export function CapacityRing({ capacity }) {
  const lines = capacityLines(capacity);
  const fill = capacityFill(capacity);
  const [open, setOpen] = useState(false);
  const [placement, setPlacement] = useState({ x: 'left', y: 'up' });
  const rootRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const outside = (event) => { if (rootRef.current && !rootRef.current.contains(event.target)) setOpen(false); };
    const escape = (event) => { if (event.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', outside);
    document.addEventListener('touchstart', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('mousedown', outside);
      document.removeEventListener('touchstart', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  // A ring with no fill and nothing to say beyond "No cap" isn't shown.
  if (fill === null && lines.length <= 1) return null;

  // Opens toward the side and direction with room, so it stays on screen.
  const place = () => {
    if (!rootRef.current) return;
    const ring = rootRef.current.getBoundingClientRect();
    const gap = 8;
    const x = ring.left + POPOVER_WIDTH > window.innerWidth - gap ? 'right' : 'left';
    const y = ring.top < 24 * lines.length + 24 ? 'down' : 'up';
    setPlacement({ x, y });
  };
  const show = () => { place(); setOpen(true); };

  const radius = 7;
  const circumference = 2 * Math.PI * radius;
  const pct = Math.max(0, Math.min(100, fill ?? 0));

  return (
    <span
      ref={rootRef}
      className="relative z-10 inline-flex"
      onMouseEnter={(event) => { if (window.matchMedia?.('(hover: hover)').matches) show(event); }}
      onMouseLeave={() => { if (window.matchMedia?.('(hover: hover)').matches) setOpen(false); }}
    >
      <button
        type="button"
        aria-label={lines[0]}
        aria-expanded={open}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          if (open) setOpen(false); else show();
        }}
        className="inline-flex items-center justify-center rounded-full p-0.5 max-md:min-h-11 max-md:min-w-11 hover:bg-[var(--dp-hover-bg)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--dp-accent)]"
      >
        <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" className="-rotate-90">
          <circle cx="9" cy="9" r={radius} fill="none" stroke="var(--dp-border)" strokeWidth="2.5" />
          {pct > 0 && (
            <circle
              cx="9" cy="9" r={radius} fill="none"
              stroke={capacity?.full ? 'var(--dp-red-text)' : 'var(--dp-text-secondary)'}
              strokeWidth="2.5" strokeLinecap="round"
              strokeDasharray={circumference.toFixed(2)}
              strokeDashoffset={(circumference * (1 - pct / 100)).toFixed(2)}
            />
          )}
        </svg>
      </button>
      {open && (
        <span
          role="tooltip"
          style={{ width: POPOVER_WIDTH }}
          className={`absolute z-30 ${placement.x === 'left' ? 'left-0' : 'right-0'} ${placement.y === 'up' ? 'bottom-full mb-1.5' : 'top-full mt-1.5'} flex flex-col gap-0.5 rounded-lg border border-[color:var(--dp-border)] bg-[var(--dp-card-bg)] px-3 py-2 text-[12px] shadow-lg`}
        >
          {lines.map((line, index) => (
            <span key={line} className={index === 0 ? 'font-semibold text-[var(--dp-text-primary)]' : 'tabular-nums text-[var(--dp-text-secondary)]'}>
              {line}
            </span>
          ))}
        </span>
      )}
    </span>
  );
}

// One cashout's offer for a product: time left, how full it is, the group's
// name and its payout. The whole row opens the group's deal page.
export default function GroupRow({ offer, retail }) {
  const open = isOfferOpen(offer);
  const left = timeLeftLabel(offer.expiresAt);
  const ended = !left && isDealExpired(offer);
  const payout = Number(offer.payout) || 0;
  const hasRetail = Number(retail) > 0;
  const payoutTone = !open
    ? 'text-[var(--dp-text-secondary)]'
    : hasRetail && payout < Number(retail) ? 'text-rose-400' : hasRetail ? 'text-emerald-400' : 'text-[var(--dp-text-primary)]';

  return (
    <div className={`relative flex items-center gap-2 rounded-lg px-1.5 py-1 min-h-[30px] max-md:min-h-11 ${offer.dealUrl ? 'hover:bg-[var(--dp-hover-bg)]' : ''} ${open ? '' : 'opacity-60'}`}>
      {offer.dealUrl && (
        <a
          href={offer.dealUrl}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`Open on ${offer.connectionName}`}
          title={`Open on ${offer.connectionName}`}
          className="absolute inset-0 rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--dp-accent)]"
        />
      )}
      <span
        className={`inline-flex h-5 min-w-[2.25rem] flex-shrink-0 items-center justify-center rounded border px-1 font-mono text-[11px] tabular-nums ${left?.urgent ? 'border-amber-400/50 text-amber-400' : 'border-[color:var(--dp-border)] text-[var(--dp-text-secondary)]'}`}
        title={offer.expiresAt ? `Ends ${new Date(offer.expiresAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}` : 'No end date'}
      >
        {ended ? 'Expired' : left?.text || ''}
      </span>
      <CapacityRing capacity={offer.capacity} />
      <span className="min-w-0 flex-1 truncate text-[13px] text-[var(--dp-text-primary)] pointer-events-none">{offer.connectionName}</span>
      <span className={`tabular-nums font-semibold text-[13px] pointer-events-none ${payoutTone}`}>${formatMoney(payout)}</span>
      {offer.dealUrl && <ChevronRight size={14} aria-hidden="true" className="flex-shrink-0 text-[var(--dp-text-label)] pointer-events-none" />}
    </div>
  );
}

// A small store link: logo, name and an arrow. Falls back to the store's
// first letter when there's no known logo or it doesn't load.
export function StorePill({ link }) {
  const [logoFailed, setLogoFailed] = useState(false);
  const logo = logoFailed ? null : storeLogoUrl(link.name);
  return (
    <a
      href={link.url}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={link.label}
      title={link.label}
      className="relative inline-flex h-7 max-w-full items-center gap-1.5 rounded-md border border-[color:var(--dp-border)] bg-[var(--dp-hover-bg)] pl-1.5 pr-2 text-[12px] font-medium text-[var(--dp-text-primary)] hover:border-[color:var(--dp-border-hover)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--dp-accent)] after:absolute after:inset-x-0 after:-inset-y-2 after:content-['']"
    >
      <span className="flex h-4 w-4 flex-shrink-0 items-center justify-center overflow-hidden rounded-sm bg-white">
        {logo ? (
          <img src={logo} alt="" className="h-4 w-4 object-contain" onError={() => setLogoFailed(true)} />
        ) : (
          // Always on white, like a real logo, in both themes.
          <span className="text-[10px] font-bold text-gray-800">{(link.name || '?').charAt(0).toUpperCase()}</span>
        )}
      </span>
      <span className="truncate">{link.name}</span>
      <ArrowUpRight size={12} aria-hidden="true" className="flex-shrink-0 text-[var(--dp-text-label)]" />
    </a>
  );
}
