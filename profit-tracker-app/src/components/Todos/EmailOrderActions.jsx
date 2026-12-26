import React, { lazy, Suspense, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ClipboardPen, Plus, Receipt, UserRound, X } from 'lucide-react';
import { toast } from 'sonner';
import { apiFetch, useEmailOrderMutations, useEmailRuleMutations } from '../../hooks/useApi';
import { reloadForUpdate } from '../../utils/reloadForUpdate';

// The cash-out Log Purchase window lives with the Cash-out page; it is only
// loaded when an order going to a cash-out is opened.
const CashoutLogPurchase = lazy(() => import('../../pages/Cashout').then((m) => ({ default: m.LogPurchaseModal }), reloadForUpdate));

// "Log purchase" on a New Amazon Purchase To-Do: the order's details, filled in.
// An order shipping to a cash-out (entry.email_order.cashout_connection_id)
// opens the cash-out Log Purchase window; any other goes to Add Transaction.
async function openLogPurchase({ orderId, navigate, openCashout }) {
  const res = await apiFetch(`/api/email/orders/${orderId}/prefill`);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(body.error || 'Could not open this order.'), { status: res.status });
  if (body.cashout_connection_id) {
    openCashout(body);
    return;
  }
  navigate('/add-transaction', { state: { emailPrefill: body } });
}

// A store order with no matching purchase, answered on its To-Do: add it as a
// purchase, or set it aside as personal ("Not business" in Settings > Email,
// where it can be brought back). A receipt from a store kept as an expense:
// add the expense, or skip it.
export default function EmailOrderActions({ entry }) {
  const { addPurchase, addExpense } = useEmailRuleMutations();
  const { dismiss, refresh } = useEmailOrderMutations();
  const navigate = useNavigate();
  const [opening, setOpening] = useState(false);
  const [cashoutOrder, setCashoutOrder] = useState(null);
  const busy = addPurchase.isPending || addExpense.isPending || dismiss.isPending || opening;
  const id = entry.email_order.id;
  const run = async (fn, done) => {
    try {
      await fn();
      toast.success(done);
    } catch (err) {
      toast.error(err.message);
    }
  };
  if (entry.email_order.kind === 'expense') {
    return (
      <>
        <button type="button" disabled={busy} onClick={() => run(() => addExpense.mutateAsync(id), 'Added as an expense')} className="page-btn page-btn-primary !h-9 !px-3 !text-xs">
          <Receipt className="h-3.5 w-3.5" aria-hidden="true" /><span aria-hidden="true">Add expense</span><span className="sr-only">Add expense: {entry.title}</span>
        </button>
        <button type="button" disabled={busy} onClick={() => run(() => dismiss.mutateAsync({ id }), 'Skipped')} className="page-btn page-btn-secondary !h-9 !px-3 !text-xs">
          <X className="h-3.5 w-3.5" aria-hidden="true" /><span aria-hidden="true">Skip</span><span className="sr-only">Skip: {entry.title}</span>
        </button>
      </>
    );
  }
  if (entry.email_order.merchant === 'amazon') {
    const log = async () => {
      setOpening(true);
      try {
        await openLogPurchase({ orderId: id, navigate, openCashout: setCashoutOrder });
      } catch (err) {
        if (err.status === 409) {
          // Logged already (another tab, or the To-Do list is stale): drop the item.
          toast.info('Already logged.');
          refresh?.();
        } else toast.error(err.message);
      }
      setOpening(false);
    };
    return (
      <>
        {cashoutOrder && (
          <Suspense fallback={null}>
            <CashoutLogPurchase emailOrder={cashoutOrder} onClose={() => setCashoutOrder(null)} />
          </Suspense>
        )}
        <button type="button" disabled={busy} onClick={log} className="page-btn page-btn-primary !h-9 !px-3 !text-xs">
          <ClipboardPen className="h-3.5 w-3.5" aria-hidden="true" /><span aria-hidden="true">Log purchase</span><span className="sr-only">Log purchase: {entry.title}</span>
        </button>
        <button type="button" disabled={busy} onClick={() => run(() => dismiss.mutateAsync({ id }), 'Set aside as personal')} className="page-btn page-btn-secondary !h-9 !px-3 !text-xs">
          <UserRound className="h-3.5 w-3.5" aria-hidden="true" /><span aria-hidden="true">Personal</span><span className="sr-only">Personal: {entry.title}</span>
        </button>
      </>
    );
  }
  return (
    <>
      <button type="button" disabled={busy} onClick={() => run(() => addPurchase.mutateAsync(id), 'Added as a purchase')} className="page-btn page-btn-primary !h-9 !px-3 !text-xs">
        <Plus className="h-3.5 w-3.5" aria-hidden="true" /><span aria-hidden="true">Add purchase</span><span className="sr-only">Add purchase: {entry.title}</span>
      </button>
      <button type="button" disabled={busy} onClick={() => run(() => dismiss.mutateAsync({ id }), 'Set aside as personal')} className="page-btn page-btn-secondary !h-9 !px-3 !text-xs">
        <UserRound className="h-3.5 w-3.5" aria-hidden="true" /><span aria-hidden="true">Personal</span><span className="sr-only">Personal: {entry.title}</span>
      </button>
    </>
  );
}
