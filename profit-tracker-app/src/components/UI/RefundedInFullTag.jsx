import { isRefundedInFull } from '../../../../shared/finance.mjs';

// On stock the store refunded in full while you kept the item: it is still
// yours to sell, at $0 cost. Renders nothing for any other purchase.
export default function RefundedInFullTag({ item, items, className = '' }) {
  const show = items ? items.some(isRefundedInFull) : isRefundedInFull(item);
  if (!show) return null;
  return (
    <span
      className={`inline-flex items-center rounded-full border border-sky-500/30 bg-sky-500/10 px-1.5 py-0.5 text-[11px] font-semibold whitespace-nowrap text-sky-300 ${className}`}
    >
      Refunded in full · $0 cost
    </span>
  );
}
