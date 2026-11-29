import { formatMoney, formatSignedDollars } from '../utils/money';
import { batchCost, allocatedCost, effectiveCashbackRate, saleEconomics } from '../../../shared/finance.mjs';
import React, { useState, useEffect, useId, useRef } from 'react';
import { toast } from 'sonner';
import {
  Package, ShoppingCart, Truck, CreditCard, DollarSign, Plus,
  Paperclip, X, Hash, MapPin, ChevronDown, CheckCircle2, StickyNote, AlertTriangle, Copy, Trash2
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { addDays, localToday } from '../utils/returnWindow';
import { usePaymentMethods, usePlatforms, useBuyers, useInvalidate, apiFetch, useProductNote, useProductNoteMutations, useProductNames, useRecentTransaction } from '../hooks/useApi';
import { toastWithUndo } from '../utils/undoToast';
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

const CATEGORIES = ['Electronics', 'Apparel', 'Home', 'Grocery', 'Auto', 'Sports', 'Other'];
const newLineKey = () => `line-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
const blankLine = () => ({ key: newLineKey(), product_name: '', category: '', unit_purchase_cost: '', qty_purchased: 1 });

// ── Stable module-level components (MUST be outside the component to avoid focus loss) ──
const Field = ({ label, children, className, tip, tipName, tipAlign, tipWidth = 'w-72' }) => {
  const generatedId = useId();
  const wrapperRef = useRef(null);
  const labelRef = useRef(null);
  // Fields hold anything from a plain input to a wrapped or swapped control, so
  // the label links to whichever real control is inside after each render.
  useEffect(() => {
    const control = wrapperRef.current?.querySelector('input:not([type="hidden"]), select, textarea');
    if (control) {
      control.id ||= generatedId;
      labelRef.current.htmlFor = control.id;
    } else {
      labelRef.current.removeAttribute('for');
    }
  });
  return (
    <div ref={wrapperRef} className={className}>
      {tip ? (
        <div className="flex items-center gap-1.5 mb-1.5">
          <label ref={labelRef} className="block text-xs font-medium text-gray-400">{label}</label>
          <InfoTip name={tipName || label} text={tip} align={tipAlign} width={tipWidth} />
        </div>
      ) : (
        <label ref={labelRef} className="block text-xs font-medium text-gray-400 mb-1.5">{label}</label>
      )}
      {children}
    </div>
  );
};

const inputCls = (accent = 'purple') =>
  `w-full bg-white/[0.02] border border-white/10 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-${accent}-500/50 transition-colors`;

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
  const navigate = useNavigate();
  const fileInputRef = useRef(null);
  const prevCashbackKeyRef = useRef(null);
  const noteAutoFilledRef = useRef(false);
  const noteDebounceRef = useRef(null);
  const [debouncedProductName, setDebouncedProductName] = useState('');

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
    sales_tax: '',
    shipping_cost_inbound: '',
    fees: '',
    tax_exempt: false,
    vendor_id: '',
    account_id: '',
    payment_method_id: '',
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

  const saved = loadDraft();
  const [formData, setFormData] = useState(saved?.form ?? defaultForm);
  const [cashbackOverrideMode, setCashbackOverrideMode] = useState(() =>
    saved?.form?.cashback_earned !== '' && saved?.form?.cashback_earned !== undefined ? 'amount'
      : saved?.form?.cashback_rate !== '' && saved?.form?.cashback_rate !== undefined ? 'rate'
        : 'default'
  );
  const [itemSold, setItemSold] = useState(false);
  const [showCashbackProfit, setShowCashbackProfit] = useState(false);

  const { data: paymentMethods = [] } = usePaymentMethods();
  const { data: platforms = [] } = usePlatforms();
  const { data: buyers = [] } = useBuyers();
  const { data: productNames = [] } = useProductNames();
  const invalidate = useInvalidate();
  const [attachedFiles, setAttachedFiles] = useState([]);
  const [pendingReceiptInventoryId, setPendingReceiptInventoryId] = useState(null);
  // Several items: the saved purchases still waiting for the receipt (a retry
  // attaches it without saving the items again).
  const [pendingReceiptIds, setPendingReceiptIds] = useState(null);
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

  // Auto-save draft to localStorage on every change
  useEffect(() => {
    try {
      localStorage.setItem(DRAFT_KEY, JSON.stringify({ data: formData, ts: Date.now() }));
    } catch { /* ignore */ }
  }, [formData]);

  const handleChange = (e) => {
    const { name, value } = e.target;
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
  };

  const handleQtyChange = (delta) => {
    setFormData(prev => ({
      ...prev,
      qty_purchased: Math.max(1, parseInt(prev.qty_purchased || 0) + delta)
    }));
  };

  const handleQtyInput = (e) => {
    const val = e.target.value;
    if (val === '' || /^\d+$/.test(val)) {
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
        return await saveInventoryBatchWithReceipt({ apiFetch, items, pendingIds: pendingReceiptIds, receipt: attachedFiles[0] || null });
      } catch (err) {
        if (err.transactionSaved) {
          setPendingReceiptIds(err.pendingIds);
          throw new Error(`The items were saved, but the receipt was not attached to all of them. ${err.message}`);
        }
        throw err;
      }
    })();
    const toastId = toast.loading(pendingReceiptIds ? 'Attaching receipt...' : `Saving ${items.length} items...`);
    submitPromise.then(({ attachedReceipt, activityId }) => {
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
      setTimeout(() => navigate('/transactions'), 800);
      toastWithUndo(
        `${items.length} items added${attachedReceipt ? ' with the receipt' : ''}`,
        activityId, invalidate.all, { id: toastId },
      );
    }, (err) => toast.error(`Failed: ${err.message}`, { id: toastId }));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (multi) return submitBatch();
    const submitPromise = (async () => {
      const receipt = attachedFiles[0] || null;
      try {
        return await saveInventoryWithReceipt({
          apiFetch,
          formData: {
            ...formData,
            extra_items: undefined,
            account_id: validAccountId(platforms, formData.vendor_id, formData.account_id),
            return_by_date: addDays(formData.purchase_date, formData.return_window_days),
            cashback_rate: Number(cashbackRate.toFixed(6)),
            cashback_earned: Number(cashbackAmount.toFixed(2)),
          },
          existingInventoryId: pendingReceiptInventoryId,
          receipt,
        });
      } catch (err) {
        if (err.transactionSaved) {
          setPendingReceiptInventoryId(err.inventoryId);
          throw new Error(`Transaction was saved, but the receipt was not attached. ${err.message}`);
        }
        throw err;
      }
    })();

    // A loading toast that turns into the success toast, which carries Undo
    // (removes the purchase you just added).
    const toastId = toast.loading(pendingReceiptInventoryId ? 'Attaching receipt...' : 'Saving transaction...');
    submitPromise.then(({ attachedReceipt, activityId }) => {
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
        setTimeout(() => navigate('/transactions'), 800);
        toastWithUndo(
          attachedReceipt ? 'Transaction and receipt added successfully!' : 'Transaction added successfully!',
          activityId, invalidate.all, { id: toastId },
        );
    }, (err) => toast.error(`Failed: ${err.message}`, { id: toastId }));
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
  const selectedVendor = platforms.find(p => p.id === formData.vendor_id);
  const storeAccounts = accountsForStore(platforms, formData.vendor_id);
  const vendorReturnDays = selectedVendor?.default_return_days ?? '';

  // Prefill the return window from the vendor until the person edits the box.
  useEffect(() => {
    if (formData.return_days_edited) return;
    setFormData(prev => (String(prev.return_window_days ?? '') === String(vendorReturnDays)
      ? prev
      : { ...prev, return_window_days: vendorReturnDays }));
  }, [vendorReturnDays, formData.return_days_edited]);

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
  const dollarInput = (name, placeholder = '0.00', accent = 'blue') => (
    <div className="relative">
      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500 text-sm">$</span>
      <input
        type="number" inputMode="decimal" step="0.01" name={name}
        value={formData[name]} onChange={handleChange}
        className={`${inputCls(accent)} pl-7`}
        placeholder={placeholder}
      />
    </div>
  );


  return (
    // The app shell never scrolls; each page owns its scroll container.
    // scroll-pb keeps a focused field above the sticky "Net cost" bar on
    // phones (the browser scrolls fields into view against this padding).
    <div className="h-full overflow-auto max-md:scroll-pb-24">
    <div className="w-full max-w-7xl mx-auto px-4 py-6 sm:px-6">

      {/* Header */}
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-2xl font-bold text-white">Add Transaction</h1>
          <p className="text-gray-400 text-sm mt-1">Record a new purchase — fill in the details below</p>
        </div>
      </div>

      <form onSubmit={handleSubmit} data-show-extra={showExtra}>
        <div className={`grid grid-cols-1 gap-6 ${showSuggestionPanel ? 'lg:grid-cols-5' : 'lg:grid-cols-3'}`}>

          {/* ── Recent Transaction Suggestion Panel ──────────────── */}
          {showSuggestionPanel && (
            <div className="lg:col-span-1 order-first">
              <div className="lg:sticky lg:top-6">
                <div className="rounded-xl p-4 space-y-3 bg-[#16181d] border border-white/6 border-l-2 border-l-indigo-500/40">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <div className="w-1.5 h-1.5 rounded-full bg-indigo-400 animate-pulse" />
                      <p className="text-xs font-semibold text-gray-200">Recent match found</p>
                    </div>
                    <button aria-label="Dismiss suggestion" type="button" onClick={() => setSuggestionDismissed(true)} className="text-gray-600 hover:text-gray-400 transition-colors">
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                  <p className="text-[11px] text-gray-500">Same product added 1hr ago — use these details?</p>

                  <div className="space-y-1.5 text-[11px]">
                    {recentTxn.vendor?.name && (
                      <div className="flex justify-between gap-2">
                        <span className="text-gray-500">Store</span>
                        <span className="text-gray-300 truncate text-right">{recentTxn.vendor.name}</span>
                      </div>
                    )}
                    {recentTxn.payment_method?.name && (
                      <div className="flex justify-between gap-2">
                        <span className="text-gray-500">Pay</span>
                        <span className="text-gray-300 truncate text-right">{recentTxn.payment_method.name}</span>
                      </div>
                    )}
                    {recentTxn.category && (
                      <div className="flex justify-between gap-2">
                        <span className="text-gray-500">Category</span>
                        <span className="text-gray-300">{recentTxn.category}</span>
                      </div>
                    )}
                    <div className="flex justify-between gap-2">
                      <span className="text-gray-500">Cost</span>
                      <span className="text-gray-300">${formatMoney(Number(recentTxn.unit_purchase_cost || 0))}</span>
                    </div>
                    <div className="flex justify-between gap-2">
                      <span className="text-gray-500">Qty</span>
                      <span className="text-gray-300">{recentTxn.qty_purchased}</span>
                    </div>
                    {Number(recentTxn.sales_tax) > 0 && (
                      <div className="flex justify-between gap-2">
                        <span className="text-gray-500">Tax</span>
                        <span className="text-gray-300">${formatMoney(Number(recentTxn.sales_tax))}</span>
                      </div>
                    )}
                    {Number(recentTxn.shipping_cost_inbound) > 0 && (
                      <div className="flex justify-between gap-2">
                        <span className="text-gray-500">Ship</span>
                        <span className="text-gray-300">${formatMoney(Number(recentTxn.shipping_cost_inbound))}</span>
                      </div>
                    )}
                    {Number(recentTxn.fees) > 0 && (
                      <div className="flex justify-between gap-2">
                        <span className="text-gray-500">Fees</span>
                        <span className="text-gray-300">${formatMoney(Number(recentTxn.fees))}</span>
                      </div>
                    )}
                    {Number(recentTxn.gift_card_amount) > 0 && (
                      <div className="flex justify-between gap-2">
                        <span className="text-gray-500">Gift Card</span>
                        <span className="text-gray-300">${formatMoney(Number(recentTxn.gift_card_amount))}</span>
                      </div>
                    )}
                    <div className="flex justify-between gap-2">
                      <span className="text-gray-500">Date</span>
                      <span className="text-gray-400 italic">Today</span>
                    </div>
                  </div>

                  <div className="space-y-1.5 pt-1 border-t border-white/[0.06]">
                    <button type="button" onClick={acceptSuggestion} className="w-full py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-semibold transition-colors">✓ Accept</button>
                    <button type="button" onClick={() => setSuggestionDismissed(true)} className="w-full py-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-gray-400 text-[11px] transition-colors">✗ Reject</button>
                  </div>
                </div>
              </div>
            </div>
          )}

          <div className={`${showSuggestionPanel ? 'lg:col-span-3' : 'lg:col-span-2'} space-y-5`}>

            {/* ── Product Information ────────────────────────────────── */}
            <div className="card p-5 space-y-4">
              <div className="flex items-center gap-2">
                <Package className="w-4 h-4 text-purple-400" />
                <h3 className="text-xs font-semibold uppercase tracking-wider text-purple-400">{multi ? 'Items on this receipt' : 'Product Information'}</h3>
              </div>
              {multi && (
                <p className="text-[11px] text-gray-500 -mt-2">
                  Each item is saved as its own purchase. Tax, shipping, fees and gift card below are for the whole receipt and are split by price.
                </p>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="sm:col-span-2">
                  <Field label="Product Name *">
                    {(() => {
                      const suggestions = formData.product_name.trim().length > 0
                        ? productNames.filter(n => n.toLowerCase().includes(formData.product_name.toLowerCase().trim())).slice(0, 3)
                        : [];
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
                            className={inputCls('purple')}
                            placeholder="e.g. Apple AirPods Pro 2nd Gen"
                            autoComplete="off"
                            required
                          />
                          {showSuggestions && suggestions.length > 0 && (
                            <ul className="absolute z-50 top-full left-0 right-0 mt-1 bg-[#1a1d21] border border-white/10 rounded-lg shadow-xl overflow-hidden">
                              {suggestions.map((name, i) => (
                                <li
                                  key={name}
                                  onMouseDown={() => { setFormData(prev => ({ ...prev, product_name: name })); setShowSuggestions(false); setRecentQueryName(name); setSuggestionDismissed(false); }}
                                  className={`px-3 py-2 text-sm cursor-pointer transition-colors ${i === highlightedIndex ? 'bg-purple-500/20 text-white' : 'text-gray-300 hover:bg-white/5'}`}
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
                  <select name="category" value={formData.category} onChange={handleChange} className={`${inputCls('purple')} appearance-none`}>
                    <option value="">Select category...</option>
                    {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
                  </select>
                </Field>
                {multi && (
                  // Item 1's price and quantity move up here; Purchase Details
                  // below is then only what the whole receipt shares.
                  <div className="grid grid-cols-2 gap-4">
                    <Field label="Unit Price *">
                      <div className="relative">
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500 text-sm">$</span>
                        <input type="number" inputMode="decimal" step="0.01" min="0" required name="unit_purchase_cost"
                          value={formData.unit_purchase_cost} onChange={handleChange} className={`${inputCls('blue')} pl-7`} placeholder="0.00" />
                      </div>
                    </Field>
                    <Field label="Quantity">
                      <input type="number" inputMode="numeric" min="1" step="1" required value={formData.qty_purchased} onChange={handleQtyInput}
                        className={`${inputCls('blue')} text-center`} />
                    </Field>
                  </div>
                )}
              </div>

              {multi && (() => {
                const shares = receiptLines().map(l => l.line_cost);
                return (
                  <>
                    <div className="flex items-center gap-1 -mt-1">
                      <p className="text-[11px] text-gray-500">Item 1</p>
                      <span className="ml-auto pr-1 text-[11px] text-gray-500 tabular-nums">${formatMoney(shares[0])} with tax</span>
                      <button type="button" onClick={() => duplicateLine({ ...firstLine(), key: undefined })} aria-label="Duplicate item 1" className="p-1.5 rounded-md text-gray-400 hover:text-white hover:bg-white/5">
                        <Copy className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <datalist id="receipt-product-names">
                      {productNames.slice(0, 200).map(n => <option key={n} value={n} />)}
                    </datalist>
                    {extraItems.map((line, i) => (
                      <ItemLine key={line.key} number={i + 2} line={line} share={shares[i + 1]} listId="receipt-product-names"
                        onChange={updateLine} onDuplicate={() => duplicateLine(line)} onRemove={() => removeLine(line.key)} />
                    ))}
                  </>
                );
              })()}

              <div className="flex flex-wrap gap-2">
                {!multi && (
                  <button type="button" onClick={() => duplicateLine({ ...firstLine(), key: undefined })} className="page-btn page-btn-secondary">
                    <Copy className="w-4 h-4" />
                    Same item, another color
                  </button>
                )}
                <button type="button" onClick={addLine} className="page-btn page-btn-secondary">
                  <Plus className="w-4 h-4" />
                  Add another item
                </button>
              </div>
            </div>

            {/* ── Purchase Details ───────────────────────────────────── */}
            <div className="card p-5 space-y-4">
              <div className="flex items-center gap-2">
                <ShoppingCart className="w-4 h-4 text-blue-400" />
                <h3 className="text-xs font-semibold uppercase tracking-wider text-blue-400">Purchase Details</h3>
              </div>

              {/* Row 1: Unit Price, Qty, Total, Date */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                {!multi && (<>
                <Field label="Unit Price *">
                  {dollarInput('unit_purchase_cost', '0.00', 'blue')}
                </Field>

                <Field label="Quantity">
                  <div className="flex bg-white/[0.02] border border-white/10 rounded-lg overflow-hidden">
                    <button
                      type="button"
                      onClick={() => handleQtyChange(-1)}
                      className="px-3 py-1.5 text-gray-400 hover:text-white transition-colors border-r border-white/10 flex-shrink-0"
                    >-</button>
                    <input
                      type="number" inputMode="decimal"
                      value={formData.qty_purchased}
                      onChange={handleQtyInput}
                      min="1"
                      className="w-full bg-transparent px-2 py-1.5 text-sm text-white text-center focus:outline-none [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                    />
                    <button
                      type="button"
                      onClick={() => handleQtyChange(1)}
                      className="px-3 py-1.5 text-gray-400 hover:text-white transition-colors border-l border-white/10 flex-shrink-0"
                    >+</button>
                  </div>
                </Field>
                </>)}

                <Field label={multi ? 'Receipt subtotal' : 'Total Price'}>
                  <div className="relative">
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500 text-sm">$</span>
                    <input
                      type="number" readOnly value={subtotal.toFixed(2)}
                      className="w-full bg-white/[0.02] border border-white/10 rounded-lg pl-7 pr-3 py-2 text-sm text-gray-500 focus:outline-none"
                    />
                  </div>
                </Field>

                <Field label="Date">
                  <input
                    type="date" name="purchase_date" value={formData.purchase_date} onChange={handleChange}
                    className={inputCls('blue')}
                  />
                </Field>
              </div>

              {/* With several items the receipt's tax matters for every item's
                  cost, so it stays visible on phones too. */}
              <div className={`${multi ? '' : 'phone-extra '}grid grid-cols-1 sm:grid-cols-3 gap-4`}>
                <Field label={multi ? 'Tax (whole receipt)' : 'Tax'}>{dollarInput('sales_tax', '0.00', 'blue')}</Field>
                <Field label={multi ? 'Shipping (whole receipt)' : 'Shipping Cost'}>{dollarInput('shipping_cost_inbound', '0.00', 'blue')}</Field>
                <Field label={multi ? 'Fees (whole receipt)' : 'Fees'}>{dollarInput('fees', '0.00', 'blue')}</Field>
              </div>

              <div className="phone-extra grid grid-cols-1 sm:grid-cols-3 gap-4 items-end">
                <Field label="Return window (days, optional)">
                  <input
                    type="number" inputMode="numeric" min="0" step="1" name="return_window_days" aria-label="Return window (days)"
                    value={formData.return_window_days}
                    onChange={e => setFormData(prev => ({ ...prev, return_window_days: e.target.value, return_days_edited: true }))}
                    className={inputCls('blue')} placeholder="e.g. 30"
                  />
                </Field>
                <p className="sm:col-span-2 text-xs text-gray-500 pb-2">
                  {!formData.return_days_edited && vendorReturnDays !== '' && <>{selectedVendor.name}&apos;s usual window. </>}
                  {addDays(formData.purchase_date, formData.return_window_days)
                    ? <>Return to the store by <span className="text-gray-300">{addDays(formData.purchase_date, formData.return_window_days)}</span>. Record Sale and Inventory will count down the days left.</>
                    : <>The store&apos;s return policy. Leave blank if you won&apos;t return it.</>}
                </p>
              </div>

              <label className="phone-extra flex items-center gap-2.5 cursor-pointer select-none w-fit">
                <input
                  type="checkbox"
                  checked={formData.tax_exempt}
                  onChange={e => setFormData(p => ({ ...p, tax_exempt: e.target.checked }))}
                  className="w-4 h-4 rounded border-gray-600 accent-blue-500"
                />
                <span className="text-sm text-gray-300">Tax Exempt</span>
              </label>
            </div>

            {/* ── Purchase Location ──────────────────────────────────── */}
            <div className="card p-5 space-y-4">
              <div className="flex items-center gap-2">
                <MapPin className="w-4 h-4 text-amber-400" />
                <h3 className="text-xs font-semibold uppercase tracking-wider text-amber-400">Purchase Location</h3>
              </div>

              {/* Row 1: Store, Status */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <Field label="Store">
                  <select
                    name="vendor_id" value={formData.vendor_id} onChange={handleChange}
                    className={`${inputCls('amber')} appearance-none`}
                  >
                    <option value="">Select store...</option>
                    {platforms.filter(p => p.type === 'Vendor').map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                </Field>

                {/* Only when this store has accounts saved in Data Setup. Sits
                    under Store on phones; on wider screens Status takes the
                    space beside Store and this goes on the next row. */}
                {storeAccounts.length > 0 && (
                  <Field label="Account (optional)" className="sm:order-last">
                    <select
                      name="account_id"
                      value={validAccountId(platforms, formData.vendor_id, formData.account_id)}
                      onChange={handleChange}
                      className={`${inputCls('amber')} appearance-none`}
                    >
                      <option value="">No account</option>
                      {storeAccounts.map(a => <option key={a.id} value={a.id}>{accountLabel(a)}</option>)}
                    </select>
                  </Field>
                )}

                <Field label="Status" className="phone-extra">
                  <select
                    name="status" value={formData.status} onChange={handleChange}
                    className={`${inputCls('amber')} appearance-none`}
                  >
                    <option value="Pre Order">Pre Order</option>
                    <option value="PURCHASED">Purchased</option>
                    <option value="SHIPPED_IN">Shipped In</option>
                    <option value="DELIVERED">Delivered</option>
                    <option value="SCANNED_IN">Scanned In</option>
                    <option value="LISTED">Listed</option>
                    <option value="SOLD">Sold</option>
                    <option value="SHIPPED_OUT">Shipped Out</option>
                    <option value="AUTHENTICATION">Authentication</option>
                    <option value="PAID">Paid</option>
                    <option value="COMPLETED">Completed</option>
                    <option value="RETURNED">Returned</option>
                    <option value="DISPUTED">Disputed</option>
                    <option value="CANCELLED">Cancelled</option>
                  </select>
                </Field>
              </div>

              {/* Row 2: Order Number, Tracking Number */}
              <div className="phone-extra grid grid-cols-1 sm:grid-cols-2 gap-4">
                <Field label="Order Number">
                  <div className="relative">
                    <Hash className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-gray-500" />
                    <input
                      type="text" name="order_number" value={formData.order_number} onChange={handleChange}
                      className={`${inputCls('amber')} pl-8`}
                      placeholder="e.g. 112-3456789"
                    />
                  </div>
                </Field>

                <Field label="Tracking Number">
                  <div className="relative">
                    <Truck className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-gray-500" />
                    <input
                      type="text" name="tracking_number" value={formData.tracking_number} onChange={handleChange}
                      className={`${inputCls('amber')} pl-8`}
                      placeholder="e.g. 1Z999AA10123456784"
                    />
                  </div>
                </Field>
              </div>

              {/* Attach Receipt */}
              <div>
                <label htmlFor="transaction-receipt" className="block text-xs font-medium text-gray-400 mb-1.5">
                  Attach Receipt <span className="text-gray-600">(optional)</span>
                </label>
                <div
                  className="flex items-center gap-3 p-3 rounded-lg bg-white/[0.02] border border-white/10 border-dashed cursor-pointer hover:border-amber-500/30 transition-colors"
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
                  <span className="text-xs text-gray-500">
                    {attachedFiles.length === 0
                      ? 'Choose a receipt or take a photo...'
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
                        className="flex items-center gap-1.5 px-2 py-1 rounded-lg bg-white/5 border border-white/10 text-xs text-gray-300"
                      >
                        <Paperclip className="w-3 h-3 text-gray-500" />
                        <span className="max-w-[120px] truncate">{f.name}</span>
                        <button aria-label="Remove file"
                          type="button"
                          onClick={() => removeFile(i)}
                          className="text-gray-600 hover:text-red-400 transition-colors ml-0.5"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                <p className="text-[11px] text-gray-600 mt-1.5">
                  JPEG, PNG, WebP, GIF, or PDF up to {MAX_RECEIPT_BYTES / (1024 * 1024)} MB. One receipt is stored per transaction.
                </p>
                {pendingReceiptInventoryId && (
                  <p className="text-[11px] text-amber-400 mt-1.5">
                    Transaction saved. Select a receipt and submit again to finish the attachment.
                  </p>
                )}
              </div>
            </div>

            {/* ── Payment & Cashback ─────────────────────────────────── */}
            <div className="card p-5 space-y-4">
              <div className="flex items-center gap-2">
                <CreditCard className="w-4 h-4 text-pink-400" />
                <h3 className="text-xs font-semibold uppercase tracking-wider text-pink-400">Payment & Cashback</h3>
              </div>

              {/* Row 1: Payment Method, Cashback Rate, Cashback Amount */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <Field label="Payment Method">
                  <select
                    name="payment_method_id" value={formData.payment_method_id} onChange={handleChange}
                    className={`${inputCls('pink')} appearance-none`}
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
                      className={`w-full bg-white/[0.02] border rounded-lg px-3 pr-8 py-2 text-sm text-white focus:outline-none focus:border-pink-500/50 ${categoryRateMatch && cashbackOverrideMode === 'default' ? 'border-emerald-500/40' : 'border-white/10'}`}
                    />
                    <span className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-500 text-sm">%</span>
                  </div>
                  {categoryRateMatch && cashbackOverrideMode === 'default' && (
                    <p className="text-[11px] text-emerald-500/80 mt-1">
                      {categoryRateMatch.store} rate
                      {categoryRateMatch.expires ? ` · expires ${new Date(categoryRateMatch.expires).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}` : ''}
                    </p>
                  )}
                  {isPointsCard(selectedCard) && (
                    <p className="text-[11px] text-amber-300/80 mt-1">
                      {formatEarnRate(multiplierFor(selectedCard, cashbackRate, cashbackOverrideMode === 'default' ? categoryRateMatch : null), 'points')} {programOf(selectedCard)} × {pointValueOf(selectedCard)}¢ ≈ {Number(cashbackRate) || 0}%
                    </p>
                  )}
                </Field>

                <Field className="phone-extra" label={<span>{isPointsCard(selectedCard) ? 'Points Value' : 'Cashback Amount'} <span className="text-gray-600 normal-case font-normal">(editable)</span></span>}>
                  <div className="relative">
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500 text-sm">$</span>
                    <input
                      type="number" inputMode="decimal" min="0" step="0.01"
                      aria-label={isPointsCard(selectedCard) ? 'Points Value' : 'Cashback Amount'}
                      value={cashbackOverrideMode === 'amount' ? formData.cashback_earned : cashbackAmount.toFixed(2)}
                      onChange={e => handleCashbackAmountChange(e.target.value)}
                      className="w-full bg-white/[0.02] border border-white/10 rounded-lg pl-7 pr-3 py-2 text-sm text-emerald-400 focus:outline-none focus:border-pink-500/50"
                    />
                  </div>
                  {isPointsCard(selectedCard) && (
                    <p className="text-[11px] text-amber-300/80 mt-1">
                      ≈ {pointsFromDollars(cashbackAmount, pointValueOf(selectedCard)).toLocaleString('en-US')} {pointsUnit(selectedCard.rewards_label)}
                    </p>
                  )}
                </Field>
              </div>

              {cashbackOverrideMode !== 'default' && (
                <button type="button" onClick={resetCashbackOverride} className="text-[11px] text-pink-300 hover:text-pink-200 underline">
                  Reset to payment method rate ({suggestedCashbackRate}%)
                </button>
              )}

              {/* Row 2: Gift Card, and what it cost (for the Schedule C books) */}
              <div className="phone-extra grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Field label="Gift Card Used">
                  <div className="relative">
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500 text-sm">$</span>
                    <input
                      type="number" inputMode="decimal" step="0.01"
                      name="gift_card_amount" value={formData.gift_card_amount} onChange={handleChange}
                      className={`${inputCls('pink')} pl-7`}
                      placeholder="0.00"
                    />
                  </div>
                </Field>
                {Number(formData.gift_card_amount) > 0 && (
                  <Field label="What the gift card cost you" tip={GIFT_CARD_COST_TIP} tipName="gift card cost" tipAlign="right" tipWidth="w-56">
                    <div className="relative">
                      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500 text-sm">$</span>
                      <input
                        type="number" inputMode="decimal" step="0.01" min="0"
                        name="gift_card_cost" value={formData.gift_card_cost ?? ''} onChange={handleChange}
                        className={`${inputCls('pink')} pl-7`}
                        placeholder="Optional"
                      />
                    </div>
                  </Field>
                )}
              </div>

              <p className="phone-extra text-xs text-gray-400">Cashback uses purchase cost including tax, shipping and fees, less gift cards.</p>
            </div>

            <button
              type="button"
              onClick={() => setShowExtra(open => !open)}
              aria-expanded={showExtra}
              className="md:hidden page-btn page-btn-secondary w-full justify-center text-center"
              // The long label wraps on a 320px phone instead of overflowing.
              style={{ whiteSpace: 'normal', height: 'auto', minHeight: 36, paddingTop: 8, paddingBottom: 8 }}
            >
              {showExtra ? 'Fewer details' : 'More details: tax, shipping, order number, cashback'}
            </button>

            {/* ── "Has item been sold?" toggle ──────────────────── */}
            {/* Several items on one receipt: sales are recorded later, per item. */}
            {multi ? (
              <p className="text-xs text-gray-500 px-1">Several items are saved without a sale. Record each sale later from Transactions.</p>
            ) : (
            <button
              type="button"
              onClick={() => setItemSold(v => !v)}
              className={`w-full flex items-center justify-between px-5 py-4 rounded-xl border transition-all ${
                itemSold
                  ? 'bg-green-500/10 border-green-500/30 text-green-400'
                  : 'bg-white/[0.02] border-white/10 text-gray-400 hover:border-white/20 hover:text-gray-300'
              }`}
            >
              <div className="flex items-center gap-3">
                <CheckCircle2 className={`w-4 h-4 ${itemSold ? 'text-green-400' : 'text-gray-600'}`} />
                <div className="text-left">
                  <p className={`text-sm font-semibold ${itemSold ? 'text-green-400' : 'text-gray-300'}`}>
                    Has this item been sold?
                  </p>
                  <p className="text-[11px] text-gray-500 mt-0.5">
                    {itemSold ? 'Sale details are shown below.' : 'Toggle on to enter sale information.'}
                  </p>
                </div>
              </div>
              <div className={`w-10 h-5 rounded-full flex items-center transition-colors px-0.5 ${
                itemSold ? 'bg-green-500 justify-end' : 'bg-white/10 justify-start'
              }`}>
                <div className="w-4 h-4 rounded-full bg-white shadow" />
              </div>
            </button>
            )}

            {/* ── Sale Details (revealed when itemSold) ───────── */}
            {itemSold && !multi && (
            <div className="card p-5 space-y-4 border-green-500/20">
              <div className="flex items-center gap-2">
                <DollarSign className="w-4 h-4 text-green-400" />
                <h3 className="text-xs font-semibold uppercase tracking-wider text-green-400">
                  Sale Details
                </h3>
              </div>
              <p className="text-[11px] text-gray-500">
                Fill these in if you already have sale info. You can always update later from the Transactions page.
              </p>

              {/* Chrome-style Tab Strip */}
              <div className="flex border-b border-white/[0.07]">
                {[{ id: 'cashout', label: 'Cashout' }, { id: 'marketplace', label: 'Marketplace' }].map(tab => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setFormData(p => ({ ...p, sale_tab: tab.id }))}
                    className={`px-5 py-2 text-xs font-semibold border-b-2 transition-colors -mb-px ${
                      formData.sale_tab === tab.id
                        ? 'border-green-400 text-green-400'
                        : 'border-transparent text-gray-500 hover:text-gray-300'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {/* Tab Content */}
              <div className="space-y-4 pt-1">
                {/* Platform dropdown */}
                <Field label={formData.sale_tab === 'cashout' ? 'Cashout Platform' : 'Marketplace'}>
                  <select
                    value={formData.sale_tab === 'cashout' ? formData.cashout_platform_id : formData.marketplace_platform_id}
                    onChange={e => {
                      const key = formData.sale_tab === 'cashout' ? 'cashout_platform_id' : 'marketplace_platform_id';
                      setFormData(p => ({ ...p, [key]: e.target.value }));
                    }}
                    className={`${inputCls('green')} appearance-none`}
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
                  tip="Optional. The person or business that actually pays you for this sale, like a friend or local buyer. Pick one when you sell directly to someone, so Invoices can track what they still owe you. Leave it blank if the platform pays you itself (for example, P4D)."
                >
                  {!addingBuyer ? (
                    <select
                      value={formData.buyer_id}
                      onChange={e => {
                        if (e.target.value === '__add_new__') { setAddingBuyer(true); return; }
                        setFormData(p => ({ ...p, buyer_id: e.target.value }));
                      }}
                      className={`${inputCls('green')} appearance-none`}
                    >
                      <option value="">Select buyer...</option>
                      {buyers.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
                      <option value="__add_new__">+ Add new buyer...</option>
                    </select>
                  ) : (
                    <div className="flex gap-2">
                      <input
                        type="text" autoFocus value={newBuyerName}
                        onChange={e => setNewBuyerName(e.target.value)}
                        onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addBuyer(); } }}
                        placeholder="e.g. Windy City, Blake..."
                        className={inputCls('green')}
                      />
                      <button
                        type="button" onClick={addBuyer} disabled={savingBuyer || !newBuyerName.trim()}
                        className="px-3 py-2 rounded-lg bg-green-600 hover:bg-green-500 disabled:opacity-50 text-white text-xs font-semibold whitespace-nowrap"
                      >
                        {savingBuyer ? 'Adding...' : 'Add'}
                      </button>
                      <button
                        type="button" onClick={() => { setAddingBuyer(false); setNewBuyerName(''); }}
                        className="px-3 py-2 rounded-lg border border-white/10 text-gray-400 hover:text-white text-xs"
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
                      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500 text-sm">$</span>
                      <input
                        type="number" inputMode="decimal" step="0.01" name="sale_price"
                        value={formData.sale_price} onChange={handleChange}
                        className={`${inputCls('green')} pl-7`}
                        placeholder="0.00"
                      />
                    </div>
                  </Field>

                  <Field label="Quantity Sold">
                    <div className="flex bg-white/[0.02] border border-white/10 rounded-lg overflow-hidden">
                      <button
                        type="button"
                        onClick={() => setFormData(p => ({ ...p, qty_sold: Math.max(1, (parseInt(p.qty_sold) || 1) - 1) }))}
                        className="px-3 py-1.5 text-gray-400 hover:text-white transition-colors border-r border-white/10 flex-shrink-0"
                      >-</button>
                      <input
                        type="number" inputMode="decimal"
                        value={formData.qty_sold}
                        min="1"
                        max={formData.qty_purchased || 1}
                        onChange={e => setFormData(p => ({ ...p, qty_sold: e.target.value === '' ? '' : Math.min(parseInt(e.target.value) || 1, parseInt(p.qty_purchased) || 1) }))}
                        className="w-full bg-transparent px-2 py-1.5 text-sm text-white text-center focus:outline-none [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                      />
                      <button
                        type="button"
                        onClick={() => setFormData(p => ({ ...p, qty_sold: Math.min((parseInt(p.qty_sold) || 1) + 1, parseInt(p.qty_purchased) || 1) }))}
                        className="px-3 py-1.5 text-gray-400 hover:text-white transition-colors border-l border-white/10 flex-shrink-0"
                      >+</button>
                    </div>
                  </Field>
                </div>

                {/* Sale Shipping, label card, Sale Fees — row 2 */}
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
                  <Field label="Sale Shipping">
                    <div className="relative">
                      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500 text-sm">$</span>
                      <input
                        type="number" inputMode="decimal" step="0.01" name="sale_shipping"
                        value={formData.sale_shipping} onChange={handleChange}
                        className={`${inputCls('green')} pl-7`}
                        placeholder="0.00"
                      />
                    </div>
                  </Field>
                  <Field label="Label Paid With">
                    <select
                      name="sale_shipping_payment_method_id" aria-label="Label Paid With"
                      value={formData.sale_shipping_payment_method_id} onChange={handleChange}
                      className={`${inputCls('green')} appearance-none`}
                    >
                      <option value="">From payout</option>
                      {paymentMethods.map(pm => (
                        <option key={pm.id} value={pm.id}>{pm.name}</option>
                      ))}
                    </select>
                  </Field>
                  <Field label="Sale Fees">
                    <div className="relative">
                      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500 text-sm">$</span>
                      <input
                        type="number" inputMode="decimal" step="0.01" name="commission_fee"
                        value={formData.commission_fee} onChange={handleChange}
                        className={`${inputCls('green')} pl-7`}
                        placeholder="0.00"
                      />
                    </div>
                  </Field>
                </div>

                {/* Sale Date, Payout Date — row 3 */}
                <div className="grid grid-cols-2 gap-4">
                  <Field label="Sale Date">
                    <input
                      type="date" name="sale_date"
                      value={formData.sale_date} onChange={handleChange}
                      className={inputCls('green')}
                    />
                  </Field>

                  <Field label="Payout Date">
                    <input
                      type="date" name="payout_date"
                      value={formData.payout_date} onChange={handleChange}
                      className={inputCls('green')}
                    />
                  </Field>
                </div>

                {/* Tax Info */}
                <div className="grid grid-cols-2 gap-4">
                  <Field label="Sale Tax Collected">
                    <div className="relative">
                      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500 text-sm">$</span>
                      <input
                        type="number" inputMode="decimal" step="0.01" name="sale_tax_collected"
                        value={formData.sale_tax_collected} onChange={handleChange}
                        className={`${inputCls('green')} pl-7`}
                        placeholder="0.00"
                      />
                    </div>
                  </Field>
                  <Field label="Exemption Type">
                    <input
                      type="text" name="exemption_type"
                      value={formData.exemption_type} onChange={handleChange}
                      className={inputCls('green')}
                      placeholder="e.g. Resale, Nonprofit..."
                      disabled={!formData.customer_tax_exempt}
                    />
                  </Field>
                </div>
                <div className="flex items-center gap-6">
                  <label className="flex items-center gap-2.5 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={formData.taxable}
                      onChange={e => setFormData(p => ({ ...p, taxable: e.target.checked }))}
                      className="w-4 h-4 rounded border-gray-600 accent-green-500"
                    />
                    <span className="text-sm text-gray-300">Taxable Sale</span>
                  </label>
                  <label className="flex items-center gap-2.5 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={formData.customer_tax_exempt}
                      onChange={e => setFormData(p => ({ ...p, customer_tax_exempt: e.target.checked, exemption_type: e.target.checked ? p.exemption_type : '' }))}
                      className="w-4 h-4 rounded border-gray-600 accent-green-500"
                    />
                    <span className="text-sm text-gray-300">Customer Tax Exempt</span>
                  </label>
                </div>

                {/* Per-unit note + mini summary */}
                {(() => {
                  const sp = parseFloat(formData.sale_price) || 0;
                  const qs = parseInt(formData.qty_sold) || 1;
                  const purchaseTotal = allocatedCost(formData, qs);
                  const saleTotal = sp * qs;
                  return (
                    <>
                      <label className="flex items-center gap-2 cursor-pointer select-none">
                        <input type="checkbox" defaultChecked className="w-3.5 h-3.5 rounded border-gray-600 accent-green-500" />
                        <span className="text-xs text-gray-400">
                          Sale price is{' '}
                          <span className="text-green-400 font-medium">per unit</span>
                          {sp > 0 && qs > 0 && (
                            <span className="text-gray-600"> (${formatMoney(sp)} × {qs} = ${formatMoney(saleTotal)})</span>
                          )}
                        </span>
                      </label>

                      {(sp > 0 || purchaseTotal > 0) && (
                        <div className="rounded-lg bg-white/[0.03] border border-white/[0.06] divide-y divide-white/[0.04] text-xs overflow-hidden">
                          <div className="flex justify-between px-4 py-2.5">
                            <span className="text-gray-400">Purchase total</span>
                            <span className="text-gray-200">${formatMoney(purchaseTotal)}</span>
                          </div>
                          {sp > 0 && (
                            <div className="flex justify-between px-4 py-2.5">
                              <span className="text-gray-400">Sale total ({qs} × ${formatMoney(sp)})</span>
                              <span className="text-green-400">${formatMoney(saleTotal)}</span>
                            </div>
                          )}
                        </div>
                      )}
                    </>
                  );
                })()}
              </div>
            </div>
            )}

            {/* ── Product Note ───────────────────────────────────── */}
            <div className="phone-extra card p-5 space-y-4">
              <div className="flex items-center gap-2">
                <StickyNote className="w-4 h-4 text-gray-400" />
                <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-400">Product Note</h3>
                {noteLoading && debouncedProductName && (
                  <span className="text-[11px] text-gray-600 ml-1">Loading...</span>
                )}
              </div>
              <div>
                <label htmlFor="transaction-note" className="block text-xs font-medium text-gray-400 mb-1.5">
                  Note <span className="text-gray-600 normal-case font-normal">(shared across all items with this product name)</span>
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
                  className={`${inputCls('gray')} resize-none`}
                />
                <p className="text-[11px] text-gray-600 mt-1 text-right">{(formData.note || '').length}/2000</p>
              </div>
            </div>

          </div>

          {/* ── Right Summary Sidebar ──────────────────────────────── */}
          <div className="lg:col-span-1 space-y-5">
            <div className="lg:sticky lg:top-6 space-y-5">
              <div className="rounded-2xl p-5 space-y-3 bg-gradient-to-br from-purple-500/10 to-blue-500/5 border border-purple-500/20">
                <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                  <DollarSign className="w-4 h-4 text-purple-400" />
                  Transaction Summary
                </h3>

                {(() => {
                  const tax        = parseFloat(formData.sales_tax) || 0;
                  const shipping   = parseFloat(formData.shipping_cost_inbound) || 0;
                  const fees       = parseFloat(formData.fees) || 0;
                  const giftCard   = parseFloat(formData.gift_card_amount) || 0;
                  const salePrice  = parseFloat(formData.sale_price) || 0;
                  const qtySold    = parseInt(formData.qty_sold) || 1;
                  const totalSale  = salePrice * qtySold;
                  const economics = saleEconomics(cashbackInventory, { quantity: qtySold, unit_price: salePrice,
                    commission_fee: formData.commission_fee, sale_shipping: formData.sale_shipping }, cashbackRate);
                  const totalUnitCost = economics.cost;
                  const allocatedCashback = economics.cashback;
                  const saleShipping = parseFloat(formData.sale_shipping) || 0;
                  const saleFees = parseFloat(formData.commission_fee) || 0;
                  const profit = economics.grossProfit;

                  const Row = ({ label, value, color = 'text-gray-200' }) => (
                    <div className="flex justify-between items-center">
                      <span className="text-gray-400">{label}</span>
                      <span className={color}>{value}</span>
                    </div>
                  );

                  return (
                    <div className="space-y-2 text-sm">
                      {/* Several items: each item's cost with its share of the
                          receipt's tax etc. first; they add up to the Net Cost. */}
                      {multi && (
                        <div className="border-b border-white/[0.06] pb-2 space-y-1.5" data-testid="receipt-split">
                          <p className="text-[11px] uppercase tracking-wider text-gray-500">Items</p>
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

                      <Row label="Subtotal" value={`$${formatMoney(subtotal)}`} />
                      {tax      > 0 && <Row label="Tax"      value={`$${formatMoney(tax)}`} />}
                      {shipping > 0 && <Row label="Shipping" value={`$${formatMoney(shipping)}`} />}
                      {fees     > 0 && <Row label="Fees"     value={`$${formatMoney(fees)}`} />}
                      {giftCard > 0 && (
                        <Row label="Gift Card" value={`-$${formatMoney(giftCard)}`} color="text-blue-400" />
                      )}

                      <div className="border-t border-white/[0.06] pt-2">
                        <Row label="Net Cost" value={`$${formatMoney(Math.max(0, totalCost - giftCard))}`} color="text-white font-semibold" />
                      </div>

                      {cashbackAmount > 0 && (
                        <Row
                          label={isPointsCard(selectedCard) ? 'Points earned' : 'Cashback earned'}
                          value={isPointsCard(selectedCard)
                            ? `+$${formatMoney(cashbackAmount)} (${pointsFromDollars(cashbackAmount, pointValueOf(selectedCard)).toLocaleString('en-US')} ${pointsUnit(selectedCard.rewards_label)})`
                            : `+$${formatMoney(cashbackAmount)}`}
                          color="text-emerald-400"
                        />
                      )}

                      {itemSold && !multi && salePrice > 0 && (
                        <>
                          <div className="border-t border-white/[0.06] pt-2 space-y-2">
                            <Row label="Sale Revenue" value={`$${formatMoney(totalSale)}`} color="text-green-400" />
                          </div>

                          <div className="border-t border-white/[0.06] pt-2 space-y-2">
                            {saleShipping > 0 && (
                              <Row label="Sale shipping" value={`-$${formatMoney(saleShipping)}`} color="text-red-400" />
                            )}
                            {saleFees > 0 && (
                              <Row label="Sale fees" value={`-$${formatMoney(saleFees)}`} color="text-red-400" />
                            )}

                            {/* Profit / Profit+Cashback toggle — only shown when cashback exists */}
                            {cashbackAmount > 0 && (
                              <div className="flex items-center gap-1 p-0.5 rounded-lg bg-white/[0.04] border border-white/[0.06] text-[11px] font-semibold">
                                <button
                                  type="button"
                                  onClick={() => setShowCashbackProfit(false)}
                                  className={`flex-1 py-1 rounded-md transition-colors ${!showCashbackProfit ? 'bg-white/10 text-white' : 'text-gray-500 hover:text-gray-300'}`}
                                >
                                  Profit
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setShowCashbackProfit(true)}
                                  className={`flex-1 py-1 rounded-md transition-colors ${showCashbackProfit ? 'bg-emerald-500/20 text-emerald-400' : 'text-gray-500 hover:text-gray-300'}`}
                                >
                                  + Cashback
                                </button>
                              </div>
                            )}

                            <div className="flex justify-between items-center">
                              <span className="font-medium text-gray-200">
                                {showCashbackProfit && cashbackAmount > 0 ? 'Est. Profit + Cashback' : 'Est. Profit'}
                              </span>
                              <span className={`font-bold text-base ${(showCashbackProfit ? profit + allocatedCashback : profit) >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                                {formatSignedDollars(showCashbackProfit ? profit + allocatedCashback : profit)}
                              </span>
                            </div>

                            {showCashbackProfit && cashbackAmount > 0 && (
                              <p className="text-[11px] text-gray-600">
                                Includes ${formatMoney(allocatedCashback)} cashback ({cashbackRate}% on ${formatMoney(totalUnitCost)})
                              </p>
                            )}
                          </div>
                        </>
                      )}
                    </div>
                  );
                })()}
              </div>

              {/* ideas.md #12: flag missing receipt/tracking at entry time
                  instead of only discovering the gap later on the Receipts
                  or Shipping pages. Both remain optional -- this is a
                  reminder, not a block. */}
              {!formData.tracking_number && attachedFiles.length === 0 && (
                <div className="flex items-start gap-2 p-3 rounded-lg bg-amber-500/5 border border-amber-500/15 text-xs text-amber-400/90">
                  <AlertTriangle className="w-3.5 h-3.5 flex-shrink-0 mt-0.5" />
                  <span>No tracking number or receipt attached. You can add either later from the Receipts or Shipping pages, but this transaction will show as incomplete there until you do.</span>
                </div>
              )}

              <button
                type="submit"
                className="max-md:hidden w-full flex items-center justify-center gap-2 py-3 rounded-xl text-sm font-semibold transition-all text-white bg-indigo-600 hover:bg-indigo-500 shadow-lg shadow-indigo-500/20"
              >
                <Plus className="w-4 h-4" />
                {multi ? `Add ${extraItems.length + 1} items` : 'Add Transaction'}
              </button>
            </div>
          </div>
        </div>

        {/* Phones: Save stays reachable instead of sitting at the end of the page */}
        <div className="md:hidden sticky bottom-0 z-10 -mx-4 mt-4 flex items-center gap-3 border-t border-white/10 bg-[var(--dp-bg)] px-4 py-2">
          <div className="min-w-0">
            <p className="text-[11px] text-gray-400">Net cost</p>
            <p className="text-sm font-semibold tabular-nums text-white">${formatMoney(Math.max(0, totalCost - (parseFloat(formData.gift_card_amount) || 0)))}</p>
          </div>
          <button type="submit" className="page-btn page-btn-primary ml-auto">
            <Plus className="w-4 h-4" />
            {multi ? `Add ${extraItems.length + 1} items` : 'Add Transaction'}
          </button>
        </div>
      </form>
    </div>
    </div>
  );
};

export default AddTransaction;
