import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Check } from 'lucide-react';
import { useCashoutDeals, useCashoutProviders } from '../../hooks/useApi';
import { rankDeals } from '../../utils/dealFit';
import { formatMoney } from '../../utils/money';

const INPUT = 'w-full px-3 py-2 text-sm rounded-lg border border-[color:var(--dp-border)] bg-[var(--dp-bg)] text-[var(--dp-text-primary)] placeholder-[var(--dp-text-label)] focus:outline-none focus:border-[var(--dp-accent)] transition-colors';

// The product name box for an Amazon order going to a cash-out. The email
// doesn't name the item, so tapping the empty box lists this cash-out's deals
// whose price fits the order, and typing searches all of its deal items by name.
// The list sits in the page flow under the box (not floating over it), so it
// can never run off the screen, with the phone keyboard open or not.
export default function EmailDealSearch({ connectionId, total, qty, onPick, autoFocus = false, inputRef }) {
  const listId = useId();
  const { data, isLoading, error } = useCashoutDeals(connectionId);
  const { data: providers = [] } = useCashoutProviders();
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(autoFocus);
  // Leaving the box closes the list a moment later, not at once: closing it
  // shrinks the window, which moves Close and "Use the regular form" under the
  // finger between press and release, so the tap would miss them.
  const closeTimer = useRef(null);
  const cancelClose = () => clearTimeout(closeTimer.current);
  useEffect(() => cancelClose, []);

  // The same fields the Cash-out page puts on each deal, so a pick opens the
  // regular Log Purchase form.
  const deals = useMemo(() => {
    const noCommits = new Set(providers.filter((p) => p.supportsCommits === false).map((p) => p.id));
    const names = new Map(providers.map((p) => [p.id, p.name]));
    const out = [];
    for (const res of data?.results || []) {
      if (connectionId && res.connection?.id && res.connection.id !== connectionId) continue;
      for (const deal of res.deals || []) {
        out.push({
          ...deal,
          connectionId: res.connection?.id || connectionId,
          connectionName: res.connection?.displayName || names.get(res.connection?.provider) || res.connection?.provider,
          connectionProvider: res.connection?.provider,
          connectionSupportsCommits: !noCommits.has(res.connection?.provider),
          connectionPlatformId: res.connection?.platformId || null,
          connectionStatus: res.connection?.status,
          connectionError: res.connection?.lastError,
        });
      }
    }
    return out;
  }, [data, providers, connectionId]);

  const rows = useMemo(() => rankDeals(deals, { total, qty, query }), [deals, total, qty, query]);
  const pick = (row) => {
    setOpen(false);
    onPick(row.deal, row.item);
  };

  let empty = null;
  if (isLoading) empty = 'Loading this cash-out’s deals…';
  else if (error) empty = 'Could not load the deals. You can still use the regular form.';
  else if (!rows.length) empty = query.trim() ? 'No deal item matches that name.' : 'No deal fits this order’s price. Type a name to search all of its items.';

  return (
    <div
      onFocus={cancelClose}
      onBlur={(e) => {
        if (e.currentTarget.contains(e.relatedTarget)) return;
        cancelClose();
        closeTimer.current = setTimeout(() => setOpen(false), 250);
      }}
    >
      <input
        id="lp-deal-search"
        ref={inputRef}
        type="text"
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        autoComplete="off"
        data-autofocus
        autoFocus={autoFocus}
        value={query}
        placeholder="Tap to see what fits, or type a name"
        onFocus={() => setOpen(true)}
        onClick={() => setOpen(true)}
        onChange={(e) => { setQuery(e.target.value); setOpen(true); }}
        className={`${INPUT} text-ellipsis`}
      />
      {open && (
        <ul
          id={listId}
          role="listbox"
          aria-label="Deals"
          className="mt-1.5 max-h-[min(18rem,40dvh)] overflow-y-auto overscroll-contain rounded-lg border border-[color:var(--dp-border)] bg-[var(--dp-card-bg)]"
        >
          {empty && <li className="px-3 py-3 text-xs text-[var(--dp-text-secondary)]">{empty}</li>}
          {!empty && rows.map((row) => {
            const retail = Number(row.item?.retail) > 0 ? Number(row.item.retail) : Number(row.deal.retail) || 0;
            const name = row.item?.name || row.deal.name;
            // The form needs the exact item, so a deal with none can't be logged from here.
            const noItems = !row.item;
            return (
              <li key={`${row.deal.connectionId}-${row.deal.id}-${row.item?.id ?? 'deal'}`} role="option" aria-selected="false">
                <button
                  type="button"
                  disabled={noItems}
                  onClick={() => pick(row)}
                  className="flex min-h-[44px] w-full flex-col items-start justify-center gap-0.5 border-b border-[color:var(--dp-border)] px-3 py-2 text-left last:border-b-0 hover:bg-[var(--dp-hover-bg)] focus:bg-[var(--dp-hover-bg)] focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
                >
                  <span className="line-clamp-2 text-sm font-medium text-[var(--dp-text-primary)]">{name}</span>
                  {row.item && row.deal.name !== name && (
                    <span className="line-clamp-1 text-[11px] text-[var(--dp-text-label)]">{row.deal.name}</span>
                  )}
                  {noItems && <span className="text-[11px] font-medium text-[var(--dp-text-label)]">No items to log</span>}
                  <span className="flex flex-wrap items-center gap-x-2 text-[11px] tabular-nums text-[var(--dp-text-secondary)]">
                    {retail > 0 && <span>Retail ${formatMoney(retail)}</span>}
                    {row.fit && qty > 0 && (
                      <span className="inline-flex items-center gap-1 font-medium text-[var(--dp-green-text)]">
                        ${formatMoney(retail)} × {qty} = ${formatMoney(retail * qty)}
                        {row.fit === 'exact' ? <Check size={12} aria-label="Exact fit" /> : <span>(close, tax)</span>}
                      </span>
                    )}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
