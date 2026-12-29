// Pure, non-component configuration for the contextual-action UI: the form each
// `requiresForm: true` action collects, and the consequence copy each
// `destructive: true` action must state before it runs.
//
// This lives beside the components rather than inside them so the UI files only
// export components (the react-refresh/only-export-components lint rule this
// repo enforces), and so the copy is testable on its own.

import {
  INVENTORY_RECEIVING_STATUSES,
  SALE_WORKFLOW_TYPES,
  correctableSaleStatuses,
  workflowLabel,
} from './statusWorkflow';
import { expectedPayout, isRealizedSale } from '../../../shared/finance.mjs';

// Cancelled, Returned and Disputed move money and stock, so they are actions,
// never a status picked from a list (statusTransitions.exceptionStatusRefusal
// on the server). A dropdown that still lists one opens its action instead.
export const ACTION_STATUSES = ['CANCELLED', 'RETURNED', 'DISPUTED'];
export const isActionStatus = (status) => ACTION_STATUSES.includes(String(status ?? '').toUpperCase());

// Paid means money arrived, so a sale can't be given that status without the
// day and the amount (statusTransitions.paidStatusRefusal on the server). A
// sale already paid, or reopened after a complete payment, needs neither.
const saysPaid = (status) => ['PAID', 'COMPLETED'].includes(String(status ?? '').toUpperCase());
const hasValue = (value) => value !== undefined && value !== null && value !== '';
export const needsPayment = (kind, record, status) => kind === 'sale' && saysPaid(status)
  && !saysPaid(record?.workflow_status || record?.status)
  && !(record?.paid_at && hasValue(record?.paid_amount));

// The statuses a dropdown opens a dialog for instead of saving the pick.
export const opensDialog = (kind, record, status) => isActionStatus(status) || needsPayment(kind, record, status);

// The expected payout for a sale: gross price less commission and outbound
// shipping (a label paid by card isn't taken out). Fills the amount in payment
// forms; it needs only the sale's own fields. '' when it isn't known.
export const expectedAmount = (sale) => {
  if (!sale) return '';
  const payout = expectedPayout(sale);
  return Number.isFinite(payout) && payout > 0 ? payout.toFixed(2) : '';
};

// Units a sale still holds out of stock (unitsHeld on the server).
export const heldUnits = (record = {}) => Math.max(0,
  (Number(record.quantity) || 0) - (Number(record.refunded_qty) || 0) - (Number(record.restored_qty) || 0));

// Mirrors statusTransitions.reopensRestoredSale: once every unit of a sale went
// back in stock, the server refuses any status that counts as a sale, and the
// three above only come from their actions, so nothing is left to pick. A
// partly returned sale still holds units and can still be corrected.
const saleStatusOptions = (record = {}) => {
  const statuses = correctableSaleStatuses(record.workflow_type);
  if (Number(record.restored_qty) > 0 && heldUnits(record) === 0) return [];
  return statuses;
};
// The statuses the Correct Workflow Step form offers: no action statuses.
const correctionOptions = (statuses) => statuses.filter((status) => !isActionStatus(status));

// Correcting a sale to Paid asks for the payment in the same form.
const paymentFields = (record) => {
  const showWhen = (values) => needsPayment('sale', record, values.workflow_status);
  return [
    { name: 'paid_date', label: 'Payment date', type: 'date', required: true, showWhen, hint: 'The day the money actually landed.' },
    { name: 'amount', label: 'Amount received ($)', type: 'number', step: '0.01', min: 0, required: true, showWhen, initial: () => expectedAmount(record) },
  ];
};

// ─── Form fields ─────────────────────────────────────────────────────────────
// Derived from what the server actually accepts: validation/schemas.js
// `statusActionBody` allowlists the keys, and services/statusTransitions.js
// decides which of them a given action requires. Fields the chosen action's
// transition would discard are deliberately NOT listed -- a form that collects a
// value the server throws away is worse than no field at all.
//
// Field spec: { name, label, type, required?, hint?, options?, optionsFor?,
//               optionLabel?, dependsOn?, min?, max? }
//   options      a fixed list of stored values.
//   optionsFor   (values) => list, for an option list that depends on another
//                field in the same form. Paired with `dependsOn` so the
//                dependent value is cleared when its parent changes.
//   optionLabel  how to label a stored value; defaults to the status label map.
//
// `descriptor` is the action descriptor the API attached to the record. Only its
// `initial` flag matters here: it marks the variant of `correct_status` offered to
// a record that has no status at all, which asks for a first status instead of
// framing the form as correcting a step the record never reached.
export function fieldsForAction(action, kind, record = {}, descriptor = {}) {
  switch (action) {
    case 'add_tracking':
    case 'add_outbound_tracking':
      return [{ name: 'tracking_number', label: 'Tracking number', type: 'text', required: true }];

    case 'correct_status':
      if (kind === 'inventory') {
        return [
          {
            name: 'receiving_status',
            label: descriptor.initial ? 'Where is this purchase now?' : 'Receiving step',
            type: 'select',
            required: true,
            options: INVENTORY_RECEIVING_STATUSES,
            hint: descriptor.initial
              ? 'This purchase has no receiving step stored yet. Pick the one it is actually in.'
              : undefined,
          },
          { name: 'correction_note', label: descriptor.initial ? 'Note (optional)' : 'Why (optional)', type: 'text' },
        ];
      }
      // A sale with no status usually has no stored workflow_type either, so the
      // kind of sale has to be chosen first -- it is what decides which statuses
      // are even valid. The server accepts both keys in one payload and writes
      // them together.
      if (descriptor.initial) {
        return [
          {
            name: 'workflow_type',
            label: 'What kind of sale was this?',
            type: 'select',
            required: true,
            options: SALE_WORKFLOW_TYPES,
            optionLabel: workflowLabel,
          },
          {
            name: 'workflow_status',
            label: 'Where is it now?',
            type: 'select',
            required: true,
            dependsOn: 'workflow_type',
            optionsFor: (values) => (values.workflow_type ? correctionOptions(correctableSaleStatuses(values.workflow_type)) : []),
            hint: 'Pick the kind of sale first — it decides which statuses apply.',
          },
          ...paymentFields(record),
        ];
      }
      return [
        {
          name: 'workflow_status',
          label: 'Workflow step',
          type: 'select',
          required: true,
          options: correctionOptions(saleStatusOptions(record)),
        },
        ...paymentFields(record),
      ];

    case 'restore_inventory':
      return [
        {
          name: 'qty_on_hand',
          label: 'Quantity on hand',
          type: 'number',
          required: true,
          min: 0,
          max: Number(record.qty_purchased) || 0,
          hint: `Between 0 and ${Number(record.qty_purchased) || 0} (the quantity purchased).`,
        },
        { name: 'correction_note', label: 'Why (optional)', type: 'text' },
      ];

    case 'mark_returned': {
      // Only units the sale still holds can come back. When the buyer keeps
      // some, the sale stays for those and the money given back is a refund.
      const held = heldUnits(record);
      const unitPrice = Number(record.unit_price) || 0;
      return [
        {
          name: 'quantity',
          label: 'Quantity received back',
          type: 'number',
          required: true,
          min: 0,
          max: held,
          initial: () => String(held),
          hint: `Between 0 and ${held}. These units go back on hand.`,
        },
        {
          name: 'refund_amount',
          label: 'Refund to buyer ($)',
          type: 'number',
          step: '0.01',
          min: 0,
          dependsOn: 'quantity',
          derive: (values) => {
            const back = Number(values.quantity);
            return Number.isFinite(back) && back > 0 ? String(Math.round(back * unitPrice * 100) / 100) : '0';
          },
          showWhen: (values) => values.quantity !== '' && Number(values.quantity) < held,
          hint: 'What you gave the buyer back. The sale stays for the units they kept.',
        },
      ];
    }

    default:
      // No payload the server would keep (e.g. report_return only stamps
      // return_requested_at). The caller shows the destructive confirmation
      // instead of an empty form.
      return [];
  }
}

export const actionNeedsFormFields = (action, kind, record, descriptor) =>
  fieldsForAction(action, kind, record, descriptor).length > 0;

// ─── Quick inline status change ───────────────────────────────────────────────
// The Statuses board's per-card dropdown is a faster route to the very same
// `correct_status` action the form above collects, so the option list has to be
// derived the same way -- per record, never a universal list of every status in
// the app, which is the exact problem this rework replaced.
//
// The payload key per kind, matching what each kind's `correct_status` transition
// reads (INVENTORY_TRANSITIONS reads receiving_status, SALE_TRANSITIONS reads
// workflow_status).
export const QUICK_STATUS_FIELD = { inventory: 'receiving_status', sale: 'workflow_status' };

// Exactly the set the server validates the chosen value against:
//   inventory -> INVENTORY_RECEIVING_STATUSES.
//   sale      -> this sale's own workflow path + the exception statuses, with the
//                same DEFAULT_SALE_WORKFLOW fallback saleWorkflowOf applies when
//                the sale has no (or an unknown) workflow_type. The quick path
//                deliberately never sends workflow_type -- changing what kind of
//                sale something is belongs to the dedicated Set Sale Status form.
// Cancelled/Returned/Disputed stay in this list on purpose: the dropdown opens
// their action (StatusActionDialog) instead of sending a correction.
export const quickStatusOptions = (kind, record = {}) => {
  if (kind === 'inventory') return INVENTORY_RECEIVING_STATUSES;
  if (kind === 'sale') return saleStatusOptions(record);
  return [];
};

// ─── Consequence copy ────────────────────────────────────────────────────────
// The plan requires a confirmation that states what actually happens, never a
// generic "Are you sure?". Each string describes the concrete effect of the
// matching entry in services/statusTransitions.js.
const units = (n) => `${n} unit${Number(n) === 1 ? '' : 's'}`;

export function consequenceFor(action, kind, record = {}) {
  const qty = Number(record.quantity) || 0;
  switch (action) {
    case 'cancel':
      return "Were you charged for this order?\nNot charged: it leaves every total and your stock, and can't be sold.\nCharged: the rest of the charge is recorded as a refund dated today, so the card shows both.";
    case 'void_sale':
      return `This sale is treated as one that should never have existed. ${units(qty)} will be restored to inventory, and the sale will be excluded from every financial total and report.`;
    case 'cancel_sale':
      return `The sale record is kept but marked cancelled. ${units(qty)} will be restored to inventory, and the sale will be excluded from every financial total and report.`;
    case 'report_return':
      return 'The sale moves to Return in Progress. No units go back on hand yet — that happens when you record the return as received.';
    case 'report_dispute':
      return 'The sale is marked disputed and excluded from every financial total until the dispute is resolved. Inventory quantity is left exactly as it is.';
    case 'reopen_sale':
      return 'The sale goes back to Waiting for Payment. The original payment date and amount are kept, not deleted.';
    case 'mark_authentication_failed':
      return 'The sale is marked Authentication Failed. No units go back on hand until the returned item physically arrives and you record it as received.';
    case 'mark_returned':
      return 'The units you enter go back on hand. If all of them come back, the sale is excluded from every financial total; if the buyer keeps some, the sale stays for those.';
    case 'restore_inventory':
      return 'This overrides the quantity on hand that sales have calculated. Every total built on it changes to match.';
    default:
      return 'This changes the record and the totals built on it.';
  }
}

// ─── Quick refund from the More menu ─────────────────────────────────────────
// Not a status action: a refund is its own record (routes/refunds.js), so the
// menu adds this entry itself rather than the API listing it in allowed_actions.
// The rules mirror services/refunds.js so the menu never offers a refund the
// server would refuse:
//   purchase -> always (amount-only refunds are fine at any receiving step);
//               units sent back are capped at what is still on hand.
//   sale     -> only while it still counts as a sale (not cancelled, returned or
//               disputed); units the buyer sends back are capped at what the sale
//               still holds out of stock (unitsHeld on the server).
export const REFUND_KIND = { inventory: 'purchase', sale: 'sale' };

export const refundOffered = (kind, record = {}) => {
  if (kind === 'inventory') return true;
  if (kind === 'sale') return isRealizedSale(record);
  return false;
};

export const refundMenuLabel = (kind) => (kind === 'inventory' ? 'Return / Refund…' : 'Refund…');

export const refundableUnits = (kind, record = {}) => {
  if (kind === 'inventory') return Math.max(0, Number(record.qty_on_hand) || 0);
  return heldUnits(record);
};

// What picking `status` in a dropdown opens, for one of the action statuses:
//   { refund: true }          the refund form (a purchase sent back)
//   { payment: true, descriptor }  the payment form (a sale set to Paid)
//   { descriptor }            that action's own dialog
//   { unavailable: message }  the record doesn't allow it right now
// null for any other status (a plain correction).
export function actionForStatus(kind, record = {}, status) {
  const key = String(status ?? '').toUpperCase();
  const allowed = record.allowed_actions || [];
  if (needsPayment(kind, record, key)) {
    const descriptor = allowed.find((d) => d.action === 'correct_status');
    return descriptor
      ? { payment: true, descriptor }
      : { unavailable: "This sale can't be marked paid from where it is now." };
  }
  if (!isActionStatus(key)) return null;
  const find = (...names) => names.map((name) => allowed.find((d) => d.action === name)).find(Boolean);
  if (kind === 'inventory') {
    if (key === 'CANCELLED') {
      const cancel = find('cancel');
      if (cancel) return { descriptor: cancel };
    }
    if (key === 'DISPUTED') return { unavailable: "A purchase can't be disputed here." };
    return { refund: true };
  }
  const descriptor = {
    CANCELLED: find('cancel_sale'),
    RETURNED: find('mark_returned', 'report_return'),
    DISPUTED: find('report_dispute'),
  }[key];
  if (descriptor) return { descriptor };
  return { unavailable: `This sale can't be marked ${key.toLowerCase()} from where it is now.` };
}

// Shared between ContextualActions (primary buttons) and MoreActionsMenu (the
// secondary dropdown) -- see the file header for why this lives here instead
// of being exported from either component file.
// record_sale is an allowed action with no transition of its own -- creating a
// sale has its own route and quantity accounting, which is the Record Sale
// page. So it links there instead of POSTing to the action endpoint.
export const NAVIGATE_ACTIONS = { record_sale: '/add-sale' };

// "Mark Paid…" / "Add Tracking…" -- the ellipsis is what tells the user a form
// opens rather than the action firing. There is never a bare one-click
// "Mark Paid" button anywhere.
export const actionButtonLabel = (descriptor) =>
  (descriptor.requiresForm && !NAVIGATE_ACTIONS[descriptor.action] ? `${descriptor.label}…` : descriptor.label);
