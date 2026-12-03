import React from 'react';
import { useOpenTransaction } from '../../context/TransactionDetailsContext';
import { useShownAccount } from '../../hooks/useShownAccount';

// lines: 1 truncates, 2 clamps to two lines, 0 wraps, 'md' wraps on phones and
// truncates from tablet width up.
const LINE_CLASS = { 1: 'truncate', 2: 'line-clamp-2 break-words', 0: 'break-words', md: 'break-words md:truncate' };

// An item's name in a list, as a button that opens its purchase or sale in the
// transaction detail window. Only the name is the target, so the row's other
// buttons keep working. Plain text when there's nothing to open.
// `account` + `storeId`: the store account the purchase was made on. Its name
// follows the item's name only when that store has two or more accounts.
export default function ItemNameButton({ account, storeId, ...props }) {
  if (!account) return <ItemName {...props} />;
  return <ItemNameWithAccount account={account} storeId={storeId} {...props} />;
}

function ItemNameWithAccount({ account, storeId, lines = 1, ...props }) {
  const shown = useShownAccount()(account, storeId);
  if (!shown) return <ItemName lines={lines} {...props} />;
  const tag = (
    <span data-store-account title={`${shown} (store account)`} className={`font-normal text-[var(--dp-text-muted)] ${lines === 1 ? 'shrink-0 max-w-[calc(100%-3rem)] truncate' : ''}`}>
      {/* No-break spaces keep "· Account" together when a long name wraps. */}
      {`\u00A0·\u00A0${shown}`}
    </span>
  );
  // One line: when both don't fit, the name gives up room (down to a few
  // letters) and the account stays whole; only an account wider than the
  // row itself is cut.
  if (lines === 1) {
    return (
      <span className="flex min-w-0 max-w-full items-baseline">
        <ItemName lines={lines} {...props} className={`min-w-[3rem] ${props.className || ''}`} />
        {tag}
      </span>
    );
  }
  // Wrapping names: the account flows on right after the last word.
  return <ItemName lines={lines} {...props}>{props.children}{tag}</ItemName>;
}

function ItemName({ inventoryId, saleId = null, children, className = '', lines = 1, title }) {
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
