import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useFriendsBoard } from '../../hooks/useFriends';
import { firstName, signedMoney } from './friendsFormat';

const PANEL = 'rounded-xl border border-[color:var(--dp-border)] bg-[var(--dp-card-bg)]';
const PERIODS = [['week', 'Week'], ['month', 'Month'], ['year', 'Year']];

// Friends periods are UTC, like Goals on the server.
function heading(period, now = new Date()) {
  if (period === 'week') return 'Profit this week';
  if (period === 'year') return `Profit in ${now.getUTCFullYear()}`;
  return `Profit in ${now.toLocaleString('en-US', { month: 'long', timeZone: 'UTC' })}`;
}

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

function Ranking({ rows }) {
  return (
    <ol aria-label="Profit ranking" className="divide-y divide-[color:var(--dp-border)]">
      {rows.map((row, index) => (
        <li
          key={row.you ? 'you' : row.handle}
          className={`flex min-h-[44px] items-center gap-3 px-4 py-2.5 ${row.you ? 'bg-[var(--dp-accent-bg)]' : ''}`}
        >
          <span className="w-6 shrink-0 text-right text-sm font-semibold tabular-nums text-[var(--dp-text-label)]">{index + 1}</span>
          <span className="min-w-0 flex-1 truncate">
            {row.you ? (
              <span className="font-semibold text-[var(--dp-accent-text)]">You</span>
            ) : (
              // The padding and negative margin give the name a 44px tap area without moving anything.
              <Link to={`/friends/${row.handle}`} className="-my-3 inline-block py-3 font-semibold text-[var(--dp-text-primary)] hover:underline">{row.display_name}</Link>
            )}
          </span>
          <span className="shrink-0 text-right">
            <span className={`block font-semibold tabular-nums ${Number(row.profit) < 0 ? 'text-[var(--dp-red-text)]' : 'text-[var(--dp-green-text)]'}`}>{signedMoney(row.profit)}</span>
            <span className="block text-xs tabular-nums text-[var(--dp-text-label)]">{row.roi}% ROI · {row.units_sold} sold</span>
          </span>
        </li>
      ))}
    </ol>
  );
}

// The Board tab: you and the people who share profit with you, ranked by
// profit. Everyone else is named under the list, never ranked.
export default function FriendsBoard() {
  const [period, setPeriod] = useState('month');
  const board = useFriendsBoard(period);
  const data = board.data;

  let body;
  if (board.isError && !data) {
    body = <p className="p-8 text-center text-sm text-[var(--dp-red-text)]">Friends couldn&apos;t load. Check your connection and try again.</p>;
  } else if (!data) {
    // A request waiting for a connection isn't "loading" to react-query.
    body = <p className="p-8 text-center text-sm text-[var(--dp-text-secondary)]">{board.fetchStatus === 'paused' ? "You're offline. This will load when you're back online." : 'Loading…'}</p>;
  } else {
    const note = notRankedText(data.not_ranked);
    body = (
      <div aria-busy={board.isPlaceholderData} className={`transition-opacity ${board.isPlaceholderData ? 'opacity-60' : ''}`}>
        {data.rows.length
          ? <Ranking rows={data.rows} />
          : <p className="p-8 text-center text-sm text-[var(--dp-text-secondary)]">Nobody you follow shares profit with you yet.</p>}
        {note && <p className="border-t border-[color:var(--dp-border)] px-4 py-3 text-xs text-[var(--dp-text-label)]">{note}</p>}
      </div>
    );
  }

  return (
    <section className={PANEL} aria-labelledby="friends-board-heading">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[color:var(--dp-border)] px-4 py-3">
        <div className="min-w-0">
          <h2 id="friends-board-heading" className="text-base font-bold text-[var(--dp-text-primary)]">{heading(period)}</h2>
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
      {body}
    </section>
  );
}
