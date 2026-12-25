// One card's bills in its details: what is paid and left, the reselling and
// personal parts, the payments, and the two things to do about it.
import React, { useState } from 'react';
import { ChevronDown, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { useQueryClient } from '@tanstack/react-query';
import { refreshCardBills, useCardBillMutations } from '../../hooks/useApi';
import { toastWithUndo } from '../../utils/undoToast';
import { ALLOCATIONS, barParts, billPill, cycleText, day, progressText } from '../../utils/cardBills';
import { balanceText, money } from './format';
import PaymentModal from './PaymentModal';
import StatementModal from './StatementModal';

export function BillPill({ bill }) {
  const pill = billPill(bill);
  return pill && <span className={`cc-chip ${pill.tone === 'none' ? 'cc-chip-none' : `cc-tone-${pill.tone}`}`}>{pill.label}</span>;
}

function Payments({ bill, cardName }) {
  const qc = useQueryClient();
  const { remove } = useCardBillMutations();
  const [open, setOpen] = useState(false);
  const { payments } = bill;
  if (!payments.length) return null;
  const listId = `payments-${bill.payment_method_id}-${bill.due_date}`;
  const removePayment = async (payment) => {
    try {
      const { activity_id } = await remove.mutateAsync(payment.id);
      toastWithUndo(`Removed the ${money(payment.amount)} payment.`, activity_id, () => refreshCardBills(qc));
    } catch (err) {
      toast.error(`Could not remove it: ${err.message}`);
    }
  };
  return (
    <div className="cc-payments">
      <button type="button" className="cc-payments-toggle" aria-expanded={open} aria-controls={listId} onClick={() => setOpen((v) => !v)}>
        <ChevronDown size={15} className="cc-chev" aria-hidden="true" /> {payments.length} payment{payments.length === 1 ? '' : 's'}
      </button>
      {open && (
        <ul id={listId}>
          {payments.map((p) => (
            <li key={p.id}>
              <div>
                <p><b>{money(p.amount)}</b> <span>{day(p.date)}</span> <span className="cc-chip cc-chip-none">{ALLOCATIONS[p.allocation] || 'Not said'}</span></p>
                {p.in_statement_balance && <small>Made before the statement closed, so already in its balance</small>}
                {(p.paid_from_account || p.external_id) && <small>{[p.paid_from_account && `from ${p.paid_from_account}`, p.external_id && `ref ${p.external_id}`].filter(Boolean).join(' · ')}</small>}
                {p.notes && <small>{p.notes}</small>}
              </div>
              <button type="button" className="page-btn page-btn-secondary page-btn-icon" disabled={remove.isPending} title="Remove payment" aria-label={`Remove the ${money(p.amount)} payment on ${cardName} from ${day(p.date)}`} onClick={() => removePayment(p)}><Trash2 size={14} aria-hidden="true" /></button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Bill({ bill, card }) {
  const [dialog, setDialog] = useState(null);
  const close = () => setDialog(null);
  const progress = progressText(bill);
  const parts = barParts(bill);
  const unconfigured = bill.status === 'unconfigured';
  const known = bill.statement_balance !== null;
  const facts = [
    known && ['Statement', balanceText(bill.statement_balance)],
    bill.reselling_net_to_pay !== null && ['Reselling part', money(bill.reselling_net_to_pay), `${money(bill.reselling_remaining)} left`],
    bill.reselling_moved_on > 0 && ['On the next statement', money(bill.reselling_moved_on), 'reselling charges this one didn\'t hold'],
    bill.paid_before_close > 0 && ['Paid before it closed', money(bill.paid_before_close), 'already in the statement'],
    bill.personal_remainder !== null && bill.statement_balance > 0 && ['Personal part', money(bill.personal_remainder)],
    bill.minimum_due !== null && ['Minimum due', money(bill.minimum_due)],
  ].filter(Boolean);
  return (
    <div className="cc-bill">
      <div className="cc-bill-head">
        <p>{unconfigured ? 'No closing or due day set' : cycleText(bill)}</p>
        <BillPill bill={bill} />
      </div>
      {!known && !unconfigured && <p className="cc-quiet">Statement not set — showing Reselling Net to Pay only.</p>}
      {unconfigured && <p className="cc-quiet">Add the days this card closes and is due to track its bills.</p>}
      {progress && <p className={`cc-bill-progress ${bill.status === 'paid' ? 'cc-green' : ''}`}>{progress}</p>}
      {bill.statement_balance > 0 && (
        <>
          <div className="cc-paybar" role="img" aria-label={`${progress}${parts.length ? `: ${parts.map((p) => `${p.label} ${money(p.amount)}`).join(', ')}` : ''}`}>
            {parts.map((p) => <span key={p.key} className={`cc-pay-${p.key}`} title={`${p.label} ${money(p.amount)}`} style={{ width: `${p.width}%` }} />)}
          </div>
          {parts.length > 0 && <ul className="cc-paykey" aria-hidden="true">{parts.map((p) => <li key={p.key}><i className={`cc-pay-${p.key}`} />{p.label} {money(p.amount)}</li>)}</ul>}
        </>
      )}
      {facts.length > 0 && <dl className="cc-facts">{facts.map(([label, value, hint]) => <div className="cc-fact" key={label}><dt>{label}</dt><dd>{value}{hint && <small>{hint}</small>}</dd></div>)}</dl>}
      {bill.notes && <p className="cc-quiet">{bill.notes}</p>}
      <div className="cc-actions">
        {!unconfigured && <button type="button" className={`page-btn ${bill.status === 'paid' ? 'page-btn-secondary' : 'page-btn-primary'}`} onClick={() => setDialog('pay')}><Plus size={14} aria-hidden="true" /> Record payment</button>}
        <button type="button" className={`page-btn ${unconfigured ? 'page-btn-primary' : 'page-btn-secondary'}`} onClick={() => setDialog('statement')}>{unconfigured ? 'Set up billing days' : known ? 'Edit statement' : 'Set statement'}</button>
      </div>
      <Payments bill={bill} cardName={card.name} />
      {dialog === 'pay' && <PaymentModal bill={bill} cardName={card.name} onClose={close} />}
      {dialog === 'statement' && <StatementModal bill={bill} card={card} onClose={close} />}
    </div>
  );
}

export default function BillPanel({ card }) {
  if (!card.bills?.length) return null;
  return (
    <section aria-label={`${card.name} bills`} className="cc-billpanel">
      <h3>{card.bills.length === 1 ? 'Bill' : 'Bills'}</h3>
      {card.bills.map((bill) => <Bill key={bill.due_date || 'none'} bill={bill} card={card} />)}
    </section>
  );
}
