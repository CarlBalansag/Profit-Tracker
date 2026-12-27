import { formatMoney, formatSignedDollars } from '../utils/money';
import { batchCost, effectiveCashbackRate, saleEconomics } from '../../../shared/finance.mjs';
import React, { useState, useEffect, useRef } from 'react';
import { toast } from 'sonner';
import {
  Package, ShoppingCart, Truck, CreditCard, DollarSign, Plus,
  Paperclip, X, Hash, MapPin, ChevronDown, CheckCircle2, StickyNote, AlertTriangle, Copy, Trash2, Check, Receipt
} from 'lucide-react';
import CountUp from '../components/UI/CountUp';
import { useMatchMedia } from '../hooks/useMatchMedia';
import { Field, QtyStepper, SlideTabs, SectionTitle, SumRow, SaveResult } from '../components/UI/FormBits';
import { inputCls, useFirstInvalidFocus } from '../utils/formHelpers';
import { useLocation, useNavigate } from 'react-router-dom';
import AutoFilledMark from '../components/AutoFilledMark';
import CardChargeFields from '../components/CardChargeFields';
import { canWaitForCharge, chargePayload } from '../utils/cardCharge';
import RecentEmailOrders from '../components/RecentEmailOrders';
import { addDays, localToday } from '../utils/returnWindow';
import { usePaymentMethods, usePlatforms, useBuyers, useInvalidate, apiFetch, useProductNote, useProductNoteMutations, useProductNames, useRecentTransaction } from '../hooks/useApi';
import { toastWithUndo } from '../utils/undoToast';
import { useAmazonOrderRule, isAmazonStore } from '../hooks/useAmazonOrderRule';
import InfoTip from '../components/UI/InfoTip';
import { GIFT_CARD_COST_TIP } from '../utils/giftCardCost';
import { accountsForStore, accountLabel, validAccountId } from '../utils/storeAccounts';
import { pointsFromDollars, pointsUnit, formatEarnRate } from '../utils/cardRewards';

// Points cards: the rate and amount on this form stay in dollars (what every
// total uses); these describe them as points. A store rate's multiplier is
// saved with it; otherwise it's the dollar rate divided by the point value.
const isPointsCard = (card) => card?.reward_type === 'points';
const pointValueOf = (card) => Number(card?.point_value_cents) || 1;
const multiplierFor = (card, dollarRate, storeRate) => {
  if (storeRate && storeRate.points != null && Number.isFinite(Number(storeRate.points))) return Number(storeRate.points);
  return Math.round(((Number(dollarRate) || 0) / pointValueOf(card)) * 100) / 100;
};
const programOf = (card) => card?.rewards_label || 'points';
import { MAX_RECEIPT_BYTES, RECEIPT_ACCEPT, saveInventoryWithReceipt, saveInventoryBatchWithReceipt, validateReceiptFile } from '../hooks/receiptUpload';
import { lineSubtotal, splitReceipt } from '../utils/receiptSplit';
import { taxBoxesFor } from '../utils/saleTax';
import { newRequestId } from '../utils/requestId';

// An order email's prefill (from the To-Do or the recent-orders picker): the date
// is the local day the email arrived, the form fields it fills, and the names
// that get a "From email" mark. One place, so both ways fill the same.
const normalizePrefill = (p) => ({ ...p, purchase_date: p.first_seen ? localToday(new Date(p.first_seen)) : p.purchase_date });
const prefillFormFields = (p) => ({
  ...(p.order_number ? { order_number: p.order_number } : {}),
  ...(p.purchase_date ? { purchase_date: p.purchase_date } : {}),
  ...(p.vendor_id ? { vendor_id: p.vendor_id } : {}),
  ...(p.account_id ? { account_id: p.account_id } : {}),
  ...(p.qty ? { qty_purchased: p.qty } : {}),
  // Bought for a cash-out: it's sold to that cash-out the same day, with no
  // shipping or fees on the sale (Amazon ships it to them).
  ...(p.cashout_platform_id ? {
    sale_tab: 'cashout', cashout_platform_id: p.cashout_platform_id,
    ...(p.purchase_date ? { sale_date: p.purchase_date } : {}), sale_shipping: '0', commission_fee: '0',
    ...(p.qty ? { qty_sold: p.qty } : {}),
  } : {}),
});
const prefillMarks = (p) => new Set([
  p?.order_number && 'order_number', p?.purchase_date && 'purchase_date',
  p?.vendor_id && 'vendor_id', p?.account_id && 'account_id', p?.qty && 'qty_purchased',
  ...(p?.cashout_platform_id ? ['cashout_platform_id', 'sale_shipping', 'commission_fee',
    p.purchase_date && 'sale_date', p.qty && 'qty_sold'] : []),
].filter(Boolean));

const CATEGORIES = ['Electronics', 'Apparel', 'Home', 'Grocery', 'Auto', 'Sports', 'Other'];
const newLineKey = () => `line-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
const blankLine = () => ({ key: newLineKey(), product_name: '', category: '', unit_purchase_cost: '', qty_purchased: 1 });

// Field, inputCls and the other form pieces are shared with Record Sale (components/UI/FormBits.jsx).

// One more item on the same receipt (item 2 onwards). Item 1 is the form's own
// product fields. `share` is this item's cost with its part of the receipt's
// tax, shipping, fees and gift card.
const ItemLine = ({ number, line, share, onChange, onDuplicate, onRemove, listId }) => {
  const set = (key) => (e) => onChange({ ...line, [key]: e.target.value });
  const setQty = (e) => {
    const v = e.target.value;
    if (v === '' || /^\d+$/.test(v)) onChange({ ...line, qty_purchased: v === '' ? '' : parseInt(v, 10) });
  };
  return (
    <div className="rounded-lg border border-white/10 bg-white/[0.015] p-3 space-y-3" data-testid="receipt-item">
      <div className="flex items-center gap-1">
        <p className="text-xs font-semibold text-gray-300">Item {number}</p>
        <span className="ml-auto pr-1 text-[11px] text-gray-500 tabular-nums">{share != null ? `$${formatMoney(share)} with tax` : ''}</span>
        {/* 16px apart so their touch hit zones (index.css) don't overlap. */}
        <div className="flex items-center gap-4">
          <button type="button" onClick={onDuplicate} aria-label={`Duplicate item ${number}`} className="p-1.5 rounded-md text-gray-400 hover:text-white hover:bg-white/5">
            <Copy className="w-3.5 h-3.5" />
          </button>
          <button type="button" onClick={onRemove} aria-label={`Remove item ${number}`} className="p-1.5 rounded-md text-gray-400 hover:text-red-400 hover:bg-white/5">
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
      <Field label="Product Name *">
        <input value={line.product_name} onChange={set('product_name')} list={listId} required autoComplete="off"
          className={inputCls('purple')} placeholder="e.g. the same item in another color" />
      </Field>
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
        <Field label="Unit Price *">
          <div className="relative">
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500 text-sm">$</span>
            <input type="number" inputMode="decimal" step="0.01" min="0" required value={line.unit_purchase_cost} onChange={set('unit_purchase_cost')}
              className={`${inputCls('blue')} pl-7`} placeholder="0.00" />
          </div>
        </Field>
        <Field label="Quantity">
          <input type="number" inputMode="numeric" min="1" step="1" required value={line.qty_purchased} onChange={setQty}
            className={`${inputCls('blue')} text-center`} />
        </Field>
        <Field label="Category" className="col-span-2 sm:col-span-1">
          <select value={line.category} onChange={set('category')} className={`${inputCls('purple')} appearance-none`}>
            <option value="">Select category...</option>
            {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </Field>
      </div>
    </div>
  );
};

const AddTransaction = () => {
  const [showExtra, setShowExtra] = useState(false);
  // The server's message when it refuses an Amazon purchase with no valid order number.
  const [orderError, setOrderError] = useState('');
  const navigate = useNavigate();
  // Opened from a New Amazon Purchase To-Do: the order's details, filled in.
  const location = useLocation();
  // Taken once, then cleared from the history entry so a reload or Back doesn't refill it.
  const [emailPrefill, setEmailPrefill] = useState(() => {
    const p = location.state?.emailPrefill;
    if (!p) return null;
    return normalizePrefill(p);
  });
  useEffect(() => {
    if (location.state?.emailPrefill) navigate(location.pathname, { replace: true, state: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const fileInputRef = useRef(null);
  const prevCashbackKeyRef = useRef(null);
  const noteAutoFilledRef = useRef(false);
  const noteDebounceRef = useRef(null);
  const [debouncedProductName, setDebouncedProductName] = useState('');

  // Fields that only describe a sale recorded with the purchase.
const SALE_FIELDS = [
  'sale_price', 'payout_date', 'sale_tab', 'cashout_platform_id', 'marketplace_platform_id', 'buyer_id',
  'commission_fee', 'sale_shipping', 'sale_shipping_payment_method_id', 'sale_date', 'qty_sold',
  'taxable', 'sale_tax_collected', 'customer_tax_exempt', 'exemption_type',
];
const DRAFT_KEY = 'add_transaction_draft';
  const DRAFT_TTL = 30 * 60 * 1000;

  const defaultForm = {
    product_name: '',
    category: '',
    unit_purchase_cost: '',
    qty_purchased: 1,
    purchase_date: localToday(),
    return_window_days: '',
    // Set once the person types in the box, so a vendor default never overwrites it.
    return_days_edited: false,
    tax_exempt_edited: false,
    sales_tax: '',
    shipping_cost_inbound: '',
    fees: '',
    tax_exempt: false,
    vendor_id: '',
    account_id: '',
    payment_method_id: '',
    not_charged_yet: false,
    card_charged_date: '',
    status: 'PURCHASED',
    order_number: '',
    tracking_number: '',
    sale_price: '',
    payout_date: '',
    sale_shipping: '',
    sale_shipping_payment_method_id: '',
    commission_fee: '',
    taxable: true,
    sale_tax_collected: '',
    customer_tax_exempt: false,
    exemption_type: '',
    gift_card_amount: '',
    gift_card_cost: '',
    cashback_rate: '',
    cashback_earned: '',
    cashback_include_tax: true,
    cashback_include_shipping: true,
    sale_tab: 'cashout',
    cashout_platform_id: '',
    marketplace_platform_id: '',
    buyer_id: '',
    sale_date: '',
    qty_sold: 1,
    note: '',
    // Items 2+ on the same receipt (item 1 is the fields above).
    extra_items: [],
  };

  const loadDraft = () => {
    try {
      const raw = localStorage.getItem(DRAFT_KEY);
      if (raw) {
        const { data, ts } = JSON.parse(raw);
        if (Date.now() - ts < DRAFT_TTL) return { form: data };
        localStorage.removeItem(DRAFT_KEY);
      }
    } catch { /* ignore */ }
    return null;
  };

  // A To-Do's prefill starts a fresh form; an old unsaved draft would mix its item in.
  const saved = emailPrefill ? null : loadDraft();
  const [formData, setFormData] = useState(() => {
    if (emailPrefill) return { ...defaultForm, ...prefillFormFields(emailPrefill) };
    // A draft with no item can't say which order its number belongs to: the
    // next purchase would link to that order, so the number isn't brought back.
    if (saved?.form && !String(saved.form.product_name || '').trim()) return { ...saved.form, order_number: '' };
    return saved?.form ?? defaultForm;
  });
  // Set by the person's own changes, so an untouched email prefill isn't kept as a draft.
  const userEditedRef = useRef(false);
  // The fields the email filled in; each loses its mark when the person changes it.
  const [fromEmail, setFromEmail] = useState(() => prefillMarks(emailPrefill));
  // Picking a recent order fills the same fields, marks and hint as a To-Do does;
  // an unfilled field (no account in the email) goes back to blank, not the last order's.
  const pickEmailOrder = (raw) => {
    const p = normalizePrefill(raw);
    setEmailPrefill(p);
    // A field the last pick filled that this order doesn't give goes back to blank,
    // so it can't look typed; fields the person typed (unmarked) stay.
    const blanks = { order_number: '', purchase_date: localToday(), vendor_id: '', account_id: '', qty_purchased: 1,
      cashout_platform_id: '', sale_date: '', sale_shipping: '', commission_fee: '', qty_sold: 1 };
    prefillTaxDone.current = false;
    const fresh = prefillFormFields(p);
    setFormData((prev) => {
      const next = { ...prev, account_id: '', ...fresh };
      for (const name of fromEmail) if (!(name in fresh)) next[name] = blanks[name];
      return next;
    });
    setFromEmail(prefillMarks(p));
    if (p.cashout_platform_id) setItemSold(true);
    setOrderError('');
  };
  const edited = (...names) => {
    userEditedRef.current = true;
    setFromEmail((prev) => (names.some((n) => prev.has(n)) ? new Set([...prev].filter((n) => !names.includes(n))) : prev));
  };
  const withMark = (name, text) => (fromEmail.has(name) ? <>{text}<AutoFilledMark /></> : text);
  // A purchase left unsaved in the last 30 minutes comes back; say so, so the
  // next item isn't logged with the last one's store, card and quantity.
  const [draftRestored, setDraftRestored] = useState(() => !!saved?.form?.product_name?.trim());
  const [cashbackOverrideMode, setCashbackOverrideMode] = useState(() =>
    saved?.form?.cashback_earned !== '' && saved?.form?.cashback_earned !== undefined ? 'amount'
      : saved?.form?.cashback_rate !== '' && saved?.form?.cashback_rate !== undefined ? 'rate'
        : 'default'
  );
  const [itemSold, setItemSold] = useState(() => !!emailPrefill?.cashout_platform_id);
  // What was just saved, shown in place of the form.
  const [result, setResult] = useState(null);
  const scrollRef = useRef(null);
  const focusFirstInvalid = useFirstInvalidFocus();
  // Phones keep Save in a bar at the bottom; wider screens under the summary.
  const isPhone = useMatchMedia('(max-width: 767px), (max-height: 500px) and (pointer: coarse)');
  // Phone widths open with the essentials (index.css hides .phone-extra below 768px).
  const isNarrow = useMatchMedia('(max-width: 767px)');

  const { data: paymentMethods = [] } = usePaymentMethods();
  const { data: platforms = [] } = usePlatforms();
  // A cash-out group from an email order that is a Tax Exempt place ticks the
  // tax boxes, once the groups have loaded (picking it by hand does the same).
  const prefillTaxDone = useRef(false);
  useEffect(() => {
    if (prefillTaxDone.current || !emailPrefill?.cashout_platform_id || !platforms.length) return;
    prefillTaxDone.current = true;
    const group = platforms.find((pl) => pl.id === emailPrefill.cashout_platform_id);
    if (group) setFormData((p) => (p.cashout_platform_id === group.id ? { ...p, ...taxBoxesFor(group) } : p));
  }, [emailPrefill, platforms]);
  const { data: buyers = [] } = useBuyers();
  const { data: productNames = [] } = useProductNames();
  const invalidate = useInvalidate();
  const [attachedFiles, setAttachedFiles] = useState([]);
  const [pendingReceiptInventoryId, setPendingReceiptInventoryId] = useState(null);
  // One save per tap: Save is off while a save runs, and every form fill has
  // its own request_id, so a retry the server already saved isn't saved again.
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const requestIdRef = useRef(null);
  if (!requestIdRef.current) requestIdRef.current = newRequestId();
  // Several items: the saved purchases still waiting for the receipt (a retry
  // attaches it without saving the items again).
  const [pendingReceiptIds, setPendingReceiptIds] = useState(null);
  // A purchase is saved but its receipt didn't attach: the form is locked to
  // it (Retry or Skip) so the next purchase can't be swallowed by the retry.
  const receiptPending = Boolean(pendingReceiptInventoryId || pendingReceiptIds);
  const retryFileRef = useRef(null);
  const [addingBuyer, setAddingBuyer] = useState(false);
  const [newBuyerName, setNewBuyerName] = useState('');
  const [savingBuyer, setSavingBuyer] = useState(false);

  // Who actually paid for this sale (a marketplace buyer, a cashout service,
  // or a person) -- separate from the Platform selected above, which is
  // where the item was listed/sold.
  const addBuyer = async () => {
    const name = newBuyerName.trim();
    if (!name || savingBuyer) return;
    setSavingBuyer(true);
    try {
      const res = await apiFetch('/api/buyers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      });
      if (!res.ok) throw new Error('Failed to add buyer');
      const created = await res.json();
      invalidate.buyers();
      setFormData(p => ({ ...p, buyer_id: created.id }));
      setNewBuyerName('');
      setAddingBuyer(false);
    } catch (err) {
      toast.error(err.message || 'Failed to add buyer');
    } finally {
      setSavingBuyer(false);
    }
  };

  // Autocomplete state for product name field
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(-1);

  // Recent transaction suggestion panel
  const [recentQueryName, setRecentQueryName] = useState('');
  const [suggestionDismissed, setSuggestionDismissed] = useState(false);
  const { data: recentTxn } = useRecentTransaction(recentQueryName);
  const showSuggestionPanel = !!recentTxn && !suggestionDismissed;

  const acceptSuggestion = () => {
    setCashbackOverrideMode('default');
    setFormData(prev => ({
      ...prev,
      unit_purchase_cost: recentTxn.unit_purchase_cost ?? prev.unit_purchase_cost,
      qty_purchased: recentTxn.qty_purchased ?? prev.qty_purchased,
      sales_tax: recentTxn.sales_tax ?? prev.sales_tax,
      shipping_cost_inbound: recentTxn.shipping_cost_inbound ?? prev.shipping_cost_inbound,
      fees: recentTxn.fees ?? prev.fees,
      gift_card_amount: recentTxn.gift_card_amount ?? prev.gift_card_amount,
      gift_card_cost: recentTxn.gift_card_cost ?? prev.gift_card_cost,
      tax_exempt: recentTxn.tax_exempt ?? prev.tax_exempt,
      tax_exempt_edited: recentTxn.tax_exempt != null || prev.tax_exempt_edited,
      category: recentTxn.category ?? prev.category,
      vendor_id: recentTxn.vendor_id ?? prev.vendor_id,
      account_id: recentTxn.vendor_id ? (recentTxn.account_id ?? '') : prev.account_id,
      payment_method_id: recentTxn.payment_method_id ?? prev.payment_method_id,
      cashback_rate: '',
      cashback_earned: '',
      purchase_date: localToday(),
    }));
    setSuggestionDismissed(true);
  };

  // Note hooks — query uses debounced product name to avoid firing on every keystroke
  const { data: noteData, isLoading: noteLoading } = useProductNote(debouncedProductName);
  const { upsert: upsertNote, remove: removeNote } = useProductNoteMutations(debouncedProductName);

  // Debounce product_name changes before querying for existing note
  useEffect(() => {
    clearTimeout(noteDebounceRef.current);
    noteDebounceRef.current = setTimeout(() => {
      setDebouncedProductName(formData.product_name);
    }, 500);
    return () => clearTimeout(noteDebounceRef.current);
  }, [formData.product_name]);

  // Auto-populate note field when an existing note is found (only if user hasn't typed their own)
  useEffect(() => {
    if (noteData?.note && !noteAutoFilledRef.current) {
      setFormData(prev => ({ ...prev, note: noteData.note }));
      noteAutoFilledRef.current = true;
    }
    if (!noteData?.note) {
      noteAutoFilledRef.current = false;
    }
  }, [noteData]);

  // Reset auto-fill flag when product name changes so new product gets auto-populated
  useEffect(() => {
    noteAutoFilledRef.current = false;
  }, [formData.product_name]);

  // Auto-save draft to localStorage on every change, except while the form
  // holds only an email's prefill (no item, nothing typed): reopening the form
  // later would bring that order back unmarked and link the next purchase to it.
  // Nor while a saved purchase waits for its receipt: it is saved already.
  useEffect(() => {
    if (receiptPending) return;
    if (emailPrefill && !String(formData.product_name || '').trim() && !userEditedRef.current) return;
    try {
      localStorage.setItem(DRAFT_KEY, JSON.stringify({ data: formData, ts: Date.now() }));
    } catch { /* ignore */ }
  }, [formData, emailPrefill, receiptPending]);

  const handleChange = (e) => {
    userEditedRef.current = true;
    const { name, value } = e.target;
    edited(name, ...(name === 'vendor_id' ? ['account_id'] : []));
    setFormData(prev => ({
      ...prev,
      [name]: value,
      ...(['payment_method_id', 'vendor_id'].includes(name)
        ? { cashback_rate: '', cashback_earned: '' }
        : {}),
      // A new store has its own accounts.
      ...(name === 'vendor_id' ? { account_id: '' } : {}),
    }));
    if (['payment_method_id', 'vendor_id'].includes(name)) setCashbackOverrideMode('default');
    if (['order_number', 'vendor_id'].includes(name)) setOrderError('');
  };

  const handleQtyChange = (delta) => {
    edited('qty_purchased');
    setFormData(prev => ({
      ...prev,
      qty_purchased: Math.max(1, parseInt(prev.qty_purchased || 0) + delta)
    }));
  };

  const handleQtyInput = (e) => {
    const val = e.target.value;
    if (val === '' || /^\d+$/.test(val)) {
      edited('qty_purchased');
      setFormData(prev => ({ ...prev, qty_purchased: val === '' ? '' : parseInt(val) }));
    }
  };

  // ── Several items on one receipt ────────────────────────────────────────────
  const extraItems = formData.extra_items || [];
  const multi = extraItems.length > 0;
  const setExtraItems = (update) => setFormData(prev => ({ ...prev, extra_items: update(prev.extra_items || []) }));
  const firstLine = () => ({ key: 'item-1', product_name: formData.product_name, category: formData.category,
    unit_purchase_cost: formData.unit_purchase_cost, qty_purchased: formData.qty_purchased });
  const addLine = () => setExtraItems(items => [...items, blankLine()]);
  // Same item in another color: copy everything, then change the name.
  const duplicateLine = (line) => setExtraItems(items => {
    const copy = { ...line, key: newLineKey() };
    const at = items.findIndex(i => i.key === line.key);
    return at < 0 ? [copy, ...items] : [...items.slice(0, at + 1), copy, ...items.slice(at + 1)];
  });
  const updateLine = (line) => setExtraItems(items => items.map(i => (i.key === line.key ? line : i)));
  const removeLine = (key) => setExtraItems(items => items.filter(i => i.key !== key));
  // A pending receipt retry belongs to the several items already saved;
  // going back to one item drops it.
  useEffect(() => {
    if (!multi) setPendingReceiptIds(null);
  }, [multi]);

  const handleFileChange = (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length === 0) return;
    if (files.length > 1) toast.info('One receipt can be attached to each transaction. The first file was selected.');
    try {
      validateReceiptFile(files[0]);
      setAttachedFiles([files[0]]);
    } catch (err) {
      toast.error(err.message);
    }
  };

  const removeFile = (idx) => {
    setAttachedFiles(prev => prev.filter((_, i) => i !== idx));
  };

  // Every item on the receipt as its own purchase, with its share of the
  // receipt's tax, shipping, fees, gift card and cashback.
  const receiptLines = () => splitReceipt([firstLine(), ...extraItems], formData, Number(cashbackAmount.toFixed(2)));

  // What the saved screen shows, taken when Save is pressed.
  const savedSnapshot = (count) => {
    const giftCard = parseFloat(formData.gift_card_amount) || 0;
    const salePrice = parseFloat(formData.sale_price) || 0;
    const sold = itemSold && !multi && salePrice > 0;
    const economics = sold ? saleEconomics(cashbackInventory, { quantity: parseInt(formData.qty_sold) || 1, unit_price: salePrice,
      commission_fee: formData.commission_fee, sale_shipping: formData.sale_shipping }, cashbackRate) : null;
    return {
      count,
      name: formData.product_name.trim() || 'the item',
      vendor: platforms.find(p => p.id === formData.vendor_id)?.name,
      netCost: Math.max(0, totalCost - giftCard),
      cashback: cashbackAmount,
      points: isPointsCard(selectedCard),
      profit: economics ? economics.netProfit : null,
    };
  };

  const showSaved = (snapshot) => {
    // The next purchase is a new request.
    requestIdRef.current = newRequestId();
    setResult(snapshot);
    scrollRef.current?.scrollTo?.({ top: 0 });
  };

  // Back to an empty form for the next purchase. Store, card and date are
  // usually the same on a haul, so they stay.
  const logAnother = () => {
    setFormData(prev => ({
      ...defaultForm,
      purchase_date: prev.purchase_date || localToday(),
      vendor_id: prev.vendor_id,
      account_id: prev.account_id,
      payment_method_id: prev.payment_method_id,
      status: prev.status,
    }));
    setFromEmail(new Set());
    setEmailPrefill(null);
    setCashbackOverrideMode('default');
    setItemSold(false);
    setShowExtra(false);
    setAttachedFiles([]);
    setSuggestionDismissed(false);
    setRecentQueryName('');
    setResult(null);
    scrollRef.current?.scrollTo?.({ top: 0 });
  };

  // Drop a restored draft and start from an empty form.
  const startOver = () => {
    requestIdRef.current = newRequestId();
    setFormData({ ...defaultForm, purchase_date: localToday() });
    setFromEmail(new Set());
    setEmailPrefill(null);
    setCashbackOverrideMode('default');
    setItemSold(false);
    setAttachedFiles([]);
    setDraftRestored(false);
  };

  // The sale fields go out only with "sold" switched on; otherwise the
  // request says has_sale: false and carries none of them.
  const withSaleFields = (data) => {
    if (itemSold && !multi) return { ...data, has_sale: true };
    const rest = { ...data, has_sale: false };
    for (const key of SALE_FIELDS) delete rest[key];
    return rest;
  };

  const failSave = (err, toastId) => {
    if (/^Amazon purchases need the order number/.test(err.message || '')) setOrderError(err.message);
    toast.error(`Couldn't save: ${err.message}`, { id: toastId });
  };

  const submitBatch = () => {
    const shared = {
      vendor_id: formData.vendor_id,
      account_id: validAccountId(platforms, formData.vendor_id, formData.account_id),
      payment_method_id: formData.payment_method_id,
      purchase_date: formData.purchase_date,
      return_by_date: addDays(formData.purchase_date, formData.return_window_days),
      order_number: formData.order_number,
      tracking_number: formData.tracking_number,
      tax_exempt: formData.tax_exempt,
      status: formData.status,
      ...chargePayload(charge),
      cashback_rate: Number(cashbackRate.toFixed(6)),
    };
    const items = receiptLines().map(line => ({
      ...shared,
      product_name: line.product_name.trim(),
      category: line.category,
      unit_purchase_cost: line.unit_purchase_cost,
      qty_purchased: parseInt(line.qty_purchased, 10) || 1,
      sales_tax: line.sales_tax,
      shipping_cost_inbound: line.shipping_cost_inbound,
      fees: line.fees,
      gift_card_amount: line.gift_card_amount,
      gift_card_cost: line.gift_card_cost,
      cashback_earned: line.cashback_earned,
    }));
    const submitPromise = (async () => {
      try {
        return await saveInventoryBatchWithReceipt({ apiFetch, items, pendingIds: pendingReceiptIds, receipt: attachedFiles[0] || null, requestId: requestIdRef.current });
      } catch (err) {
        if (err.transactionSaved) {
          purchaseSavedWithoutReceipt();
          setPendingReceiptIds(err.pendingIds);
          throw new Error(`The items were saved, but the receipt was not attached to all of them. ${err.message}`);
        }
        throw err;
      }
    })();
    const snapshot = savedSnapshot(items.length);
    const toastId = toast.loading(pendingReceiptIds ? 'Attaching receipt...' : `Saving ${items.length} items...`);
    return submitPromise.then(({ attachedReceipt, activityId }) => {
      localStorage.removeItem(DRAFT_KEY);
      setPendingReceiptIds(null);
      setAttachedFiles([]);
      // The product note belongs to item 1's name, as with one item.
      const noteText = formData.note?.trim();
      if (formData.product_name?.trim()) {
        if (noteText) upsertNote.mutate({ note: noteText });
        else if (noteData?.note) removeNote.mutate();
      }
      invalidate.all();
      toastWithUndo(
        `${items.length} items added${attachedReceipt ? ' with the receipt' : ''}`,
        activityId, invalidate.all, { id: toastId },
      );
      showSaved(snapshot);
    }, (err) => failSave(err, toastId));
  };

  // The purchase is saved even though its receipt isn't: drop the draft (a
  // reload must not bring it back to save twice) and start a new request.
  const purchaseSavedWithoutReceipt = () => {
    localStorage.removeItem(DRAFT_KEY);
    requestIdRef.current = newRequestId();
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    // Locked to the saved purchase: only Retry receipt or Skip receipt.
    if (receiptPending) return;
    return runSave();
  };

  // Attach the receipt to the purchase already saved (nothing is saved again).
  const retryReceipt = () => runSave();

  // Keep the purchase without its receipt and go on to the next one.
  const skipReceipt = () => {
    setPendingReceiptInventoryId(null);
    setPendingReceiptIds(null);
    invalidate.all();
    toast.success('Saved without the receipt. You can add it later from Receipts.');
    logAnother();
  };

  const runSave = async () => {
    // A second tap while the first save runs does nothing.
    if (submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    try {
      await (multi ? submitBatch() : submitOne());
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const submitOne = () => {
    const submitPromise = (async () => {
      const receipt = attachedFiles[0] || null;
      try {
        return await saveInventoryWithReceipt({
          apiFetch,
          formData: withSaleFields({
            ...formData,
            ...chargePayload(charge),
            extra_items: undefined,
            account_id: validAccountId(platforms, formData.vendor_id, formData.account_id),
            return_by_date: addDays(formData.purchase_date, formData.return_window_days),
            cashback_rate: Number(cashbackRate.toFixed(6)),
            cashback_earned: Number(cashbackAmount.toFixed(2)),
            request_id: requestIdRef.current,
          }),
          existingInventoryId: pendingReceiptInventoryId,
          receipt,
        });
      } catch (err) {
        if (err.transactionSaved) {
          purchaseSavedWithoutReceipt();
          setPendingReceiptInventoryId(err.inventoryId);
          throw new Error(`Transaction was saved, but the receipt was not attached. ${err.message}`);
        }
        throw err;
      }
    })();

    // A loading toast that turns into the success toast, which carries Undo
    // (removes the purchase you just added).
    const snapshot = savedSnapshot(1);
    const toastId = toast.loading(pendingReceiptInventoryId ? 'Attaching receipt...' : 'Saving transaction...');
    return submitPromise.then(({ attachedReceipt, activityId }) => {
        localStorage.removeItem(DRAFT_KEY);
        setPendingReceiptInventoryId(null);
        setAttachedFiles([]);
        // Save or clear the product note independently (fire-and-forget)
        const noteText = formData.note?.trim();
        const productKey = formData.product_name?.trim();
        if (productKey) {
          if (noteText) {
            upsertNote.mutate({ note: noteText });
          } else if (noteData?.note) {
            removeNote.mutate();
          }
        }
        invalidate.all();
        toastWithUndo(
          attachedReceipt ? `Added ${snapshot.name} with its receipt` : `Added ${snapshot.name}`,
          activityId, invalidate.all, { id: toastId },
        );
        showSaved(snapshot);
    }, (err) => failSave(err, toastId));
  };

  // With several items, the subtotal is the whole receipt's.
  const subtotal = multi
    ? [firstLine(), ...extraItems].reduce((total, line) => total + lineSubtotal(line), 0)
    : (parseFloat(formData.unit_purchase_cost) || 0) * (parseInt(formData.qty_purchased) || 0);
  const totalCost = subtotal
    + (parseFloat(formData.sales_tax) || 0)
    + (parseFloat(formData.shipping_cost_inbound) || 0)
    + (parseFloat(formData.fees) || 0);

  // Cashback calculation — auto-applies category rate when vendor matches
  const selectedCard = paymentMethods.find(pm => pm.id === formData.payment_method_id);
  const charge = {
    card: selectedCard,
    canWait: canWaitForCharge({ card: selectedCard, status: formData.status, tracking: formData.tracking_number }),
    waiting: Boolean(formData.not_charged_yet),
    date: formData.card_charged_date || '',
  };
  const selectedVendor = platforms.find(p => p.id === formData.vendor_id);
  const storeAccounts = accountsForStore(platforms, formData.vendor_id);
  const vendorReturnDays = selectedVendor?.default_return_days ?? '';
  // A new Amazon purchase needs its order number when email automation reads Amazon.
  const orderRequired = useAmazonOrderRule(isAmazonStore(selectedVendor?.name));

  // Prefill the return window from the vendor until the person edits the box.
  useEffect(() => {
    if (formData.return_days_edited) return;
    setFormData(prev => (String(prev.return_window_days ?? '') === String(vendorReturnDays)
      ? prev
      : { ...prev, return_window_days: vendorReturnDays }));
  }, [vendorReturnDays, formData.return_days_edited]);

  // A store marked "Tax-exempt purchases" ticks Tax Exempt until the person
  // changes the box themselves.
  const storeTaxExempt = Boolean(selectedVendor?.tax_exempt_place);
  useEffect(() => {
    if (formData.tax_exempt_edited) return;
    setFormData(prev => (Boolean(prev.tax_exempt) === storeTaxExempt ? prev : { ...prev, tax_exempt: storeTaxExempt }));
  }, [storeTaxExempt, formData.tax_exempt, formData.tax_exempt_edited]);

  const getCategoryRate = (card, vendorName) => {
    if (!card || !vendorName) return null;
    // category_rates may be a parsed array (payment-methods API) or a raw JSON
    // string (inventory API). Handle both.
    let rates = card.category_rates;
    if (typeof rates === 'string') {
      try { rates = JSON.parse(rates); } catch { rates = []; }
    }
    if (!Array.isArray(rates) || rates.length === 0) return null;
    const today = new Date();
    const name = vendorName.toLowerCase();
    const match = rates.find(cr => {
      if (cr.expires && new Date(cr.expires) < today) return false;
      return name.includes(cr.store.toLowerCase()) || cr.store.toLowerCase().includes(name);
    });
    return match || null;
  };

  const categoryRateMatch = getCategoryRate(selectedCard, selectedVendor?.name);
  const cashbackBase = multi
    ? batchCost({ ...formData, unit_purchase_cost: subtotal, qty_purchased: 1 })
    : batchCost(formData);
  const suggestedCashbackRate = effectiveCashbackRate({ payment_method: selectedCard, vendor: selectedVendor });
  const enteredCashbackRate = Number(formData.cashback_rate);
  const enteredCashbackAmount = Number(formData.cashback_earned);
  const cashbackRate = cashbackOverrideMode === 'amount'
    ? (cashbackBase > 0 && Number.isFinite(enteredCashbackAmount)
      ? Number((enteredCashbackAmount / cashbackBase * 100).toFixed(6))
      : 0)
    : cashbackOverrideMode === 'rate' && Number.isFinite(enteredCashbackRate)
      ? Math.max(0, enteredCashbackRate)
      : suggestedCashbackRate;
  const cashbackAmount = cashbackOverrideMode === 'amount' && Number.isFinite(enteredCashbackAmount)
    ? Math.max(0, enteredCashbackAmount)
    : cashbackBase * (cashbackRate / 100);
  const cashbackInventory = {
    ...formData,
    cashback_rate: cashbackRate,
    cashback_earned: cashbackAmount,
  };

  const handleCashbackRateChange = (value) => {
    setCashbackOverrideMode('rate');
    setFormData(prev => ({ ...prev, cashback_rate: value, cashback_earned: '' }));
  };

  const handleCashbackAmountChange = (value) => {
    setCashbackOverrideMode('amount');
    setFormData(prev => ({ ...prev, cashback_earned: value, cashback_rate: '' }));
  };

  const resetCashbackOverride = () => {
    setCashbackOverrideMode('default');
    setFormData(prev => ({ ...prev, cashback_rate: '', cashback_earned: '' }));
  };

  // ── Cashback rate change toast ──────────────────────────────────────────────
  useEffect(() => {
    if (!formData.payment_method_id || !formData.vendor_id) {
      prevCashbackKeyRef.current = null;
      return;
    }

    const key = `${formData.payment_method_id}:${formData.vendor_id}`;
    if (prevCashbackKeyRef.current === key) return; // already toasted this combo
    prevCashbackKeyRef.current = key;

    const card = paymentMethods.find(pm => pm.id === formData.payment_method_id);
    const vendor = platforms.find(p => p.id === formData.vendor_id);
    if (!card || !vendor) return;

    let rates = card.category_rates;
    if (typeof rates === 'string') { try { rates = JSON.parse(rates); } catch { rates = []; } }
    const today = new Date();
    const name = vendor.name.toLowerCase();
    const match = Array.isArray(rates)
      ? rates.find(cr => {
          if (cr.expires && new Date(cr.expires) < today) return false;
          return name.includes(cr.store.toLowerCase()) || cr.store.toLowerCase().includes(name);
        })
      : null;

    // Phones show the rate under Payment Method instead: a toast would cover Save.
    if (isPhone) return;

    if (match) {
      const base = card.default_cashback_rate || 0;
      const boosted = match.rate > base;
      const earns = isPointsCard(card)
        ? `${formatEarnRate(multiplierFor(card, match.rate, match), 'points')} ${programOf(card)} (≈${match.rate}%)`
        : `${match.rate}%`;
      const from = isPointsCard(card) ? formatEarnRate(multiplierFor(card, base), 'points') : `${base}%`;
      toast.info(
        `${card.name} earns ${earns} at ${vendor.name}${
          boosted ? ` — boosted from ${from} base` : ''
        }`,
        {
          duration: 5000,
          id: 'cashback-rate-change',
          description: match.expires
            ? `Category rate · expires ${new Date(match.expires).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`
            : 'Category rate applied automatically',
        }
      );
    } else if (card.default_cashback_rate > 0) {
      toast.info(
        isPointsCard(card)
          ? `${card.name} earns ${formatEarnRate(multiplierFor(card, card.default_cashback_rate), 'points')} ${programOf(card)} at ${vendor.name} (≈${card.default_cashback_rate}%)`
          : `${card.name} earns ${card.default_cashback_rate}% base cashback at ${vendor.name}`,
        { duration: 3500, id: 'cashback-rate-change', description: 'No elevated category rate for this store' }
      );
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [formData.payment_method_id, formData.vendor_id]);

  // dollarInput is a render helper (not a component) — safe inside the component
  const dollarInput = (name, placeholder = '0.00', { required = false } = {}) => (
    <div className="relative">
      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500 text-sm pointer-events-none">$</span>
      <input
        type="number" inputMode="decimal" step="0.01" name={name}
        value={formData[name]} onChange={handleChange}
        className={`${inputCls()} pl-7 tabular-nums`}
        placeholder={placeholder}
        min="0"
        required={required}
      />
    </div>
  );

  const giftCard = parseFloat(formData.gift_card_amount) || 0;
  const netCost = Math.max(0, totalCost - giftCard);
  const saveLabel = multi ? `Add ${extraItems.length + 1} items` : 'Add Transaction';
  // The reminder only matters once there's a purchase to remind about.
  const showProofReminder = !!formData.vendor_id && Number(formData.unit_purchase_cost) > 0
    && !formData.tracking_number && attachedFiles.length === 0;

  // Sold right away: what the sale comes to (single item only).
  const salePrice = parseFloat(formData.sale_price) || 0;
  const qtySold = parseInt(formData.qty_sold) || 1;
  const showSale = itemSold && !multi && salePrice > 0;
  const saleEcon = saleEconomics(cashbackInventory, { quantity: qtySold, unit_price: salePrice,
    commission_fee: formData.commission_fee, sale_shipping: formData.sale_shipping }, cashbackRate);
  const saleShipping = parseFloat(formData.sale_shipping) || 0;
  const saleFees = parseFloat(formData.commission_fee) || 0;

  if (result) {
    return (
      <div ref={scrollRef} className="h-full overflow-auto">
        <div className="pt-form w-full max-w-7xl mx-auto px-4 py-6 sm:px-6">
          <div className="mb-6">
            <h1 className="text-2xl font-bold text-white">Add Transaction</h1>
            <p className="text-gray-400 text-sm mt-1">Saved. Undo is on the message at the bottom for a few seconds.</p>
          </div>
          <SaveResult
            title={result.count > 1 ? `${result.count} items added` : 'Purchase added'}
            detail={`${result.count > 1 ? `${result.name} and ${result.count - 1} more` : result.name}${result.vendor ? ` from ${result.vendor}` : ''}`}
            rows={[
              { label: 'Net cost', value: `$${formatMoney(result.netCost)}` },
              ...(result.cashback > 0 ? [{ label: result.points ? 'Points value' : 'Cashback earned', value: `+$${formatMoney(result.cashback)}`, tone: 'plus' }] : []),
              ...(result.profit != null ? [{ label: 'Est. profit', value: formatSignedDollars(result.profit), strong: true, tone: result.profit >= 0 ? 'gain' : 'loss' }] : []),
            ]}
            primaryLabel="Log another"
            onPrimary={logAnother}
            secondaryLabel="View in Transactions"
            onSecondary={() => navigate('/transactions')}
          />
        </div>
      </div>
    );
  }

  return (
    // The app shell never scrolls; each page owns its scroll container.
    // scroll-pb keeps a focused field above the sticky "Net cost" bar on
    // phones (the browser scrolls fields into view against this padding).
    <div ref={scrollRef} className="h-full overflow-auto max-md:scroll-pb-24">
    <div className="pt-form w-full max-w-7xl mx-auto px-4 py-6 sm:px-6">

      {/* Header */}
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-white">Add Transaction</h1>
        <p className="text-gray-400 text-sm mt-1">Log what you bought. The net cost and cashback update as you type.</p>
      </div>

      {draftRestored && !receiptPending && (
        <div className="pt-reveal mb-5 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-white/10 bg-white/[0.02] px-4 py-3 text-sm">
          <span className="text-gray-300 min-w-0 flex-1">Picked up where you left off with <span className="font-medium text-white break-words">{formData.product_name}</span>.</span>
          <span className="flex gap-2">
            <button type="button" onClick={startOver} className="page-btn page-btn-secondary page-btn-sm pt-press">Start over</button>
            <button type="button" onClick={() => setDraftRestored(false)} className="page-btn page-btn-secondary page-btn-sm pt-press">Keep it</button>
          </span>
        </div>
      )}

      {orderRequired && (
        <RecentEmailOrders
          merchant="amazon" onPick={pickEmailOrder}
          accountName={(o) => accountsForStore(platforms, o.vendor_id).find((a) => a.id === o.account_id)?.name}
        />
      )}

      {receiptPending && (
        <div role="region" aria-label="Receipt not attached" className="pt-reveal mb-5 space-y-3 rounded-xl border border-amber-500/20 bg-amber-500/5 px-4 py-3 text-sm">
          <p className="text-amber-300 break-words">
            {pendingReceiptIds ? 'The items are saved' : <><span className="font-medium">{formData.product_name || 'The purchase'}</span> is saved</>}, but the receipt didn&apos;t attach. Try it again, or skip it and add it later from Receipts.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={() => retryFileRef.current?.click()} disabled={submitting} className="page-btn page-btn-secondary page-btn-sm pt-press min-w-0 max-w-full">
              <Paperclip className="w-4 h-4 flex-shrink-0" aria-hidden="true" />
              <span className="truncate">{attachedFiles[0]?.name || 'Choose receipt'}</span>
            </button>
            <input ref={retryFileRef} type="file" accept={RECEIPT_ACCEPT} onChange={handleFileChange} className="hidden" aria-label="Receipt file" />
            <span className="ml-auto flex flex-wrap gap-2">
              <button type="button" onClick={skipReceipt} disabled={submitting} className="page-btn page-btn-secondary page-btn-sm pt-press">Skip receipt</button>
              <button type="button" onClick={retryReceipt} disabled={submitting || attachedFiles.length === 0} className="page-btn page-btn-primary page-btn-sm pt-press">Retry receipt</button>
            </span>
          </div>
        </div>
      )}

      <form onSubmit={handleSubmit} onInvalidCapture={focusFirstInvalid} data-show-extra={showExtra}>
        {/* Read-only while a saved purchase waits for its receipt. */}
        <fieldset disabled={receiptPending} className="contents">
        <div className={`grid grid-cols-1 gap-6 ${showSuggestionPanel ? 'lg:grid-cols-5' : 'lg:grid-cols-3'}`}>

          {/* ── Recent Transaction Suggestion Panel ──────────────── */}
          {showSuggestionPanel && (
            <div className="lg:col-span-1 order-first pt-reveal">
              <div className="lg:sticky lg:top-6">
                <div className="card p-4 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="w-1.5 h-1.5 rounded-full bg-[var(--dp-accent)] animate-pulse" aria-hidden="true" />
                      <h2 className="text-sm font-semibold text-gray-200">Recent match found</h2>
                    </div>
                    <button aria-label="Dismiss suggestion" type="button" onClick={() => setSuggestionDismissed(true)} className="p-1.5 rounded-md text-gray-500 hover:text-gray-300 hover:bg-white/5">
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <p className="text-xs text-gray-400">You added this product recently. Use the same details?</p>

                  <div className="space-y-1.5 text-xs tabular-nums">
                    {recentTxn.vendor?.name && <SumRow label="Store" value={recentTxn.vendor.name} />}
                    {recentTxn.payment_method?.name && <SumRow label="Card" value={recentTxn.payment_method.name} />}
                    {recentTxn.category && <SumRow label="Category" value={recentTxn.category} />}
                    <SumRow label="Cost" value={`$${formatMoney(Number(recentTxn.unit_purchase_cost || 0))}`} />
                    <SumRow label="Qty" value={recentTxn.qty_purchased} />
                    {Number(recentTxn.sales_tax) > 0 && <SumRow label="Tax" value={`$${formatMoney(Number(recentTxn.sales_tax))}`} />}
                    {Number(recentTxn.shipping_cost_inbound) > 0 && <SumRow label="Shipping" value={`$${formatMoney(Number(recentTxn.shipping_cost_inbound))}`} />}
                    {Number(recentTxn.fees) > 0 && <SumRow label="Fees" value={`$${formatMoney(Number(recentTxn.fees))}`} />}
                    {Number(recentTxn.gift_card_amount) > 0 && <SumRow label="Gift card" value={`$${formatMoney(Number(recentTxn.gift_card_amount))}`} />}
                    <SumRow label="Date" value="Today" />
                  </div>

                  <div className="flex gap-2 pt-1">
                    <button type="button" onClick={acceptSuggestion} className="page-btn page-btn-primary page-btn-sm pt-press flex-1">
                      <Check className="w-3.5 h-3.5" aria-hidden="true" /> Use these
                    </button>
                    <button type="button" onClick={() => setSuggestionDismissed(true)} className="page-btn page-btn-secondary page-btn-sm pt-press flex-1">
                      No thanks
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          <div className={`${showSuggestionPanel ? 'lg:col-span-3' : 'lg:col-span-2'} space-y-5 pt-form-in`}>

            {/* ── Product Information ────────────────────────────────── */}
            <div className="card p-5 space-y-4">
              <SectionTitle icon={Package}>{multi ? 'Items on this receipt' : 'Product Information'}</SectionTitle>
              {multi && (
                <p className="text-xs text-gray-400 -mt-1">
                  Each item is saved as its own purchase. Tax, shipping, fees and gift card below are for the whole receipt and are split by price.
                </p>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="sm:col-span-2">
                  <Field label="Product Name *" requiredText="Enter what you bought.">
                    {(() => {
                      const suggestions = formData.product_name.trim().length > 0
                        ? productNames.filter(n => n.toLowerCase().includes(formData.product_name.toLowerCase().trim())).slice(0, 3)
                        : [];
                      const open = showSuggestions && suggestions.length > 0;
                      return (
                        <div className="relative">
                          <input
                            name="product_name"
                            value={formData.product_name}
                            onChange={(e) => { handleChange(e); setShowSuggestions(true); setHighlightedIndex(-1); setRecentQueryName(''); setSuggestionDismissed(false); }}
                            onFocus={() => setShowSuggestions(true)}
                            onBlur={() => setTimeout(() => setShowSuggestions(false), 150)}
                            onKeyDown={(e) => {
                              if (!showSuggestions || suggestions.length === 0) return;
                              if (e.key === 'ArrowDown') { e.preventDefault(); setHighlightedIndex(i => Math.min(i + 1, suggestions.length - 1)); }
                              else if (e.key === 'ArrowUp') { e.preventDefault(); setHighlightedIndex(i => Math.max(i - 1, 0)); }
                              else if (e.key === 'Tab' || e.key === 'Enter') {
                                const pick = highlightedIndex >= 0 ? suggestions[highlightedIndex] : suggestions[0];
                                if (pick) { e.preventDefault(); setFormData(prev => ({ ...prev, product_name: pick })); setShowSuggestions(false); setRecentQueryName(pick); setSuggestionDismissed(false); }
                              }
                              else if (e.key === 'Escape') setShowSuggestions(false);
                            }}
                            className={inputCls()}
                            placeholder="e.g. Apple AirPods Pro 2nd Gen"
                            autoComplete="off"
                            role="combobox"
                            aria-autocomplete="list"
                            aria-expanded={open}
                            aria-controls="product-name-suggestions"
                            aria-activedescendant={open && highlightedIndex >= 0 ? `product-suggestion-${highlightedIndex}` : undefined}
                            required
                          />
                          {open && (
                            <ul id="product-name-suggestions" role="listbox" className="pt-pop-in absolute z-50 top-full left-0 right-0 mt-1 bg-[var(--dp-card-bg)] border border-white/10 rounded-lg shadow-xl overflow-hidden">
                              {suggestions.map((name, i) => (
                                <li
                                  key={name}
                                  id={`product-suggestion-${i}`}
                                  role="option"
                                  aria-selected={i === highlightedIndex}
                                  onMouseDown={() => { setFormData(prev => ({ ...prev, product_name: name })); setShowSuggestions(false); setRecentQueryName(name); setSuggestionDismissed(false); }}
                                  className={`px-3 py-2.5 text-sm cursor-pointer transition-colors ${i === highlightedIndex ? 'bg-[var(--dp-accent-bg)] text-white' : 'text-gray-300 hover:bg-white/5'}`}
                                >
                                  {name}
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      );
                    })()}
                  </Field>
                </div>
                <Field label="Category">
                  <select name="category" value={formData.category} onChange={handleChange} className={`${inputCls()} appearance-none`}>
                    <option value="">Select category...</option>
                    {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
                  </select>
                </Field>
                {multi && (
                  // Item 1's price and quantity move up here; Purchase Details
                  // below is then only what the whole receipt shares.
                  <div className="grid grid-cols-2 gap-4">
                    <Field label="Unit Price *" requiredText="Enter the price of one.">
                      <div className="relative">
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500 text-sm pointer-events-none">$</span>
                        <input type="number" inputMode="decimal" step="0.01" min="0" required name="unit_purchase_cost"
                          value={formData.unit_purchase_cost} onChange={handleChange} className={`${inputCls()} pl-7`} placeholder="0.00" />
                      </div>
                    </Field>
                    <Field label="Quantity">
                      <input type="number" inputMode="numeric" min="1" step="1" required value={formData.qty_purchased} onChange={handleQtyInput}
                        className={`${inputCls()} text-center`} />
                    </Field>
                  </div>
                )}
              </div>

              {multi && (() => {
                const shares = receiptLines().map(l => l.line_cost);
                return (
                  <>
                    <div className="flex items-center gap-1 -mt-1">
                      <p className="text-xs text-gray-400">Item 1</p>
                      <span className="ml-auto pr-1 text-xs text-gray-400 tabular-nums">${formatMoney(shares[0])} with tax</span>
                      <button type="button" onClick={() => duplicateLine({ ...firstLine(), key: undefined })} aria-label="Duplicate item 1" className="p-1.5 rounded-md text-gray-400 hover:text-white hover:bg-white/5">
                        <Copy className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <datalist id="receipt-product-names">
                      {productNames.slice(0, 200).map(n => <option key={n} value={n} />)}
                    </datalist>
                    {extraItems.map((line, i) => (
                      <div key={line.key} className="pt-reveal">
                        <ItemLine number={i + 2} line={line} share={shares[i + 1]} listId="receipt-product-names"
                          onChange={updateLine} onDuplicate={() => duplicateLine(line)} onRemove={() => removeLine(line.key)} />
                      </div>
                    ))}
                  </>
                );
              })()}

              <div className="flex flex-wrap gap-2">
                {!multi && (
                  <button type="button" onClick={() => duplicateLine({ ...firstLine(), key: undefined })} className="page-btn page-btn-secondary pt-press">
                    <Copy className="w-4 h-4" />
                    Same item, another color
                  </button>
                )}
                <button type="button" onClick={addLine} className="page-btn page-btn-secondary pt-press">
                  <Plus className="w-4 h-4" />
                  Add another item
                </button>
              </div>
            </div>

            {/* ── Purchase Details ───────────────────────────────────── */}
            <div className="card p-5 space-y-4">
              <SectionTitle icon={ShoppingCart}>Purchase Details</SectionTitle>

              {/* Row 1: Unit Price, Qty, Total, Date */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                {!multi && (<>
                <Field label="Unit Price *" requiredText="Enter the price of one."
                  hint={emailPrefill?.total ? `Email total: $${emailPrefill.total}${emailPrefill.qty ? ` for ${emailPrefill.qty}` : ''}` : undefined}>
                  {dollarInput('unit_purchase_cost', '0.00', { required: true })}
                </Field>

                <Field label={withMark('qty_purchased', 'Quantity')}>
                  <QtyStepper
                    label="quantity"
                    value={formData.qty_purchased}
                    onStep={handleQtyChange}
                    onInput={handleQtyInput}
                  />
                </Field>
                </>)}

                <Field label={multi ? 'Receipt subtotal' : 'Total Price'}>
                  <div className="relative">
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500 text-sm pointer-events-none">$</span>
                    <input
                      type="number" readOnly tabIndex={-1} value={subtotal.toFixed(2)}
                      className={`${inputCls()} pl-7 text-gray-500 tabular-nums`}
                    />
                  </div>
                </Field>

                <Field label={withMark('purchase_date', 'Date')}>
                  <input
                    type="date" name="purchase_date" value={formData.purchase_date} onChange={handleChange}
                    className={inputCls()}
                  />
                </Field>
              </div>

              {/* Tax is on almost every store receipt, so it shows on phones too
                  and the Net cost matches the receipt. */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <Field label={multi ? 'Tax (whole receipt)' : 'Tax'}>{dollarInput('sales_tax')}</Field>
                <Field className={multi ? '' : 'phone-extra'} label={multi ? 'Shipping (whole receipt)' : 'Shipping Cost'}>{dollarInput('shipping_cost_inbound')}</Field>
                <Field className={multi ? '' : 'phone-extra'} label={multi ? 'Fees (whole receipt)' : 'Fees'}>{dollarInput('fees')}</Field>
              </div>

              <div className="phone-extra grid grid-cols-1 sm:grid-cols-3 gap-4 items-end">
                <Field label="Return window (days, optional)">
                  <input
                    type="number" inputMode="numeric" min="0" step="1" name="return_window_days" aria-label="Return window (days)"
                    value={formData.return_window_days}
                    onChange={e => setFormData(prev => ({ ...prev, return_window_days: e.target.value, return_days_edited: true }))}
                    className={inputCls()} placeholder="e.g. 30"
                  />
                </Field>
                <p className="sm:col-span-2 text-xs text-gray-400 pb-2.5">
                  {!formData.return_days_edited && vendorReturnDays !== '' && <>{selectedVendor.name}&apos;s usual window. </>}
                  {addDays(formData.purchase_date, formData.return_window_days)
                    ? <>Return to the store by <span className="text-gray-200">{addDays(formData.purchase_date, formData.return_window_days)}</span>. Record Sale and Inventory will count down the days left.</>
                    : <>The store&apos;s return policy. Leave blank if you won&apos;t return it.</>}
                </p>
              </div>

              <label className="phone-extra flex items-center gap-2.5 min-h-[44px] cursor-pointer select-none w-fit">
                <input
                  type="checkbox"
                  checked={formData.tax_exempt}
                  onChange={e => setFormData(p => ({ ...p, tax_exempt: e.target.checked, tax_exempt_edited: true }))}
                  className="w-4 h-4 rounded"
                />
                <span className="text-sm text-gray-300">Tax Exempt</span>
                {storeTaxExempt && !formData.tax_exempt_edited && (
                  <span className="text-xs text-gray-500">{selectedVendor.name}&apos;s setting</span>
                )}
              </label>
            </div>

            {/* ── Purchase Location ──────────────────────────────────── */}
            <div className="card p-5 space-y-4">
              <SectionTitle icon={MapPin}>Purchase Location</SectionTitle>

              {/* Row 1: Store, Status */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <Field label={withMark('vendor_id', 'Store')}>
                  <select
                    name="vendor_id" value={formData.vendor_id} onChange={handleChange}
                    className={`${inputCls()} appearance-none`}
                  >
                    <option value="">Select store...</option>
                    {platforms.filter(p => p.type === 'Vendor').map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                </Field>

                {/* Only when this store has accounts saved in Data Setup. Sits
                    under Store on phones; on wider screens Status takes the
                    space beside Store and this goes on the next row. */}
                {storeAccounts.length > 0 && (
                  <Field label={withMark('account_id', 'Account (optional)')} className="sm:order-last pt-reveal">
                    <select
                      name="account_id"
                      value={validAccountId(platforms, formData.vendor_id, formData.account_id)}
                      onChange={handleChange}
                      className={`${inputCls()} appearance-none`}
                    >
                      <option value="">No account</option>
                      {storeAccounts.map(a => <option key={a.id} value={a.id}>{accountLabel(a)}</option>)}
                    </select>
                  </Field>
                )}

                <Field label="Status" className="phone-extra">
                  <select
                    name="status" value={formData.status} onChange={handleChange}
                    className={`${inputCls()} appearance-none`}
                  >
                    <optgroup label="Buying">
                      <option value="Pre Order">Pre Order</option>
                      <option value="PURCHASED">Purchased</option>
                      <option value="SHIPPED_IN">Shipped In</option>
                      <option value="DELIVERED">Delivered</option>
                      <option value="SCANNED_IN">Scanned In</option>
                    </optgroup>
                    <optgroup label="Selling">
                      <option value="LISTED">Listed</option>
                      <option value="SOLD">Sold</option>
                      <option value="SHIPPED_OUT">Shipped Out</option>
                      <option value="AUTHENTICATION">Authentication</option>
                      <option value="PAID">Paid</option>
                      <option value="COMPLETED">Completed</option>
                    </optgroup>
                    {/* No Returned/Disputed/Cancelled: those are a refund or
                        Cancel on the saved purchase. */}
                  </select>
                </Field>
              </div>

              {/* Row 2: Order Number, Tracking Number */}
              <div className={`${orderRequired ? '' : 'phone-extra '}grid grid-cols-1 sm:grid-cols-2 gap-4`}>
                <Field
                  label={orderRequired
                    ? <span className="inline-flex flex-wrap items-center gap-x-2">Order Number <span className="text-[11px] font-semibold uppercase tracking-wide text-[var(--dp-accent-text)]">Required</span>{fromEmail.has('order_number') && <AutoFilledMark />}</span>
                    : withMark('order_number', 'Order Number')}
                  serverError={orderError}
                >
                  <div className="relative">
                    <Hash className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-gray-500 pointer-events-none" />
                    <input
                      type="text" name="order_number" value={formData.order_number} onChange={handleChange}
                      className={`${inputCls()} pl-8`}
                      placeholder={orderRequired ? 'e.g. 111-1234567-1234567' : 'e.g. 112-3456789'}
                      aria-required={orderRequired || undefined}
                    />
                  </div>
                </Field>

                <Field label="Tracking Number" className={orderRequired ? 'phone-extra' : undefined}>
                  <div className="relative">
                    <Truck className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-gray-500 pointer-events-none" />
                    <input
                      type="text" name="tracking_number" value={formData.tracking_number} onChange={handleChange}
                      className={`${inputCls()} pl-8`}
                      placeholder="e.g. 1Z999AA10123456784"
                    />
                  </div>
                </Field>
              </div>

              {/* Attach Receipt */}
              <div>
                <label htmlFor="transaction-receipt" className="pt-label mb-1.5">
                  Attach Receipt <span className="text-gray-500 font-normal">(optional)</span>
                </label>
                <div
                  className="flex items-center gap-3 min-h-[44px] px-3 py-2.5 rounded-lg bg-white/[0.02] border border-white/10 border-dashed cursor-pointer hover:border-[var(--dp-border-hover)] transition-colors"
                  role="button"
                  tabIndex={0}
                  aria-label="Attach receipt"
                  onClick={() => fileInputRef.current?.click()}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      fileInputRef.current?.click();
                    }
                  }}
                >
                  <Paperclip className="w-4 h-4 text-gray-500 flex-shrink-0" />
                  <span className="text-sm text-gray-400">
                    {attachedFiles.length === 0
                      ? 'Choose a receipt or take a photo'
                      : '1 receipt selected'}
                  </span>
                  <input
                    id="transaction-receipt"
                    ref={fileInputRef}
                    type="file"
                    accept={RECEIPT_ACCEPT}
                    onChange={handleFileChange}
                    className="hidden"
                  />
                </div>

                {/* File chips */}
                {attachedFiles.length > 0 && (
                  <div className="flex flex-wrap gap-2 mt-2">
                    {attachedFiles.map((f, i) => (
                      <div
                        key={i}
                        className="pt-pop-in flex items-center gap-1.5 pl-2 rounded-lg bg-white/5 border border-white/10 text-xs text-gray-300"
                      >
                        <Paperclip className="w-3 h-3 text-gray-500" />
                        <span className="max-w-[160px] truncate">{f.name}</span>
                        <button aria-label="Remove file"
                          type="button"
                          onClick={() => removeFile(i)}
                          className="p-1.5 text-gray-500 hover:text-red-400 transition-colors"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                <p className="pt-field-hint">
                  JPEG, PNG, WebP, GIF, or PDF up to {MAX_RECEIPT_BYTES / (1024 * 1024)} MB. One receipt is stored per transaction.
                </p>
              </div>
            </div>

            {/* ── Payment & Cashback ─────────────────────────────────── */}
            <div className="card p-5 space-y-4">
              <SectionTitle icon={CreditCard}>Payment & Cashback</SectionTitle>

              {/* Row 1: Payment Method, Cashback Rate, Cashback Amount */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <Field
                  label="Payment Method"
                  hint={isPhone && !showExtra && cashbackAmount > 0
                    ? `Earns ${isPointsCard(selectedCard) ? '≈' : ''}$${formatMoney(cashbackAmount)} back at ${cashbackRate}%${categoryRateMatch && cashbackOverrideMode === 'default' ? ` (${categoryRateMatch.store} rate)` : ''}.`
                    : undefined}
                >
                  <select
                    name="payment_method_id" value={formData.payment_method_id} onChange={handleChange}
                    className={`${inputCls()} appearance-none`}
                  >
                    <option value="">Select card...</option>
                    {paymentMethods.map(pm => (
                      <option key={pm.id} value={pm.id}>{pm.name}</option>
                    ))}
                  </select>
                </Field>

                <Field label={isPointsCard(selectedCard) ? 'Points Value %' : 'Cashback Rate %'} className="phone-extra">
                  <div className="relative">
                    <input
                      type="number" inputMode="decimal" min="0" step="0.000001"
                      aria-label={isPointsCard(selectedCard) ? 'Points Value %' : 'Cashback Rate %'}
                      value={cashbackRate}
                      onChange={e => handleCashbackRateChange(e.target.value)}
                      className={`${inputCls()} pr-8 tabular-nums`}
                    />
                    <span className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-500 text-sm pointer-events-none">%</span>
                  </div>
                  {categoryRateMatch && cashbackOverrideMode === 'default' && (
                    <p className="pt-field-hint text-emerald-400">
                      {categoryRateMatch.store} rate
                      {categoryRateMatch.expires ? ` · expires ${new Date(categoryRateMatch.expires).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}` : ''}
                    </p>
                  )}
                  {isPointsCard(selectedCard) && (
                    <p className="pt-field-hint text-amber-300">
                      {formatEarnRate(multiplierFor(selectedCard, cashbackRate, cashbackOverrideMode === 'default' ? categoryRateMatch : null), 'points')} {programOf(selectedCard)} × {pointValueOf(selectedCard)}¢ ≈ {Number(cashbackRate) || 0}%
                    </p>
                  )}
                </Field>

                <Field className="phone-extra" label={<span>{isPointsCard(selectedCard) ? 'Points Value' : 'Cashback Amount'} <span className="text-gray-500 font-normal">(editable)</span></span>}>
                  <div className="relative">
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500 text-sm pointer-events-none">$</span>
                    <input
                      type="number" inputMode="decimal" min="0" step="0.01"
                      aria-label={isPointsCard(selectedCard) ? 'Points Value' : 'Cashback Amount'}
                      value={cashbackOverrideMode === 'amount' ? formData.cashback_earned : cashbackAmount.toFixed(2)}
                      onChange={e => handleCashbackAmountChange(e.target.value)}
                      className={`${inputCls()} pl-7 tabular-nums`}
                    />
                  </div>
                  {isPointsCard(selectedCard) && (
                    <p className="pt-field-hint text-amber-300">
                      ≈ {pointsFromDollars(cashbackAmount, pointValueOf(selectedCard)).toLocaleString('en-US')} {pointsUnit(selectedCard.rewards_label)}
                    </p>
                  )}
                </Field>
              </div>

              {cashbackOverrideMode !== 'default' && (
                <button type="button" onClick={resetCashbackOverride} className="pt-reveal text-sm font-medium text-[var(--dp-accent-text)] underline underline-offset-2 min-h-[36px]">
                  Reset to payment method rate ({suggestedCashbackRate}%)
                </button>
              )}

              {/* Row 2: Gift Card, and what it cost (for the Schedule C books) */}
              <div className="phone-extra grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Field label="Gift Card Used">
                  <div className="relative">
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500 text-sm pointer-events-none">$</span>
                    <input
                      type="number" inputMode="decimal" step="0.01" min="0"
                      name="gift_card_amount" value={formData.gift_card_amount} onChange={handleChange}
                      className={`${inputCls()} pl-7`}
                      placeholder="0.00"
                    />
                  </div>
                </Field>
                {Number(formData.gift_card_amount) > 0 && (
                  <Field
                    className="pt-reveal"
                    label="What the gift card cost you"
                    tip={<InfoTip name="gift card cost" text={GIFT_CARD_COST_TIP} align="right" width="w-56" />}
                  >
                    <div className="relative">
                      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500 text-sm pointer-events-none">$</span>
                      <input
                        type="number" inputMode="decimal" step="0.01" min="0"
                        name="gift_card_cost" value={formData.gift_card_cost ?? ''} onChange={handleChange}
                        className={`${inputCls()} pl-7`}
                        placeholder="Optional"
                      />
                    </div>
                  </Field>
                )}
              </div>

              <CardChargeFields
                {...charge} purchaseDate={formData.purchase_date} inputClass={inputCls()} dateClass="phone-extra sm:max-w-xs"
                onChange={({ waiting, date }) => {
                  userEditedRef.current = true;
                  setFormData(p => ({ ...p, not_charged_yet: waiting, card_charged_date: date }));
                }}
              />
              <p className="phone-extra text-xs text-gray-400">Cashback uses purchase cost including tax, shipping and fees, less gift cards.</p>
            </div>

            {/* Phones open with the essentials; this shows the rest. Only on phone
                widths: wider screens already show every field. */}
            {isNarrow && (
            <button
              type="button"
              onClick={() => setShowExtra(open => !open)}
              aria-expanded={showExtra}
              className="page-btn page-btn-secondary pt-press w-full"
              // The long label wraps on a 320px phone instead of overflowing.
              style={{ whiteSpace: 'normal', height: 'auto', minHeight: 44, paddingTop: 8, paddingBottom: 8 }}
            >
              {showExtra ? 'Fewer details' : 'More details: shipping, order number, cashback'}
              <ChevronDown className={`w-4 h-4 shrink-0 transition-transform duration-300 ${showExtra ? 'rotate-180' : ''}`} aria-hidden="true" />
            </button>
            )}

            {/* ── "Has item been sold?" switch ──────────────────── */}
            {/* Several items on one receipt: sales are recorded later, per item. */}
            {multi ? (
              <p className="text-sm text-gray-400 px-1">Several items are saved without a sale. Record each sale later from Transactions.</p>
            ) : (
            <button
              type="button"
              role="switch"
              aria-checked={itemSold}
              onClick={() => setItemSold(v => !v)}
              className="pt-switch-row pt-press"
            >
              <span className="flex items-center gap-3 min-w-0">
                <CheckCircle2 className="pt-switch-icon w-5 h-5 shrink-0" aria-hidden="true" />
                <span className="min-w-0">
                  <span className="pt-switch-title block">Has this item been sold?</span>
                  <span className="pt-switch-sub block">
                    {itemSold ? 'Sale details are shown below.' : 'Switch on to enter the sale too.'}
                  </span>
                </span>
              </span>
              <span className="pt-switch-track" aria-hidden="true" />
            </button>
            )}

            {/* ── Sale Details (revealed when itemSold) ───────── */}
            {itemSold && !multi && (
            <div className="card p-5 space-y-4 pt-reveal">
              <SectionTitle icon={DollarSign}>Sale Details</SectionTitle>
              <p className="text-xs text-gray-400 -mt-1">
                Fill these in if you already have sale info. You can always update later from the Transactions page.
              </p>

              <SlideTabs
                label="Sold through"
                tabs={[{ id: 'cashout', label: 'Cashout' }, { id: 'marketplace', label: 'Marketplace' }]}
                value={formData.sale_tab}
                onChange={(id) => setFormData(p => ({
                  ...p,
                  sale_tab: id,
                  ...taxBoxesFor(platforms.find(pl => pl.id === (id === 'cashout' ? p.cashout_platform_id : p.marketplace_platform_id))),
                }))}
              />

              <div className="space-y-4 pt-1">
                {/* Platform dropdown */}
                <Field label={formData.sale_tab === 'cashout' ? withMark('cashout_platform_id', 'Cashout Platform') : 'Marketplace'}>
                  <select
                    value={formData.sale_tab === 'cashout' ? formData.cashout_platform_id : formData.marketplace_platform_id}
                    onChange={e => {
                      const key = formData.sale_tab === 'cashout' ? 'cashout_platform_id' : 'marketplace_platform_id';
                      const id = e.target.value;
                      edited(key);
                      // A Tax Exempt group ticks the tax boxes; the user can still change them.
                      setFormData(p => ({ ...p, [key]: id, ...taxBoxesFor(platforms.find(pl => pl.id === id)) }));
                    }}
                    className={`${inputCls()} appearance-none`}
                  >
                    <option value="">
                      {formData.sale_tab === 'cashout' ? 'Select cashout platform...' : 'Select marketplace...'}
                    </option>
                    {platforms
                      .filter(p => formData.sale_tab === 'cashout'
                        ? p.type === 'Cashout'
                        : p.type === 'Marketplace'
                      )
                      .map(p => <option key={p.id} value={p.id}>{p.name}</option>)
                    }
                  </select>
                </Field>

                {/* Buyer / who actually paid — separate from the platform above */}
                <Field
                  label="Buyer (who paid)"
                  tip={<InfoTip name="Buyer (who paid)" text="Optional. The person or business that actually pays you for this sale, like a friend or local buyer. Pick one when you sell directly to someone, so Invoices can track what they still owe you. Leave it blank if the platform pays you itself (for example, P4D)." width="w-72" />}
                >
                  {!addingBuyer ? (
                    <select
                      value={formData.buyer_id}
                      onChange={e => {
                        if (e.target.value === '__add_new__') { setAddingBuyer(true); return; }
                        setFormData(p => ({ ...p, buyer_id: e.target.value }));
                      }}
                      className={`${inputCls()} appearance-none`}
                    >
                      <option value="">Select buyer...</option>
                      {buyers.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
                      <option value="__add_new__">+ Add new buyer...</option>
                    </select>
                  ) : (
                    <div className="flex gap-2 pt-reveal">
                      <input
                        type="text" autoFocus value={newBuyerName}
                        onChange={e => setNewBuyerName(e.target.value)}
                        onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addBuyer(); } }}
                        placeholder="e.g. Windy City, Blake..."
                        className={inputCls()}
                      />
                      <button
                        type="button" onClick={addBuyer} disabled={savingBuyer || !newBuyerName.trim()}
                        className="page-btn page-btn-primary pt-press disabled:opacity-50"
                      >
                        {savingBuyer ? 'Adding...' : 'Add'}
                      </button>
                      <button
                        type="button" onClick={() => { setAddingBuyer(false); setNewBuyerName(''); }}
                        className="page-btn page-btn-secondary pt-press"
                      >
                        Cancel
                      </button>
                    </div>
                  )}
                </Field>

                {/* Sale Price, Qty Sold — row 1 */}
                <div className="grid grid-cols-2 gap-4">
                  <Field label="Sale Price (per unit)">
                    <div className="relative">
                      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500 text-sm pointer-events-none">$</span>
                      <input
                        type="number" inputMode="decimal" step="0.01" min="0" name="sale_price"
                        value={formData.sale_price} onChange={handleChange}
                        className={`${inputCls()} pl-7`}
                        placeholder="0.00"
                      />
                    </div>
                  </Field>

                  <Field label={withMark('qty_sold', 'Quantity Sold')}>
                    <QtyStepper
                      label="quantity sold"
                      value={formData.qty_sold}
                      max={parseInt(formData.qty_purchased) || 1}
                      onStep={(d) => { edited('qty_sold'); setFormData(p => ({ ...p, qty_sold: Math.min(Math.max(1, (parseInt(p.qty_sold) || 1) + d), parseInt(p.qty_purchased) || 1) })); }}
                      onInput={e => { edited('qty_sold'); setFormData(p => ({ ...p, qty_sold: e.target.value === '' ? '' : Math.min(parseInt(e.target.value) || 1, parseInt(p.qty_purchased) || 1) })); }}
                    />
                  </Field>
                </div>

                {/* Sale Shipping, label card, Sale Fees — row 2 */}
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
                  <Field label={withMark('sale_shipping', 'Sale Shipping')}>
                    <div className="relative">
                      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500 text-sm pointer-events-none">$</span>
                      <input
                        type="number" inputMode="decimal" step="0.01" min="0" name="sale_shipping"
                        value={formData.sale_shipping} onChange={handleChange}
                        className={`${inputCls()} pl-7`}
                        placeholder="0.00"
                      />
                    </div>
                  </Field>
                  <Field label="Label Paid With">
                    <select
                      name="sale_shipping_payment_method_id" aria-label="Label Paid With"
                      value={formData.sale_shipping_payment_method_id} onChange={handleChange}
                      className={`${inputCls()} appearance-none`}
                    >
                      <option value="">From payout</option>
                      {paymentMethods.map(pm => (
                        <option key={pm.id} value={pm.id}>{pm.name}</option>
                      ))}
                    </select>
                  </Field>
                  <Field label={withMark('commission_fee', 'Sale Fees')} className="col-span-2 sm:col-span-1">
                    <div className="relative">
                      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500 text-sm pointer-events-none">$</span>
                      <input
                        type="number" inputMode="decimal" step="0.01" min="0" name="commission_fee"
                        value={formData.commission_fee} onChange={handleChange}
                        className={`${inputCls()} pl-7`}
                        placeholder="0.00"
                      />
                    </div>
                  </Field>
                </div>

                {/* Sale Date, Payout Date — row 3 */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <Field label={withMark('sale_date', 'Sale Date')}>
                    <input
                      type="date" name="sale_date"
                      value={formData.sale_date} onChange={handleChange}
                      className={inputCls()}
                    />
                  </Field>

                  <Field label="Payout Date">
                    <input
                      type="date" name="payout_date"
                      value={formData.payout_date} onChange={handleChange}
                      className={inputCls()}
                    />
                  </Field>
                </div>

                {/* Tax Info */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <Field label="Sale Tax Collected">
                    <div className="relative">
                      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500 text-sm pointer-events-none">$</span>
                      <input
                        type="number" inputMode="decimal" step="0.01" min="0" name="sale_tax_collected"
                        value={formData.sale_tax_collected} onChange={handleChange}
                        className={`${inputCls()} pl-7`}
                        placeholder="0.00"
                      />
                    </div>
                  </Field>
                  <Field label="Exemption Type" hint={formData.customer_tax_exempt ? undefined : 'Tick "Customer Tax Exempt" to fill this in.'}>
                    <input
                      type="text" name="exemption_type"
                      value={formData.exemption_type} onChange={handleChange}
                      className={inputCls()}
                      placeholder="e.g. Resale, Nonprofit..."
                      disabled={!formData.customer_tax_exempt}
                    />
                  </Field>
                </div>
                <div className="flex flex-wrap gap-x-6">
                  <label className="flex items-center gap-2.5 min-h-[44px] cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={formData.taxable}
                      onChange={e => setFormData(p => ({ ...p, taxable: e.target.checked }))}
                      className="w-4 h-4 rounded"
                    />
                    <span className="text-sm text-gray-300">Taxable Sale</span>
                  </label>
                  <label className="flex items-center gap-2.5 min-h-[44px] cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={formData.customer_tax_exempt}
                      onChange={e => setFormData(p => ({ ...p, customer_tax_exempt: e.target.checked, exemption_type: e.target.checked ? p.exemption_type : '' }))}
                      className="w-4 h-4 rounded"
                    />
                    <span className="text-sm text-gray-300">Customer Tax Exempt</span>
                  </label>
                </div>

                <p className="text-sm text-gray-400">
                  Sale price is per unit
                  {salePrice > 0 && (
                    <span className="tabular-nums"> (${formatMoney(salePrice)} × {qtySold} = ${formatMoney(salePrice * qtySold)})</span>
                  )}
                  . The summary shows the profit on the {qtySold === 1 ? 'unit' : `${qtySold} units`} sold.
                </p>
              </div>
            </div>
            )}

            {/* ── Product Note ───────────────────────────────────── */}
            <div className="phone-extra card p-5 space-y-4">
              <SectionTitle
                icon={StickyNote}
                aside={noteLoading && debouncedProductName ? <span className="text-xs text-gray-500 ml-1">Loading...</span> : null}
              >
                Product Note
              </SectionTitle>
              <div>
                <label htmlFor="transaction-note" className="pt-label mb-1.5">
                  Note <span className="text-gray-500 font-normal">(shared across all items with this product name)</span>
                </label>
                <textarea
                  id="transaction-note"
                  name="note"
                  value={formData.note}
                  onChange={(e) => {
                    noteAutoFilledRef.current = true; // user is editing, stop auto-fill
                    handleChange(e);
                  }}
                  rows={3}
                  maxLength={2000}
                  placeholder="e.g. 'Check eBay comps before listing', 'Bought during outlet drop'..."
                  className={`${inputCls()} resize-none`}
                />
                <p className="pt-field-hint text-right tabular-nums">{(formData.note || '').length}/2000</p>
              </div>
            </div>

          </div>

          {/* ── Right Summary Sidebar ──────────────────────────────── */}
          <div className="lg:col-span-1 space-y-5">
            <div className="lg:sticky lg:top-6 space-y-4 pt-reveal">
              <div className="card p-5 space-y-3 pt-summary">
                <SectionTitle icon={Receipt}>Transaction Summary</SectionTitle>

                <div className="space-y-2">
                  {/* Several items: each item's cost with its share of the
                      receipt's tax etc. first; they add up to the Net Cost. */}
                  {multi && (
                    <div className="border-b border-white/[0.06] pb-2 space-y-1.5" data-testid="receipt-split">
                      <p className="text-xs text-gray-400">Items</p>
                      {receiptLines().map((line, i) => (
                        <div key={line.key || i} className="flex justify-between gap-3 text-xs">
                          {/* The name shortens; the quantity always shows, in red. */}
                          <span className="flex min-w-0 gap-1 text-gray-400">
                            <span className="truncate">{line.product_name || `Item ${i + 1}`}</span>
                            {Number(line.qty_purchased) > 1 && <span className="shrink-0 font-semibold text-red-400">×{line.qty_purchased}</span>}
                          </span>
                          <span className="text-gray-200 tabular-nums shrink-0">${formatMoney(line.line_cost)}</span>
                        </div>
                      ))}
                    </div>
                  )}

                  <SumRow label="Subtotal" value={`$${formatMoney(subtotal)}`} />
                  {Number(formData.sales_tax) > 0 && <SumRow label="Tax" value={`$${formatMoney(parseFloat(formData.sales_tax))}`} />}
                  {Number(formData.shipping_cost_inbound) > 0 && <SumRow label="Shipping" value={`$${formatMoney(parseFloat(formData.shipping_cost_inbound))}`} />}
                  {Number(formData.fees) > 0 && <SumRow label="Fees" value={`$${formatMoney(parseFloat(formData.fees))}`} />}
                  {giftCard > 0 && <SumRow label="Gift Card" value={`-$${formatMoney(giftCard)}`} tone="minus" />}
                </div>

                <div className="border-t border-white/[0.06] pt-3">
                  <p className="text-sm text-gray-400">Net Cost</p>
                  <p className="pt-summary-total text-white mt-0.5"><CountUp value={`$${formatMoney(netCost)}`} /></p>
                  {cashbackAmount > 0 && (
                    <p className="pt-field-hint text-emerald-400">
                      {isPointsCard(selectedCard)
                        ? `+$${formatMoney(cashbackAmount)} in points (${pointsFromDollars(cashbackAmount, pointValueOf(selectedCard)).toLocaleString('en-US')} ${pointsUnit(selectedCard.rewards_label)})`
                        : `+$${formatMoney(cashbackAmount)} cashback earned`}
                    </p>
                  )}
                </div>

                {showSale && (
                  <div className="border-t border-white/[0.06] pt-3 space-y-2 pt-reveal">
                    <SumRow label={`Sale (${qtySold} × $${formatMoney(salePrice)})`} value={`$${formatMoney(salePrice * qtySold)}`} />
                    {saleFees > 0 && <SumRow label="Sale fees" value={`-$${formatMoney(saleFees)}`} tone="minus" />}
                    {saleShipping > 0 && <SumRow label="Sale shipping" value={`-$${formatMoney(saleShipping)}`} tone="minus" />}
                    <SumRow label={`Cost of ${qtySold} sold`} value={`-$${formatMoney(saleEcon.cost)}`} tone="minus" />
                    {saleEcon.cashback > 0 && <SumRow label="Card cashback" value={`+$${formatMoney(saleEcon.cashback)}`} tone="plus" />}
                    <div className="pt-2">
                      <p className="text-sm text-gray-400">Est. Profit</p>
                      <p className={`pt-summary-total mt-0.5 ${saleEcon.netProfit >= 0 ? 'pt-gain' : 'pt-loss'}`}>
                        <CountUp value={formatSignedDollars(saleEcon.netProfit)} />
                      </p>
                      <p className="pt-field-hint">
                        {saleEcon.cashback > 0
                          ? `Includes $${formatMoney(saleEcon.cashback)} cashback (${cashbackRate}% on $${formatMoney(saleEcon.cost)}) · ${formatSignedDollars(saleEcon.grossProfit)} before cashback`
                          : 'No card cashback on this purchase.'}
                      </p>
                    </div>
                  </div>
                )}
              </div>

              {/* ideas.md #12: flag missing receipt/tracking at entry time
                  instead of only discovering the gap later on the Receipts
                  or Shipping pages. Both remain optional -- this is a
                  reminder, not a block. */}
              {showProofReminder && (
                <div className="pt-reveal flex items-start gap-2 p-3 rounded-lg bg-amber-500/5 border border-amber-500/15 text-sm text-amber-400">
                  <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5" aria-hidden="true" />
                  <span>No receipt or tracking number yet. You can add either later from Receipts or Shipping.</span>
                </div>
              )}

              {!isPhone && !receiptPending && (
                <button type="submit" disabled={submitting} className="page-btn page-btn-primary pt-press w-full" style={{ height: 44 }}>
                  <Plus className="w-4 h-4" aria-hidden="true" />
                  {saveLabel}
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Phones: Save stays reachable instead of sitting at the end of the page */}
        {isPhone && !receiptPending && (
          <div className="sticky bottom-0 z-10 -mx-4 sm:-mx-6 mt-4 flex items-center gap-3 border-t border-white/10 bg-[var(--dp-bg)] px-4 sm:px-6 py-2">
            <div className="min-w-0">
              <p className="text-xs text-gray-400">{showSale ? 'Est. profit' : 'Net cost'}</p>
              <p className={`text-sm font-semibold tabular-nums ${showSale ? (saleEcon.netProfit >= 0 ? 'pt-gain' : 'pt-loss') : 'text-white'}`}>
                <CountUp value={showSale ? formatSignedDollars(saleEcon.netProfit) : `$${formatMoney(netCost)}`} />
              </p>
            </div>
            <button type="submit" disabled={submitting} className="page-btn page-btn-primary pt-press ml-auto">
              <Plus className="w-4 h-4" aria-hidden="true" />
              {saveLabel}
            </button>
          </div>
        )}
        </fieldset>
      </form>
    </div>
    </div>
  );
};

export default AddTransaction;
