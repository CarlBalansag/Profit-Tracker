import React, { useEffect, useState } from 'react';
import { ChevronDown, Mail } from 'lucide-react';
import { apiFetch } from '../hooks/useApi';
import { formatMoney } from '../utils/money';

const STORE_LABELS = { amazon: 'Amazon' };
const dateLabel = (order) => {
  const d = order.first_seen ? new Date(order.first_seen) : new Date(`${order.purchase_date}T12:00:00`);
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
};
// "3 Jewelry" per category (or the item's name), joined; falls back to the unit count.
const itemsLabel = (order) => {
  const parts = (order.items || []).map((i) => `${i.quantity} ${i.name}`);
  if (parts.length) return parts.join(', ');
  return order.qty ? `${order.qty} item${order.qty === 1 ? '' : 's'}` : 'Items not listed';
};

// A collapsed "Recent Amazon orders (3)" row in Add Transaction. Open it, tap an
// order from your email, and the form fills in from it. One card per order, so
// it reads the same on a phone. Shows nothing when there are none to pick.
// accountName(order) gives the store account's name for the card, if known.
export default function RecentEmailOrders({ merchant = 'amazon', onPick, accountName }) {
  const [orders, setOrders] = useState([]);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await apiFetch(`/api/email/orders/recent?merchant=${encodeURIComponent(merchant)}`);
        const rows = res.ok ? await res.json() : [];
        if (!cancelled) setOrders(Array.isArray(rows) ? rows : []);
      } catch {
        if (!cancelled) setOrders([]);
      }
    })();
    return () => { cancelled = true; };
  }, [merchant]);

  if (!orders.length) return null;
  const label = STORE_LABELS[merchant] || merchant;

  return (
    <div className="pt-reveal mb-5 rounded-xl border border-white/10 bg-white/[0.02]" data-testid="recent-email-orders">
      <button
        type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open}
        className="flex w-full min-h-[44px] items-center gap-2 px-4 py-2.5 text-left text-sm font-medium text-gray-200"
      >
        <Mail className="h-4 w-4 shrink-0 text-[var(--dp-accent-text)]" aria-hidden="true" />
        <span className="min-w-0 flex-1">Recent {label} orders ({orders.length})</span>
        <span className="hidden text-xs font-normal text-gray-500 sm:inline">Fill the form from your email</span>
        <ChevronDown className={`h-4 w-4 shrink-0 text-gray-400 transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
      </button>
      {open && (
        <ul className="grid grid-cols-1 gap-2 border-t border-white/10 p-3 sm:grid-cols-2">
          {orders.map((o) => {
            const account = accountName?.(o);
            return (
              <li key={o.order_id}>
                <button
                  type="button" onClick={() => { onPick(o); setOpen(false); }}
                  aria-label={`Use order ${o.order_number || dateLabel(o)}`}
                  className="flex min-h-[44px] w-full flex-col gap-1 rounded-lg border border-white/10 bg-white/[0.02] px-3 py-2.5 text-left hover:bg-white/5"
                >
                  <span className="flex items-baseline justify-between gap-3">
                    <span className="text-xs text-gray-400">{dateLabel(o)}</span>
                    <span className="text-sm font-semibold tabular-nums text-white">{o.total != null ? `$${formatMoney(Number(o.total))}` : 'No total'}</span>
                  </span>
                  <span className="line-clamp-2 break-words text-sm text-gray-200">{itemsLabel(o)}</span>
                  {o.ship && <span className="line-clamp-2 break-words text-xs text-gray-400">Ship to {o.ship}</span>}
                  {account && <span className="line-clamp-2 break-words text-xs text-gray-400">{account}</span>}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
