import React, { useMemo, useState } from 'react';
import { Package, Search, Store, ChevronDown } from 'lucide-react';
import { Link } from 'react-router-dom';
import { allocatedCost } from '../../../../shared/finance.mjs';
import { formatMoney } from '../../utils/money';
import { daysBetween, localToday, returnWindowStatus } from '../../utils/returnWindow';
import ReturnWindowBadge from '../ReturnWindowBadge';
import { inputCls } from '../../utils/formHelpers';

const OLD_DAYS = 90;
const RETURN_SOON_DAYS = 30;

const money = (n) => `$${formatMoney(n)}`;
const shortDate = (d) => {
  const day = String(d || '').slice(0, 10);
  if (!day) return '';
  const [y, m, dd] = day.split('-').map(Number);
  return new Date(y, m - 1, dd).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
};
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

// Record Sale's item list: one card per product, with its batches inside.
export default function SalePicker({ inventory, isLoading, onSelect, searchQuery, onSearch }) {
  const [filter, setFilter] = useState('all');
  const [openGroup, setOpenGroup] = useState(null);
  const today = localToday();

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

  // Same product name (ignoring case and spaces) = one card.
  const groups = [];
  const byKey = new Map();
  for (const item of visible) {
    const key = item.product_name.trim().toLowerCase();
    let g = byKey.get(key);
    if (!g) { g = { key, name: item.product_name, batches: [] }; byKey.set(key, g); groups.push(g); }
    g.batches.push(item);
  }
  for (const g of groups) g.batches.sort((a, b) => String(a.purchase_date).localeCompare(String(b.purchase_date)));

  const units = inventory.reduce((s, i) => s + (Number(i.qty_on_hand) || 0), 0);
  const atCost = inventory.reduce((s, i) => s + allocatedCost(i, i.qty_on_hand), 0);

  return (
    <div className="space-y-4" data-testid="sale-picker">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="relative w-full max-w-md">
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
      </div>

      {!isLoading && inventory.length > 0 && filters.length > 1 && (
        <div className="flex flex-wrap gap-2" role="group" aria-label="Show">
          {filters.map(f => (
            <button
              key={f.id}
              type="button"
              aria-pressed={activeFilter === f.id}
              onClick={() => { setFilter(f.id); setOpenGroup(null); }}
              className={`pt-chip pt-press${f.warn ? ' is-warn' : ''}`}
            >
              <span className="truncate">{f.label}</span>
              <span className="pt-chip-count">{f.count}</span>
            </button>
          ))}
        </div>
      )}

      {isLoading ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3" aria-busy="true">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="card p-4 animate-pulse">
              <div className="h-3.5 bg-white/10 rounded w-3/4 mb-3" />
              <div className="h-3 bg-white/6 rounded w-1/2 mb-4" />
              <div className="h-3 bg-white/6 rounded w-1/3" />
            </div>
          ))}
        </div>
      ) : groups.length > 0 ? (
        <div className="pt-form-in grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3 items-start">
          {groups.map(g => {
            const qty = g.batches.reduce((s, b) => s + (Number(b.qty_on_hand) || 0), 0);
            const costs = g.batches.map(b => allocatedCost(b, 1));
            const lo = Math.min(...costs);
            const hi = Math.max(...costs);
            const oldest = Math.max(...g.batches.map(b => heldDays(b, today)));
            const groupStores = [...new Set(g.batches.map(storeName))].join(', ');
            // The batch whose return window ends first.
            const returnItem = g.batches
              .filter(b => returnWindowStatus(b)?.daysLeft >= 0)
              .sort((a, b) => returnWindowStatus(a).daysLeft - returnWindowStatus(b).daysLeft)[0];
            const many = g.batches.length > 1;
            const open = many && openGroup === g.key;
            const listId = `batches-${g.batches[0].id}`;
            return (
              <div key={g.key} className={`card dp-clickable-card pt-sale-group${open ? ' is-open' : ''}`}>
                <button
                  type="button"
                  className="pt-press w-full text-left p-4 flex flex-col gap-2.5"
                  onClick={() => (many ? setOpenGroup(open ? null : g.key) : onSelect(g.batches[0]))}
                  aria-expanded={many ? open : undefined}
                  aria-controls={many ? listId : undefined}
                >
                  <span className="flex items-start gap-3">
                    <span className="flex-1 min-w-0 text-[15px] font-semibold text-white leading-snug line-clamp-2 break-words">{g.name}</span>
                    <span className="shrink-0 text-right tabular-nums">
                      <span className="block text-2xl font-bold text-white leading-none">{qty}</span>
                      <span className="text-xs text-gray-400">in stock</span>
                    </span>
                  </span>
                  <span className="flex flex-wrap gap-x-3.5 gap-y-1 text-sm text-gray-400 tabular-nums">
                    {many ? (
                      <>
                        <span><span className="text-gray-100 font-semibold">{g.batches.length}</span> batches</span>
                        <span>
                          <span className="text-gray-100 font-semibold">{lo === hi ? money(lo) : `${money(lo)}–${money(hi)}`}</span> each
                        </span>
                      </>
                    ) : (
                      <span><span className="text-gray-100 font-semibold">{money(lo)}</span> cost each</span>
                    )}
                  </span>
                  <span className="flex flex-wrap items-center gap-1.5 pt-2.5 border-t border-white/5 text-xs text-gray-400">
                    <span className="mr-auto inline-flex items-center gap-1.5 min-w-0 max-w-full">
                      <Store className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      <span className="truncate">{groupStores}</span>
                    </span>
                    {returnItem && <ReturnWindowBadge item={returnItem} />}
                    <AgeBadge days={oldest} />
                    {many && <ChevronDown className="pt-sale-chev w-4 h-4 shrink-0" aria-hidden="true" />}
                  </span>
                </button>
                {open && (
                  <div id={listId} className="px-3 pb-3 grid gap-1.5" role="list" aria-label={`Batches of ${g.name}`}>
                    <p className="px-1 text-xs text-gray-400">Which batch did you sell from?</p>
                    {g.batches.map((b, i) => (
                      <div role="listitem" key={b.id}>
                        <button
                          type="button"
                          onClick={() => onSelect(b)}
                          className="pt-sale-batch pt-press"
                          style={{ animationDelay: `${i * 35}ms` }}
                        >
                          <span className="flex-1 min-w-0">
                            <span className="block text-gray-200">Bought {shortDate(b.purchase_date)}</span>
                            <span className="block text-xs text-gray-500 truncate">{storeName(b)} · {heldDays(b, today)} days held</span>
                          </span>
                          <span className="shrink-0 text-right tabular-nums text-gray-300">
                            <span className="text-white font-semibold">{b.qty_on_hand}</span> at{' '}
                            <span className="text-white font-semibold">{money(allocatedCost(b, 1))}</span>
                          </span>
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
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
