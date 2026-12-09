// Inventory > My cash-outs and Other cash-outs. One card per product in stock
// (the same on every screen size: each card holds a short list of offers,
// which wraps on phones instead of becoming a wide table).
import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ExternalLink, EyeOff, RefreshCw } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { cashoutDealsQuery, useMarketStockOffers } from '../../hooks/useApi';
import { roundCents } from '../../../../shared/finance.mjs';
import { capacityLines, formatDealExpiry } from '../../utils/cashoutDeals';
import { agoLabel, cashoutCandidates, hiddenKey, loadHidden, matchStockToDeals, matchStockToMarket, saveHidden } from '../../utils/stockDeals';
import LoadError from '../UI/LoadError';

const money = (value) => roundCents(value).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const signed = (value) => (value === null || value === undefined ? '—' : `${value < 0 ? '-' : '+'}$${money(Math.abs(value))}`);
const profitTone = (value) => (value === null || value === undefined ? 'text-[var(--dp-text-muted)]' : value < 0 ? 'text-[var(--dp-red-text)]' : 'text-[var(--dp-green-text)]');

// "Not this" choices, kept on this device.
function useHiddenMatches() {
  const [hidden, setHidden] = useState(() => loadHidden());
  const hide = (productName, offerId) => setHidden((prev) => {
    const next = new Set(prev);
    next.add(hiddenKey(productName, offerId));
    saveHidden(next);
    return next;
  });
  const reset = () => { saveHidden(new Set()); setHidden(new Set()); };
  return { hidden, hide, reset };
}

const Pill = ({ children, tone = 'neutral', title }) => {
  const tones = {
    neutral: 'bg-[var(--dp-neutral-bg)] text-[var(--dp-neutral-text)]',
    green: 'bg-[var(--dp-green-bg)] text-[var(--dp-green-text)]',
    red: 'bg-[var(--dp-red-bg)] text-[var(--dp-red-text)]',
    warning: 'bg-[var(--dp-warning-bg)] text-[var(--dp-warning-text)]',
    info: 'bg-[var(--dp-info-bg)] text-[var(--dp-info-text)]',
  };
  return <span title={title} className={`inline-flex items-center whitespace-nowrap rounded-md px-1.5 py-0.5 text-[11px] font-medium ${tones[tone]}`}>{children}</span>;
};

const stateTone = { Open: 'green', Taking: 'green', Full: 'red', Closed: 'neutral', 'Not taking': 'neutral', Locked: 'warning' };

const MatchTag = ({ level }) => (level === 'possible'
  ? <Pill tone="warning" title="Matched by a similar name. Check it's the same product before buying more.">Possible match</Pill>
  : null);

const EndsPill = ({ expiresAt }) => {
  const ends = formatDealExpiry(expiresAt);
  if (!ends || ends.expired) return null;
  return <Pill tone={ends.urgent ? 'warning' : 'neutral'}>Ends {ends.date} · {ends.note}</Pill>;
};

const HideButton = ({ onClick, label }) => (
  <button type="button" onClick={onClick} aria-label={label} title="Not this product: hide this match on this device"
    className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-medium text-[var(--dp-text-secondary)] hover:bg-[var(--dp-hover-bg)]">
    <EyeOff className="h-3.5 w-3.5" /> Not this
  </button>
);

// The product heading of a card: name, how many are in stock, cost per unit.
const StockHeader = ({ row, children }) => (
  <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
    <h3 className="min-w-0 flex-1 basis-48 text-sm font-semibold text-[var(--dp-text-primary)] line-clamp-2 break-words">{row.name}</h3>
    <p className="shrink-0 text-xs text-[var(--dp-text-secondary)] tabular-nums">
      {row.qty} in stock{row.unitCost !== null && <> · ${money(row.unitCost)} / unit</>}
    </p>
    {children}
  </div>
);

// Payout and profit numbers of one offer, wrapping as a 3-column grid.
const OfferNumbers = ({ payout, profit, totalProfit, qty }) => (
  <dl className="grid grid-cols-3 gap-2 text-center">
    <div><dt className="text-[10px] uppercase tracking-wide text-[var(--dp-text-muted)]">Pays</dt><dd className="text-sm font-semibold text-[var(--dp-text-primary)] tabular-nums">{payout === null ? '—' : `$${money(payout)}`}</dd></div>
    <div><dt className="text-[10px] uppercase tracking-wide text-[var(--dp-text-muted)]">Profit / unit</dt><dd className={`text-sm font-semibold tabular-nums ${profitTone(profit)}`}>{signed(profit)}</dd></div>
    <div><dt className="text-[10px] uppercase tracking-wide text-[var(--dp-text-muted)]">All {qty}</dt><dd className={`text-sm font-semibold tabular-nums ${profitTone(totalProfit)}`}>{signed(totalProfit)}</dd></div>
  </dl>
);

const Empty = ({ title, children }) => (
  <div className="card p-6 text-center">
    <p className="text-sm font-semibold text-[var(--dp-text-primary)]">{title}</p>
    {children && <p className="mt-1 text-sm text-[var(--dp-text-secondary)]">{children}</p>}
  </div>
);

const HiddenNote = ({ count, onReset }) => (count > 0 ? (
  <p className="text-xs text-[var(--dp-text-muted)]">
    {count} {count === 1 ? 'match' : 'matches'} hidden on this device.{' '}
    <button type="button" onClick={onReset} className="font-medium text-[var(--dp-accent-text)] hover:underline">Show again</button>
  </p>
) : null);

const Intro = ({ children }) => <p className="text-sm text-[var(--dp-text-secondary)]">{children}</p>;

// ── My cash-outs ────────────────────────────────────────────────────────────
export function MyCashoutsPanel({ groups }) {
  const { data, isLoading, isError, refetch } = useQuery({ ...cashoutDealsQuery(), staleTime: 1000 * 60 * 2 });
  const { hidden, hide, reset } = useHiddenMatches();
  const candidates = useMemo(() => cashoutCandidates(data?.results), [data]);
  const rows = useMemo(() => matchStockToDeals(groups, candidates, hidden), [groups, candidates, hidden]);

  if (isLoading) return <Empty title="Checking your cash-outs…" />;
  if (isError) return <LoadError title="Cash-out deals" what="your cash-out deals" onRetry={() => refetch()} />;
  if (!data?.connections?.length) {
    return <Empty title="No cash-outs connected">Connect one on the <Link to="/cashout" className="font-medium text-[var(--dp-accent-text)] hover:underline">Cashout page</Link> to see which of your items it takes.</Empty>;
  }
  const failed = (data.results || []).filter((r) => r.error);

  return (
    <section className="space-y-3" aria-label="Cash-outs taking my items">
      <Intro>Deals on your connected cash-outs for items you have in stock, matched by name. Profit is the payout minus what each unit cost you.</Intro>
      {failed.length > 0 && <p className="text-xs text-[var(--dp-warning-text)]">Couldn't load {failed.map((r) => r.connection?.displayName || r.connection?.provider).join(', ')} just now; those deals aren't included.</p>}
      <HiddenNote count={hidden.size} onReset={reset} />
      {rows.length === 0 ? (
        <Empty title="None of your items are on a deal right now">When a connected cash-out lists something you have in stock, it shows up here.</Empty>
      ) : (
        <ul className="space-y-3">
          {rows.map((row) => (
            <li key={row.name} className="card p-4 space-y-3">
              <StockHeader row={row} />
              <ul className="space-y-2">
                {row.offers.map((offer) => {
                  const cap = capacityLines(offer.capacity)[0];
                  return (
                    <li key={offer.id} className="rounded-lg border border-[var(--dp-border)] p-3 space-y-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-sm font-semibold text-[var(--dp-text-primary)]">{offer.cashout}</span>
                        <Pill tone={stateTone[offer.state]}>{offer.state}</Pill>
                        <MatchTag level={offer.level} />
                      </div>
                      <p className="text-xs text-[var(--dp-text-secondary)] line-clamp-2 break-words">{offer.itemName}</p>
                      <OfferNumbers payout={offer.payout} profit={offer.profit} totalProfit={offer.totalProfit} qty={row.qty} />
                      <div className="flex flex-wrap items-center gap-1.5">
                        <EndsPill expiresAt={offer.expiresAt} />
                        {cap && <Pill>{cap}</Pill>}
                        <span className="ml-auto flex items-center gap-1">
                          {offer.dealUrl && (
                            <a href={offer.dealUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-medium text-[var(--dp-accent-text)] hover:bg-[var(--dp-hover-bg)]">
                              Open deal <ExternalLink className="h-3.5 w-3.5" />
                            </a>
                          )}
                          <HideButton label={`Not this: hide ${offer.cashout} deal for ${row.name}`} onClick={() => hide(row.name, offer.id)} />
                        </span>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// ── Other cash-outs ─────────────────────────────────────────────────────────
const marketState = (offer) => {
  if (offer.capacity?.full) return 'Full';
  if (!offer.available) return 'Not taking';
  if (offer.expiresAt && new Date(offer.expiresAt).getTime() <= Date.now()) return 'Closed';
  return 'Taking';
};

const SHOWN_OFFERS = 5;

function MarketProduct({ row, product, onHide }) {
  const [showAll, setShowAll] = useState(false);
  const offers = showAll ? product.offers : product.offers.slice(0, SHOWN_OFFERS);
  const more = product.offers.length - SHOWN_OFFERS;
  return (
    <div className="rounded-lg border border-[var(--dp-border)] p-3 space-y-2">
      <div className="flex flex-wrap items-start gap-1.5">
        <p className="min-w-0 flex-1 basis-40 text-xs text-[var(--dp-text-secondary)] line-clamp-2 break-words">{product.title}</p>
        <MatchTag level={product.level} />
      </div>
      <p className="text-[11px] text-[var(--dp-text-muted)] tabular-nums break-words">
        {[product.upc && `UPC ${product.upc}`, product.model && `Model ${product.model}`, product.retail !== null && `Retail $${money(product.retail)}`].filter(Boolean).join(' · ')}
      </p>
      <ul className="divide-y divide-[var(--dp-border)]">
        {offers.map((offer) => {
          const state = marketState(offer);
          const cap = capacityLines(offer.capacity)[0];
          return (
            <li key={offer.group} className="py-2 space-y-1">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="min-w-0 truncate text-sm font-medium text-[var(--dp-text-primary)]">
                  {offer.url ? <a href={offer.url} target="_blank" rel="noopener noreferrer" className="hover:underline">{offer.name}</a> : offer.name}
                </span>
                {offer.connected && <Pill tone="info">Connected</Pill>}
                <Pill tone={stateTone[state]}>{state}</Pill>
                <span className="ml-auto text-sm font-semibold tabular-nums text-[var(--dp-text-primary)]">${money(offer.payout)}</span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <span className={`tabular-nums ${profitTone(offer.profit)}`}>{signed(offer.profit)} / unit</span>
                <span className={`tabular-nums ${profitTone(offer.totalProfit)}`}>· {signed(offer.totalProfit)} for all {row.qty}</span>
                <EndsPill expiresAt={offer.expiresAt} />
                {cap && <Pill>{cap}</Pill>}
              </div>
            </li>
          );
        })}
      </ul>
      <div className="flex flex-wrap items-center justify-between gap-2">
        {more > 0 ? (
          <button type="button" onClick={() => setShowAll((v) => !v)} aria-expanded={showAll}
            className="rounded-lg px-2 py-1.5 text-xs font-medium text-[var(--dp-accent-text)] hover:bg-[var(--dp-hover-bg)]">
            {showAll ? 'Show fewer' : `Show all ${product.offers.length} groups`}
          </button>
        ) : <span />}
        <HideButton label={`Not this: hide ${product.title} for ${row.name}`} onClick={onHide} />
      </div>
    </div>
  );
}

export function OtherCashoutsPanel({ groups }) {
  const { data, isLoading, isError, refetch, isFetching } = useMarketStockOffers(true);
  const { hidden, hide, reset } = useHiddenMatches();
  const rows = useMemo(() => matchStockToMarket(groups, data, hidden), [groups, data, hidden]);

  if (isLoading) return <Empty title="Reading other groups' deals…" />;
  if (isError) return <LoadError title="Other cash-outs" what="other groups' deals" onRetry={() => refetch()} />;
  const feeds = data?.feeds || [];
  const noData = feeds.length > 0 && feeds.every((f) => !f.products);

  return (
    <section className="space-y-3" aria-label="Other cash-outs">
      <Intro>What other buying groups pay for items you have in stock, from public deal boards. Matched by name, so check a match before you rely on it.</Intro>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--dp-text-muted)]">
        {feeds.map((f) => (
          <span key={f.id} className={f.error ? 'text-[var(--dp-warning-text)]' : ''}>
            <a href={f.site} target="_blank" rel="noopener noreferrer" className="hover:underline">{f.name}</a>
            {f.updatedAt ? ` · updated ${agoLabel(f.updatedAt)}` : ''}
            {f.error ? ` · couldn't read just now${f.products ? ', showing the last copy' : ''}` : ''}
          </span>
        ))}
        <button type="button" onClick={() => refetch()} disabled={isFetching} aria-label="Refresh other cash-outs"
          className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 font-medium text-[var(--dp-accent-text)] hover:bg-[var(--dp-hover-bg)] disabled:opacity-50">
          <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? 'animate-spin' : ''}`} /> Refresh
        </button>
      </div>
      <HiddenNote count={hidden.size} onReset={reset} />
      {noData ? (
        <Empty title="Couldn't read the deal boards">Try again in a few minutes.</Empty>
      ) : rows.length === 0 ? (
        <Empty title="No other group lists your items right now">Items you have in stock show up here when a group on the boards pays for them.</Empty>
      ) : (
        <ul className="space-y-3">
          {rows.map((row) => (
            <li key={row.name} className="card p-4 space-y-3">
              <StockHeader row={row} />
              {row.products.map((product) => (
                <MarketProduct key={product.id} row={row} product={product} onHide={() => hide(row.name, product.id)} />
              ))}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
