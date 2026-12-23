import { useEffect, useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useFriendsFeed } from '../../hooks/useFriends';
import { feedDayLabel, money, signedMoney } from './friendsFormat';
import { Shared } from './FriendBits';
import { KindTag } from './FriendItems';

const PANEL = 'rounded-xl border border-[color:var(--dp-border)] bg-[var(--dp-card-bg)]';
const LABEL = 'text-[10px] font-semibold uppercase tracking-wider text-[var(--dp-text-label)]';
const TYPES = [['all', 'All'], ['buys', 'Buys'], ['sales', 'Sales']];
const SEARCH_WAIT = 300;
const profitTone = (value) => (Number(value) < 0 ? 'font-semibold text-[var(--dp-red-text)]' : 'font-semibold text-[var(--dp-green-text)]');
const sharesSomething = (p) => !p.paused && (p.shares?.buys || p.shares?.sales);

// Items in the order they came, split into runs of the same day.
function byDay(items) {
  const days = [];
  for (const item of items) {
    const last = days[days.length - 1];
    if (last && last.key === item.date) last.items.push(item);
    else days.push({ key: item.date, items: [item] });
  }
  return days;
}

const Message = ({ children, tone = 'text-[var(--dp-text-secondary)]' }) => (
  <div className={`${PANEL} p-8 text-center text-sm ${tone}`}>{children}</div>
);

const Amount = ({ item }) => (
  <>
    <span className="block font-semibold tabular-nums text-[var(--dp-text-primary)]">{money(item.total)}</span>
    <span className="block text-xs tabular-nums text-[var(--dp-text-label)]">{item.quantity} × {money(item.unit_price)}</span>
  </>
);

const Profit = ({ item }) => (item.kind === 'sale'
  ? <Shared value={item.profit} render={signedMoney} tone={profitTone(item.profit)} />
  : <span className="text-[var(--dp-text-label)]">—</span>);

function FeedTable({ days }) {
  return (
    <div className={`${PANEL} overflow-x-auto`}>
      <table className="w-full border-collapse text-left text-sm">
        <thead>
          <tr className="border-b border-[color:var(--dp-border)] text-[12px] font-semibold uppercase tracking-wider text-[var(--dp-text-label)]">
            <th className="px-4 py-3">Friend</th>
            <th className="px-3 py-3">Type</th>
            <th className="px-3 py-3">Product</th>
            <th className="px-3 py-3">Where</th>
            <th className="px-3 py-3 text-right">Amount</th>
            <th className="py-3 pl-3 pr-4 text-right">Profit</th>
          </tr>
        </thead>
        {days.map((day) => (
          <tbody key={day.key} className="divide-y divide-[color:var(--dp-border)] border-b border-[color:var(--dp-border)] last:border-b-0">
            <tr className="bg-[var(--dp-neutral-bg)]">
              <th colSpan={6} scope="colgroup" data-testid="feed-day" className="px-4 py-2 text-xs font-semibold text-[var(--dp-text-secondary)]">{feedDayLabel(day.key)}</th>
            </tr>
            {day.items.map((item) => (
              <tr key={`${item.kind}-${item.id}`}>
                <td className="whitespace-nowrap px-4 py-3">
                  <Link to={`/friends/${item.person.handle}`} className="font-semibold text-[var(--dp-text-primary)] hover:underline">{item.person.display_name}</Link>
                </td>
                <td className="px-3 py-3"><KindTag kind={item.kind} /></td>
                <td className="max-w-[22rem] px-3 py-3 font-medium text-[var(--dp-text-primary)]"><span className="line-clamp-2">{item.product_name}</span></td>
                <td className="px-3 py-3 text-[var(--dp-text-secondary)]">{item.where || '—'}</td>
                <td className="px-3 py-3 text-right"><Amount item={item} /></td>
                <td className="py-3 pl-3 pr-4 text-right"><Profit item={item} /></td>
              </tr>
            ))}
          </tbody>
        ))}
      </table>
    </div>
  );
}

function FeedCards({ days }) {
  return (
    <div className="space-y-4">
      {days.map((day) => (
        <section key={day.key} className="space-y-2">
          <h3 data-testid="feed-day" className="px-1 text-xs font-semibold uppercase tracking-wider text-[var(--dp-text-label)]">{feedDayLabel(day.key)}</h3>
          {day.items.map((item) => (
            <article key={`${item.kind}-${item.id}`} className={`${PANEL} space-y-2 p-3.5`}>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                {/* The padding and negative margin give the name a 44px tap area without moving anything. */}
                <Link to={`/friends/${item.person.handle}`} className="-my-3 min-w-0 truncate py-3 font-semibold text-[var(--dp-text-primary)]">{item.person.display_name}</Link>
                <KindTag kind={item.kind} />
                {item.where && <span className="min-w-0 truncate text-xs text-[var(--dp-text-label)]">{item.kind === 'sale' ? 'on' : 'at'} {item.where}</span>}
              </div>
              <p className="line-clamp-2 text-sm font-medium text-[var(--dp-text-primary)]">{item.product_name}</p>
              <dl className={`grid gap-2 ${item.kind === 'sale' ? 'grid-cols-3' : 'grid-cols-2'}`}>
                <div className="min-w-0">
                  <dt className={LABEL}>Qty × each</dt>
                  <dd className="mt-0.5 text-sm tabular-nums text-[var(--dp-text-primary)]">{item.quantity} × {money(item.unit_price)}</dd>
                </div>
                <div className="min-w-0">
                  <dt className={LABEL}>Total</dt>
                  <dd className="mt-0.5 text-sm font-semibold tabular-nums text-[var(--dp-text-primary)]">{money(item.total)}</dd>
                </div>
                {item.kind === 'sale' && (
                  <div className="min-w-0">
                    <dt className={LABEL}>Profit</dt>
                    <dd className="mt-0.5 text-sm"><Profit item={item} /></dd>
                  </div>
                )}
              </dl>
            </article>
          ))}
        </section>
      ))}
    </div>
  );
}

function Feed({ people, wide }) {
  const [type, setType] = useState('all');
  const [handle, setHandle] = useState('');
  const [text, setText] = useState('');
  const [q, setQ] = useState('');

  // Ask the server only once typing stops, and only for 2+ letters.
  useEffect(() => {
    const trimmed = text.trim();
    const timer = setTimeout(() => setQ(trimmed.length >= 2 ? trimmed : ''), SEARCH_WAIT);
    return () => clearTimeout(timer);
  }, [text]);

  const feed = useFriendsFeed({ type, handle, q });
  const items = useMemo(() => feed.data?.pages.flatMap((page) => page.items) ?? [], [feed.data]);
  const days = useMemo(() => byDay(items), [items]);
  const choices = useMemo(() => [...people].sort((a, b) => String(a.display_name).localeCompare(String(b.display_name))), [people]);
  const filtered = type !== 'all' || Boolean(handle) || Boolean(q);
  const clear = () => { setType('all'); setHandle(''); setText(''); setQ(''); };

  let body;
  if (feed.isError && !items.length) {
    body = <Message tone="text-[var(--dp-red-text)]">Friends couldn&apos;t load. Check your connection and try again.</Message>;
  } else if (!feed.data) {
    // A request waiting for a connection isn't "loading" to react-query.
    body = <Message>{feed.fetchStatus === 'paused' ? "You're offline. This will load when you're back online." : 'Loading…'}</Message>;
  } else if (!items.length) {
    body = filtered ? (
      <div className={`${PANEL} space-y-3 p-8 text-center`}>
        <p className="text-sm font-semibold text-[var(--dp-text-primary)]">Nothing matches these filters</p>
        <button type="button" onClick={clear} className="page-btn page-btn-secondary">Clear filters</button>
      </div>
    ) : <Message>Nothing shared in the last 60 days.</Message>;
  } else {
    body = (
      <div aria-busy={feed.isPlaceholderData} className={`space-y-3 transition-opacity ${feed.isPlaceholderData ? 'opacity-60' : ''}`}>
        {wide ? <FeedTable days={days} /> : <FeedCards days={days} />}
        {feed.hasNextPage && (
          <div className="flex justify-center">
            <button type="button" onClick={() => feed.fetchNextPage()} disabled={feed.isFetchingNextPage} className="page-btn page-btn-secondary">
              {feed.isFetchingNextPage ? 'Loading…' : 'Show more'}
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
        <div className="relative min-w-0 sm:w-72">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--dp-text-label)]" aria-hidden="true" />
          <input
            type="search"
            value={text}
            onChange={(e) => setText(e.target.value)}
            enterKeyHint="search"
            maxLength={60}
            aria-label="Search product or store"
            placeholder="Search product or store"
            className="w-full min-w-0 rounded-lg border border-[color:var(--dp-border)] bg-[var(--dp-card-bg)] py-2 pl-9 pr-3 text-base text-[var(--dp-text-primary)] placeholder:text-[var(--dp-text-label)] sm:text-sm"
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div role="group" aria-label="Show" className="inline-flex gap-1 rounded-lg border border-[color:var(--dp-border)] bg-[var(--dp-card-bg)] p-1">
            {TYPES.map(([key, label]) => (
              <button
                key={key}
                type="button"
                aria-pressed={type === key}
                onClick={() => setType(key)}
                className={`inline-flex min-h-[36px] items-center rounded-md px-3 text-sm font-semibold transition-colors ${type === key ? 'bg-[var(--dp-accent-bg)] text-[var(--dp-accent-text)]' : 'text-[var(--dp-text-secondary)] hover:text-[var(--dp-text-primary)]'}`}
              >
                {label}
              </button>
            ))}
          </div>
          {/* At least 9rem, so on the smallest phones it wraps to its own row instead of cutting off names. */}
          <label className="min-w-[9rem] flex-1 sm:flex-none">
            <span className="sr-only">Friend</span>
            <select
              value={handle}
              onChange={(e) => setHandle(e.target.value)}
              className="w-full min-w-0 rounded-lg border border-[color:var(--dp-border)] bg-[var(--dp-card-bg)] px-3 py-2 text-base text-[var(--dp-text-primary)] sm:w-48 sm:text-sm"
            >
              <option value="">Everyone</option>
              {choices.map((p) => <option key={p.handle} value={p.handle}>{p.display_name}</option>)}
            </select>
          </label>
        </div>
      </div>
      {body}
    </div>
  );
}

// The Feed tab: every buy and sale the people you follow share with you,
// newest first, grouped by day. `people` is GET /api/friends's list.
export default function FriendsFeed({ people, wide }) {
  if (!people.some(sharesSomething)) {
    return <Message>Nobody you follow is sharing buys or sales with you right now.</Message>;
  }
  return <Feed people={people} wide={wide} />;
}
