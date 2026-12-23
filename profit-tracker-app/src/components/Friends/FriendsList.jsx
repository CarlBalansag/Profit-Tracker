import { ChevronRight } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { formatWholeDollars } from '../../utils/money';
import { activeLabel, feedDayLabel, sharesText, signedMoney } from './friendsFormat';
import { NotShared } from './FriendBits';
import { KindTag } from './FriendItems';

const GAIN = 'text-[var(--dp-green-text)]';
const LOSS = 'text-[var(--dp-red-text)]';
const profitTone = (value) => (Number(value) < 0 ? LOSS : GAIN);
const roiText = (roi) => (roi === null || roi === undefined ? '' : `${roi}% ROI`);
const NOTHING = 'Nothing shared in the last 30 days';

// "active today", "active Dec 18", or "not active in the last 30 days".
const activeText = (iso) => (iso ? `active ${activeLabel(iso).toLowerCase()}` : 'not active in the last 30 days');

const mostBoughtText = (most) => (most
  ? `Most bought: ${most.product_name} ×${most.units}${most.store ? ` · mostly at ${most.store}` : ''}`
  : '');

// A number with its money underneath, or the lock when it isn't shared.
function Pair({ value, main, sub, tone = 'text-[var(--dp-text-primary)]' }) {
  if (value === null || value === undefined) return <NotShared />;
  return (
    <span className="inline-flex flex-col items-center tabular-nums">
      <b className={`font-semibold ${tone}`}>{main}</b>
      {sub && <small className="text-xs text-[var(--dp-text-label)]">{sub}</small>}
    </span>
  );
}

function Latest({ latest }) {
  if (!latest) return <span className="text-xs text-[var(--dp-text-label)]">{NOTHING}</span>;
  return (
    <span className="flex min-w-0 items-center gap-2">
      <KindTag kind={latest.kind} />
      <span className="min-w-0 truncate font-medium text-[var(--dp-text-primary)]">{latest.product_name}</span>
      <span className="shrink-0 text-xs text-[var(--dp-text-label)]">{feedDayLabel(latest.date)}</span>
    </span>
  );
}

const bought = (s) => ({ value: s.units_bought, main: `${s.units_bought} units`, sub: `${formatWholeDollars(s.spent)} spent` });
const sold = (s) => ({ value: s.units_sold, main: `${s.units_sold} units`, sub: `${formatWholeDollars(s.sales)} in sales` });
const profit = (s) => ({ value: s.profit, main: signedMoney(s.profit), sub: roiText(s.roi), tone: profitTone(s.profit) });

// The people you follow over the last 30 days: a table from 768px, one card
// each on a phone.
export default function FriendsList({ people, wide }) {
  const navigate = useNavigate();
  if (wide) {
    return (
      <div className="overflow-x-auto rounded-xl border border-[color:var(--dp-border)] bg-[var(--dp-card-bg)]">
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr className="border-b border-[color:var(--dp-border)] text-[12px] font-semibold uppercase tracking-wider text-[var(--dp-text-label)]">
              <th className="px-4 py-3 text-left">Friend</th>
              <th className="px-3 py-3 text-center">Bought · 30 days</th>
              <th className="px-3 py-3 text-center">Sold · 30 days</th>
              <th className="px-3 py-3 text-center">Profit · 30 days</th>
              <th className="px-3 py-3 text-left">Latest</th>
              <th className="py-3 pl-3 pr-4"><span className="sr-only">Open</span></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[color:var(--dp-border)]">
            {people.map((p) => (
              <tr key={p.user_id} onClick={() => navigate(`/friends/${p.handle}`)} className="cursor-pointer transition-colors hover:bg-[var(--dp-hover-bg)]">
                <td className="px-4 py-3 text-left">
                  <Link to={`/friends/${p.handle}`} onClick={(e) => e.stopPropagation()} className="font-semibold text-[var(--dp-text-primary)] hover:underline">{p.display_name}</Link>
                  <span className="block text-xs text-[var(--dp-text-label)]">@{p.handle} · shares {sharesText(p.shares, p.paused).toLowerCase()}</span>
                </td>
                <td className="px-3 py-3 text-center"><Pair {...bought(p.stats)} /></td>
                <td className="px-3 py-3 text-center"><Pair {...sold(p.stats)} /></td>
                <td className="px-3 py-3 text-center"><Pair {...profit(p.stats)} /></td>
                <td className="w-[32%] max-w-0 px-3 py-3 text-left">
                  <Latest latest={p.latest} />
                  {p.most_bought && <span className="mt-0.5 block truncate text-xs text-[var(--dp-text-label)]">{mostBoughtText(p.most_bought)}</span>}
                </td>
                <td className="py-3 pl-3 pr-4 text-right text-[var(--dp-text-label)]"><ChevronRight className="ml-auto h-4 w-4" aria-hidden="true" /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
  return (
    <div className="space-y-2.5">
      {people.map((p) => (
        <article key={p.user_id} className="rounded-xl border border-[color:var(--dp-border)] bg-[var(--dp-card-bg)]">
          <Link to={`/friends/${p.handle}`} aria-label={`${p.display_name}, @${p.handle}`} className="block space-y-3 p-3.5">
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <p className="truncate font-semibold text-[var(--dp-text-primary)]">{p.display_name}</p>
                <p className="line-clamp-2 text-xs text-[var(--dp-text-label)]">@{p.handle} · {activeText(p.last_active_at)} · shares {sharesText(p.shares, p.paused).toLowerCase()}</p>
              </div>
              <ChevronRight className="mt-0.5 h-4 w-4 shrink-0 text-[var(--dp-text-label)]" aria-hidden="true" />
            </div>
            <dl className="grid grid-cols-3 gap-2 text-center">
              {[
                ['Bought', p.stats.units_bought, p.stats.units_bought, formatWholeDollars(p.stats.spent), ''],
                ['Sold', p.stats.units_sold, p.stats.units_sold, formatWholeDollars(p.stats.sales), ''],
                ['Profit', p.stats.profit, signedMoney(p.stats.profit), roiText(p.stats.roi), profitTone(p.stats.profit)],
              ].map(([label, value, main, sub, tone]) => (
                <div key={label} className="min-w-0">
                  <dt className="text-[10px] font-semibold uppercase tracking-wider text-[var(--dp-text-label)]">{label}</dt>
                  <dd className="mt-0.5 text-sm">
                    {value === null || value === undefined ? <NotShared /> : (
                      <>
                        <span className={`block font-semibold tabular-nums ${tone || 'text-[var(--dp-text-primary)]'}`}>{main}</span>
                        {sub && <small className="block text-xs tabular-nums text-[var(--dp-text-label)]">{sub}</small>}
                      </>
                    )}
                  </dd>
                </div>
              ))}
            </dl>
            <div className="space-y-0.5 border-t border-[color:var(--dp-border)] pt-2.5 text-sm">
              <Latest latest={p.latest} />
              {p.most_bought && <p className="truncate text-xs text-[var(--dp-text-label)]">{mostBoughtText(p.most_bought)}</p>}
            </div>
          </Link>
        </article>
      ))}
    </div>
  );
}
