import { Lock } from 'lucide-react';
import { Rise, RiseItem } from '../Analytics/Motion';
import { PlaceBars, TrendChart, WeekBars } from './FriendsCharts';
import { dayLabel, feedDayLabel, money, runningTotals, signedMoney, weeksOf } from './friendsFormat';

const PANEL = 'rounded-xl border border-[color:var(--dp-border)] bg-[var(--dp-card-bg)] min-w-0';
const LABEL = 'text-[10px] font-semibold uppercase tracking-wider text-[var(--dp-text-label)]';
const NOTHING = 'Nothing in the last 30 days.';
const DASH = '—';
const tone = (value) => (Number(value) < 0 ? 'text-[var(--dp-red-text)]' : 'text-[var(--dp-green-text)]');
const sumOf = (rows, key) => Math.round(rows.reduce((t, r) => t + (Number(r[key]) || 0), 0) * 100) / 100;

function Section({ title, sub, full = false, children }) {
  const id = `friend-${title.toLowerCase().replace(/[^a-z]+/g, '-')}`;
  return (
    <RiseItem className={full ? 'xl:col-span-2' : 'min-w-0'}>
      <section className={`${PANEL} h-full`} aria-labelledby={id}>
        <div className="px-4 pb-3 pt-4">
          <h2 id={id} className="text-base font-bold text-[var(--dp-text-primary)]">{title}</h2>
          {sub && <div className="mt-0.5 text-xs text-[var(--dp-text-label)]">{sub}</div>}
        </div>
        <div className="px-4 pb-4">{children}</div>
      </section>
    </RiseItem>
  );
}

const Quiet = ({ children }) => <p className="text-sm text-[var(--dp-text-secondary)]">{children}</p>;
const Locked = ({ children }) => (
  <p className="flex items-start gap-1.5 text-sm text-[var(--dp-text-secondary)]">
    <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--dp-text-label)]" aria-hidden="true" />{children}
  </p>
);

const Legend = ({ series }) => (
  <span className="flex flex-wrap gap-3">
    {series.map((s) => (
      <span key={s.label} className="inline-flex items-center gap-1.5">
        <i className="h-2 w-2 rounded-full" style={{ background: s.color }} aria-hidden="true" />{s.label}
      </span>
    ))}
  </span>
);

function ProductsTable({ rows }) {
  return (
    <div className="-mx-4 overflow-x-auto">
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr className="border-y border-[color:var(--dp-border)] text-[12px] font-semibold uppercase tracking-wider text-[var(--dp-text-label)]">
            <th className="px-4 py-2.5 text-left">Product</th>
            <th className="px-3 py-2.5 text-center">Bought</th>
            <th className="whitespace-nowrap px-3 py-2.5 text-center">Avg paid</th>
            <th className="px-3 py-2.5 text-center">Sold</th>
            <th className="whitespace-nowrap px-3 py-2.5 text-center">Avg sold for</th>
            <th className="py-2.5 pl-3 pr-4 text-center">Profit</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[color:var(--dp-border)]">
          {rows.map((r) => (
            <tr key={r.product_name}>
              <td className="w-[40%] max-w-0 px-4 py-2.5 text-left font-medium text-[var(--dp-text-primary)]"><span className="block truncate">{r.product_name}</span></td>
              <td className="px-3 py-2.5 text-center tabular-nums">{r.units_bought ?? DASH}</td>
              <td className="px-3 py-2.5 text-center tabular-nums text-[var(--dp-red-text)]">{r.avg_paid === null ? DASH : money(r.avg_paid)}</td>
              <td className="px-3 py-2.5 text-center tabular-nums">{r.units_sold ?? DASH}</td>
              <td className="px-3 py-2.5 text-center tabular-nums text-[var(--dp-green-text)]">{r.avg_sold === null ? DASH : money(r.avg_sold)}</td>
              <td className={`py-2.5 pl-3 pr-4 text-center font-semibold tabular-nums ${r.profit === null ? 'text-[var(--dp-text-label)]' : tone(r.profit)}`}>{r.profit === null ? DASH : signedMoney(r.profit)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ProductCards({ rows }) {
  const pair = (units, avg) => (units === null ? DASH : `${units}${avg === null ? '' : ` · ${money(avg)}`}`);
  return (
    <div className="divide-y divide-[color:var(--dp-border)]">
      {rows.map((r) => (
        <div key={r.product_name} className="grid gap-2 py-2.5 first:pt-0">
          <p className="line-clamp-2 font-semibold text-[var(--dp-text-primary)]">{r.product_name}</p>
          <dl className="grid grid-cols-3 gap-2 text-center">
            <div className="min-w-0"><dt className={LABEL}>Bought</dt><dd className="mt-0.5 text-sm tabular-nums">{pair(r.units_bought, r.avg_paid)}</dd></div>
            <div className="min-w-0"><dt className={LABEL}>Sold</dt><dd className="mt-0.5 text-sm tabular-nums">{pair(r.units_sold, r.avg_sold)}</dd></div>
            <div className="min-w-0"><dt className={LABEL}>Profit</dt><dd className={`mt-0.5 text-sm font-semibold tabular-nums ${r.profit === null ? 'text-[var(--dp-text-label)]' : tone(r.profit)}`}>{r.profit === null ? DASH : signedMoney(r.profit)}</dd></div>
          </dl>
        </div>
      ))}
    </div>
  );
}

const Card = ({ children }) => (
  <div className="grid min-w-0 grid-cols-1 gap-1 rounded-xl border border-[color:var(--dp-border)] bg-[var(--dp-neutral-bg)] px-3 py-2.5">{children}</div>
);

function whoPaidLess(row, first) {
  const gap = Math.round((Number(row.they_paid) - Number(row.you_paid)) * 100) / 100;
  if (Math.abs(gap) < 0.01) return 'Same price';
  return gap < 0 ? `${first} paid ${money(-gap)} less each` : `You paid ${money(gap)} less each`;
}

// A friend's last 30 days in charts and lists (the preview shows you as your
// follower sees you): profit line, weekly spent and sales, where they buy and
// sell, top products, best flips and, for a friend, what you both bought.
// Whatever isn't shared says so instead of showing anything.
export default function FriendInsights({ stats, name, preview = false, viewer = '', wide, color }) {
  const { shares } = stats;
  const locked = (what) => <Locked>{preview ? `You don't share ${what} with ${viewer}.` : `${name} doesn't share ${what} with you.`}</Locked>;
  const days = stats.window ? (stats.daily || []).map((d) => d.date) : [];

  // B: running profit.
  let profitBody = locked('profit');
  let profitSub = '';
  if (shares.profit && stats.daily) {
    const daily = stats.daily.map((d) => Number(d.profit) || 0);
    if (daily.some((v) => v !== 0)) {
      const best = daily.reduce((b, v, i) => (v > daily[b] ? i : b), 0);
      profitSub = `Running total. Best day: ${dayLabel(days[best])}, ${signedMoney(daily[best])}.`;
      profitBody = (
        <TrendChart
          label={`Running profit for ${preview ? 'you' : name} over the last 30 days`}
          lines={[{ key: 'profit', label: preview ? 'You' : name, short: preview ? 'You' : name, color, values: runningTotals(daily) }]}
          days={days}
          area
          endLabels={false}
          height={220}
          format={signedMoney}
        />
      );
    } else profitBody = <Quiet>{NOTHING}</Quiet>;
  }

  // C: spent and sales by week.
  const weeks = weeksOf(days);
  const series = [
    shares.buys && stats.daily && { label: 'Spent', color: 'var(--dp-friend-neutral)', values: weeks.map((w) => sumOf(stats.daily.filter((d) => w.days.includes(d.date)), 'spent')) },
    shares.sales && stats.daily && { label: 'Sales', color, values: weeks.map((w) => sumOf(stats.daily.filter((d) => w.days.includes(d.date)), 'sales')) },
  ].filter(Boolean);
  let weekBody = locked('buys or sales');
  if (series.length) {
    weekBody = series.some((s) => s.values.some((v) => v !== 0))
      ? <WeekBars label="Spent and sales by week" weeks={weeks} series={series} format={money} />
      : <Quiet>{NOTHING}</Quiet>;
  }

  const products = stats.top_products;
  const flips = stats.best_flips;
  const both = stats.both_bought;
  const first = preview ? 'They' : name;

  return (
    <Rise className="grid gap-4 xl:grid-cols-2 xl:items-stretch">
      <Section title="Profit over the last 30 days" sub={profitSub}>{profitBody}</Section>
      <Section title="Spent and sales by week" sub={series.length ? <Legend series={series} /> : ''}>{weekBody}</Section>
      <Section title="Where they buy" sub={stats.stores ? 'Money spent at each store' : ''}>
        {stats.stores ? <PlaceBars label="Where they buy" rows={stats.stores} color={color} format={money} /> : locked('buys')}
      </Section>
      <Section title="Where they sell" sub={stats.marketplaces ? 'Sales on each marketplace' : ''}>
        {stats.marketplaces ? <PlaceBars label="Where they sell" rows={stats.marketplaces} color={color} format={money} /> : locked('sales')}
      </Section>
      <Section title="Top products" sub={products ? (products.sort === 'profit' ? 'Sorted by profit' : 'Sorted by units bought') : ''} full>
        {!products && locked('buys or sales')}
        {products && !products.rows.length && <Quiet>{NOTHING}</Quiet>}
        {products && products.rows.length > 0 && (wide ? <ProductsTable rows={products.rows} /> : <ProductCards rows={products.rows} />)}
      </Section>
      <Section title="Best flips" sub={flips ? 'Highest return on a single sale' : ''}>
        {!flips && locked('profit')}
        {flips && !flips.length && <Quiet>{NOTHING}</Quiet>}
        {flips && flips.length > 0 && (
          <div className="grid gap-2">
            {flips.map((f) => (
              <Card key={`${f.product_name}-${f.date}-${f.unit_price}`}>
                <div className="flex items-baseline justify-between gap-3">
                  <span className="min-w-0 truncate font-semibold text-[var(--dp-text-primary)]">{f.product_name}</span>
                  <b className={`shrink-0 tabular-nums ${tone(f.roi)}`}>{f.roi}%</b>
                </div>
                <span className="text-xs tabular-nums text-[var(--dp-text-label)]">Sold {f.quantity} × {money(f.unit_price)}{f.where ? ` on ${f.where}` : ''} · {feedDayLabel(f.date)}</span>
                <span className={`text-sm font-bold tabular-nums ${tone(f.profit)}`}>{signedMoney(f.profit)} profit</span>
              </Card>
            ))}
          </div>
        )}
      </Section>
      {!preview && (
        <Section title="You both bought" sub={both ? 'Same products in the last 30 days, and who paid less' : ''}>
          {!both && locked('buys')}
          {both && !both.length && <Quiet>Nothing in common in the last 30 days.</Quiet>}
          {both && both.length > 0 && (
            <div className="grid gap-2">
              {both.map((row) => (
                <Card key={row.product_name}>
                  <span className="truncate font-semibold text-[var(--dp-text-primary)]">{row.product_name}</span>
                  <span className="flex justify-between gap-3 text-sm"><span className="text-[var(--dp-text-label)]">You paid</span><span className="tabular-nums">{money(row.you_paid)} each</span></span>
                  <span className="flex justify-between gap-3 text-sm"><span className="text-[var(--dp-text-label)]">{first} paid</span><span className="tabular-nums">{money(row.they_paid)} each</span></span>
                  <span className="text-xs text-[var(--dp-text-secondary)]">{whoPaidLess(row, first)}</span>
                </Card>
              ))}
            </div>
          )}
        </Section>
      )}
    </Rise>
  );
}
