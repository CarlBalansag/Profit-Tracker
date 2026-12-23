import { dayLabel, money, signedMoney } from './friendsFormat';
import { DateTag, Shared } from './FriendBits';

const TAG = {
  buy: 'border-red-500/30 bg-[var(--dp-red-bg)] text-[var(--dp-red-text)]',
  sale: 'border-green-500/30 bg-[var(--dp-green-bg)] text-[var(--dp-green-text)]',
};
export const KindTag = ({ kind }) => (
  <span className={`inline-flex rounded-md border px-1.5 py-0.5 text-[10px] font-bold tracking-wider ${TAG[kind]}`}>{kind === 'sale' ? 'SALE' : 'BUY'}</span>
);
const profitTone = (value) => (Number(value) < 0 ? 'font-semibold text-[var(--dp-red-text)]' : 'font-semibold text-[var(--dp-green-text)]');

// One person's buys or sales: a table on wide screens, a card each on a phone.
export default function FriendItems({ items, kind, wide }) {
  const sales = kind === 'sales';
  if (wide) {
    return (
      <div className="overflow-x-auto rounded-xl border border-[color:var(--dp-border)] bg-[var(--dp-card-bg)]">
        <table className="w-full border-collapse text-left text-sm">
          <thead>
            <tr className="border-b border-[color:var(--dp-border)] text-[12px] font-semibold uppercase tracking-wider text-[var(--dp-text-label)]">
              <th className="px-4 py-3"><span className="sr-only">Type</span></th>
              <th className="px-3 py-3">Date</th>
              <th className="px-3 py-3">Item</th>
              <th className="px-3 py-3">{sales ? 'Sold on' : 'Bought at'}</th>
              <th className="px-3 py-3 text-right">Qty</th>
              <th className="px-3 py-3 text-right">Each</th>
              <th className="px-3 py-3 text-right">Total</th>
              {sales && <th className="py-3 pl-3 pr-4 text-right">Profit</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-[color:var(--dp-border)]">
            {items.map((item) => (
              <tr key={item.id}>
                <td className="px-4 py-3"><KindTag kind={item.kind} /></td>
                <td className="px-3 py-3"><DateTag>{dayLabel(item.date)}</DateTag></td>
                <td className="max-w-[22rem] px-3 py-3 font-medium text-[var(--dp-text-primary)]"><span className="line-clamp-2">{item.product_name}</span></td>
                <td className="px-3 py-3 text-[var(--dp-text-secondary)]">{item.where || '—'}</td>
                <td className="px-3 py-3 text-right tabular-nums text-[var(--dp-text-primary)]">{item.quantity}</td>
                <td className="px-3 py-3 text-right tabular-nums text-[var(--dp-text-secondary)]">{money(item.unit_price)}</td>
                <td className="px-3 py-3 text-right font-semibold tabular-nums text-[var(--dp-text-primary)]">{money(item.total)}</td>
                {sales && <td className="py-3 pl-3 pr-4 text-right"><Shared value={item.profit} render={signedMoney} tone={profitTone(item.profit)} /></td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
  return (
    <div className="space-y-2.5">
      {items.map((item) => (
        <article key={item.id} className="space-y-2 rounded-xl border border-[color:var(--dp-border)] bg-[var(--dp-card-bg)] p-3.5">
          <div className="flex flex-wrap items-center gap-2">
            <KindTag kind={item.kind} />
            <DateTag>{dayLabel(item.date)}</DateTag>
            {item.where && <span className="min-w-0 truncate text-xs text-[var(--dp-text-label)]">{sales ? 'on' : 'at'} {item.where}</span>}
          </div>
          <p className="line-clamp-2 font-semibold text-[var(--dp-text-primary)]">{item.product_name}</p>
          <dl className={`grid gap-2 ${sales ? 'grid-cols-3' : 'grid-cols-2'}`}>
            <div className="min-w-0">
              <dt className="text-[10px] font-semibold uppercase tracking-wider text-[var(--dp-text-label)]">Qty × each</dt>
              <dd className="mt-0.5 text-sm tabular-nums text-[var(--dp-text-primary)]">{item.quantity} × {money(item.unit_price)}</dd>
            </div>
            <div className="min-w-0">
              <dt className="text-[10px] font-semibold uppercase tracking-wider text-[var(--dp-text-label)]">Total</dt>
              <dd className="mt-0.5 text-sm font-semibold tabular-nums text-[var(--dp-text-primary)]">{money(item.total)}</dd>
            </div>
            {sales && (
              <div className="min-w-0">
                <dt className="text-[10px] font-semibold uppercase tracking-wider text-[var(--dp-text-label)]">Profit</dt>
                <dd className="mt-0.5 text-sm"><Shared value={item.profit} render={signedMoney} tone={profitTone(item.profit)} /></dd>
              </div>
            )}
          </dl>
        </article>
      ))}
    </div>
  );
}
