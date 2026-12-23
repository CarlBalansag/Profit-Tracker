import { useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Expand } from '../Analytics/Motion';
import { firstName, money, signedMoney } from './friendsFormat';
import { NotShared } from './FriendBits';

const LABEL = 'text-[10px] font-semibold uppercase tracking-wider text-[var(--dp-text-label)]';
const PAID = 'text-[var(--dp-red-text)]';
const SOLD = 'text-[var(--dp-green-text)]';
const DASH = <span className="text-[var(--dp-text-label)]">—</span>;
const tone = (value) => (Number(value) < 0 ? 'text-[var(--dp-red-text)]' : 'text-[var(--dp-green-text)]');

// "Maya bought 4", "Maya and Dev bought 6", "Maya, Dev and Jordan bought 9".
function whoBought(item) {
  const names = item.people.filter((p) => p.bought?.units > 0).map((p) => firstName(p.display_name));
  const joined = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0] || '';
  return `${joined} bought ${item.units_bought}`.trim();
}

const each = (side) => `${side.units} × ${money(side.avg_each)}${side.mixed_prices ? ' avg' : ''}`;

// One friend's side of a product: what they bought and sold it for, as far as
// they share it. Sales not shared means no profit either.
function cells(p) {
  const bought = p.bought === null ? <NotShared label="Buys not shared" /> : p.bought.units ? each(p.bought) : DASH;
  const paid = p.bought?.units ? money(p.bought.total) : '';
  const sold = p.sold === null ? <NotShared label="Sales not shared" /> : p.sold.units ? each(p.sold) : <span className="text-[var(--dp-text-label)]">Not sold yet</span>;
  const soldFor = p.sold?.units ? money(p.sold.total) : '';
  let profit = DASH;
  if (p.sold?.units) profit = p.profit === null ? <NotShared /> : <span className={`font-semibold ${tone(p.profit)}`}>{signedMoney(p.profit)}</span>;
  return { bought, paid, sold, soldFor, profit };
}

const Spread = ({ value }) => (value === null || value === undefined ? DASH : <span className={`font-semibold ${tone(value)}`}>{signedMoney(value)}</span>);

function ProductButton({ item, open, onToggle }) {
  return (
    <button type="button" aria-expanded={open} onClick={onToggle} className="flex w-full min-w-0 items-start gap-2 text-left">
      <ChevronRight className={`mt-0.5 h-4 w-4 shrink-0 text-[var(--dp-text-label)] transition-transform duration-300 ${open ? 'rotate-90' : ''}`} aria-hidden="true" />
      <span className="min-w-0">
        <span className="line-clamp-2 font-semibold text-[var(--dp-text-primary)]">{item.product_name}</span>
        <span className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-[var(--dp-text-label)]">
          {item.buyers > 1 && <span className="rounded-md bg-[var(--dp-accent-bg)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--dp-accent-text)]">{item.buyers} friends</span>}
          <span>{whoBought(item)}</span>
        </span>
      </span>
    </button>
  );
}

const FriendLink = ({ p }) => (
  <Link to={`/friends/${p.handle}`} className="friends-tap font-semibold text-[var(--dp-text-primary)] hover:underline">{p.display_name}</Link>
);

function FriendsTable({ item }) {
  return (
    <table aria-label={`Who bought ${item.product_name}`} className="w-full border-collapse text-sm">
      <thead>
        <tr className="text-[10.5px] font-bold uppercase tracking-wider text-[var(--dp-text-label)]">
          <th className="px-3 py-2 text-left">Friend</th>
          <th className="px-3 py-2 text-center">Bought</th>
          <th className="px-3 py-2 text-center">Paid</th>
          <th className="px-3 py-2 text-center">Sold</th>
          <th className="px-3 py-2 text-center">Sold for</th>
          <th className="px-3 py-2 text-center">Profit</th>
        </tr>
      </thead>
      <tbody>
        {item.people.map((p) => {
          const c = cells(p);
          return (
            <tr key={p.handle} className="border-t border-[color:var(--dp-border)]">
              <td className="whitespace-nowrap px-3 py-2 text-left"><FriendLink p={p} /></td>
              <td className="whitespace-nowrap px-3 py-2 text-center tabular-nums">{c.bought}</td>
              <td className={`whitespace-nowrap px-3 py-2 text-center tabular-nums ${PAID}`}>{c.paid}</td>
              <td className="whitespace-nowrap px-3 py-2 text-center tabular-nums">{c.sold}</td>
              <td className={`whitespace-nowrap px-3 py-2 text-center tabular-nums ${SOLD}`}>{c.soldFor}</td>
              <td className="whitespace-nowrap px-3 py-2 text-center tabular-nums">{c.profit}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function FriendCards({ item }) {
  return (
    <ul aria-label={`Who bought ${item.product_name}`} className="grid gap-2 pt-2">
      {item.people.map((p) => {
        const c = cells(p);
        const line = (label, main, total, totalTone) => (
          <div className="flex items-baseline justify-between gap-3 text-sm">
            <span className="text-[var(--dp-text-label)]">{label}</span>
            <span className="text-right tabular-nums">{main}{total && <b className={`ml-1.5 ${totalTone}`}>{total}</b>}</span>
          </div>
        );
        return (
          <li key={p.handle} className="grid min-w-0 grid-cols-1 gap-1 rounded-xl border border-[color:var(--dp-border)] bg-[var(--dp-neutral-bg)] px-3 py-2.5">
            <FriendLink p={p} />
            {line('Bought', c.bought, c.paid, PAID)}
            {line('Sold', c.sold, c.soldFor, SOLD)}
            {line('Profit', c.profit)}
          </li>
        );
      })}
    </ul>
  );
}

// What friends are buying: the products bought most in the period, with
// average paid, average sold for and the spread. A product opens to every
// friend's side of it.
export default function BoardBuying({ items, days, wide }) {
  const [open, setOpen] = useState(() => new Set());
  const toggle = (name) => setOpen((current) => {
    const next = new Set(current);
    if (next.has(name)) next.delete(name); else next.add(name);
    return next;
  });

  let body;
  if (!items.length) {
    body = <p className="px-4 pb-5 text-sm text-[var(--dp-text-secondary)]">No buys shared in the last {days} days.</p>;
  } else if (wide) {
    body = (
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr className="border-b border-[color:var(--dp-border)] text-[12px] font-semibold uppercase tracking-wider text-[var(--dp-text-label)]">
            <th className="px-4 py-3 text-left">Product</th>
            <th className="px-3 py-3 text-center">Avg paid</th>
            <th className="px-3 py-3 text-center">Avg sold for</th>
            <th className="py-3 pl-3 pr-4 text-center">Spread</th>
          </tr>
        </thead>
        {items.map((item) => {
          const isOpen = open.has(item.product_name);
          return (
            <tbody key={item.product_name} className="border-b border-[color:var(--dp-border)] last:border-b-0">
              <tr>
                <td className="w-[56%] max-w-0 px-4 py-3"><ProductButton item={item} open={isOpen} onToggle={() => toggle(item.product_name)} /></td>
                <td className={`px-3 py-3 text-center font-semibold tabular-nums ${PAID}`}>{money(item.avg_paid)}</td>
                <td className={`px-3 py-3 text-center font-semibold tabular-nums ${SOLD}`}>{item.avg_sold === null ? DASH : money(item.avg_sold)}</td>
                <td className="py-3 pl-3 pr-4 text-center tabular-nums"><Spread value={item.spread} /></td>
              </tr>
              <tr>
                <td colSpan={4} className="p-0">
                  <Expand open={isOpen}>
                    <div className="mx-4 mb-3 overflow-x-auto rounded-xl border border-[color:var(--dp-border)] bg-[var(--dp-neutral-bg)]">
                      <FriendsTable item={item} />
                    </div>
                  </Expand>
                </td>
              </tr>
            </tbody>
          );
        })}
      </table>
    );
  } else {
    body = (
      <div className="divide-y divide-[color:var(--dp-border)] px-4 pb-2">
        {items.map((item) => {
          const isOpen = open.has(item.product_name);
          return (
            <div key={item.product_name} className="grid min-w-0 grid-cols-1 gap-2 py-3">
              <ProductButton item={item} open={isOpen} onToggle={() => toggle(item.product_name)} />
              <dl className="grid grid-cols-3 gap-2 text-center">
                <div className="min-w-0"><dt className={LABEL}>Avg paid</dt><dd className={`mt-0.5 text-sm font-semibold tabular-nums ${PAID}`}>{money(item.avg_paid)}</dd></div>
                <div className="min-w-0"><dt className={LABEL}>Avg sold</dt><dd className={`mt-0.5 text-sm font-semibold tabular-nums ${SOLD}`}>{item.avg_sold === null ? DASH : money(item.avg_sold)}</dd></div>
                <div className="min-w-0"><dt className={LABEL}>Spread</dt><dd className="mt-0.5 text-sm tabular-nums"><Spread value={item.spread} /></dd></div>
              </dl>
              <Expand open={isOpen}><FriendCards item={item} /></Expand>
            </div>
          );
        })}
      </div>
    );
  }

  return (
    <section className="rounded-xl border border-[color:var(--dp-border)] bg-[var(--dp-card-bg)] xl:col-span-2" aria-labelledby="friends-buying-heading">
      <div className="px-4 pb-3 pt-4">
        <h2 id="friends-buying-heading" className="text-base font-bold text-[var(--dp-text-primary)]">What friends are buying</h2>
        <p className="text-xs text-[var(--dp-text-label)]">Most bought in the last {days} days. Open one to see what each friend paid and sold it for.</p>
      </div>
      {body}
    </section>
  );
}
