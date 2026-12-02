import React, { useEffect } from 'react';
import { toast } from 'sonner';
import useRecordActions from '../../hooks/useRecordActions';
import ConfirmDialog from './ConfirmDialog';
import ActionFormModal from './ActionFormModal';
import RefundModal from './RefundModal';
import CancelPurchaseDialog from './CancelPurchaseDialog';
import { actionForStatus, actionNeedsFormFields, consequenceFor } from '../../data/statusActions';

/**
 * What a status dropdown opens when Cancelled, Returned or Disputed is picked:
 * the action that does the work, never the bare label.
 *   sale     -> Cancel Sale, Mark Return Received (or Report Return), Report Dispute
 *   purchase -> Cancel (asks if you were charged), or the refund form
 *
 * Props:
 *   request  { kind: 'inventory'|'sale', record, status } or null. `record`
 *            carries the allowed_actions the API attached.
 *   onClose  closes without doing anything.
 *   onDone   called after the action succeeded (refund form: on close).
 */
const StatusActionDialog = ({ request, onClose, onDone }) => {
  const kind = request?.kind;
  const record = request?.record;
  const plan = request ? actionForStatus(kind, record || {}, request.status) : null;
  const { runAction, pendingAction } = useRecordActions({ kind, record });

  useEffect(() => {
    if (plan?.unavailable) {
      toast.error(plan.unavailable);
      onClose?.();
    }
  }, [plan?.unavailable, onClose]);

  if (!request || !plan || plan.unavailable) return null;

  if (plan.refund) {
    return (
      <RefundModal
        open
        kind={kind}
        record={record}
        title="Record a refund"
        onClose={() => { onDone?.(); }}
      />
    );
  }

  const { descriptor } = plan;
  const busy = pendingAction !== null;
  const run = async (payload) => {
    const updated = await runAction(descriptor.action, payload, descriptor);
    if (updated) onDone?.(updated);
  };

  if (descriptor.action === 'cancel' && kind === 'inventory') {
    return <CancelPurchaseDialog open record={record} busy={busy} onChoose={(charged) => run({ charged })} onClose={onClose} />;
  }
  if (descriptor.requiresForm && actionNeedsFormFields(descriptor.action, kind, record, descriptor)) {
    return (
      <ActionFormModal
        open
        action={descriptor.action}
        label={descriptor.label}
        kind={kind}
        record={record}
        descriptor={descriptor}
        consequence={descriptor.destructive ? consequenceFor(descriptor.action, kind, record) : null}
        busy={busy}
        onSubmit={run}
        onClose={onClose}
      />
    );
  }
  return (
    <ConfirmDialog
      open
      title={descriptor.label}
      consequence={consequenceFor(descriptor.action, kind, record)}
      confirmLabel={descriptor.label}
      busy={busy}
      onConfirm={() => run({})}
      onClose={onClose}
    />
  );
};

export default StatusActionDialog;
