import React, { useState } from 'react';
import { Save } from 'lucide-react';
import { toast } from 'sonner';
import { useEmailOrderMutations } from '../../hooks/useApi';

// An Amazon order that shipped with no tracking number, answered on its To-Do:
// type the number and Save, and it goes on every purchase linked to the order.
// The row wraps on a phone; the input is 16px there so iOS doesn't zoom.
export default function EmailTrackingActions({ entry, onSaved, autoFocus = false }) {
  const { tracking } = useEmailOrderMutations();
  const [value, setValue] = useState('');
  const id = entry.email_tracking.order_id;
  const number = value.trim();
  const save = async (event) => {
    event.preventDefault();
    if (!number || tracking.isPending) return;
    try {
      const result = await tracking.mutateAsync({ id, tracking_number: number });
      setValue('');
      onSaved?.();
      toast.success(result?.updated === 1 ? 'Tracking number saved. Undo it from Activity.' : `Tracking number saved on ${result?.updated ?? 0} purchases. Undo it from Activity.`);
    } catch (err) {
      toast.error(err.message);
    }
  };
  return (
    <form onSubmit={save} className="flex w-full flex-wrap items-center gap-2 sm:w-auto sm:flex-nowrap">
      <input
        type="text"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        aria-label={`Tracking number: ${entry.title}`}
        placeholder="Tracking number"
        autoComplete="off"
        autoFocus={autoFocus}
        className="min-w-0 flex-1 basis-40 rounded-lg border border-[color:var(--dp-border)] bg-[var(--dp-card-bg)] px-3 py-1.5 text-base text-[var(--dp-text-primary)] placeholder-gray-600 focus:border-[var(--accent)] focus:outline-none sm:w-52 sm:flex-none sm:text-sm"
      />
      <button type="submit" disabled={!number || tracking.isPending} className="page-btn page-btn-primary !h-9 !px-3 !text-xs shrink-0">
        <Save className="h-3.5 w-3.5" aria-hidden="true" /><span aria-hidden="true">Save</span><span className="sr-only">Save tracking number: {entry.title}</span>
      </button>
    </form>
  );
}
