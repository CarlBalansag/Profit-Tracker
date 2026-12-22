import { ChevronRight } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { activeLabel, sharesText, signedMoney } from './friendsFormat';
import { DateTag, Shared } from './FriendBits';

const GAIN = 'font-semibold text-[var(--dp-green-text)]';
const profitTone = (value) => (Number(value) < 0 ? 'font-semibold text-[var(--dp-red-text)]' : GAIN);

// The people you follow: a table on wide screens, one card each on a phone.
export default function FriendsList({ people, wide, month }) {
  const navigate = useNavigate();
  if (wide) {
    return (
      <div className="overflow-x-auto rounded-xl border border-[color:var(--dp-border)] bg-[var(--dp-card-bg)]">
        <table className="w-full border-collapse text-left text-sm">
          <thead>
            <tr className="border-b border-[color:var(--dp-border)] text-[12px] font-semibold uppercase tracking-wider text-[var(--dp-text-label)]">
              <th className="px-4 py-3">Name</th>
              <th className="px-3 py-3">Shares with you</th>
              <th className="px-3 py-3 text-right">Buys · {month}</th>
              <th className="px-3 py-3 text-right">Sales · {month}</th>
              <th className="px-3 py-3 text-right">Profit · {month}</th>
              <th className="px-3 py-3">Last active</th>
              <th className="py-3 pl-3 pr-4"><span className="sr-only">Open</span></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[color:var(--dp-border)]">
            {people.map((p) => (
              <tr key={p.user_id} onClick={() => navigate(`/friends/${p.handle}`)} className="cursor-pointer transition-colors hover:bg-[var(--dp-hover-bg)]">
                <td className="px-4 py-3">
                  <Link to={`/friends/${p.handle}`} onClick={(e) => e.stopPropagation()} className="font-semibold text-[var(--dp-text-primary)] hover:underline">{p.display_name}</Link>
                  <span className="block text-xs text-[var(--dp-text-label)]">@{p.handle}</span>
                </td>
                <td className="px-3 py-3 text-[var(--dp-text-secondary)]">{sharesText(p.shares, p.paused)}</td>
                <td className="px-3 py-3 text-right text-[var(--dp-text-primary)]"><Shared value={p.month.buys} /></td>
                <td className="px-3 py-3 text-right text-[var(--dp-text-primary)]"><Shared value={p.month.sales} /></td>
                <td className="px-3 py-3 text-right"><Shared value={p.month.profit} render={signedMoney} tone={profitTone(p.month.profit)} /></td>
                <td className="px-3 py-3"><DateTag>{activeLabel(p.last_active_at)}</DateTag></td>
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
                <p className="line-clamp-2 text-xs text-[var(--dp-text-label)]">@{p.handle} · active {activeLabel(p.last_active_at).toLowerCase()} · shares {sharesText(p.shares, p.paused).toLowerCase()}</p>
              </div>
              <ChevronRight className="mt-0.5 h-4 w-4 shrink-0 text-[var(--dp-text-label)]" aria-hidden="true" />
            </div>
            <dl className="grid grid-cols-3 gap-2">
              {[['Buys', p.month.buys], ['Sales', p.month.sales]].map(([label, value]) => (
                <div key={label} className="min-w-0">
                  <dt className="text-[10px] font-semibold uppercase tracking-wider text-[var(--dp-text-label)]">{label} · {month}</dt>
                  <dd className="mt-0.5 text-sm font-semibold text-[var(--dp-text-primary)]"><Shared value={value} /></dd>
                </div>
              ))}
              <div className="min-w-0">
                <dt className="text-[10px] font-semibold uppercase tracking-wider text-[var(--dp-text-label)]">Profit · {month}</dt>
                <dd className="mt-0.5 text-sm"><Shared value={p.month.profit} render={signedMoney} tone={profitTone(p.month.profit)} /></dd>
              </div>
            </dl>
          </Link>
        </article>
      ))}
    </div>
  );
}
