import React from 'react';
import { useOpenTransaction } from '../../context/TransactionDetailsContext';

// lines: 1 truncates, 2 clamps to two lines, 0 wraps, 'md' wraps on phones and
// truncates from tablet width up.
const LINE_CLASS = { 1: 'truncate', 2: 'line-clamp-2 break-words', 0: 'break-words', md: 'break-words md:truncate' };

// An item's name in a list, as a button that opens its purchase or sale in the
// transaction detail window. Only the name is the target, so the row's other
// buttons keep working. Plain text when there's nothing to open.
export default function ItemNameButton({ inventoryId, saleId = null, children, className = '', lines = 1, title }) {
  const open = useOpenTransaction();
  const textClass = LINE_CLASS[lines] ?? LINE_CLASS[1];
  if (!open || !inventoryId) {
    return <span className={`${textClass} ${className}`} title={title}>{children}</span>;
  }
  return (
    <button
      type="button"
      aria-haspopup="dialog"
      className={`item-name-btn ${className}`}
      onClick={(event) => {
        event.stopPropagation();
        open({ inventoryId, saleId });
      }}
    >
      <span className={textClass} title={title}>{children}</span>
    </button>
  );
}
