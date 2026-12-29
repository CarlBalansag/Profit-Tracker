import { Panel } from '../Analytics/Motion';
import { Pill } from './Tile';

const usd = (value) => {
  const n = Number(value) || 0;
  const text = `$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return n < 0 ? `-${text}` : text;
};
const sales = (n) => `${n} ${n === 1 ? 'sale' : 'sales'}`;

const NAMES = {
  sale_date: 'By sale date',
  accrual_delivery: 'Accrual, by delivery',
  cash_delivery: 'Cash, cost on delivery',
  cash_with_payment: 'Cash, cost with payment',
};

// One sentence on what counts in a different year than it does now.
function whatMoves(m, year) {
  if (m.key === 'sale_date') return 'Sales and their cost count the day you sold. Every other number on this page uses this.';
  const out = m.moved_out.count ? `${sales(m.moved_out.count)} (${usd(m.moved_out.amount)}) ${m.moved_out.count === 1 ? 'leaves' : 'leave'} ${year}` : '';
  const into = m.moved_in.count ? `${sales(m.moved_in.count)} (${usd(m.moved_in.amount)}) from another year ${m.moved_in.count === 1 ? 'joins' : 'join'} it` : '';
  const moved = [out, into].filter(Boolean).join(' and ');
  if (m.key === 'accrual_delivery') return moved ? `${moved}, because sales and their cost count the day the buyer got the item.` : `Nothing moves: everything sold in ${year} was delivered in ${year}.`;
  if (m.key === 'cash_delivery') return moved ? `${moved}, because sales count the day you were paid. The cost still counts once the item is delivered.` : `Nothing moves: everything sold in ${year} was paid in ${year}.`;
  return moved ? `${moved}, and their cost moves with them.` : 'Nothing moves.';
}

/** The year's profit under each accounting method, side by side. Read-only. */
export function TaxMethods({ data, onShowCheck }) {
  if (!data?.methods?.length) return null;
  const uncertain = Math.max(...data.methods.map((m) => m.uncertain.count));
  return (
    <Panel title={`${data.year} profit by tax method`}
      sub="When a sale counts depends on your accounting method. This only compares them: nothing on this page changes. Confirm yours with a tax preparer before you file.">
      <ul className="grid gap-3 sm:grid-cols-2">
        {data.methods.map((m) => {
          const loss = Number(m.profit) < 0;
          const now = m.key === data.current;
          return (
            <li key={m.key} className={`min-w-0 rounded-xl border p-4 ${now ? 'border-[color:var(--accent)]' : 'border-[color:var(--dp-border)]'}`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-sm font-medium text-[var(--dp-text-primary)]">{NAMES[m.key] || m.key}</h4>
                {now && <Pill tone="accent">Used now</Pill>}
                {m.key === 'cash_with_payment' && <Pill tone="warn">Comparison only</Pill>}
              </div>
              <p className={`mt-2 text-xl font-bold tabular-nums ${loss ? 'text-[var(--dp-red-text)]' : 'text-[var(--dp-text-primary)]'}`}>{usd(m.profit)}<span className="sr-only"> {loss ? 'loss' : 'profit'}</span></p>
              <p className="mt-1 text-xs leading-snug text-[var(--dp-text-secondary)]">{whatMoves(m, data.year)}</p>
              {m.key === 'cash_with_payment' && <p className="mt-1 text-xs leading-snug text-[var(--dp-text-muted)]">We found no IRS rule that lets the cost wait for the payment.</p>}
              {m.if_all_arrive && <p className="mt-1 text-xs leading-snug text-[var(--dp-text-muted)]">
                {m.if_all_arrive.count === 1 ? 'If the sale still on its way arrives' : `If the ${sales(m.if_all_arrive.count)} still on their way arrive`} by Dec 31: <span className="tabular-nums">{usd(m.if_all_arrive.profit)}</span></p>}
              {m.key.startsWith('cash_') && Number(m.short) > 0 && <p className="mt-1 text-xs leading-snug text-[var(--dp-warning-text)]">
                Buyers paid {usd(m.short)} short on these sales. It isn&apos;t taken off here, so this profit is too high by that much.</p>}
              <p className="mt-2 text-xs tabular-nums text-[var(--dp-text-muted)]">Sales {usd(m.receipts)} · Cost {usd(m.cogs)} · Expenses {usd(m.expenses)}{Number(m.returns) ? ` · Refunds ${usd(m.returns)}` : ''}</p>
            </li>
          );
        })}
      </ul>
      {uncertain > 0 && <p className="mt-3 text-xs text-[var(--dp-warning-text)]">
        {sales(uncertain)} {uncertain === 1 ? 'is' : 'are'} left out of at least one total: the dates recorded don&apos;t say which year {uncertain === 1 ? 'it belongs' : 'they belong'} to. <button type="button" onClick={onShowCheck} className="underline">See the Year-end check</button></p>}
    </Panel>
  );
}
