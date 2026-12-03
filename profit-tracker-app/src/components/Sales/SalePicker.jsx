import React, { useMemo, useState } from 'react';
import { Package, Search, Store, Check, Plus } from 'lucide-react';
import { Link } from 'react-router-dom';
import { allocatedCost } from '../../../../shared/finance.mjs';
import { formatMoney } from '../../utils/money';
import { daysBetween, localToday, returnWindowStatus } from '../../utils/returnWindow';
import ReturnWindowBadge from '../ReturnWindowBadge';
import RefundedInFullTag from '../UI/RefundedInFullTag';
import { inputCls } from '../../utils/formHelpers';
import { groupByProduct } from '../../utils/saleProducts';
import { useShownAccount } from '../../hooks/useShownAccount';

const OLD_DAYS = 90;
const RETURN_SOON_DAYS = 30;

const money = (n) => `$${formatMoney(n)}`;
const heldDays = (item, today) => Math.max(0, daysBetween(item.purchase_date, today) ?? 0);
const returnSoon = (item) => {
  const s = returnWindowStatus(item);
  return !!s && s.daysLeft >= 0 && s.daysLeft <= RETURN_SOON_DAYS;
};
const storeName = (item) => item.vendor?.name || 'No store';

function AgeBadge({ days }) {
  return (
    <span className={`pt-age-badge${days >= OLD_DAYS ? ' is-old' : ''}`}>
      {days} {days === 1 ? 'day' : 'days'} held
    </span>
  );
}

// Record Sale's item list: one row per product (its batches together),
// stacked. Clicking a row adds the product to the sale; a product already in
// the sale says so.
export default function SalePicker({ inventory, isLoading, onAdd, inSale = new Set(), searchQuery, onSearch }) {
  const [filter, setFilter] = useState('all');
  const today = localToday();
  const shownAccount = useShownAccount();
  // "Amazon · Markuz": the store, plus which login when it has several.
  const storeWithAccount = (item) => {
    const account = shownAccount(item.account?.name, item.vendor_id);
    return account ? `${storeName(item)} · ${account}` : storeName(item);
  };

  const stores = useMemo(() => [...new Set(inventory.map(storeName))], [inventory]);
  const filters = [
    { id: 'all', label: 'All', count: inventory.length },
    { id: 'return', label: 'Return soon', count: inventory.filter(returnSoon).length, warn: true },
    { id: 'old', label: `Held ${OLD_DAYS}+ days`, count: inventory.filter(i => heldDays(i, today) >= OLD_DAYS).length },
    ...(stores.length > 1 ? stores.map(s => ({ id: `s:${s}`, label: s, count: inventory.filter(i => storeName(i) === s).length })) : []),
  ].filter(f => f.id === 'all' || f.count > 0);
  const activeFilter = filters.some(f => f.id === filter) ? filter : 'all';

  const q = searchQuery.trim().toLowerCase();
  const visible = inventory.filter(item => {
    if (q && !item.product_name.toLowerCase().includes(q)) return false;
    if (activeFilter === 'return') return returnSoon(item);
    if (activeFilter === 'old') return heldDays(item, today) >= OLD_DAYS;
    if (activeFilter.startsWith('s:')) return storeName(item) === activeFilter.slice(2);
    return true;
  });
  const groups = groupByProduct(visible);

  const units = inventory.reduce((s, i) => s + (Number(i.qty_on_hand) || 0), 0);
  const atCost = inventory.reduce((s, i) => s + allocatedCost(i, i.qty_on_hand), 0);

  return (
    <div className="space-y-3" data-testid="sale-picker">
      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-500 pointer-events-none" />
        <input
          type="search"
          aria-label="Search in-stock items" placeholder="Search in-stock items"
          value={searchQuery}
          onChange={(e) => onSearch(e.target.value)}
          className={`${inputCls()} pl-9`}
        />
      </div>
      {!isLoading && inventory.length > 0 && (
        <p className="text-sm text-gray-400 tabular-nums" data-testid="stock-line">
          <span className="text-white font-semibold">{units}</span> {units === 1 ? 'unit' : 'units'} in stock
          {' · '}<span className="text-white font-semibold">{money(atCost)}</span> at cost
        </p>
      )}

      {!isLoading && inventory.length > 0 && filters.length > 1 && (
        <div className="flex flex-wrap gap-2" role="group" aria-label="Show">
          {filters.map(f => (
            <button
              key={f.id}
              type="button"
              aria-pressed={activeFilter === f.id}
              onClick={() => setFilter(f.id)}
              className={`pt-chip pt-press${f.warn ? ' is-warn' : ''}`}
            >
              <span className="truncate">{f.label}</span>
              <span className="pt-chip-count">{f.count}</span>
            </button>
          ))}
        </div>
      )}

      {isLoading ? (
        <div className="grid gap-2" aria-busy="true">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="card p-3.5 animate-pulse">
              <div className="h-3.5 bg-white/10 rounded w-3/4 mb-3" />
              <div className="h-3 bg-white/6 rounded w-1/2" />
            </div>
          ))}
        </div>
      ) : groups.length > 0 ? (
        <ul className="grid gap-2" aria-label="In-stock items">
          {groups.map(g => {
            const qty = g.batches.reduce((s, b) => s + (Number(b.qty_on_hand) || 0), 0);
            const costs = g.batches.map(b => allocatedCost(b, 1));
            const lo = Math.min(...costs);
            const hi = Math.max(...costs);
            const oldest = Math.max(...g.batches.map(b => heldDays(b, today)));
            const groupStores = [...new Set(g.batches.map(storeWithAccount))].join(', ');
            const returnItem = g.batches
              .filter(b => returnWindowStatus(b)?.daysLeft >= 0)
              .sort((a, b) => returnWindowStatus(a).daysLeft - returnWindowStatus(b).daysLeft)[0];
            const added = inSale.has(g.key);
            return (
              <li key={g.key}>
                <button
                  type="button"
                  onClick={() => onAdd(g)}
                  aria-pressed={added}
                  className={`pt-sale-row pt-press${added ? ' is-added' : ''}`}
                >
                  <span className="flex items-start gap-3">
                    <span className="flex-1 min-w-0 text-sm font-semibold text-white leading-snug line-clamp-2 break-words">{g.name}</span>
                    <span className={`pt-sale-row-add${added ? ' is-added' : ''}`} aria-hidden="true">
                      {added ? <Check className="w-4 h-4" strokeWidth={3} /> : <Plus className="w-4 h-4" />}
                    </span>
                  </span>
                  <span className="flex flex-wrap gap-x-3 gap-y-0.5 text-[13px] text-gray-400 tabular-nums">
                    <span><span className="text-gray-100 font-semibold">{qty}</span> in stock</span>
                    <span>
                      <span className="text-gray-100 font-semibold">{lo === hi ? money(lo) : `${money(lo)}–${money(hi)}`}</span> cost each
                    </span>
                  </span>
                  <span className="flex flex-wrap items-center gap-1.5 text-xs text-gray-400">
                    <span className="mr-auto inline-flex items-center gap-1.5 min-w-0 max-w-full">
                      <Store className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      <span className="truncate">{groupStores}</span>
                    </span>
                    {added && <span className="pt-sale-row-tag">In this sale</span>}
                    {returnItem && <ReturnWindowBadge item={returnItem} />}
                    <RefundedInFullTag items={g.batches} />
                    <AgeBadge days={oldest} />
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <div className="card p-8 text-center">
          <Package className="w-6 h-6 text-gray-500 mx-auto mb-3" aria-hidden="true" />
          {inventory.length === 0 ? (
            <>
              <p className="text-sm font-medium text-gray-200">Nothing in stock to sell</p>
              <p className="text-sm text-gray-400 mt-1">Items you log with Add Transaction show up here.</p>
              <Link to="/add-transaction" className="page-btn page-btn-secondary mt-4">Add Transaction</Link>
            </>
          ) : q ? (
            <p className="text-sm text-gray-400">No in-stock item matches &ldquo;{searchQuery}&rdquo;.</p>
          ) : (
            <p className="text-sm text-gray-400">Nothing in stock matches this filter.</p>
          )}
        </div>
      )}
    </div>
  );
}
