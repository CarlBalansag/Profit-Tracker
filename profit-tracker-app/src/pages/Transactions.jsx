import { allocatedCost, allocatedCashback, effectiveCashbackRate, saleEconomics, isRealizedSale, keptQuantity, heldSaleQuantity, roundCents } from '../../../shared/finance.mjs';
import React, { useState, useEffect, useCallback, useRef, useLayoutEffect, useMemo } from 'react';
import { useInventory, usePlatforms, usePaymentMethods, useBuyers, useInvalidate, apiFetch} from '../hooks/useApi';
import { PageLoader } from '../components/PageLoader';
import StatCard from '../components/UI/StatCard';
import { toast } from 'sonner';
import { toastWithUndo } from '../utils/undoToast';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  Search, SlidersHorizontal, Download, Columns,
  List, Tag, Globe, Package, Check, DollarSign, Sidebar,
  Edit2, Trash2, ChevronLeft, ChevronRight, Maximize2, X,
  Zap, Store, Calendar, Receipt
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { usePhoneList } from '../hooks/usePhoneList';
import { useMatchMedia } from '../hooks/useMatchMedia';
import ShowMoreButton from '../components/UI/ShowMoreButton';
import TransactionDetailModal from '../components/TransactionDetailModal';
import ConfirmDialog from '../components/UI/ConfirmDialog';
import ProductNoteButton from '../components/ProductNoteButton';
import { detectCarrier } from '../utils/carrier';
import { orderTransactionRows } from '../utils/transactionRowOrder';
import { isValidRange, rangeLabel } from '../utils/dateRange';
import { anyStatusLabel, correctableSaleStatuses, INVENTORY_RECEIVING_STATUSES, SALE_EXCEPTION_STATUSES, SALE_STATUSES_BY_WORKFLOW } from '../data/statusWorkflow';
import { purchaseDisplayStatus, partlySoldText, purchaseArrivalStatus, purchaseEditStatus, statusKey, saleShownStatus } from '../utils/purchaseSold';
import { formatMoney, formatDollars, formatSignedDollars } from '../utils/money';
import { csvText, downloadFile } from '../utils/downloads';
import LoadError from '../components/UI/LoadError';
import { ALL_COLUMNS, DEFAULT_COLS, CARD_BUILT_IN, VISIBLE_KEY, ORDER_KEY, COLS_MIGRATED_KEY, loadVisibleCols, loadColumnOrder, rowTrackingNumbers } from '../utils/transactionColumns';
import StatusActionDialog from '../components/UI/StatusActionDialog';
import { isActionStatus } from '../data/statusActions';

// ─── Inline editable cell input ───────────────────────────────────────────────
function EditInput({ value, onChange, type = 'text', className = '', label }) {
  return (
    <input
      aria-label={label}
      type={type}
      value={value}
      onChange={e => onChange(e.target.value)}
      className={`bg-[#0d0d18] border border-indigo-500/40 rounded px-1.5 py-0.5 text-xs text-white focus:outline-none focus:border-indigo-400 w-full ${className}`}
    />
  );
}

// ─── Status badge ─────────────────────────────────────────────────────────────
export const STATUS_COLORS = {
  'PRE ORDER':     'bg-indigo-500/10 text-indigo-400 border-indigo-500/20',
  PRE_ORDER:       'bg-indigo-500/10 text-indigo-400 border-indigo-500/20',
  'ON HAND':       'bg-teal-500/10 text-teal-400 border-teal-500/20',
  ON_HAND:         'bg-teal-500/10 text-teal-400 border-teal-500/20',
  INBOUND:         'bg-purple-500/10 text-purple-400 border-purple-500/20',
  // Sale steps as Statuses names them. Classes, not inline colours, so the
  // light theme recolours them like every other badge.
  AWAITING_SHIPMENT:          'bg-green-500/10 text-green-400 border-green-500/20',
  AWAITING_HANDOFF:           'bg-green-500/10 text-green-400 border-green-500/20',
  OUTBOUND:                   'bg-sky-500/10 text-sky-400 border-sky-500/20',
  DELIVERED_TO_PROVIDER:      'bg-orange-500/10 text-orange-400 border-orange-500/20',
  DELIVERED_TO_AUTHENTICATOR: 'bg-orange-500/10 text-orange-400 border-orange-500/20',
  HANDED_OVER:                'bg-orange-500/10 text-orange-400 border-orange-500/20',
  AUTHENTICATING:             'bg-violet-500/10 text-violet-400 border-violet-500/20',
  WAITING_FOR_PAYMENT:        'bg-amber-500/10 text-amber-400 border-amber-500/20',
  RETURN_IN_PROGRESS:         'bg-red-500/10 text-red-400 border-red-500/20',
  AUTHENTICATION_FAILED:      'bg-rose-500/10 text-rose-400 border-rose-500/20',
  PURCHASED:       'bg-blue-500/10 text-blue-400 border-blue-500/20',
  SHIPPED_IN:      'bg-purple-500/10 text-purple-400 border-purple-500/20',
  SHIPPED_OUT:     'bg-sky-500/10 text-sky-400 border-sky-500/20',
  DELIVERED:       'bg-orange-500/10 text-orange-400 border-orange-500/20',
  SCANNED_IN:      'bg-cyan-500/10 text-cyan-400 border-cyan-500/20',
  LISTED:          'bg-amber-500/10 text-amber-400 border-amber-500/20',
  SOLD:            'bg-green-500/10 text-green-400 border-green-500/20',
  PAID:            'bg-emerald-500/10 text-emerald-400 border-emerald-500/20',
  COMPLETED:       'bg-teal-500/10 text-teal-400 border-teal-500/20',
  AUTHENTICATION:  'bg-violet-500/10 text-violet-400 border-violet-500/20',
  RETURNED:        'bg-red-500/10 text-red-400 border-red-500/20',
  DISPUTED:        'bg-rose-500/10 text-rose-400 border-rose-500/20',
  CANCELLED:       'bg-gray-500/10 text-gray-400 border-gray-500/20',
};

function StatusBadge({ status }) {
  const cls = STATUS_COLORS[status?.toUpperCase()] || STATUS_COLORS.PURCHASED;
  return (
    <span className={`px-2 py-0.5 rounded text-[11px] font-bold tracking-wider border uppercase ${cls}`}>
      {anyStatusLabel(status)}
    </span>
  );
}

// A row's status as shown: a purchase with none left reads Sold, and a partly
// sold one adds "2 of 6 sold" (see utils/purchaseSold.js).
function RowStatus({ row }) {
  return (
    <>
      <StatusBadge status={row.displayStatus || row.status} />
      {row.cancelled && (
        <span className="px-1.5 py-0.5 rounded text-[11px] font-semibold border text-red-300 border-red-500/40 bg-red-500/10 whitespace-nowrap">Cancelled</span>
      )}
      {row.soldText && <span className="text-[11px] text-gray-500 whitespace-nowrap">{row.soldText}</span>}
    </>
  );
}

// ─── Inline select ───────────────────────────────────────────────────────────
function EditSelect({ value, onChange, options, placeholder = 'Select...', label }) {
  return (
    <select
      aria-label={label || placeholder}
      value={value}
      onChange={e => onChange(e.target.value)}
      className="bg-[#0d0d18] border border-indigo-500/40 rounded px-1.5 py-0.5 text-xs text-gray-300 focus:outline-none focus:border-indigo-400 w-full"
    >
      <option value="">{placeholder}</option>
      {options.map(o => (
        <option key={o.id || o} value={o.id || o}>{o.name || o}</option>
      ))}
    </select>
  );
}

// Returned and Cancelled open the refund form / Cancel instead of saving the
// label (StatusActionDialog); a purchase can't be disputed.
const STATUSES = ['Pre Order', 'On Hand', 'PURCHASED', 'SHIPPED_IN', 'DELIVERED', 'SCANNED_IN', 'LISTED', 'SOLD', 'SHIPPED_OUT', 'AUTHENTICATION', 'PAID', 'COMPLETED', 'RETURNED', 'CANCELLED'];
// The list for one row, keeping a status it already has (an old Disputed
// purchase) so the dropdown never shows blank and saves it away.
const withCurrent = (list, current) => (current && !list.includes(current) ? [...list, current] : list);
// A sale row's status is a narrower post-sale-only subset of the full
// lifecycle -- offering every status (including inventory-only values like
// PURCHASED) to a sale row let a user pick one that doesn't belong there
// (ideas.md ISSUES #3), which the backend now also rejects. A purchase/unsold
// row can still legitimately hold any status in the full list (e.g. directly
// marking a purchase COMPLETED or CANCELLED with no sale), so only sale rows
// need the narrower list.
const SALE_STATUSES = ['SOLD', 'SHIPPED_OUT', 'AUTHENTICATION', 'PAID', 'COMPLETED', 'RETURNED', 'DISPUTED', 'CANCELLED'];
// The status filter lists what rows show: a purchase's arrival status or Sold,
// and a sale's step on Statuses.
// The status filter's groups: purchases, then sales by kind. A value is
// "<group>:STATUS", so a status several groups have (Cancelled, Paid) filters
// only the group it was picked under. "sale:STATUS" matches any sale, and a
// bare status (passed in from another page) matches any row.
const uniq = (list) => [...new Set(list)];
const FILTER_STATUS_GROUPS = [
  { label: 'Purchases', type: 'buy', statuses: [...INVENTORY_RECEIVING_STATUSES, 'SOLD', 'CANCELLED', 'RETURNED'] },
  {
    label: 'Marketplace sales', type: 'sale-marketplace',
    statuses: uniq([...SALE_STATUSES_BY_WORKFLOW.AUTH_MARKETPLACE, ...SALE_EXCEPTION_STATUSES]),
  },
  {
    label: 'Cashout sales', type: 'sale-cashout',
    statuses: [...SALE_STATUSES_BY_WORKFLOW.CASHOUT, ...SALE_EXCEPTION_STATUSES.filter((s) => s !== 'AUTHENTICATION_FAILED')],
  },
  {
    label: 'Local sales', type: 'sale-local',
    statuses: [...SALE_STATUSES_BY_WORKFLOW.DIRECT_LOCAL, 'CANCELLED', 'RETURNED', 'DISPUTED'],
  },
];
// Which sales group a sale belongs to. A store set up as a cashout counts as
// one even on an old sale saved before sales had a workflow.
const saleKind = (sale) => {
  if (sale.workflow_type === 'CASHOUT' || sale.platform?.type === 'Cashout') return 'cashout';
  if (sale.workflow_type === 'DIRECT_LOCAL') return 'local';
  return 'marketplace';
};
const rowMatchesGroup = (row, type) => {
  if (!type) return true;
  if (type === 'buy') return !row.isSale;
  if (type === 'sale') return row.isSale;
  return row.isSale && type === `sale-${row.saleKind}`;
};
const parseStatusFilter = (value) => {
  const [type, status] = value.includes(':') ? value.split(':') : ['', value];
  return { type, status };
};

// The column list, defaults and saved choice live in utils/transactionColumns.

// ─── Main Component ───────────────────────────────────────────────────────────
// Money back on this row: to the buyer on a sale, or from the store on a
// purchase. The row's cost/profit already reflect it.
const isRefunded = (row) => row.refundedAmount > 0 || row.refundedUnits > 0;
const refundTitle = (row) => {
  const units = row.refundedUnits > 0 ? ` · ${row.refundedUnits} ${row.isSale ? 'returned' : 'sent back'}` : '';
  return `${row.isSale ? 'Refunded to the buyer' : 'Refunded by the store'}: $${formatMoney(row.refundedAmount)}${units}`;
};

const PILL = 'shrink-0 px-1.5 py-0.5 rounded text-[11px] font-bold tracking-wider border';

// Yellow REFUND box; the amount shows on hover.
const RefundPill = ({ row }) => (
  <span title={refundTitle(row)} className={`${PILL} bg-amber-500/10 text-amber-400 border-amber-500/25`}>REFUND</span>
);

// A purchase that came from the same receipt as others (same store, day and
// order number): "1 of 2 · #R-77"; an item sold together with others in one
// sale: "1 of 3 · Sale to Tradepost". Tapping it shows just those.
const receiptName = (receipt) => receipt.label || `#${receipt.order}`;
function ReceiptTag({ receipt, onPick }) {
  if (!receipt) return null;
  const what = receipt.label ? `the ${receipt.count} items in this ${receipt.label.toLowerCase()}` : `the ${receipt.count} items on receipt ${receipt.order}`;
  return (
    <button
      type="button"
      onClick={() => onPick(receipt)}
      aria-label={`Show ${what}`}
      title={`Show ${what}`}
      className="inline-flex items-center gap-1 max-w-full rounded-md border border-white/10 bg-white/[0.04] px-1.5 py-0.5 text-[11px] text-gray-400 hover:text-white hover:border-white/20 whitespace-nowrap"
    >
      <Receipt className="w-3 h-3 shrink-0" aria-hidden="true" />
      <span className="truncate">{receipt.index} of {receipt.count} · {receiptName(receipt)}</span>
    </button>
  );
}

// SALE or BUY. A sale refunded to the buyer says REFUND instead; a purchase
// refunded by the store stays BUY and shows REFUND in its Sale column.
function TypePill({ row }) {
  if (row.isSale && isRefunded(row)) return <RefundPill row={row} />;
  return row.isSale
    ? <span className={`${PILL} bg-green-500/10 text-green-400 border-green-500/20`}>SALE</span>
    : <span className={`${PILL} bg-blue-500/10 text-blue-400 border-blue-500/20`}>BUY</span>;
}

// A cancelled, voided or returned sale whose units are in stock again. Their
// cost moved to the purchase's on-hand row, so this row no longer carries it.
function BackInStockBadge({ units }) {
  return (
    <span
      title="These units are back in stock, so their cost now sits on the purchase row"
      className="shrink-0 px-1.5 py-0.5 rounded text-[11px] font-bold tracking-wider border bg-teal-500/10 text-teal-400 border-teal-500/25 whitespace-nowrap"
    >
      {units} BACK IN STOCK
    </span>
  );
}

// Tracking numbers on the row (its own: inbound on a buy, outbound on a sale).
// A known carrier shows as its pill, anything else as the number itself; a tap copies it.
function TrackingCopy({ numbers }) {
  if (!numbers.length) return null;
  const copy = (number) => {
    Promise.resolve(navigator.clipboard?.writeText(number))
      .then(() => toast.success('Tracking number copied'))
      .catch(() => toast.error("Couldn't copy the tracking number"));
  };
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {numbers.map(number => {
        const carrier = detectCarrier(number);
        return (
          <button
            key={number}
            type="button"
            aria-label={`Copy tracking number ${number}`}
            onClick={() => copy(number)}
            className={carrier
              ? `px-2 py-0.5 rounded text-[11px] font-bold tracking-wider border cursor-pointer hover:opacity-80 transition-opacity ${carrier.color}`
              : 'max-w-[9rem] truncate px-2 py-0.5 rounded text-[11px] font-medium border border-white/10 bg-white/[0.04] text-gray-300 hover:text-white'}
          >
            {carrier ? carrier.label : number}
          </button>
        );
      })}
    </span>
  );
}

const dayText = (value) => (value ? new Date(value).toLocaleDateString() : null);

// What a read-only column shows for one row, or null when the row has nothing
// for it. The table shows a dash for null; a phone card leaves the field out.
function columnValue(key, row) {
  switch (key) {
    case 'account':
      return row.account ? <span className="block truncate text-xs text-gray-300">{row.account}</span> : null;
    case 'orderNumber':
      return row.orderNumber ? <span className="block truncate text-xs text-gray-300 tabular-nums">#{row.orderNumber}</span> : null;
    case 'buyer':
      return row.buyer ? <span className="block truncate text-xs text-gray-300">{row.buyer}</span> : null;
    case 'qty':
      return <span className="text-sm font-semibold text-gray-200">{row.qty}</span>;
    case 'unitCost':
      return row.rawCost != null ? <span className="text-xs font-medium text-blue-300">${formatMoney(row.rawCost)}</span> : null;
    case 'retail':
      return row.rawSale != null ? <span className="text-xs font-medium text-gray-300">${formatMoney(row.rawSale)}</span> : null;
    case 'shipOut':
      return row.shipOut > 0 ? <span className="text-xs font-medium text-red-400">-${formatMoney(row.shipOut)}</span> : null;
    case 'taxCollected':
      return row.taxCollected > 0 ? <span className="text-xs font-medium text-amber-400">${formatMoney(row.taxCollected)}</span> : null;
    case 'refunded':
      if (!isRefunded(row)) return null;
      return (
        <span className="text-xs font-medium text-amber-400 whitespace-nowrap">
          {row.refundedAmount > 0 ? `$${formatMoney(row.refundedAmount)}` : ''}
          {row.refundedUnits > 0 && <span className="text-gray-500 font-normal">{row.refundedAmount > 0 ? ' · ' : ''}{row.refundedUnits} {row.isSale ? 'returned' : 'sent back'}</span>}
        </span>
      );
    case 'payment':
      return row.payment ? <span className="block truncate text-xs text-gray-300">{row.payment}</span> : null;
    case 'payoutDate':
      return row.isSale && row.rawPayoutDate ? <span className="text-xs text-gray-300">{dayText(row.rawPayoutDate)}</span> : null;
    case 'paid':
      if (!row.isSale || (!row.paidAt && row.paidAmount == null)) return null;
      return (
        <span className="text-xs whitespace-nowrap">
          {row.paidAmount != null && <span className="font-medium text-emerald-400">${formatMoney(row.paidAmount)}</span>}
          {row.paidAt && <span className="text-gray-500">{row.paidAmount != null ? ' · ' : ''}{dayText(row.paidAt)}</span>}
        </span>
      );
    case 'payoutAccount':
      return row.isSale && row.payoutAccount ? <span className="block truncate text-xs text-gray-300">{row.payoutAccount}</span> : null;
    case 'tax':
      return row.tax > 0 ? <span className="text-xs font-medium text-amber-400">${formatMoney(row.tax)}</span> : null;
    case 'shipping':
      return row.shipping > 0 ? <span className="text-xs font-medium text-sky-400">${formatMoney(row.shipping)}</span> : null;
    case 'category':
      return row.category ? <span className="px-2 py-0.5 rounded text-[11px] font-medium bg-white/5 text-gray-400 border border-white/10">{row.category}</span> : null;
    case 'tracking': {
      const numbers = rowTrackingNumbers(row);
      return numbers.length ? <TrackingCopy numbers={numbers} /> : null;
    }
    case 'notes':
      return row.notes ? <span className="block text-xs text-gray-400 whitespace-normal break-words line-clamp-2">{row.notes}</span> : null;
    default:
      return null;
  }
}

// Rows the desktop table shows per page.
const TABLE_PAGE_SIZE = 50;

const Transactions = () => {
  const { user } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const { data: transactions = [], isLoading, isLoadingError, refetch: refetchTransactions } = useInventory();
  const { data: platforms = [] } = usePlatforms();
  const { data: paymentMethods = [] } = usePaymentMethods();
  const { data: buyers = [] } = useBuyers();
  const invalidate = useInvalidate();
  const [editingId, setEditingId] = useState(null);
  const [editData, setEditData] = useState({});
  const [saving, setSaving] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const [expandedRow, setExpandedRow] = useState(null);
  const [selectedIds, setSelectedIds] = useState([]);
  // New columns a saved choice never knew about join it switched off, in place.
  const [visibleCols, setVisibleCols] = useState(() => loadVisibleCols(localStorage));
  const [columnOrder, setColumnOrder] = useState(() => loadColumnOrder(localStorage));
  const [colsOpen, setColsOpen] = useState(false);
  const colsRef = useRef(null);
  const tableScrollRef = useRef(null);
  const topScrollRef = useRef(null);
  const topScrollInnerRef = useRef(null);
  // Phones get the card list, larger screens the table: only one is drawn.
  const isPhone = useMatchMedia('(max-width: 767px)');

  // Keep the top phantom scroll div as wide as the table. Set on the element
  // itself: keeping it in state redrew the whole page right after it opened.
  useLayoutEffect(() => {
    const el = tableScrollRef.current;
    if (!el) return undefined;
    const update = () => {
      if (topScrollInnerRef.current) topScrollInnerRef.current.style.width = `${el.scrollWidth}px`;
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
    // The table only exists once loading is over.
  }, [isPhone, isLoading]);

  // Sync scroll position between top scrollbar and table
  const syncFromTop = useRef(false);
  const syncFromTable = useRef(false);
  const handleTopScroll = () => {
    if (syncFromTable.current) return;
    syncFromTop.current = true;
    if (tableScrollRef.current && topScrollRef.current) {
      tableScrollRef.current.scrollLeft = topScrollRef.current.scrollLeft;
    }
    syncFromTop.current = false;
  };
  const handleTableScroll = () => {
    if (syncFromTop.current) return;
    syncFromTable.current = true;
    if (topScrollRef.current && tableScrollRef.current) {
      topScrollRef.current.scrollLeft = tableScrollRef.current.scrollLeft;
    }
    syncFromTable.current = false;
  };

  useEffect(() => {
    localStorage.setItem(VISIBLE_KEY, JSON.stringify(visibleCols));
    localStorage.setItem(COLS_MIGRATED_KEY, '1');
  }, [visibleCols]);

  useEffect(() => {
    localStorage.setItem(ORDER_KEY, JSON.stringify(columnOrder));
  }, [columnOrder]);

  const moveColumn = (key, direction) => {
    setColumnOrder(prev => {
      const idx = prev.indexOf(key);
      if (idx === -1) return prev;
      const newIdx = idx + direction;
      if (newIdx < 0 || newIdx >= prev.length) return prev;
      const next = [...prev];
      [next[idx], next[newIdx]] = [next[newIdx], next[idx]];
      return next;
    });
  };
  // Close column picker on outside click
  useEffect(() => {
    if (!colsOpen) return;
    const handler = (e) => { if (colsRef.current && !colsRef.current.contains(e.target)) setColsOpen(false); };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [colsOpen]);

  // ─── Filter state ────────────────────────────────────────────────────────────
  const [search, setSearch] = useState('');
  // The receipt picked from a "1 of 2" tag: { key, order }.
  const [receiptFilter, setReceiptFilter] = useState(null);
  const [filterStatus, setFilterStatus] = useState(location.state?.status || '');
  const [filterVendorId, setFilterVendorId] = useState('');
  const [filterPlatformId, setFilterPlatformId] = useState('');
  const [filterPaymentId, setFilterPaymentId] = useState('');
  // A Dashboard custom range ({ from, to } days) comes along as dateRange.
  const [customRange] = useState(() => (isValidRange(location.state?.dateRange) ? location.state.dateRange : null));
  const [filterDateRange, setFilterDateRange] = useState(() => {
    const date = location.state?.dateFilter || '';
    return date === 'Custom' && !customRange ? '' : date;
  });
  const [filterTxnType, setFilterTxnType] = useState(''); // '' | 'sale' | 'buy'
  const [dashCardScope] = useState(location.state?.cardScope || '');
  // Unified mode: 'All' | 'Cashout' | 'Marketplace'
  // Dashboard sends platformMode as 'Cashout'.
  const navMode = location.state?.platformMode;
  const [txnMode, setTxnMode] = useState(
    navMode === 'Cashout' ? 'Cashout' : navMode === 'Marketplace' ? 'Marketplace' : 'All'
  );


  // ─── Dashboard filter toast ───────────────────────────────────────────────────
  // Fires once on mount when the page is opened from a dashboard click with
  // pre-applied filters, so the user immediately knows what context they're in.
  useEffect(() => {
    const state = location.state;
    if (!state) return;

    const parts = [];
    const mode = state.platformMode;         // 'Cashout' | 'Marketplace'
    const status = state.status;             // e.g. 'PURCHASED'
    const date = state.dateFilter;           // '7 Days' | '30 Days' | 'YTD' | 'All Time'
    const scope = state.cardScope;           // 'sold' | 'all'

    if (mode)   parts.push(mode === 'Cashout' ? 'Cashout' : 'Marketplace');
    if (status) parts.push(status.charAt(0) + status.slice(1).toLowerCase().replace('_', ' '));
    if (scope === 'sold') parts.push('Sales only');

    const dateLabel = date === '7 Days'  ? 'last 7 days'
                    : date === '30 Days' ? 'last 30 days'
                    : date === 'YTD'     ? 'year to date'
                    : date === 'All Time'? 'all time'
                    : date === 'Custom' && isValidRange(state.dateRange) ? rangeLabel(state.dateRange)
                    : null;

    if (parts.length === 0 && !dateLabel) return; // nothing dashboard-specific, skip toast

    const subject = parts.length > 0 ? parts.join(' · ') : 'All transactions';
    const suffix  = dateLabel ? ` · ${dateLabel}` : '';

    toast.info(`Viewing: ${subject}${suffix}`, {
      id: 'dashboard-filter-toast',
      duration: 10000,
      position: 'top-center',
      closeButton: true,
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []); // intentionally runs once on mount only

  const removeTxn = async (row) => {
    try {
      const path = row.isSale ? `/api/sales/${row.saleId}` : `/api/inventory/${row.rawId}`;
      const res = await apiFetch(path, {
        method: 'DELETE',
        credentials: 'include'
      });
      if (res.ok) {
        const removed = await res.json().catch(() => ({}));
        setConfirmDeleteId(null);
        toastWithUndo('Transaction deleted.', removed?.activity_id, invalidate.all);
        await invalidate.all();
      } else {
        const err = await res.json();
        console.error('Delete failed:', err);
        toast.error('Delete failed: ' + (err.error || 'Unknown error'));
      }
    } catch (err) {
      console.error('Delete error:', err);
      toast.error('Delete error: ' + err.message);
    }
  };

  const startEdit = (row) => {
    setEditingId(row.id);
    // Use the raw IDs stored on the row directly instead of reverse-looking up by name
    setEditData({
      product: row.product,
      vendorId: row.vendorId || '',
      platformId: row.platformId || '',
      qty: row.qty,
      cost: row.rawCost,
      sale: row.rawSale,
      status: row.editStatus ?? row.status,
      editStatus: row.editStatus,
      isSale: row.isSale,
      rawId: row.rawId,
      saleId: row.saleId,
      rawQtyOnHand: row.rawQtyOnHand,
      rawQtyPurchased: row.rawQtyPurchased,
      paymentMethodId: row.paymentMethodId || '',
      tracking_number: row.tracking_number || '',
      commission_fee: row.rawCommission ?? '',
      sale_date: row.rawSaleDate ? new Date(row.rawSaleDate).toISOString().split('T')[0] : '',
      payout_date: row.rawPayoutDate ? new Date(row.rawPayoutDate).toISOString().split('T')[0] : '',
    });
  };

  const cancelEdit = () => { setEditingId(null); setEditData({}); };

  // Cancelled/Returned/Disputed picked in a row's status: open that action
  // for the record instead of saving the label.
  const [statusAction, setStatusAction] = useState(null);
  const pickStatus = (row, value) => {
    if (!isActionStatus(value)) {
      setEditData(d => ({ ...d, status: value }));
      return;
    }
    const inv = transactions.find(t => t.id === row.rawId);
    const record = row.isSale ? inv?.sales?.find(s => s.id === row.saleId) : inv;
    if (!record) return;
    setStatusAction({ kind: row.isSale ? 'sale' : 'inventory', record, status: value });
  };

  // Helper: parse error response and show an informative toast, logging full detail to console
  const handleSaveError = (label, status, resJson) => {
    const details = resJson?.details;
    const summary = resJson?.error || `HTTP ${status}`;
    if (details?.length) {
      const fieldErrors = details.map(d => `${d.path}: ${d.message}`).join(' · ');
      console.error(`[saveEdit] ${label} failed (${status}):`, resJson);
      toast.error(`${label} failed — ${fieldErrors}`, { duration: 8000 });
    } else {
      console.error(`[saveEdit] ${label} failed (${status}):`, resJson);
      toast.error(`${label} failed: ${summary}`);
    }
  };

  const saveEdit = async () => {
    if (saving) return;
    const quantity = Number(editData.qty);
    if (!Number.isInteger(quantity) || quantity < 1) {
      toast.error('Quantity must be a whole number above zero.');
      return;
    }
    setSaving(true);
    try {
      const inventory = {
        payment_method_id: editData.paymentMethodId || null,
        vendor_id: editData.vendorId || null,
        tracking_number: editData.tracking_number || null,
      };
      // A purchase with a saved cashback rate takes the new card's rate at the
      // new store, the same default the detail window applies; the server then
      // moves the saved amount with it. One without a saved rate stays live.
      const original = transactions.find(t => t.id === editData.rawId);
      const cardOrStoreChanged = original && (String(original.payment_method_id ?? '') !== String(inventory.payment_method_id ?? '')
        || String(original.vendor_id ?? '') !== String(inventory.vendor_id ?? ''));
      if (cardOrStoreChanged && original.cashback_rate !== null && original.cashback_rate !== undefined) {
        inventory.cashback_rate = effectiveCashbackRate({
          payment_method: paymentMethods.find(method => String(method.id) === String(inventory.payment_method_id)),
          vendor: platforms.find(platform => String(platform.id) === String(inventory.vendor_id)),
        });
      }
      const body = { inventory, sales: [] };
      if (editData.isSale) {
        const parsedSale = parseFloat(editData.sale);
        body.sales.push({
          id: editData.saleId,
          quantity,
          // A sale with a Statuses step edits that step; an older one its old status.
          ...(editData.editStatus ? { workflow_status: editData.status } : { status: editData.status }),
          platform_id: editData.platformId || null,
          unit_price: !isNaN(parsedSale) ? parsedSale : undefined,
          commission_fee: parseFloat(editData.commission_fee) || 0,
          sale_date: editData.sale_date || undefined,
          payout_date: editData.payout_date || null,
        });
      } else {
        // The BUY row's quantity is every unit bought, so it's saved as is; the
        // units already out of stock (sold, or sent back) must still fit in it.
        const outOfStock = editData.rawQtyPurchased - editData.rawQtyOnHand;
        if (quantity < outOfStock) {
          toast.error(`Quantity can't be less than ${outOfStock}: that many are already sold or sent back.`);
          setSaving(false);
          return;
        }
        const onHandAfter = quantity - outOfStock;
        const parsedSale = parseFloat(editData.sale);
        const hasSalePrice = !isNaN(parsedSale) && parsedSale > 0;
        if (hasSalePrice && onHandAfter < 1) {
          toast.error('Nothing left on hand to sell from this purchase.');
          setSaving(false);
          return;
        }
        // Auto-set status to SOLD if a sale price or platform was provided
        const resolvedStatus = (hasSalePrice || editData.platformId) ? 'SOLD' : editData.status;
        Object.assign(inventory, {
          product_name: editData.product,
          unit_purchase_cost: parseFloat(editData.cost) || 0,
          qty_purchased: quantity,
          status: resolvedStatus,
        });
        if (hasSalePrice) {
          // A sale price on the BUY row sells what's left on hand.
          body.newSale = {
            quantity: onHandAfter,
            unit_price: parsedSale,
            platform_id: editData.platformId || null,
            status: 'SOLD',
          };
        }
      }
      const response = await apiFetch(`/api/inventory/${editData.rawId}/transaction`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(body),
      });
      if (!response.ok) {
        const resJson = await response.json().catch(() => ({}));
        handleSaveError('Transaction update', response.status, resJson);
        return;
      }
      const saved = await response.json().catch(() => ({}));
      await invalidate.all();
      toastWithUndo('Transaction saved.', saved?.activity_id, invalidate.all);
      setEditingId(null);
    } catch (err) {
      console.error('[saveEdit] unexpected error:', err);
      toast.error('Save error: ' + err.message);
    } finally {
      setSaving(false);
    }
  };

  // Build rows: only when the data changes, not on every click or keystroke.
  const rows = useMemo(() => {
  const rows = [];

  const getEffectiveCashbackRate = effectiveCashbackRate;

  transactions.forEach(inv => {
    // Per kept unit: units sent back to the store no longer carry any cost.
    const keptUnits = keptQuantity(inv);
    const unitTax = keptUnits > 0 ? inv.sales_tax / keptUnits : 0;
    const unitInboundShipping = keptUnits > 0 ? inv.shipping_cost_inbound / keptUnits : 0;

    // Every purchase keeps its BUY row, sold or not: it shows the purchase as
    // it happened (every unit bought, and what it cost less store refunds).
    // Each sale adds its own SALE row below it.
    {
      const displayQty = Number(inv.qty_purchased) || 0;
      const unsoldCost = allocatedCost(inv, keptUnits);
      const effectiveRate = getEffectiveCashbackRate(inv);
      rows.push({
        id: inv.id + '_unsold',
        rawId: inv.id,
        saleId: null,
        isSale: false,
        date: inv.purchase_date ? new Date(inv.purchase_date).toLocaleDateString() : '—',
        rawDate: inv.purchase_date || null,
        product: inv.product_name,
        vendor: inv.vendor?.name || 'Direct',
        vendorId: inv.vendor_id || '',
        platform: '',
        platformId: '',
        qty: displayQty,
        rawQtyOnHand: inv.qty_on_hand,
        rawQtyPurchased: inv.qty_purchased,
        rawCost: inv.unit_purchase_cost,
        cost: unsoldCost,
        rawSale: null,
        sale: null,
        profit: null,
        cashback: allocatedCashback(inv, keptUnits, effectiveRate),
        payment: inv.payment_method?.name || '',
        paymentMethodId: inv.payment_method_id || '',
        status: inv.status || 'PURCHASED',
        // Shown: the arrival status Statuses uses, or Sold once none are left.
        displayStatus: purchaseDisplayStatus(inv, purchaseArrivalStatus(inv)),
        editStatus: purchaseEditStatus(inv),
        soldText: partlySoldText(inv),
        tax: Number(inv.sales_tax) || 0,
        shipping: Number(inv.shipping_cost_inbound) || 0,
        category: inv.category || null,
        tracking_number: inv.tracking_number || null,
        account: inv.account?.name || '',
        refundedAmount: Number(inv.refunded_amount) || 0,
        refundedUnits: Number(inv.refunded_qty) || 0,
        orderNumber: inv.order_number || null,
        cancelled: Boolean(inv.cancelled_at),
        notes: inv.notes || null,
      });
    }

    if (inv.sales?.length > 0) {
      inv.sales.forEach(sale => {
        // Proportionally allocate tax, shipping, and fees based on qty sold vs qty purchased.
        // Only units still out of stock count: restored units already carry their
        // cost on the on-hand row above, and counting them here too adds them twice.
        const heldUnits = heldSaleQuantity(sale);
        const allocatedTax = unitTax * heldUnits;
        const allocatedShipping = unitInboundShipping * heldUnits;
        const economics = saleEconomics(inv, sale);
        const totalUnitCost = allocatedCost(inv, heldUnits);
        const profit = isRealizedSale(sale) ? economics.netProfit : 0;
        rows.push({
          id: sale.id,
          rawId: inv.id,
          saleId: sale.id,
          isSale: true,
          date: sale.sale_date ? new Date(sale.sale_date).toLocaleDateString() : '—',
          rawDate: sale.sale_date || null,
          product: inv.product_name,
          vendor: inv.vendor?.name || 'Direct',
          vendorId: inv.vendor_id || '',
          platform: sale.platform?.name || '',
          platformId: sale.platform_id || '',
          qty: sale.quantity,
          rawQtyOnHand: inv.qty_on_hand,
          rawQtyPurchased: inv.qty_purchased,
          rawCost: inv.unit_purchase_cost,
          cost: totalUnitCost,
          soldUnits: isRealizedSale(sale) ? heldSaleQuantity(sale) : 0,
          restoredUnits: Number(sale.restored_qty) || 0,
          rawSale: sale.unit_price,
          sale: sale.unit_price * sale.quantity,
          profit,
          cashback: economics.cashback,
          fees: (Number(sale.commission_fee) || 0) + (Number(sale.sale_shipping) || 0),
          payment: inv.payment_method?.name || '',
          paymentMethodId: inv.payment_method_id || '',
          status: sale.status || 'SOLD',
          // Shown and edited: the sale's step on Statuses.
          displayStatus: saleShownStatus(sale),
          editStatus: sale.workflow_status || undefined,
          workflowType: sale.workflow_type || null,
          saleKind: saleKind(sale),
          tax: allocatedTax,
          shipping: allocatedShipping,
          category: inv.category || null,
          tracking_number: inv.tracking_number || null,
          saleTracking: sale.tracking_number || null,
          account: inv.account?.name || '',
          rawCommission: sale.commission_fee,
          refundedAmount: Number(sale.refunded_amount) || 0,
          refundedUnits: Number(sale.refunded_qty) || 0,
          rawSaleDate: sale.sale_date,
          rawPayoutDate: sale.payout_date,
          saleGroupId: sale.sale_group_id || null,
          // The purchase's order number, for the Order # column (the receipt tag reads buy rows only).
          orderNumber: inv.order_number || null,
          notes: inv.notes || null,
          buyer: sale.buyer?.name || '',
          shipOut: Number(sale.sale_shipping) || 0,
          taxCollected: Number(sale.sale_tax_collected) || 0,
          paidAt: sale.paid_at || null,
          paidAmount: sale.paid_amount != null ? Number(sale.paid_amount) : null,
          payoutAccount: sale.payout_account || '',
          extraSaleTracking: sale.extra_tracking_numbers || [],
        });
      });
    }
  });

  // Newest day first; on the same day a sale sits above the buy it came from.
  const orderedRows = orderTransactionRows(rows);
  rows.length = 0;
  rows.push(...orderedRows);

  // Purchases from one receipt: same store, same day and same order number.
  // Only receipts with more than one purchase get a tag.
  {
    const groups = new Map();
    for (const row of rows) {
      if (row.isSale || !row.orderNumber) continue;
      const day = row.rawDate ? String(row.rawDate).slice(0, 10) : '';
      const key = `${row.vendorId}|${day}|${row.orderNumber.trim().toLowerCase()}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(row);
    }
    for (const [key, members] of groups) {
      if (members.length < 2) continue;
      members.forEach((row, i) => { row.receipt = { key, order: row.orderNumber, index: i + 1, count: members.length }; });
    }
  }

  // Items sold together in one sale (Record Sale with several items).
  {
    const groups = new Map();
    for (const row of rows) {
      if (!row.isSale || !row.saleGroupId) continue;
      if (!groups.has(row.saleGroupId)) groups.set(row.saleGroupId, []);
      groups.get(row.saleGroupId).push(row);
    }
    for (const [id, members] of groups) {
      if (members.length < 2) continue;
      const label = members[0].platform ? `Sale to ${members[0].platform}` : 'Sale';
      members.forEach((row, i) => { row.receipt = { key: `sale:${id}`, label, index: i + 1, count: members.length }; });
    }
  }
  return rows;
  }, [transactions]);

  // ─── Filtered rows: only when the data or a filter changes ───────────────────
  const filteredRows = useMemo(() => {
  // ─── Dashboard date cutoff ───────────────────────────────────────────────────
  const dashDateFrom = (() => {
    if (!filterDateRange || filterDateRange === 'All Time') return null;
    const todayUTC = new Date().toISOString().slice(0, 10);
    if (filterDateRange === '7 Days') {
      const d = new Date(todayUTC + 'T00:00:00.000Z');
      d.setUTCDate(d.getUTCDate() - 7);
      return d;
    }
    if (filterDateRange === '30 Days') {
      const d = new Date(todayUTC + 'T00:00:00.000Z');
      d.setUTCDate(d.getUTCDate() - 30);
      return d;
    }
    if (filterDateRange === 'YTD') {
      return new Date(`${new Date().getUTCFullYear()}-01-01T00:00:00.000Z`);
    }
    return null;
  })();

  // ─── Apply filters ───────────────────────────────────────────────────────────
  return rows.filter(row => {
    if (receiptFilter && row.receipt?.key !== receiptFilter.key) return false;
    if (search) {
      const q = search.toLowerCase();
      if (!row.product.toLowerCase().includes(q) && !row.vendor.toLowerCase().includes(q) && !row.platform.toLowerCase().includes(q))
        return false;
    }
    if (filterStatus) {
      const { type, status } = parseStatusFilter(filterStatus);
      if (!rowMatchesGroup(row, type)) return false;
      if (statusKey(row.displayStatus || row.status) !== statusKey(status)) return false;
    }
    if (filterVendorId && row.vendorId !== filterVendorId) return false;
    if (filterPlatformId && row.platformId !== filterPlatformId) return false;
    if (filterPaymentId && row.paymentMethodId !== filterPaymentId) return false;
    if (dashDateFrom) {
      const rowDate = new Date(row.rawDate || row.date);
      if (rowDate < dashDateFrom) return false;
    }
    // Custom range: the row's (UTC) day must be inside it, both ends included,
    // the same days the Dashboard counted.
    if (filterDateRange === 'Custom' && customRange) {
      const rowDate = new Date(row.rawDate || row.date);
      const key = Number.isNaN(rowDate.getTime()) ? '' : rowDate.toISOString().slice(0, 10);
      if (!key || key < customRange.from || key > customRange.to) return false;
    }
    if (dashCardScope === 'sold' && !row.isSale) return false;
    if (filterTxnType === 'sale' && !row.isSale) return false;
    if (filterTxnType === 'buy' && row.isSale) return false;
    // Toolbar mode filter (All / Cashout / Marketplace)
    if (txnMode === 'Cashout') {
      if (!row.isSale) return false;
      const platform = platforms.find(p => p.id === row.platformId);
      if (!platform || platform.type !== 'Cashout') return false;
    } else if (txnMode === 'Marketplace') {
      if (!row.isSale) return false;
      const platform = platforms.find(p => p.id === row.platformId);
      if (!platform || platform.type !== 'Marketplace') return false;
    }
    return true;
  });
  }, [rows, receiptFilter, search, filterStatus, filterVendorId, filterPlatformId, filterPaymentId,
    filterDateRange, customRange, dashCardScope, filterTxnType, txnMode, platforms]);

  // ─── Desktop paging ──────────────────────────────────────────────────────────
  // The table shows a page at a time. A filter change starts again at page 1;
  // the totals above still count every row the filters leave.
  const filterKey = JSON.stringify([receiptFilter?.key, search, filterStatus, filterVendorId, filterPlatformId,
    filterPaymentId, filterDateRange, filterTxnType, txnMode]);
  const [paging, setPaging] = useState({ key: filterKey, page: 0 });
  const pageCount = Math.max(1, Math.ceil(filteredRows.length / TABLE_PAGE_SIZE));
  const page = paging.key === filterKey ? Math.min(paging.page, pageCount - 1) : 0;
  const pageStart = page * TABLE_PAGE_SIZE;
  const pagedRows = filteredRows.slice(pageStart, pageStart + TABLE_PAGE_SIZE);
  const goToPage = (next) => {
    setPaging({ key: filterKey, page: Math.max(0, Math.min(next, pageCount - 1)) });
    tableScrollRef.current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
  };

  // Every row the filters leave, in the order shown (not just the cards a phone
  // has loaded). Money goes out as plain numbers, so a spreadsheet can add it up
  // and a loss isn't mistaken for a formula. Dates are the local day shown here.
  // The byte order mark makes Excel read names like "Pokémon" correctly.
  const exportCSV = () => {
    if (!filteredRows.length) {
      toast.error('No transactions to export');
      return;
    }
    const day = (value) => new Date(value).toLocaleDateString('en-CA');
    const amount = (value) => (value != null && Number.isFinite(Number(value)) ? roundCents(Number(value)) : '');
    const records = filteredRows.map(row => ({
      Date: row.rawDate ? day(row.rawDate) : '',
      Type: row.isSale ? 'Sale' : 'Purchase',
      Product: row.product || '',
      Category: row.category || '',
      Vendor: row.vendor || '',
      'Store Account': row.account || '',
      Platform: row.platform || '',
      Quantity: row.qty ?? '',
      Cost: amount(row.cost),
      'Sale Amount': amount(row.sale),
      Fees: amount(row.fees),
      Shipping: amount(row.shipping),
      Tax: amount(row.tax),
      Cashback: amount(row.cashback),
      Profit: amount(row.profit),
      'Payment Method': row.payment || '',
      Status: anyStatusLabel(row.displayStatus || row.status),
      // A sale's own number, never the one its purchase arrived under.
      'Tracking Number': (row.isSale ? row.saleTracking : row.tracking_number) || '',
    }));
    downloadFile(`transactions-${day(Date.now())}.csv`, `\uFEFF${csvText(records)}`, 'text/csv;charset=utf-8');
    toast.success(`Exported ${records.length} row${records.length === 1 ? '' : 's'} to CSV`);
  };

  // The card list below shows up to the md breakpoint.
  const phoneRows = usePhoneList(filteredRows, { query: '(max-width: 767px)' });
  // Turned-on columns the card doesn't already show.
  const cardColumns = columnOrder
    .filter(key => visibleCols[key] && !CARD_BUILT_IN.includes(key))
    .map(key => ALL_COLUMNS.find(c => c.key === key))
    .filter(Boolean);

  // ─── Summary stats derived from filteredRows (respond to all active filters) ────
  // A BUY row carries its whole purchase, so cost counts BUY rows only, never
  // their SALE rows too. With only sales shown (Sale, Cashout or Marketplace),
  // it's the cost of the units those sales took.
  const buyRowsShown    = filteredRows.filter(r => !r.isSale);
  const totalCostSum    = (buyRowsShown.length ? buyRowsShown : filteredRows).reduce((s, r) => s + (r.cost || 0), 0);
  const totalProfitSum  = filteredRows.filter(r => r.isSale).reduce((s, r) => s + (r.profit || 0), 0);
  const unsoldCount     = buyRowsShown.reduce((s, r) => s + Math.max(0, Number(r.rawQtyOnHand) || 0), 0);
  const soldCount       = filteredRows.reduce((s, r) => s + (r.soldUnits || 0), 0);
  // One purchase can show as several rows (units left on hand plus each sale).
  const purchaseCount   = new Set(filteredRows.map(r => r.rawId)).size;
  const saleRowCount    = filteredRows.filter(r => r.isSale).length;

  // Unique vendor/platform options derived from actual rows
  const vendorOptions = [...new Map(
    rows.filter(r => r.vendorId).map(r => [r.vendorId, { id: r.vendorId, name: r.vendor }])
  ).values()];
  const platformOptions = [...new Map(
    rows.filter(r => r.platformId).map(r => [r.platformId, { id: r.platformId, name: r.platform }])
  ).values()];

  // ─── Open a specific transaction (Expenses tab "Open purchase/sale" links) ───
  // A fully sold purchase has no purchase row, so fall back to any row of the
  // same batch -- the detail modal edits the purchase from either.
  const openTarget = location.state?.openTransaction;
  useEffect(() => {
    if (!openTarget || isLoading) return;
    const row = openTarget.saleId
      ? rows.find(r => r.saleId === openTarget.saleId)
      : rows.find(r => r.rawId === openTarget.inventoryId && !r.isSale) || rows.find(r => r.rawId === openTarget.inventoryId);
    if (row) setExpandedRow(row);
    else toast.error('That transaction no longer exists.');
    navigate(location.pathname, { replace: true, state: null });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openTarget, isLoading]);

  const [showMobileFilters, setShowMobileFilters] = useState(false);
  // A "1 of 2" tag shows only those rows; on phones the filter row (where the
  // chip that undoes it lives) opens too, so the way back is in sight.
  const pickReceipt = (receipt) => { setReceiptFilter(receipt); setShowMobileFilters(true); };
  const activeFilterCount = [filterStatus, filterVendorId, filterPlatformId, filterPaymentId, filterDateRange].filter(Boolean).length;

  // ─── Render ─────────────────────────────────────────────────────────────────
  if (isLoading) return <PageLoader variant="table" />;
  if (isLoadingError) return <LoadError title="Transactions" what="your transactions" onRetry={() => refetchTransactions()} />;

  return (
    <>
    <div className="h-full overflow-y-auto px-4 py-6 sm:px-6">
      
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between mb-6 gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white mb-1">Transactions</h1>
          <p className="text-sm text-gray-400">Track and manage your purchases by mode</p>
        </div>
        {(txnMode !== 'All' || filterDateRange || dashCardScope) && (
          <div className="flex flex-wrap items-center gap-2">
            {txnMode !== 'All' && (
              <span className={`flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium border ${
                txnMode === 'Cashout'
                  ? 'bg-yellow-500/10 border-yellow-500/30 text-yellow-300'
                  : 'bg-blue-500/10 border-blue-500/30 text-blue-300'
              }`}>
                {txnMode === 'Cashout' ? <Zap className="w-3 h-3" /> : <Globe className="w-3 h-3" />}
                {txnMode} only
              </span>
            )}
            {filterDateRange && (
              <span className="flex items-center gap-1.5 px-3 py-1 rounded-full bg-indigo-500/10 border border-indigo-500/30 text-indigo-300 text-xs font-medium whitespace-nowrap">
                <Calendar className="w-3 h-3" /> {filterDateRange === 'Custom' && customRange ? rangeLabel(customRange) : filterDateRange}
              </span>
            )}
            {dashCardScope === 'sold' && (
              <span className="flex items-center gap-1.5 px-3 py-1 rounded-full bg-green-500/10 border border-green-500/30 text-green-300 text-xs font-medium">
                Sales only
              </span>
            )}
            <button
              onClick={() => navigate('/transactions')}
              className="flex items-center gap-1 px-2 py-1 rounded-full bg-white/5 border border-white/10 text-gray-400 text-xs hover:text-gray-200 hover:bg-white/10 transition-colors"
              title="Clear all filters"
            >
              <X className="w-3 h-3" /> Clear all
            </button>
          </div>
        )}
      </div>

      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
        <div className="flex gap-1 p-1 rounded-xl bg-[#111318] border border-white/5 w-full sm:w-max">
          {[['All', List, 'text-purple-400'], ['Cashout', Tag, 'text-yellow-400'], ['Marketplace', Globe, 'text-blue-400']].map(([mode, Icon, iconColor]) => {
            const active = txnMode === mode;
            return (
              <button
                key={mode}
                type="button"
                onClick={() => setTxnMode(mode)}
                className={`flex flex-1 sm:flex-none items-center justify-center gap-2 px-3 sm:px-4 py-2 rounded-lg text-sm font-medium transition-all ${
                  active
                    ? 'text-white bg-white/[0.08] border border-white/10 shadow-sm'
                    : 'text-gray-400 hover:text-gray-200 border border-transparent hover:bg-white/5'
                }`}
              >
                {/* Icons drop out under 360px so all three labels fit a 320px phone. */}
                <Icon className={`w-4 h-4 shrink-0 max-[359px]:hidden ${active ? iconColor : ''}`} />
                {mode}
              </button>
            );
          })}
        </div>
        <div className="flex items-center gap-2">
          <div ref={colsRef} className="relative">
            <button
              onClick={() => setColsOpen(v => !v)}
              className={`flex items-center gap-2 px-3 py-1.5 rounded-lg border text-xs font-medium transition-colors ${colsOpen ? 'border-indigo-500/40 bg-indigo-500/10 text-indigo-300' : 'border-white/10 bg-white/[0.02] text-gray-300 hover:bg-white/5'}`}
            >
              <Columns className="w-3.5 h-3.5" /> Columns
            </button>
            {colsOpen && (
              <div className="absolute top-full right-0 mt-1.5 z-50 w-56 max-w-[calc(100vw-2rem)] max-h-[min(70vh,32rem)] overflow-y-auto overscroll-contain rounded-xl bg-[#16181d] border border-white/10 shadow-2xl p-3">
                <div className="flex items-center justify-between mb-2">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-gray-500">Toggle Columns</p>
                  <button
                    onClick={() => setVisibleCols(DEFAULT_COLS)}
                    className="text-[11px] text-indigo-400 hover:text-indigo-300 transition-colors"
                  >Reset</button>
                </div>
                <div className="space-y-0.5">
                  {columnOrder.map((colKey, index) => {
                    const col = ALL_COLUMNS.find(c => c.key === colKey);
                    if (!col) return null;
                    return (
                      <div key={col.key} className="flex items-center justify-between px-1.5 py-1 hover:bg-white/5 rounded group">
                        <label className="flex items-center gap-2.5 cursor-pointer flex-1">
                          <input
                            type="checkbox"
                            checked={!!visibleCols[col.key]}
                            onChange={e => setVisibleCols(v => ({ ...v, [col.key]: e.target.checked }))}
                            className="w-3.5 h-3.5 rounded border-gray-600 bg-gray-800 accent-indigo-500 cursor-pointer"
                          />
                          <span className="text-xs text-gray-300 group-hover:text-white transition-colors">{col.label}</span>
                        </label>
                        <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 [@media(pointer:coarse)]:opacity-100 transition-opacity">
                          <button
                            onClick={() => moveColumn(col.key, -1)}
                            disabled={index === 0}
                            className="p-0.5 hover:bg-white/10 rounded text-gray-500 hover:text-indigo-400 transition-colors disabled:opacity-30 disabled:cursor-default"
                            title="Move column left"
                          >
                            <ChevronLeft className="w-3 h-3" />
                          </button>
                          <button
                            onClick={() => moveColumn(col.key, 1)}
                            disabled={index === columnOrder.length - 1}
                            className="p-0.5 hover:bg-white/10 rounded text-gray-500 hover:text-indigo-400 transition-colors disabled:opacity-30 disabled:cursor-default"
                            title="Move column right"
                          >
                            <ChevronRight className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={exportCSV}
            className="page-btn page-btn-secondary page-btn-sm"
          >
            <Download className="w-3.5 h-3.5" /> CSV
          </button>
          <button 
            onClick={() => toast('Coming Soon')}
            aria-label="Table settings"
            className="page-btn page-btn-secondary page-btn-sm page-btn-icon"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Summary Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-3 mb-6 [&>*:last-child]:col-span-2 sm:[&>*:last-child]:col-span-1">
        <StatCard compact label="Rows Shown" value={filteredRows.length} sub={`${purchaseCount} purchase${purchaseCount !== 1 ? 's' : ''} · ${saleRowCount} sale${saleRowCount !== 1 ? 's' : ''}`} icon={Package} iconColor="var(--dp-text-secondary)" />
        <StatCard compact label="Unsold Units" value={unsoldCount} icon={Tag} tone="amber" />
        <StatCard compact label="Sold / Done" value={soldCount} icon={Check} tone="green" />
        <StatCard compact label="Total Cost" value={`$${formatMoney(roundCents(totalCostSum))}`} sub="Rows shown, less refunds" icon={DollarSign} tone="red" />
        <StatCard compact label="Total Profit" value={formatDollars(roundCents(totalProfitSum))} icon={DollarSign} tone="green" />
      </div>

      {/* Search and Filters */}
      <div className="card p-3 mb-6 bg-[#0f1115]">
        <div className="flex flex-col md:flex-row gap-3">
          {/* Search + Sale/Buy toggle */}
          <div className="flex items-center gap-2 flex-1 max-sm:flex-wrap">
            <div className="flex-1 relative max-sm:basis-full">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-500" />
              <input
                type="text"
                value={search}
                onChange={e => setSearch(e.target.value)}
                aria-label="Search products, stores, platforms" placeholder="Search products, stores, platforms..."
                className="w-full bg-[#16181d] border border-white/5 rounded-lg pl-9 pr-4 py-2 text-sm text-white focus:outline-none focus:border-white/20 transition-colors"
              />
            </div>
            {/* Sale / Buy type filter */}
            <div className="flex gap-0.5 p-0.5 rounded-lg bg-[#16181d] border border-white/5 shrink-0">
              {[['', 'All'], ['sale', 'Sale'], ['buy', 'Buy']].map(([val, label]) => (
                <button
                  key={val}
                  type="button"
                  onClick={() => setFilterTxnType(val)}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium transition-all ${
                    filterTxnType === val
                      ? val === 'sale'
                        ? 'bg-green-500/15 text-green-400 border border-green-500/20'
                        : val === 'buy'
                        ? 'bg-blue-500/15 text-blue-400 border border-blue-500/20'
                        : 'bg-white/[0.08] text-white border border-white/10'
                      : 'text-gray-500 hover:text-gray-300 border border-transparent'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setShowMobileFilters(open => !open)}
              aria-expanded={showMobileFilters}
              className="md:hidden flex items-center gap-1 h-9 px-2.5 rounded-lg border border-white/10 text-gray-300 text-xs font-medium shrink-0"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              <span className="sr-only">Filters</span>
              {activeFilterCount > 0 && <span>{activeFilterCount}</span>}
            </button>
          </div>
          {/* Dropdowns */}
          <div className={`${showMobileFilters ? 'flex' : 'hidden'} md:flex flex-wrap gap-2 [&>select]:flex-1 [&>select]:min-w-[130px] sm:[&>select]:flex-none sm:[&>select]:min-w-0`}>
            <select
              aria-label="Filter by status"
              value={filterStatus}
              onChange={e => setFilterStatus(e.target.value)}
              className="bg-[#16181d] border border-white/5 rounded-lg px-3 py-2 text-sm text-gray-300 focus:outline-none focus:border-white/20 appearance-none"
            >
              <option value="">All Statuses</option>
              {FILTER_STATUS_GROUPS.map(g => (
                <optgroup key={g.type} label={g.label}>
                  {g.statuses.map(s => <option key={s} value={`${g.type}:${s}`}>{s === 'SOLD' ? 'Sold (none left)' : anyStatusLabel(s)}</option>)}
                </optgroup>
              ))}
            </select>
            <select
              aria-label="Filter by store"
              value={filterVendorId}
              onChange={e => setFilterVendorId(e.target.value)}
              className="bg-[#16181d] border border-white/5 rounded-lg px-3 py-2 text-sm text-gray-300 focus:outline-none focus:border-white/20 appearance-none"
            >
              <option value="">All Vendors</option>
              {vendorOptions.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
            </select>
            <select
              aria-label="Filter by platform"
              value={filterPlatformId}
              onChange={e => setFilterPlatformId(e.target.value)}
              className="bg-[#16181d] border border-white/5 rounded-lg px-3 py-2 text-sm text-gray-300 focus:outline-none focus:border-white/20 appearance-none"
            >
              <option value="">All Platforms</option>
              {platformOptions.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            <select
              aria-label="Filter by payment method"
              value={filterPaymentId}
              onChange={e => setFilterPaymentId(e.target.value)}
              className="bg-[#16181d] border border-white/5 rounded-lg px-3 py-2 text-sm text-gray-300 focus:outline-none focus:border-white/20 appearance-none"
            >
              <option value="">All Payment Methods</option>
              {paymentMethods.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            {/* Date Range filter */}
            <select
              aria-label="Filter by date"
              value={filterDateRange}
              onChange={e => setFilterDateRange(e.target.value)}
              className={`border rounded-lg px-3 py-2 text-sm focus:outline-none appearance-none transition-colors ${
                filterDateRange
                  ? 'bg-indigo-500/10 border-indigo-500/30 text-indigo-300 focus:border-indigo-400'
                  : 'bg-[#16181d] border-white/5 text-gray-300 focus:border-white/20'
              }`}
            >
              <option value="">All Time</option>
              <option value="7 Days">Last 7 Days</option>
              <option value="30 Days">Last 30 Days</option>
              <option value="YTD">Year to Date</option>
              {customRange && <option value="Custom">{rangeLabel(customRange)}</option>}
            </select>
            {receiptFilter && (
              <button
                type="button"
                onClick={() => setReceiptFilter(null)}
                aria-label={`Stop showing only ${receiptFilter.label ? `this ${receiptFilter.label.toLowerCase()}` : `receipt ${receiptFilter.order}`}`}
                className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium text-indigo-300 bg-indigo-500/10 border border-indigo-500/30 hover:bg-indigo-500/20 transition-colors"
              >
                <Receipt className="w-3.5 h-3.5" /> {receiptFilter.label || `Receipt #${receiptFilter.order}`} <X className="w-3.5 h-3.5" />
              </button>
            )}
            {(search || receiptFilter || filterStatus || filterVendorId || filterPlatformId || filterPaymentId || filterDateRange || filterTxnType) && (
              <button
                onClick={() => { setSearch(''); setReceiptFilter(null); setFilterStatus(''); setFilterVendorId(''); setFilterPlatformId(''); setFilterPaymentId(''); setFilterDateRange(''); setFilterTxnType(''); }}
                className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium text-gray-400 hover:text-white bg-white/5 hover:bg-white/10 border border-white/5 transition-colors"
              >
                <X className="w-3.5 h-3.5" /> Clear
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Bulk Actions Banner */}
      {selectedIds.length > 0 && (
        <div className="card mb-6 bg-indigo-900/20 border border-indigo-500/30 p-3 flex items-center justify-between">
          <span className="text-sm font-medium text-indigo-300">
            {selectedIds.length} item{selectedIds.length > 1 ? 's' : ''} selected
          </span>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setSelectedIds([])}
              className="px-3 py-1.5 text-xs font-medium text-gray-400 hover:text-white transition-colors"
            >
              Cancel
            </button>
            <button
              onClick={async () => {
                if (!window.confirm(`Are you sure you want to delete ${selectedIds.length} items?`)) return;
                setSaving(true);
                let errors = 0;
                const activityIds = [];
                for (const id of selectedIds) {
                  const row = filteredRows.find(r => r.id === id);
                  if (!row) continue;
                  try {
                    const path = row.isSale ? `/api/sales/${row.saleId}` : `/api/inventory/${row.rawId}`;
                    const res = await apiFetch(path, {
                      method: 'DELETE',
                      credentials: 'include'
                    });
                    if (!res.ok) errors++;
                    else activityIds.push((await res.json().catch(() => ({}))).activity_id);
                  } catch (e) {
                    errors++;
                  }
                }
                setSaving(false);
                if (errors > 0) toast.error(`Failed to delete ${errors} items.`);
                else toastWithUndo(`Successfully deleted ${selectedIds.length} items.`, activityIds, invalidate.all);
                setSelectedIds([]);
                await invalidate.all();
              }}
              className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-red-500/10 hover:bg-red-500/20 text-red-400 text-xs font-medium transition-colors border border-red-500/20"
            >
              <Trash2 className="w-3.5 h-3.5" /> Delete Selected
            </button>
          </div>
        </div>
      )}

      {/* Mobile card list — phones only */}
      {isPhone && (
      <div className="txn-card-list space-y-2 mb-4">
        {filteredRows.length === 0 && (
          <div className="text-center text-gray-500 text-sm py-8">
            {isLoading ? 'Loading transactions...' : rows.length === 0 ? 'No transactions recorded yet.' : 'No results match your filters.'}
          </div>
        )}
        {phoneRows.visible.map(row => (
          <div
            key={row.id}
            className="card bg-[#0f1115] p-4 rounded-xl border border-white/[0.06] flex flex-col gap-2"
          >
            {/* Top row: type badge + product + expand */}
            <div className="flex items-start justify-between gap-2">
              {/* Names wrap to two lines so the end (often the color, as in
                  "Fire TV Stick - White") still shows on a small phone. */}
              <div className="flex items-start gap-2 min-w-0">
                <TypePill row={row} />
                <p className="text-sm font-semibold text-gray-100 line-clamp-2 leading-snug" title={row.product}>{row.product}</p>
                {row.restoredUnits > 0 ? <BackInStockBadge units={row.restoredUnits} /> : null}
                <ProductNoteButton productName={row.product} />
              </div>
              <button
                type="button"
                aria-label={`Open details for ${row.product}`}
                onClick={() => setExpandedRow(row)}
                className="shrink-0 w-7 h-7 flex items-center justify-center rounded-lg hover:bg-white/10 text-gray-500 hover:text-white transition-colors"
              >
                <Maximize2 className="w-3.5 h-3.5" />
              </button>
            </div>

            {/* Middle row: date · vendor · platform · status */}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-500">
              {row.date && <span>{row.date}</span>}
              {row.vendor && <span>{row.vendor}</span>}
              {row.platform && <span className="text-gray-400">{row.platform}</span>}
              <RowStatus row={row} />
              <ReceiptTag receipt={row.receipt} onPick={pickReceipt} />
            </div>

            {/* Columns turned on in the Columns menu, in their order. Fields
                this row has nothing for are left out. */}
            {(() => {
              const fields = cardColumns
                .map(col => ({ col, value: columnValue(col.key, row) }))
                // Qty is on by default: a card names it only when it's more than one.
                .filter(f => f.value != null && !(f.col.key === 'qty' && Number(row.qty) <= 1));
              if (!fields.length) return null;
              return (
                <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5">
                  {fields.map(({ col, value }) => (
                    <div key={col.key} className={`min-w-0 ${col.key === 'notes' || col.key === 'tracking' ? 'col-span-2' : ''}`}>
                      <dt className="text-[11px] text-gray-600 uppercase tracking-wider">{col.label}</dt>
                      <dd className="min-w-0">{value}</dd>
                    </div>
                  ))}
                </dl>
              );
            })()}

            {/* Bottom row: cost → sale → profit */}
            {/* Wraps on narrow phones: five money columns don't fit one line at 360px. */}
            <div className="flex flex-wrap items-start gap-x-4 gap-y-2 pt-1 border-t border-white/[0.04]">
              <div>
                <p className="text-[11px] text-gray-600 uppercase tracking-wider mb-0.5">Cost</p>
                <p className="text-sm font-semibold text-blue-400">${formatMoney(row.cost)}</p>
              </div>
              {row.sale != null && (
                <div>
                  <p className="text-[11px] text-gray-600 uppercase tracking-wider mb-0.5">Sale</p>
                  <p className="text-sm font-semibold text-green-400">${formatMoney(row.sale)}</p>
                </div>
              )}
              {!row.isSale && isRefunded(row) && (
                <div>
                  <p className="text-[11px] text-gray-600 uppercase tracking-wider mb-0.5">Sale</p>
                  <RefundPill row={row} />
                </div>
              )}
              {row.fees > 0 && (
                <div>
                  <p className="text-[11px] text-gray-600 uppercase tracking-wider mb-0.5">Fees</p>
                  <p className="text-sm font-semibold text-gray-300">-${formatMoney(row.fees)}</p>
                </div>
              )}
              {row.isSale && row.cashback > 0 && (
                <div>
                  <p className="text-[11px] text-gray-600 uppercase tracking-wider mb-0.5">Cashback</p>
                  <p className="text-sm font-semibold text-gray-300">+${formatMoney(row.cashback)}</p>
                </div>
              )}
              {Number.isFinite(row.profit) && (
                <div className="ml-auto">
                  <p className="text-[11px] text-gray-600 uppercase tracking-wider mb-0.5 text-right">Profit</p>
                  <p className={`text-sm font-bold ${row.profit >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                    {row.profit >= 0 ? '+' : '-'}${formatMoney(Math.abs(row.profit))}
                  </p>
                </div>
              )}
            </div>

            {/* Actions */}
            <div className="flex items-center gap-2 pt-1">
              <button
                onClick={() => startEdit(row)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-white/5 hover:bg-white/10 text-gray-400 hover:text-white border border-white/10 transition-colors"
              >
                <Edit2 className="w-3 h-3" /> Edit
              </button>
              <button
                type="button"
                onClick={() => setDeleteTarget(row)}
                className="ml-auto flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors border bg-white/5 hover:bg-red-500/10 text-gray-500 hover:text-red-400 border-white/10"
              >
                <Trash2 className="w-3 h-3" />
                Delete
              </button>
            </div>
          </div>
        ))}
        <ShowMoreButton hiddenCount={phoneRows.hiddenCount} onClick={phoneRows.showMore} />
      </div>
      )}

      <ConfirmDialog
        open={!!deleteTarget}
        title={deleteTarget?.isSale ? 'Delete this sale?' : 'Delete this purchase?'}
        consequence={deleteTarget?.isSale
          ? `The sale of ${deleteTarget.product} and its refunds are removed, and any units it still holds go back into stock.`
          : `${deleteTarget?.product} is removed along with every sale and refund linked to it. This can't be undone.`}
        confirmLabel="Delete"
        busy={deleting}
        onConfirm={async () => {
          setDeleting(true);
          await removeTxn(deleteTarget);
          setDeleting(false);
          setDeleteTarget(null);
        }}
        onClose={() => setDeleteTarget(null)}
      />

      {!isPhone && (<>
      {/* Top scrollbar mirror — tablet and up */}
      <div
        ref={topScrollRef}
        onScroll={handleTopScroll}
        className="overflow-x-auto mb-1 table-scrollbar"
        style={{ height: '12px' }}
      >
        <div ref={topScrollInnerRef} style={{ height: '1px' }} />
      </div>

      {/* Table — tablet and up */}
      <div ref={tableScrollRef} onScroll={handleTableScroll} className="card overflow-x-auto bg-[#0f1115] table-scrollbar">
        <table className="txn-table w-full text-left whitespace-nowrap">
          <thead>
            <tr className="border-b border-white/[0.06] text-[11px] uppercase font-semibold text-gray-500 tracking-widest">
              <th className="px-4 py-3.5 w-10 sticky left-0 z-20 bg-[#0f1115]">
                <input
                  type="checkbox"
                  aria-label="Select all rows"
                  className="w-3.5 h-3.5 rounded border-gray-600 bg-gray-800 accent-indigo-500"
                  checked={filteredRows.length > 0 && selectedIds.length === filteredRows.length}
                  onChange={(e) => {
                    if (e.target.checked) {
                      setSelectedIds(filteredRows.map(r => r.id));
                    } else {
                      setSelectedIds([]);
                    }
                  }}
                />
              </th>
              <th className="px-2 py-3.5 w-8"></th>
              <th className="px-2 py-3.5 w-16"></th>
              {columnOrder.map((colKey, index) => {
                if (!visibleCols[colKey]) return null;
                const colDef = ALL_COLUMNS.find(c => c.key === colKey);
                if (!colDef) return null;
                
                const minWidths = {
                  date: 'min-w-[100px]', product: 'min-w-40', vendor: 'min-w-[120px]', platform: 'min-w-[120px]',
                  qty: 'w-16 text-center', cost: 'min-w-[90px]', sale: 'min-w-[90px]', commission: 'min-w-[90px]', profit: 'min-w-[90px]',
                  cashback: 'min-w-[90px]', payment: 'min-w-[160px]', status: 'min-w-[130px]', retail: 'min-w-[100px]',
                  tax: 'min-w-[90px]', shipping: 'min-w-[90px]', category: 'min-w-[110px]', tracking: 'min-w-[120px]',
                  account: 'min-w-[130px]', orderNumber: 'min-w-[120px]', buyer: 'min-w-[120px]', unitCost: 'min-w-[90px]',
                  shipOut: 'min-w-[100px]', taxCollected: 'min-w-[100px]', refunded: 'min-w-[100px]', payoutDate: 'min-w-[100px]',
                  paid: 'min-w-[110px]', payoutAccount: 'min-w-[130px]', notes: 'min-w-[200px]'
                };
                
                return (
                  <th key={colKey} className={`px-4 py-3.5 ${minWidths[colKey] || ''}`}>
                    {colDef.label}
                  </th>
                );
              })}
              <th className="px-4 py-3.5 w-20 sticky right-0 z-20 bg-[#0f1115]"></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/[0.02]">
            {filteredRows.length === 0 && (
              <tr>
                <td colSpan={3 + Object.values(visibleCols).filter(Boolean).length} className="px-4 py-8 text-center text-gray-500 text-sm">
                  {isLoading ? 'Loading transactions...' : rows.length === 0 ? 'No transactions recorded yet.' : 'No results match your filters.'}
                </td>
              </tr>
            )}
            {pagedRows.map((row) => {
              const isEditing = editingId === row.id;
              return (
                <tr
                  key={row.id}
                  onMouseLeave={() => { if (confirmDeleteId === row.id) setConfirmDeleteId(null); }}
                  className={`transition-colors group ${
                    isEditing
                      ? 'bg-indigo-950/20 border-l-2 border-indigo-500/50'
                      : 'hover:bg-white/[0.025] border-l-2 border-transparent'
                  }`}
                >
                  <td className="px-4 py-3.5 sticky left-0 z-10 bg-[#0f1115]">
                    <input
                      type="checkbox"
                      aria-label={`Select ${row.product}`}
                      className="w-3.5 h-3.5 rounded border-gray-600 bg-gray-800 accent-indigo-500"
                      checked={selectedIds.includes(row.id)}
                      onChange={(e) => {
                        if (e.target.checked) {
                          setSelectedIds(prev => [...prev, row.id]);
                        } else {
                          setSelectedIds(prev => prev.filter(id => id !== row.id));
                        }
                      }}
                    />
                  </td>
                  <td className="px-2 py-3.5 text-gray-600">
                    <button
                      type="button"
                      aria-label={`Open details for ${row.product}`}
                      onClick={() => setExpandedRow(row)}
                      className="block rounded hover:text-gray-300 transition-colors"
                    >
                      <Maximize2 className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </td>
                  <td className="px-2 py-3.5">
                    <TypePill row={row} />
                  </td>

                  {/* Dynamic Columns */}
                  {columnOrder.map(colKey => {
                    if (!visibleCols[colKey]) return null;
                    switch(colKey) {
                      case 'date': return (
                        <td key="date" className="px-4 py-3.5">
                          {isEditing && editData.isSale ? (
                            <input aria-label="Sale date" type="date" value={editData.sale_date || ''} onChange={e => setEditData(d => ({ ...d, sale_date: e.target.value }))} className="bg-[#0d0d18] border border-indigo-500/40 rounded px-1.5 py-0.5 text-xs text-white" title="Sale Date" />
                          ) : (
                            <span className="text-xs text-gray-400 bg-white/[0.04] px-2 py-1 rounded-md whitespace-nowrap">{row.date}</span>
                          )}
                        </td>
                      );
                      case 'product': return (
                        <td key="product" className="px-2 py-3.5 min-w-40 max-w-[190px]">
                          {isEditing ? (
                            <EditInput label="Product" value={editData.product} onChange={v => setEditData(d => ({ ...d, product: v }))} className="min-w-[180px]" />
                          ) : (
                            <>
                            <div className="flex items-center gap-1">
                              <p className="text-sm font-semibold text-gray-100 leading-tight truncate" title={row.product}>{row.product}</p>
                              {row.restoredUnits > 0 ? <BackInStockBadge units={row.restoredUnits} /> : null}
                              <ProductNoteButton productName={row.product} />
                            </div>
                            {row.receipt && <div className="mt-1"><ReceiptTag receipt={row.receipt} onPick={pickReceipt} /></div>}
                            </>
                          )}
                        </td>
                      );
                      case 'vendor': return (
                        <td key="vendor" className="px-4 py-3.5 min-w-[120px] max-w-[170px]">
                          {isEditing ? (
                            <EditSelect
                              value={editData.vendorId}
                              onChange={v => setEditData(d => ({ ...d, vendorId: v }))}
                              options={platforms.filter(p => p.type === 'Vendor')}
                              placeholder="Select vendor..."
                            />
                          ) : (
                            <span className="block truncate text-xs text-gray-300" title={row.vendor || undefined}>{row.vendor}</span>
                          )}
                        </td>
                      );
                      case 'platform': return (
                        <td key="platform" className="px-4 py-3.5 min-w-[120px] max-w-[170px]">
                          {isEditing ? (
                            <EditSelect
                              value={editData.platformId}
                              onChange={v => setEditData(d => ({ ...d, platformId: v }))}
                              options={platforms.filter(p => p.type === 'Cashout' || p.type === 'Marketplace')}
                              placeholder="Select platform..."
                            />
                          ) : (
                            <span className="block truncate text-xs text-gray-400" title={row.platform || undefined}>{row.platform || '—'}</span>
                          )}
                        </td>
                      );
                      case 'qty': return (
                        <td key="qty" className="px-4 py-3.5 w-16 text-center">
                          {isEditing ? (
                            <EditInput label="Quantity" type="number" value={editData.qty} onChange={v => setEditData(d => ({ ...d, qty: v }))} className="w-14 text-center" />
                          ) : (
                            <span className="text-sm font-semibold text-gray-200">{row.qty}</span>
                          )}
                        </td>
                      );
                      case 'cost': return (
                        <td key="cost" className="px-4 py-3.5">
                          {isEditing ? (
                            <div>
                              <EditInput label="Cost" type="number" value={editData.cost} onChange={v => setEditData(d => ({ ...d, cost: v }))} className="w-24" />
                              <p className="text-[11px] text-gray-600 mt-0.5">per unit</p>
                            </div>
                          ) : (
                            <span className="text-sm font-semibold text-blue-400">${formatMoney(row.cost)}</span>
                          )}
                        </td>
                      );
                      case 'sale': return (
                        <td key="sale" className="px-4 py-3.5">
                          {isEditing && editData.isSale ? (
                            <div>
                              <EditInput label="Sale price" type="number" value={editData.sale ?? ''} onChange={v => setEditData(d => ({ ...d, sale: v }))} className="w-24" />
                              <p className="text-[11px] text-gray-600 mt-0.5">per unit</p>
                            </div>
                          ) : (
                            !row.isSale && isRefunded(row)
                              ? <RefundPill row={row} />
                              : <span className="text-sm font-semibold text-green-400">{row.sale ? `$${formatMoney(row.sale)}` : <span className="text-gray-600 font-normal">—</span>}</span>
                          )}
                        </td>
                      );
                      case 'commission': return (
                        <td key="commission" className="px-4 py-3.5">
                          {isEditing && editData.isSale ? (
                            <EditInput label="Commission" type="number" value={editData.commission_fee} onChange={v => setEditData(d => ({ ...d, commission_fee: v }))} className="w-20 text-red-300" />
                          ) : (
                            <span className="text-sm font-semibold text-red-400">{row.rawCommission != null ? `-$${formatMoney(row.rawCommission)}` : <span className="text-gray-600 font-normal">—</span>}</span>
                          )}
                        </td>
                      );
                      case 'profit': return (
                        <td key="profit" className="px-4 py-3.5">
                          {Number.isFinite(row.profit) ? (
                            <span className={`text-sm font-bold ${row.profit >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                              {formatSignedDollars(row.profit)}
                            </span>
                          ) : <span className="text-gray-600">—</span>}
                        </td>
                      );
                      case 'cashback': return (
                        <td key="cashback" className="px-4 py-3.5">
                          <span className="text-xs font-medium text-pink-400">${formatMoney(row.cashback)}</span>
                        </td>
                      );
                      case 'payment': return (
                        <td key="payment" className="px-4 py-3.5">
                          {isEditing ? (
                            <EditSelect
                              label="Payment method"
                              value={editData.paymentMethodId}
                              onChange={v => setEditData(d => ({ ...d, paymentMethodId: v }))}
                              options={paymentMethods}
                              placeholder="Select card..."
                            />
                          ) : (
                            <span className="text-xs text-gray-300">{row.payment}</span>
                          )}
                        </td>
                      );
                      case 'status': return (
                        <td key="status" className="px-4 py-3.5 min-w-[130px]">
                          {isEditing ? (
                            <EditSelect
                              label="Status"
                              value={editData.status}
                              onChange={v => pickStatus(row, v)}
                              options={withCurrent(row.isSale ? (row.editStatus ? correctableSaleStatuses(row.workflowType) : SALE_STATUSES) : STATUSES, editData.status).map(s => ({ id: s, name: anyStatusLabel(s) }))}
                              placeholder=""
                            />
                          ) : <span className="flex flex-wrap items-center gap-x-2 gap-y-1"><RowStatus row={row} /></span>}
                        </td>
                      );
                      case 'retail': return (
                        <td key="retail" className="px-4 py-3.5">
                          {row.rawSale != null
                            ? <span className="text-xs font-medium text-gray-300">${formatMoney(row.rawSale)}</span>
                            : <span className="text-gray-600">—</span>
                          }
                        </td>
                      );
                      case 'tax': return (
                        <td key="tax" className="px-4 py-3.5">
                          <span className="text-xs font-medium text-amber-400">${formatMoney((Number.isFinite(row.tax) ? row.tax : 0))}</span>
                        </td>
                      );
                      case 'shipping': return (
                        <td key="shipping" className="px-4 py-3.5">
                          <span className="text-xs font-medium text-sky-400">${formatMoney((Number.isFinite(row.shipping) ? row.shipping : 0))}</span>
                        </td>
                      );
                      case 'category': return (
                        <td key="category" className="px-4 py-3.5">
                          {row.category
                            ? <span className="px-2 py-0.5 rounded text-[11px] font-medium bg-white/5 text-gray-400 border border-white/10">{row.category}</span>
                            : <span className="text-gray-600">—</span>
                          }
                        </td>
                      );
                      case 'tracking': return (
                        <td key="tracking" className="px-4 py-3.5">
                          {/* The input edits the purchase's inbound number, so only a
                              buy row offers it; a sale row keeps showing its own. */}
                          {isEditing && !row.isSale ? (
                            <input
                              type="text"
                              aria-label="Tracking number"
                              value={editData.tracking_number || ''}
                              onChange={e => setEditData(d => ({ ...d, tracking_number: e.target.value }))}
                              placeholder="Tracking #"
                              className="bg-[#0d0d18] border border-indigo-500/40 rounded px-1.5 py-0.5 text-xs text-white focus:outline-none focus:border-indigo-400 w-28 truncate"
                            />
                          ) : (columnValue('tracking', row) ?? <span className="text-gray-600">—</span>)}
                        </td>
                      );
                      // Read-only columns: Store Account, Order #, Buyer, Unit Cost,
                      // Ship-out Cost, Tax Collected, Refunded, Payout Date, Paid,
                      // Payout Account and Notes.
                      default: {
                        if (!ALL_COLUMNS.some(c => c.key === colKey)) return null;
                        const wide = colKey === 'notes' ? 'max-w-[260px]' : 'max-w-[180px]';
                        return (
                          <td key={colKey} className={`px-4 py-3.5 ${wide}`}>
                            {columnValue(colKey, row) ?? <span className="text-gray-600">—</span>}
                          </td>
                        );
                      }
                    }
                  })}

                  {/* Actions */}
                  <td className="px-4 py-3.5 sticky right-0 z-10 bg-[#0f1115]">
                    {isEditing ? (
                      <div className="flex items-center gap-2">
                        <button
                          onClick={saveEdit}
                          disabled={saving}
                          title="Save changes"
                          className="w-7 h-7 flex items-center justify-center rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white transition-colors disabled:opacity-50"
                        >
                          <Check className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={cancelEdit}
                          title="Cancel"
                          className="w-7 h-7 flex items-center justify-center rounded-lg bg-white/5 hover:bg-white/10 text-gray-400 hover:text-white transition-colors"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ) : (
                      <div className="flex items-center justify-end gap-1.5 opacity-50 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                        <button
                          onClick={() => startEdit(row)}
                          title="Edit row"
                          className="w-7 h-7 flex items-center justify-center rounded-lg hover:bg-white/10 text-gray-500 hover:text-white transition-colors"
                        >
                          <Edit2 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => {
                            if (confirmDeleteId === row.id) {
                              removeTxn(row);
                            } else {
                              setConfirmDeleteId(row.id);
                            }
                          }}
                          title={confirmDeleteId === row.id ? 'Click again to confirm delete' : 'Delete'}
                          className={`flex items-center gap-1.5 px-2.5 h-7 rounded-lg transition-colors text-xs font-medium ${
                            confirmDeleteId === row.id
                              ? 'bg-red-600 hover:bg-red-500 text-white'
                              : 'hover:bg-red-500/10 text-gray-500 hover:text-red-400'
                          }`}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          {confirmDeleteId === row.id && <span>Confirm</span>}
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Footer */}
      <div className="flex flex-wrap items-center justify-between gap-3 mt-4 px-2 pb-10">
        <div className="text-xs text-gray-500 font-medium">
          {filteredRows.length > TABLE_PAGE_SIZE
            ? `Showing ${pageStart + 1}–${pageStart + pagedRows.length} of ${filteredRows.length} records`
            : `Showing ${filteredRows.length}${filteredRows.length !== rows.length ? ` of ${rows.length}` : ''} records`}
        </div>
        {pageCount > 1 && (
        <div className="flex items-center gap-3">
          <button type="button" aria-label="Previous page" disabled={page === 0} onClick={() => goToPage(page - 1)} className="w-7 h-7 flex items-center justify-center rounded border border-white/5 bg-[#16181d] text-gray-500 hover:bg-white/5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed">
            <ChevronLeft className="w-4 h-4" />
          </button>
          <span className="text-xs text-gray-400 font-medium">Page {page + 1} of {pageCount}</span>
          <button type="button" aria-label="Next page" disabled={page >= pageCount - 1} onClick={() => goToPage(page + 1)} className="w-7 h-7 flex items-center justify-center rounded border border-white/5 bg-[#16181d] text-gray-500 hover:bg-white/5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed">
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
        )}
      </div>
      </>)}
    </div>

    <StatusActionDialog
      request={statusAction}
      onClose={() => setStatusAction(null)}
      onDone={() => { setStatusAction(null); cancelEdit(); }}
    />

    {/* Transaction Detail Modal */}
    {expandedRow && (
      <TransactionDetailModal
        row={expandedRow}
        platforms={platforms}
        paymentMethods={paymentMethods}
        buyers={buyers}
        onClose={() => setExpandedRow(null)}
        onSaved={refetchTransactions}
      />
    )}
    </>
  );
};

export default Transactions;
