import { useState } from 'react';
import { Lock } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useFriendsBoard } from '../../hooks/useFriends';
import CountUp from '../UI/CountUp';
import { GrowBar } from '../Analytics/Motion';
import BoardBuying from './BoardBuying';
import { TrendChart } from './FriendsCharts';
import { dayLabel, firstName, friendColor, runningTotals, signedMoney } from './friendsFormat';

const PANEL = 'rounded-xl border border-[color:var(--dp-border)] bg-[var(--dp-card-bg)] min-w-0';
const PERIODS = [['7', '7 days'], ['30', '30 days']];
const NOBODY = 'Nobody you follow shares profit with you yet.';
const tone = (value) => (Number(value) < 0 ? 'text-[var(--dp-red-text)]' : 'text-[var(--dp-green-text)]');
const total = (values) => Math.round(values.reduce((t, v) => t + (Number(v) || 0), 0) * 100) / 100;

// "Dev doesn't…", "Jordan and Dev don't…", "Alex, Dev and Jordan don't…",
// then a count past three names.
function notRankedText(people) {
  if (!people?.length) return '';
  if (people.length > 3) return `${people.length} people don't share profit with you, so they aren't ranked.`;
  const names = people.map((p) => firstName(p.display_name));
  if (names.length === 1) return `${names[0]} doesn't share profit with you, so isn't ranked.`;
  const joined = `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  return `${joined} don't share profit with you, so they aren't ranked.`;
}

const Note = ({ children }) => (
  <p className="flex items-start gap-1.5 border-t border-[color:var(--dp-border)] px-4 py-3 text-xs text-[var(--dp-text-label)]">
    <Lock className="mt-px h-3 w-3 shrink-0" aria-hidden="true" />{children}
  </p>
);

function Ranking({ rows, period, wide }) {
  const top = Math.max(1, ...rows.map((r) => Number(r.profit) || 0));
  return (
    <ol aria-label="Profit ranking" className="divide-y divide-[color:var(--dp-border)]">
      {rows.map((row, index) => (
        <li key={row.you ? 'you' : row.handle} className={`flex min-h-[44px] items-center gap-3 px-4 py-2.5 ${row.you ? 'bg-[var(--dp-accent-bg)]' : ''}`}>
          <span className="w-5 shrink-0 text-right text-sm font-semibold tabular-nums text-[var(--dp-text-label)]">{index + 1}</span>
          <span className="min-w-0 flex-1">
            {row.you ? (
              <span className="font-semibold text-[var(--dp-accent-text)]">You</span>
            ) : (
              // The padding and negative margin give the name a 44px tap area without moving anything.
              <Link to={`/friends/${row.handle}`} className="-my-3 inline-block max-w-full truncate py-3 font-semibold text-[var(--dp-text-primary)] hover:underline">{row.display_name}</Link>
            )}
            <span className="mt-1 block">
              <GrowBar key={period} pct={Math.max(4, (Math.max(0, Number(row.profit) || 0) / top) * 100)} color={row.you ? 'var(--dp-accent)' : 'var(--dp-green-text)'} height={5} delay={0.1 + index * 0.05} />
            </span>
          </span>
          <span className={`shrink-0 text-center ${wide ? 'w-24' : ''}`}>
            <b className={`block font-semibold tabular-nums ${tone(row.profit)}`}><CountUp value={signedMoney(row.profit)} /></b>
            {!wide && <span className="block text-xs tabular-nums text-[var(--dp-text-label)]">{row.roi}% ROI · {row.units_sold} sold</span>}
          </span>
          {wide && <span className="w-16 shrink-0 text-center text-sm tabular-nums text-[var(--dp-text-secondary)]">{row.roi}%</span>}
          {wide && <span className="w-12 shrink-0 text-center text-sm tabular-nums text-[var(--dp-text-secondary)]">{row.units_sold}</span>}
        </li>
      ))}
    </ol>
  );
}

function RankingCard({ data, period, setPeriod, wide }) {
  const rows = data.ranking[period] || [];
  const note = notRankedText(data.not_ranked);
  return (
    <section className={PANEL} aria-labelledby="friends-board-heading">
      <div className="flex flex-wrap items-start justify-between gap-3 px-4 pb-3 pt-4">
        <div className="min-w-0">
          <h2 id="friends-board-heading" className="text-base font-bold text-[var(--dp-text-primary)]">Profit, last {period} days</h2>
          <p className="text-xs text-[var(--dp-text-label)]">You and the people who share profit with you</p>
        </div>
        <div role="group" aria-label="Period" className="inline-flex gap-1 rounded-lg border border-[color:var(--dp-border)] bg-[var(--dp-card-bg)] p-1">
          {PERIODS.map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={period === key}
              onClick={() => setPeriod(key)}
              className={`inline-flex min-h-[36px] items-center rounded-md px-3 text-sm font-semibold transition-colors ${period === key ? 'bg-[var(--dp-accent-bg)] text-[var(--dp-accent-text)]' : 'text-[var(--dp-text-secondary)] hover:text-[var(--dp-text-primary)]'}`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      {rows.length ? (
        <>
          {wide && (
            <div aria-hidden="true" className="flex gap-3 border-y border-[color:var(--dp-border)] px-4 py-2 text-[11px] font-semibold uppercase tracking-wider text-[var(--dp-text-label)]">
              <span className="w-5 shrink-0 text-right">#</span>
              <span className="flex-1">Name</span>
              <span className="w-24 shrink-0 text-center">Profit</span>
              <span className="w-16 shrink-0 text-center">ROI</span>
              <span className="w-12 shrink-0 text-center">Sold</span>
            </div>
          )}
          <Ranking rows={rows} period={period} wide={wide} />
        </>
      ) : <p className="px-4 pb-5 text-sm text-[var(--dp-text-secondary)]">{NOBODY}</p>}
      {note && <Note>{note}</Note>}
    </section>
  );
}

// One running-total line per friend who shares profit, in their colour. Chips
// hide and show lines; the numbers are also in a table under the chart.
// The day with the most profit (the first one on a tie).
const bestDay = (daily) => daily.reduce((b, v, i) => (Number(v) > Number(daily[b]) ? i : b), 0);

function TrendCard({ trend, wide }) {
  const [hidden, setHidden] = useState(() => new Set());
  const all = trend.lines.map((line) => ({
    key: line.handle,
    label: line.display_name,
    short: firstName(line.display_name),
    color: friendColor(line.color),
    daily: line.daily,
    values: runningTotals(line.daily),
  }));
  const shown = all.filter((line) => !hidden.has(line.key));
  const toggle = (key) => setHidden((current) => {
    const next = new Set(current);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });
  const leftOut = trend.left_out.map((p) => p.display_name).join(', ');

  return (
    <section className={PANEL} aria-labelledby="friends-trend-heading">
      <div className="flex flex-wrap items-start justify-between gap-3 px-4 pb-3 pt-4">
        <div className="min-w-0">
          <h2 id="friends-trend-heading" className="text-base font-bold text-[var(--dp-text-primary)]">Profit over the last 30 days</h2>
          <p className="text-xs text-[var(--dp-text-label)]">Running total for each friend who shares profit</p>
        </div>
        {all.length > 0 && (
          <div role="group" aria-label="Lines shown" className="flex flex-wrap gap-1.5">
            {all.map((line) => {
              const on = !hidden.has(line.key);
              return (
                <button
                  key={line.key}
                  type="button"
                  aria-pressed={on}
                  onClick={() => toggle(line.key)}
                  className={`friends-tap inline-flex min-h-[32px] items-center gap-1.5 rounded-full border px-3 text-xs font-semibold transition-[opacity,color] ${on ? 'border-[color:var(--dp-border-hover)] text-[var(--dp-text-primary)]' : 'border-dashed border-[color:var(--dp-border-hover)] text-[var(--dp-text-label)] line-through opacity-60'}`}
                >
                  <i className="h-2 w-2 shrink-0 rounded-full" style={{ background: line.color }} aria-hidden="true" />
                  {line.short}
                </button>
              );
            })}
          </div>
        )}
      </div>
      <div className="px-4 pb-3">
        {!all.length && <p className="pb-2 text-sm text-[var(--dp-text-secondary)]">{NOBODY}</p>}
        {all.length > 0 && (shown.length
          ? <TrendChart label="Running profit over the last 30 days, one line per friend" lines={shown} days={trend.days} format={signedMoney} />
          : <p className="py-10 text-center text-sm text-[var(--dp-text-secondary)]">Turn a line back on to see the chart.</p>)}
        {leftOut && <p className="mt-2 text-xs text-[var(--dp-text-label)]">Not drawn: {leftOut} (only the top 8 are drawn).</p>}
      </div>
      {all.length > 0 && (
        <details className="border-t border-[color:var(--dp-border)] px-4 py-3 text-sm">
          <summary className="friends-tap cursor-pointer text-xs font-semibold text-[var(--dp-text-secondary)]">See the numbers</summary>
          {!wide && (
            <ul aria-label="Profit numbers" className="mt-2 divide-y divide-[color:var(--dp-border)]">
              {all.map((line) => {
                const best = bestDay(line.daily);
                return (
                  <li key={line.key} className="grid min-w-0 grid-cols-1 gap-1.5 py-2.5">
                    <span className="truncate font-semibold text-[var(--dp-text-primary)]">{line.label}</span>
                    <dl className="grid grid-cols-3 gap-2 text-center">
                      <div className="min-w-0"><dt className="text-[10px] font-semibold uppercase tracking-wider text-[var(--dp-text-label)]">Last 7 days</dt><dd className="mt-0.5 tabular-nums">{signedMoney(total(line.daily.slice(-7)))}</dd></div>
                      <div className="min-w-0"><dt className="text-[10px] font-semibold uppercase tracking-wider text-[var(--dp-text-label)]">Last 30 days</dt><dd className="mt-0.5 tabular-nums">{signedMoney(total(line.daily))}</dd></div>
                      <div className="min-w-0"><dt className="text-[10px] font-semibold uppercase tracking-wider text-[var(--dp-text-label)]">Best day</dt><dd className="mt-0.5 tabular-nums">{dayLabel(trend.days[best])}<br />{signedMoney(line.daily[best])}</dd></div>
                    </dl>
                  </li>
                );
              })}
            </ul>
          )}
          {wide && (
          <div className="mt-2 overflow-x-auto">
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr className="text-[10.5px] font-bold uppercase tracking-wider text-[var(--dp-text-label)]">
                  <th className="py-1.5 pr-3 text-left">Friend</th>
                  <th className="px-3 py-1.5 text-center">Last 7 days</th>
                  <th className="px-3 py-1.5 text-center">Last 30 days</th>
                  <th className="py-1.5 pl-3 text-center">Best day</th>
                </tr>
              </thead>
              <tbody>
                {all.map((line) => {
                  const best = bestDay(line.daily);
                  return (
                    <tr key={line.key} className="border-t border-[color:var(--dp-border)]">
                      <th scope="row" className="py-1.5 pr-3 text-left font-semibold text-[var(--dp-text-primary)]">{line.label}</th>
                      <td className="px-3 py-1.5 text-center tabular-nums">{signedMoney(total(line.daily.slice(-7)))}</td>
                      <td className="px-3 py-1.5 text-center tabular-nums">{signedMoney(total(line.daily))}</td>
                      <td className="whitespace-nowrap py-1.5 pl-3 text-center tabular-nums">{dayLabel(trend.days[best])} · {signedMoney(line.daily[best])}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          )}
        </details>
      )}
    </section>
  );
}

// The Board tab for the last 7 or 30 days: you and the people who share
// profit with you, ranked; a profit line per friend; and what friends are
// buying. One answer holds both periods, so the switch never asks again.
export default function FriendsBoard({ wide = true }) {
  const [period, setPeriod] = useState('30');
  const board = useFriendsBoard();
  const data = board.data;

  if (board.isError && !data) {
    return <p className={`${PANEL} p-8 text-center text-sm text-[var(--dp-red-text)]`}>Friends couldn&apos;t load. Check your connection and try again.</p>;
  }
  if (!data) {
    // A request waiting for a connection isn't "loading" to react-query.
    return <p className={`${PANEL} p-8 text-center text-sm text-[var(--dp-text-secondary)]`}>{board.fetchStatus === 'paused' ? "You're offline. This will load when you're back online." : 'Loading…'}</p>;
  }
  return (
    <div className="grid gap-4 xl:grid-cols-2 xl:items-start">
      <RankingCard data={data} period={period} setPeriod={setPeriod} wide={wide} />
      <TrendCard trend={data.trend} wide={wide} />
      <BoardBuying items={data.buying[period] || []} days={Number(period)} wide={wide} />
    </div>
  );
}
