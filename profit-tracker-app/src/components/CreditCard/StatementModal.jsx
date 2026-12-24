import React, { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { refreshCardBills, useCardBillMutations } from '../../hooks/useApi';
import { nextDueDate } from '../../utils/cardDueDates';
import { localToday } from '../../utils/returnWindow';
import { toastWithUndo } from '../../utils/undoToast';
import BillDialog, { FIELD, LABEL, Optional } from './BillDialog';

const text = (value) => (value === null || value === undefined ? '' : String(value));
const number = (value) => (value === '' ? null : Number(value));
const twoDecimals = (value) => value === null || Math.abs(Math.round(value * 100) - value * 100) < 1e-6;
const validDay = (value) => value === null || (Number.isInteger(value) && value >= 1 && value <= 31);
// The date `day` falls on in the month of `date` (its last day in a short month).
const sameMonth = (date, day) => {
  const [y, m] = date.split('-').map(Number);
  return localToday(new Date(y, m - 1, Math.min(day, new Date(y, m, 0).getDate())));
};
// The last time `day` came around before `date`.
const lastBefore = (date, day) => {
  const [y, m] = date.split('-').map(Number);
  const same = sameMonth(date, day);
  return same < date ? same : sameMonth(localToday(new Date(y, m - 2, 1)), day);
};

// What the statement says, and the days the card closes and is due every month.
export default function StatementModal({ bill, card, onClose }) {
  const qc = useQueryClient();
  const { setBill } = useCardBillMutations();
  const started = {
    statement_balance: text(bill.statement_balance), minimum_due: text(bill.minimum_due),
    statement_close_date: text(bill.statement_close_date), due_date: text(bill.due_date), notes: text(bill.notes),
    statement_close_day: text(card.closeDay), due_day: text(card.dueDay),
  };
  const [form, setForm] = useState(started);
  const [error, setError] = useState('');
  const set = (field) => (event) => setForm((f) => ({ ...f, [field]: event.target.value }));
  // The dates follow the days: a new due day moves this bill's date, and the
  // closing date is the last closing day before it until one is picked.
  const [closePicked, setClosePicked] = useState(false);
  const follow = (next) => {
    const day = number(next.statement_close_day);
    return closePicked || !next.due_date || !day || !validDay(day) || (next.due_date === started.due_date && next.statement_close_day === started.statement_close_day)
      ? { ...next, statement_close_date: closePicked ? next.statement_close_date : started.statement_close_date } : { ...next, statement_close_date: lastBefore(next.due_date, day) };
  };
  const setCloseDay = ({ target }) => setForm((f) => follow({ ...f, statement_close_day: target.value }));
  const setDueDay = ({ target }) => setForm((f) => {
    const day = number(target.value);
    // Always from the date it opened with, so typing 2, 28, 23 can't walk the
    // bill back a month.
    if (target.value === started.due_day) return follow({ ...f, due_day: target.value, due_date: started.due_date });
    if (!day || !validDay(day)) return { ...f, due_day: target.value };
    const next = localToday(nextDueDate(day));
    const same = started.due_date && sameMonth(started.due_date, day);
    return follow({ ...f, due_day: target.value, due_date: same && same < next ? same : next });
  });
  const changed = (field) => form[field] !== started[field];
  // Something is saved under this due date, so a new date moves it.
  const onRecord = bill.payments.length > 0 || bill.statement_balance !== null || bill.minimum_due !== null || Boolean(bill.notes);

  const save = async () => {
    const balance = number(form.statement_balance);
    const minimum = number(form.minimum_due);
    const closeDay = number(form.statement_close_day);
    const dueDay = number(form.due_day);
    if (!twoDecimals(balance) || !twoDecimals(minimum)) { setError('Use no more than 2 decimal places.'); return; }
    if (minimum < 0) { setError('The minimum due can\'t be below $0.'); return; }
    if (!validDay(closeDay) || !validDay(dueDay)) { setError('Use a day from 1 to 31.'); return; }
    const data = {};
    if (changed('statement_balance')) data.statement_balance = balance;
    if (changed('minimum_due')) data.minimum_due = minimum;
    if (changed('notes')) data.notes = form.notes.trim() || null;
    if (closePicked && changed('statement_close_date')) data.statement_close_date = form.statement_close_date || null;
    // The date followed the days: that replaces one saved on this bill.
    else if (changed('statement_close_date') && onRecord) data.statement_close_date = null;
    const forBill = Object.keys(data).length > 0;
    if (changed('statement_close_day')) data.statement_close_day = closeDay;
    if (changed('due_day')) data.due_day = dueDay;
    if (onRecord && changed('due_date')) data.from_due_date = bill.due_date;
    if (!Object.keys(data).length) {
      if (changed('due_date')) setError('To change when this card is due, change the due day.');
      else onClose();
      return;
    }
    if (!form.due_date && (forBill || data.from_due_date)) { setError('Pick the due date.'); return; }
    if (data.statement_close_date && data.statement_close_date >= form.due_date) { setError('A statement closes before it is due.'); return; }
    if (form.due_date) data.due_date = form.due_date;
    setError('');
    try {
      const { activity_id } = await setBill.mutateAsync({ payment_method_id: card.id, ...data });
      toastWithUndo('Statement saved.', activity_id, () => refreshCardBills(qc));
      onClose();
    } catch (err) {
      setError(err.message || 'Could not save the statement.');
    }
  };

  const moneyField = (id, field, label, hint) => (
    <div>
      <label htmlFor={id} className={LABEL}>{label}</label>
      <div className="relative">
        <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-[var(--dp-text-muted)]">$</span>
        <input id={id} type="number" step="0.01" placeholder="0.00" value={form[field]} onChange={set(field)} className={`${FIELD} pl-7 tabular-nums`} aria-describedby={hint ? `${id}-hint` : undefined} />
      </div>
      {hint && <p id={`${id}-hint`} className="mt-1.5 text-xs text-[var(--dp-text-muted)]">{hint}</p>}
    </div>
  );
  return (
    <BillDialog title="Statement" subtitle={card.name} error={error} pending={setBill.isPending} saveLabel="Save" onSave={save} onClose={onClose}>
      {moneyField('bill-balance', 'statement_balance', 'Statement balance', '0 when nothing is owed, or a minus amount for a credit.')}
      {moneyField('bill-minimum', 'minimum_due', <>Minimum due <Optional /></>)}
      <div className="grid grid-cols-1 gap-4 min-[400px]:grid-cols-2">
        <div>
          <label htmlFor="bill-close" className={LABEL}>Closes</label>
          <input id="bill-close" type="date" value={form.statement_close_date} onChange={(e) => { setClosePicked(true); set('statement_close_date')(e); }} className={FIELD} />
        </div>
        <div>
          <label htmlFor="bill-due" className={LABEL}>Due</label>
          <input id="bill-due" type="date" value={form.due_date} onChange={({ target }) => setForm((f) => follow({ ...f, due_date: target.value }))} className={FIELD} />
        </div>
      </div>
      <fieldset className="rounded-lg border border-[color:var(--dp-border)] p-3">
        <legend className="px-1 text-xs font-medium text-[var(--dp-text-secondary)]">Every month</legend>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label htmlFor="bill-close-day" className={LABEL}>Closing day</label>
            <input id="bill-close-day" type="number" inputMode="numeric" min="1" max="31" step="1" placeholder="1–31" value={form.statement_close_day} onChange={setCloseDay} className={FIELD} />
          </div>
          <div>
            <label htmlFor="bill-due-day" className={LABEL}>Due day</label>
            <input id="bill-due-day" type="number" inputMode="numeric" min="1" max="31" step="1" placeholder="1–31" value={form.due_day} onChange={setDueDay} className={FIELD} />
          </div>
        </div>
        <p className="mt-2 text-xs text-[var(--dp-text-muted)]">Days 29 to 31 mean the last day of a shorter month.</p>
      </fieldset>
      <div>
        <label htmlFor="bill-notes" className={LABEL}>Notes <Optional /></label>
        <textarea id="bill-notes" rows={2} maxLength={1000} value={form.notes} onChange={set('notes')} className={`${FIELD} resize-none`} />
      </div>
    </BillDialog>
  );
}
