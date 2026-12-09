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
import { agoLabel, cashoutCandidates, hiddenKey, loadHidden, matchStockToDeals, matchStockToMarket, saveHidden, stockDealsSummary } from '../../utils/stockDeals';
import { useMatchMedia } from '../../hooks/useMatchMedia';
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
    className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 py-1.5 text-xs font-medium text-[var(--dp-text-secondary)] hover:bg-[var(--dp-hover-bg)]">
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
const pct = (value) => (value === null || value === undefined ? '—' : `${value > 0 ? '+' : ''}${value.toFixed(1)}%`);
const TH = 'px-4 py-2.5 font-semibold whitespace-nowrap';
const TD = 'px-4 py-3 align-top';

// Payout against the deal's listed retail price, as a quiet second line.
const RetailGap = ({ overRetail }) => (overRetail === null || overRetail === undefined ? null : (
  <span className={`block whitespace-nowrap text-[11px] tabular-nums ${overRetail >= 0 ? 'text-[var(--dp-green-text)]' : 'text-[var(--dp-text-muted)]'}`}>
    {overRetail === 0 ? 'at retail' : `${overRetail > 0 ? '+' : '-'}$${money(Math.abs(overRetail))} ${overRetail > 0 ? 'over' : 'under'} retail`}
  </span>
));

const OfferBadges = ({ offer }) => (
  <>
    <Pill tone={stateTone[offer.state]}>{offer.state}</Pill>
    {offer.isBest && <Pill tone="green">Best</Pill>}
    <MatchTag level={offer.level} />
  </>
);

const OfferActions = ({ offer, row, onHide, stacked = false }) => (
  <span className={`flex justify-end gap-1 whitespace-nowrap ${stacked ? 'flex-col items-end' : 'items-center'}`}>
    {offer.dealUrl && (
      <a href={offer.dealUrl} target="_blank" rel="noopener noreferrer" aria-label={`Open ${offer.cashout} deal`}
        className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-medium text-[var(--dp-accent-text)] hover:bg-[var(--dp-hover-bg)]">
        Open deal <ExternalLink className="h-3.5 w-3.5" />
      </a>
    )}
    <HideButton label={`Not this: hide ${offer.cashout} deal for ${row.name}`} onClick={onHide} />
  </span>
);

// The product heading: name, then what's in stock and what it cost, and the
// best open deal's profit on the right.
const ProductHeader = ({ row }) => (
  <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
    <div className="min-w-0 flex-1 basis-56 space-y-1.5">
      <h3 className="text-sm font-semibold text-[var(--dp-text-primary)] line-clamp-2 break-words">{row.name}</h3>
      <div className="flex flex-wrap gap-1.5">
        <Pill>{row.qty} in stock</Pill>
        {row.unitCost !== null && <Pill>Cost ${money(row.unitCost)} / unit</Pill>}
        {row.totalCost !== null && row.qty > 1 && <Pill>${money(row.totalCost)} total</Pill>}
        {row.daysHeld !== null && <Pill tone={row.daysHeld > 30 ? 'warning' : 'neutral'}>Held {row.daysHeld}d</Pill>}
      </div>
    </div>
    <div className="shrink-0 text-right">
      <p className="text-[10px] uppercase tracking-wide text-[var(--dp-text-muted)]">{row.best === null ? 'No open deal' : `Best profit, all ${row.qty}`}</p>
      {row.best !== null && (
        <p className={`text-lg font-bold tabular-nums ${profitTone(row.best)}`}>
          {signed(row.best)} <span className="text-xs font-semibold">{pct(row.bestRoi)}</span>
        </p>
      )}
    </div>
  </div>
);

// Tablet and up: one table row per deal.
const OffersTable = ({ row, onHide }) => (
  <div className="overflow-x-auto rounded-lg border border-[var(--dp-border)]">
    <table className="w-full text-left text-sm">
      <thead>
        <tr className="border-b border-[var(--dp-border)] text-[10px] uppercase tracking-wider text-[var(--dp-text-muted)]">
          <th className={TH}>Cash-out</th>
          <th className={`${TH} w-[28%]`}>Deal item</th>
          <th className={`${TH} text-center`}>Pays</th>
          <th className={`${TH} text-center`}>Your cost</th>
          <th className={`${TH} text-center`}>Profit / unit</th>
          <th className={`${TH} text-center`}>ROI</th>
          <th className={`${TH} text-center`}>All {row.qty}</th>
          <th className={`${TH} pl-6 text-center`}>Ends / limit</th>
          <th className={TH}><span className="sr-only">Actions</span></th>
        </tr>
      </thead>
      <tbody className="divide-y divide-[var(--dp-border)]">
        {row.offers.map((offer) => {
          const ends = formatDealExpiry(offer.expiresAt);
          const cap = capacityLines(offer.capacity)[0];
          return (
            <tr key={offer.id}>
              <td className={TD}>
                <p className="font-semibold text-[var(--dp-text-primary)]">{offer.cashout}</p>
                <div className="mt-1 flex flex-wrap gap-1"><OfferBadges offer={offer} /></div>
              </td>
              <td className={`${TD} text-xs text-[var(--dp-text-secondary)]`}><span className="line-clamp-2 break-words">{offer.itemName}</span></td>
              <td className={`${TD} text-center tabular-nums`}>
                <span className="font-semibold text-[var(--dp-text-primary)]">{offer.payout === null ? '—' : `$${money(offer.payout)}`}</span>
                <RetailGap overRetail={offer.overRetail} />
              </td>
              <td className={`${TD} text-center tabular-nums text-[var(--dp-text-secondary)]`}>{row.unitCost === null ? '—' : `$${money(row.unitCost)}`}</td>
              <td className={`${TD} text-center font-semibold tabular-nums ${profitTone(offer.profit)}`}>{signed(offer.profit)}</td>
              <td className={`${TD} text-center tabular-nums ${profitTone(offer.roi)}`}>{pct(offer.roi)}</td>
              <td className={`${TD} text-center font-semibold tabular-nums ${profitTone(offer.totalProfit)}`}>{signed(offer.totalProfit)}</td>
              <td className={`${TD} pl-6 text-center text-xs text-[var(--dp-text-secondary)]`}>
                {ends && !ends.expired ? <span className={`block whitespace-nowrap ${ends.urgent ? 'text-[var(--dp-warning-text)]' : ''}`}>{ends.date} · {ends.note}</span> : <span className="block">—</span>}
                {cap && <span className="block whitespace-nowrap text-[var(--dp-text-muted)]">{cap}</span>}
              </td>
              <td className={`${TD} w-px`}><OfferActions stacked offer={offer} row={row} onHide={() => onHide(offer)} /></td>
            </tr>
          );
        })}
      </tbody>
    </table>
  </div>
);

const Stat = ({ label, children, tone }) => (
  <div className="rounded-lg bg-[var(--dp-neutral-bg)] px-2 py-1.5 text-center">
    <dt className="text-[10px] uppercase tracking-wide text-[var(--dp-text-muted)]">{label}</dt>
    <dd className={`text-sm font-semibold tabular-nums ${tone || 'text-[var(--dp-text-primary)]'}`}>{children}</dd>
  </div>
);

// Phones: one card per deal.
const OfferCards = ({ row, onHide }) => (
  <ul className="space-y-2">
    {row.offers.map((offer) => {
      const cap = capacityLines(offer.capacity)[0];
      return (
        <li key={offer.id} className={`rounded-lg border p-3 space-y-2 ${offer.isBest ? 'border-[color:var(--dp-green-text)]' : 'border-[var(--dp-border)]'}`}>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-sm font-semibold text-[var(--dp-text-primary)]">{offer.cashout}</span>
            <OfferBadges offer={offer} />
          </div>
          <p className="text-xs text-[var(--dp-text-secondary)] line-clamp-2 break-words">{offer.itemName}</p>
          <dl className="grid grid-cols-2 gap-1.5">
            <Stat label="Pays">{offer.payout === null ? '—' : `$${money(offer.payout)}`}</Stat>
            <Stat label="Your cost">{row.unitCost === null ? '—' : `$${money(row.unitCost)}`}</Stat>
            <Stat label={`Profit / unit · ${pct(offer.roi)}`} tone={profitTone(offer.profit)}>{signed(offer.profit)}</Stat>
            <Stat label={`All ${row.qty}`} tone={profitTone(offer.totalProfit)}>{signed(offer.totalProfit)}</Stat>
          </dl>
          <RetailGap overRetail={offer.overRetail} />
          <div className="flex flex-wrap items-center gap-1.5">
            <EndsPill expiresAt={offer.expiresAt} />
            {cap && <Pill>{cap}</Pill>}
          </div>
          <OfferActions offer={offer} row={row} onHide={() => onHide(offer)} />
        </li>
      );
    })}
  </ul>
);

const SummaryTile = ({ label, value, sub, tone }) => (
  <div className="card p-3">
    <p className="text-[10px] font-semibold uppercase tracking-wider text-[var(--dp-text-muted)]">{label}</p>
    <p className={`mt-1 text-lg font-bold tabular-nums ${tone || 'text-[var(--dp-text-primary)]'}`}>{value}</p>
    {sub && <p className="text-[11px] text-[var(--dp-text-secondary)]">{sub}</p>}
  </div>
);

export function MyCashoutsPanel({ groups }) {
  const { data, isLoading, isError, refetch } = useQuery({ ...cashoutDealsQuery(), staleTime: 1000 * 60 * 2 });
  const { hidden, hide, reset } = useHiddenMatches();
  const isPhone = useMatchMedia('(max-width: 767px)');
  const candidates = useMemo(() => cashoutCandidates(data?.results), [data]);
  const rows = useMemo(() => matchStockToDeals(groups, candidates, hidden), [groups, candidates, hidden]);
  const summary = useMemo(() => stockDealsSummary(rows), [rows]);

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
      {rows.length > 0 && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <SummaryTile label="On an open deal" value={`${summary.products} ${summary.products === 1 ? 'item' : 'items'}`} sub={`${summary.units} ${summary.units === 1 ? 'unit' : 'units'} in stock`} />
          <SummaryTile label="Their cost" value={`$${money(summary.cost)}`} sub="What those units cost you" />
          <SummaryTile label="Profit at best deals" value={signed(summary.profit)} tone={profitTone(summary.profit)} sub="If each goes to its best open deal" />
          <SummaryTile label="Return" value={summary.cost > 0 ? pct(Math.round((summary.profit / summary.cost) * 1000) / 10) : '—'} tone={profitTone(summary.profit)} sub={summary.closedOnly ? `${summary.closedOnly} more only on full or closed deals` : 'On what they cost'} />
        </div>
      )}
      <HiddenNote count={hidden.size} onReset={reset} />
      {rows.length === 0 ? (
        <Empty title="None of your items are on a deal right now">When a connected cash-out lists something you have in stock, it shows up here.</Empty>
      ) : (
        <ul className="space-y-3">
          {rows.map((row) => (
            <li key={row.name} className="card p-4 space-y-3">
              <ProductHeader row={row} />
              {isPhone
                ? <OfferCards row={row} onHide={(offer) => hide(row.name, offer.id)} />
                : <OffersTable row={row} onHide={(offer) => hide(row.name, offer.id)} />}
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
