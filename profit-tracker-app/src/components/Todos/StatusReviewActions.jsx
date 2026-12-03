import React, { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { apiFetch, useInvalidate } from '../../hooks/useApi';
import { toastWithUndo } from '../../utils/undoToast';
import RefundModal from '../UI/RefundModal';

// A question about a record the old status dropdown marked Cancelled,
// Returned or Disputed (services/statusReview.js). One button per answer;
// nothing changes until one is pressed, and each answer can be undone.
// "Record the refund" opens the refund form for that purchase instead.
export default function StatusReviewActions({ entry }) {
  const qc = useQueryClient();
  const invalidate = useInvalidate();
  const [pending, setPending] = useState(null);
  const [refundFor, setRefundFor] = useState(null);

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['todos'] });
    invalidate.all?.();
  };

  const answer = async (choice) => {
    setPending(choice.id);
    try {
      const response = await apiFetch(`/api/todos/status-review/${encodeURIComponent(entry.key)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ choice: choice.id }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        toast.error(body.error || `Request failed (${response.status})`);
        if (response.status === 409) refresh();
        return;
      }
      if (body.open === 'refund_form') {
        const res = await apiFetch(`/api/inventory/${entry.link.inventoryId}`, { credentials: 'include' });
        if (!res.ok) throw new Error('Could not open the purchase');
        setRefundFor(await res.json());
        return;
      }
      toastWithUndo(`${choice.label} — done.`, body.activity_id, refresh);
      refresh();
    } catch (err) {
      toast.error(err.message || 'Something went wrong');
    } finally {
      setPending(null);
    }
  };

  return (
    <>
      {entry.choices.map((choice, index) => (
        <button
          key={choice.id}
          type="button"
          disabled={pending !== null}
          onClick={() => answer(choice)}
          className={`page-btn ${index === 0 ? 'page-btn-primary' : 'page-btn-secondary'} !h-9 !px-3 !text-xs`}
        >
          <span aria-hidden="true">{pending === choice.id ? 'Saving…' : choice.label}</span>
          <span className="sr-only">{choice.label}: {entry.title}, {entry.detail}</span>
        </button>
      ))}
      {refundFor && (
        <RefundModal
          open
          kind="inventory"
          record={refundFor}
          title="Record a refund"
          onClose={() => { setRefundFor(null); refresh(); }}
        />
      )}
    </>
  );
}
