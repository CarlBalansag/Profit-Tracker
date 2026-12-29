import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { CircleCheck } from 'lucide-react';
import { toast } from 'sonner';
import { apiFetch, useInvalidate } from '../../hooks/useApi';
import { requireSuccessfulResponse } from '../../hooks/apiResponse';
import { toastWithUndo } from '../../utils/undoToast';
import { localToday } from '../../utils/returnWindow';
import { Panel } from '../Analytics/Motion';
import MarkPaidModal from '../UI/MarkPaidModal';

const usd = (value) => `${Number(value) < 0 ? '-' : ''}$${Math.abs(Number(value) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const day = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const many = (n, one, more) => `${n} ${n === 1 ? one : more}`;
const btn = 'page-btn page-btn-secondary !h-9 !px-3 !text-xs shrink-0';

// What each line is called, and what to say when it's opened.
const LINES = {
  paid_no_date: { title: (n) => many(n, 'paid sale has no payment date', 'paid sales have no payment date'), help: 'The payment date decides the tax year on the cash method. Use the day the money arrived.' },
  paid_no_amount: { title: (n) => many(n, 'paid sale has no amount received', 'paid sales have no amount received'), help: 'The totals here use the payout you expected. Add what you actually got.' },
  delivered_no_date: { title: (n) => many(n, 'delivered sale has no delivery date', 'delivered sales have no delivery date'), help: 'The delivery date decides when the item’s cost counts. Use the date on the tracking page.' },
  unreviewed_expenses: { title: (n) => many(n, 'expense to review', 'expenses to review'), help: 'They don’t count until you check them.' },
  duplicate_expenses: { title: (n) => many(n, 'possible duplicate expense', 'possible duplicate expenses'), help: 'Entered twice, or already counted from a sale. A shipping label can also be logged in two parts that add up to the one on the sale.' },
  unpaid: { title: (n, y, open) => `${many(n, 'sale', 'sales')} not paid ${open ? 'yet' : `on December 31, ${y}`}`, help: 'At the full price, before fees and labels. Sales paid, cancelled or returned after the year ended still show here as they stood.' },
  paid_later: { title: (n, y) => `${many(n, `${y} sale`, `${y} sales`)} paid after ${y}`, help: 'They count by sale date now. On the cash method they’d count the year the money arrived.' },
  earlier_paid: { title: (n, y) => `${many(n, 'sale', 'sales')} from an earlier year paid in ${y}`, help: 'They counted the year they sold. On the cash method they’d count this year.' },
  inventory: { title: (n, y, open) => `${many(n, 'unit', 'units')} in stock ${open ? 'now' : `at the end of ${y}`}`, help: 'What unsold items cost you. It’s taken off the cost of goods sold until they sell.' },
  preorders: { title: (n, y, open) => `${many(n, 'preorder', 'preorders')} still waiting ${open ? 'now' : 'at the end of the year'}`, help: 'Bought but not received. Their cost is part of your stock.' },
};
const FIX = ['paid_no_date', 'paid_no_amount', 'delivered_no_date', 'unreviewed_expenses', 'duplicate_expenses'];

function detailOf(r) {
  const parts = [];
  if (r.sold) parts.push(`sold ${day(r.sold)}`);
  if (r.bought) parts.push(`bought ${day(r.bought)}`);
  if (r.paid) parts.push(`paid ${day(r.paid)}`);
  if (r.units) parts.push(many(r.units, 'unit', 'units'));
  if (r.duplicate_of) parts.push(`same as “${r.duplicate_of}”`);
  return parts.join(' · ');
}

function DeliveryDate({ record, onSaved }) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState('');
  const [saving, setSaving] = useState(false);
  const save = async (e) => {
    e.preventDefault();
    if (!value || saving) return;
    setSaving(true);
    try {
      const res = await requireSuccessfulResponse(await apiFetch(`/api/sales/${record.sale_id}?today=${localToday()}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ delivered_at: value }) }));
      const { activity_id: activityId } = await res.json();
      toastWithUndo('Delivery date saved.', activityId, onSaved);
      onSaved();
    } catch (err) { toast.error(err.message || 'Could not save. Try again.'); }
    finally { setSaving(false); }
  };
  if (!open) return <button type="button" onClick={() => setOpen(true)} aria-label={`Add delivery date for ${record.name}`} className={btn}>Add date</button>;
  return <form onSubmit={save} className="flex flex-wrap items-center gap-2">
    <input type="date" aria-label={`Delivery date for ${record.name}`} value={value} min={record.sold} max={localToday()} onChange={(e) => setValue(e.target.value)} autoFocus
      className="rounded-lg border border-[color:var(--dp-border)] bg-[var(--dp-card-bg)] px-2 py-1.5 text-sm text-[var(--dp-text-primary)]" />
    <button type="submit" disabled={!value || saving} className="page-btn page-btn-primary !h-9 !px-3 !text-xs">{saving ? 'Saving…' : 'Save'}</button>
  </form>;
}

function Line({ line, year, open, onPay, onSaved, onShow }) {
  const text = LINES[line.key];
  const isExpense = line.key === 'unreviewed_expenses' || line.key === 'duplicate_expenses';
  return (
    <details>
      <summary className="cursor-pointer text-sm font-medium text-[var(--dp-text-primary)]">
        {text.title(line.count, year, open)} <span className="whitespace-nowrap font-normal tabular-nums text-[var(--dp-text-secondary)]">({usd(line.amount)})</span>
        {line.uncertain > 0 && <span className="block pl-4 text-xs font-normal text-[var(--dp-warning-text)]">{many(line.uncertain, 'more sale', 'more sales')} can&apos;t be told from the dates recorded</span>}
      </summary>
      <p className="mt-2 max-w-prose text-xs text-[var(--dp-text-muted)]">{text.help}{line.start !== undefined && ` Stock on January 1: ${usd(line.start)}.`}</p>
      {isExpense && <button type="button" onClick={() => onShow(line.key === 'unreviewed_expenses' ? 'pending' : 'duplicates')} className={`${btn} mt-3`}>Open on the Worksheet</button>}
      <ul className="mt-2 divide-y divide-[color:var(--dp-border)]">
        {line.records.map((r) => (
          <li key={r.sale_id || r.expense_id || r.inventory_id} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:gap-4">
            <div className="min-w-0 flex-1">
              {r.inventory_id
                ? <Link to="/transactions" state={{ openTransaction: { inventoryId: r.inventory_id, saleId: r.sale_id } }} className="line-clamp-2 break-words text-sm text-[var(--dp-text-primary)] underline">{r.name}</Link>
                : <p className="line-clamp-2 break-words text-sm text-[var(--dp-text-primary)]">{r.name}</p>}
              <p className="mt-0.5 break-words text-xs text-[var(--dp-text-muted)]">{detailOf(r)}</p>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 sm:justify-end">
              <span className="text-sm tabular-nums text-[var(--dp-text-primary)]">{usd(r.amount)}</span>
              {(line.key === 'paid_no_date' || line.key === 'paid_no_amount') && <button type="button" onClick={() => onPay(r)} aria-label={`Add payment for ${r.name}`} className={btn}>Add payment</button>}
              {line.key === 'delivered_no_date' && <DeliveryDate record={r} onSaved={onSaved} />}
            </div>
          </li>
        ))}
      </ul>
    </details>
  );
}

/**
 * What to look at before a tax year is final, as of its December 31 (or today
 * while it's still running). onShow(filter) opens those expenses on the
 * Worksheet; onChanged runs after a fix, so the worksheet reloads too.
 */
export function YearEndCheck({ year, onShow, onChanged }) {
  const [result, setResult] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const [paying, setPaying] = useState(null);
  const [busy, setBusy] = useState(false);
  const invalidate = useInvalidate();

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const data = await (await requireSuccessfulResponse(await apiFetch(`/api/schedule-c/year-end?year=${year}&today=${localToday()}`))).json();
        if (active) setResult({ data });
      } catch (err) { if (active) setResult({ error: err.message || 'Could not load the year-end check.' }); }
    })();
    return () => { active = false; };
  }, [year, attempt]);

  const reload = () => setAttempt((n) => n + 1);
  const saved = useCallback(() => {
    reload(); onChanged?.();
    invalidate.inventory(); invalidate.sales(); invalidate.dashboard(); invalidate.todos();
  }, [onChanged, invalidate]);
  const pay = async ({ paid_date: date, amount, reference }) => {
    setBusy(true);
    try {
      await requireSuccessfulResponse(await apiFetch('/api/sales/mark-paid-batch', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sale_ids: [paying.sale_id], payout_date: date, payout_amount: amount, payout_reference: reference || undefined }) }));
      toast.success('Payment saved. Undo it from Activity.');
      setPaying(null); saved();
    } catch (err) { toast.error(err.message || 'Could not save. Try again.'); }
    finally { setBusy(false); }
  };

  if (!result) return <p role="status" className="text-sm text-[var(--dp-text-muted)]">Loading the year-end check…</p>;
  if (result.error) return <div className="card p-5"><p role="alert" className="text-sm text-[var(--dp-red-text)]">{result.error}</p><button type="button" onClick={() => { setResult(null); reload(); }} className="page-btn page-btn-secondary mt-3">Retry</button></div>;
  const { data } = result;
  if (data.state === 'future') return <Panel title="Year-end check"><p className="text-sm text-[var(--dp-text-secondary)]">{year} hasn&apos;t started yet, so there&apos;s nothing to check.</p></Panel>;

  const open = data.state === 'open';
  const showing = data.lines.filter((l) => l.count > 0 || l.uncertain > 0);
  const fix = showing.filter((l) => FIX.includes(l.key));
  const rest = showing.filter((l) => !FIX.includes(l.key));
  const list = (lines) => <div className="sc-rows">{lines.map((l) => <Line key={l.key} line={l} year={year} open={open} onPay={setPaying} onSaved={saved} onShow={onShow} />)}</div>;

  return <div className="space-y-6">
    <p className="text-sm text-[var(--dp-text-secondary)]">{open ? `${year} so far, as of ${day(data.as_of)}. After December 31 this shows how the year ended.` : `Everything as it stood at the end of ${day(data.as_of)}, even if it changed later.`}</p>
    <Panel title="To fix" sub="Missing details that can change your numbers. One sale can be on more than one line.">
      {fix.length ? list(fix) : <p className="flex items-center gap-2 text-sm text-[var(--dp-text-secondary)]"><CircleCheck size={16} className="text-[var(--dp-green-text)]" aria-hidden="true" /> Nothing to fix.</p>}
    </Panel>
    <Panel title={open ? 'Where the year stands' : 'How the year ended'} sub="Nothing to fix here. These are the sales and stock near the edge of the year.">
      {rest.length ? list(rest) : <p className="text-sm text-[var(--dp-text-secondary)]">No unpaid sales, stock or preorders.</p>}
    </Panel>
    <p className="max-w-prose text-xs text-[var(--dp-text-muted)]">Not checked here yet: money you could have withdrawn but didn&apos;t, checks not deposited, payments without a sale, refunds a store still owes you, and card rewards not posted yet.</p>
    {paying && <MarkPaidModal open expected={paying.amount} initialDate={paying.paid || ''} title="Add payment" note={paying.name} busy={busy} onSubmit={pay} onClose={() => setPaying(null)} />}
  </div>;
}
