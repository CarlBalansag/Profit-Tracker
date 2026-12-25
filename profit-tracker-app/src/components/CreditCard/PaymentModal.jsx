import React, { useState } from 'react';
import { toast } from 'sonner';
import { useQueryClient } from '@tanstack/react-query';
import { refreshCardBills, useCardBillMutations, usePaymentMethods } from '../../hooks/useApi';
import { localToday } from '../../utils/returnWindow';
import { toastWithUndo } from '../../utils/undoToast';
import { ALLOCATIONS, day } from '../../utils/cardBills';
import BillDialog, { FIELD, LABEL, Optional } from './BillDialog';
import { money } from './format';

const cents = (value) => Math.round(value * 100) / 100;

export default function PaymentModal({ bill, cardName, onClose }) {
  const qc = useQueryClient();
  const { pay } = useCardBillMutations();
  const { data: methods = [] } = usePaymentMethods();
  const [form, setForm] = useState({ amount: '', date: localToday(), paid_from_account: '', allocation: '', external_id: '', notes: '' });
  const [error, setError] = useState('');
  const set = (field) => (event) => setForm((f) => ({ ...f, [field]: event.target.value }));

  // The reselling share also says what the payment is for. It is the whole
  // amount that clears it, cashback used for losses included.
  const fills = [
    ['Remaining due', bill.remaining_due],
    ['Reselling share', bill.reselling_to_settle ?? bill.reselling_remaining, 'reselling'],
    ['Minimum due', bill.status === 'paid' ? null : bill.minimum_due],
  ].filter(([, value]) => value > 0);
  const fill = (value, allocation) => setForm((f) => ({ ...f, amount: value.toFixed(2), allocation: allocation ?? f.allocation }));
  const amount = Number(form.amount);
  // A bill marked paid by hand may have payments still to be written down.
  const over = bill.remaining_due === null || (bill.status === 'paid' && bill.remaining_due > 0) ? 0 : cents(amount - Math.max(0, bill.remaining_due));

  const save = async () => {
    if (!(amount >= 0.01)) { setError('Enter an amount above $0.'); return; }
    if (cents(amount) !== amount) { setError('Use no more than 2 decimal places.'); return; }
    if (!form.date) { setError('Pick the day it was paid.'); return; }
    if (form.date > localToday()) { setError('That date is in the future. Record a payment once it was made.'); return; }
    setError('');
    try {
      const saved = await pay.mutateAsync({
        payment_method_id: bill.payment_method_id, due_date: bill.due_date, amount, date: form.date,
        paid_from_account: form.paid_from_account.trim() || null, allocation: form.allocation || null,
        external_id: form.external_id.trim() || null, notes: form.notes.trim() || null,
      });
      if (saved.already_recorded) toast.info('That bank transaction was already recorded. Nothing was added.');
      else toastWithUndo(saved.bill.status === 'paid' ? `${cardName} is paid.` : `Recorded ${money(amount)}.`, saved.activity_id, () => refreshCardBills(qc));
      onClose();
    } catch (err) {
      setError(err.message || 'Could not save the payment.');
    }
  };

  return (
    <BillDialog title="Record payment" subtitle={[cardName, bill.due_date && `due ${day(bill.due_date)}`].filter(Boolean).join(' · ')} error={error} pending={pay.isPending} saveLabel="Record payment" onSave={save} onClose={onClose}>
      <div>
        <label htmlFor="pay-amount" className={LABEL}>Amount</label>
        <div className="relative">
          <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-[var(--dp-text-muted)]">$</span>
          <input id="pay-amount" type="number" inputMode="decimal" step="0.01" min="0.01" placeholder="0.00" value={form.amount} onChange={set('amount')} className={`${FIELD} pl-7 tabular-nums`} />
        </div>
        {fills.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-2" role="group" aria-label="Fill in an amount">
            {fills.map(([label, value, allocation]) => <button key={label} type="button" className="page-btn page-btn-secondary page-btn-sm" onClick={() => fill(value, allocation)}>{label} {money(value)}</button>)}
          </div>
        )}
        {over > 0 && <p className="mt-2 text-xs text-[var(--dp-text-secondary)]">{money(over)} more than what is left. The rest will show as a credit.</p>}
      </div>
      <div className="grid grid-cols-1 gap-4 min-[400px]:grid-cols-2">
        <div>
          <label htmlFor="pay-date" className={LABEL}>Date paid</label>
          <input id="pay-date" type="date" max={localToday()} value={form.date} onChange={set('date')} className={FIELD} />
        </div>
        <div>
          <label htmlFor="pay-for" className={LABEL}>What it covered</label>
          <select id="pay-for" value={form.allocation} onChange={set('allocation')} className={FIELD}>
            <option value="">Not said</option>
            {Object.entries(ALLOCATIONS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </div>
      </div>
      <div>
        <label htmlFor="pay-from" className={LABEL}>Paid from <Optional /></label>
        <input id="pay-from" type="text" list="pay-from-accounts" maxLength={200} placeholder="e.g. Checking" value={form.paid_from_account} onChange={set('paid_from_account')} className={FIELD} />
        <datalist id="pay-from-accounts">{methods.filter((m) => m.type !== 'Credit').map((m) => <option key={m.id} value={m.name} />)}</datalist>
      </div>
      <div>
        <label htmlFor="pay-ref" className={LABEL}>Bank transaction ID <Optional /></label>
        <input id="pay-ref" type="text" maxLength={200} value={form.external_id} onChange={set('external_id')} className={FIELD} />
      </div>
      <div>
        <label htmlFor="pay-notes" className={LABEL}>Notes <Optional /></label>
        <textarea id="pay-notes" rows={2} maxLength={1000} value={form.notes} onChange={set('notes')} className={`${FIELD} resize-none`} />
      </div>
    </BillDialog>
  );
}
