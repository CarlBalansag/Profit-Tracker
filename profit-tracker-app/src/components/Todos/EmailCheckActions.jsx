import React from 'react';
import { BadgeDollarSign, X } from 'lucide-react';
import { toast } from 'sonner';
import { useEmailOrderMutations } from '../../hooks/useApi';

// A cash-out check whose amount matches sales waiting on their receipts,
// answered on its To-Do: mark those sales paid to the check, or not.
// Nothing is marked paid until the user says so.
export default function EmailCheckActions({ entry }) {
  const { payCheck, declineCheck } = useEmailOrderMutations();
  const busy = payCheck.isPending || declineCheck.isPending;
  const id = entry.email_check.order_id;
  const run = async (fn, done) => {
    try {
      const result = await fn();
      toast.success(typeof done === 'function' ? done(result) : done);
    } catch (err) {
      toast.error(err.message);
    }
  };
  return (
    <>
      <button type="button" disabled={busy} onClick={() => run(() => payCheck.mutateAsync(id), (r) => `Marked ${r.paid} ${r.paid === 1 ? 'sale' : 'sales'} paid. Undo it from Activity.`)} className="page-btn page-btn-primary !h-9 !px-3 !text-xs">
        <BadgeDollarSign className="h-3.5 w-3.5" aria-hidden="true" /><span aria-hidden="true">Mark paid</span><span className="sr-only">Mark paid: {entry.title}</span>
      </button>
      <button type="button" disabled={busy} onClick={() => run(() => declineCheck.mutateAsync(id), "Left them as they are")} className="page-btn page-btn-secondary !h-9 !px-3 !text-xs">
        <X className="h-3.5 w-3.5" aria-hidden="true" /><span aria-hidden="true">Not these</span><span className="sr-only">Not these: {entry.title}</span>
      </button>
    </>
  );
}
