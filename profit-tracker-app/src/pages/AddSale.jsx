import { formatMoney, formatSignedDollars } from '../utils/money';
import { allocatedCost, saleEconomics } from '../../../shared/finance.mjs';
import React, { useState, useEffect, useRef } from 'react';
import { toast } from 'sonner';
import { toastWithUndo } from '../utils/undoToast';
import {
  Package, DollarSign, Globe, Calendar, StickyNote, Landmark, Receipt, Check, ChevronDown, Plus, X, ArrowLeft,
} from 'lucide-react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import ReturnWindowBadge from '../components/ReturnWindowBadge';
import SalePicker from '../components/Sales/SalePicker';
import { localToday } from '../utils/returnWindow';
import { useInventory, usePlatforms, usePaymentMethods, useInvalidate, apiFetch, useProductNote, useProductNoteMutations } from '../hooks/useApi';
import LoadError from '../components/UI/LoadError';
import { useMatchMedia } from '../hooks/useMatchMedia';
import CountUp from '../components/UI/CountUp';
import {
  Field, MoneyInput, QtyStepper, SlideTabs, SectionTitle, SumRow, SaveResult,
} from '../components/UI/FormBits';
import { inputCls, useFirstInvalidFocus } from '../utils/formHelpers';
import { lineTotalsFromEach, splitSaleAmounts, unitPricesFromTotal } from '../utils/saleSplit';

const SALE_TABS = [{ id: 'cashout', label: 'Cashout' }, { id: 'marketplace', label: 'Marketplace' }];
const DATA_SETUP_STATE = { tab: 'datasetup' };

const blankSale = () => ({
  platform_id: '',
  quantity: 1,
  unit_price: '',
  commission_fee: '',
  sale_shipping: '',
  sale_shipping_payment_method_id: '',
  sale_date: localToday(),
  payout_date: '',
  taxable: true,
  sale_tax_collected: '',
  customer_tax_exempt: false,
  exemption_type: '',
  note: '',
});

const AddSale = () => {
  const navigate = useNavigate();
  const { data: rawInventory = [], isLoading: inventoryLoading, isLoadingError: inventoryFailed, refetch: refetchInventory } = useInventory();
  const { data: platforms = [], isLoading: platformsLoading, isLoadingError: platformsFailed, refetch: refetchPlatforms } = usePlatforms();
  const { data: paymentMethods = [] } = usePaymentMethods();
  const invalidate = useInvalidate();
  const focusFirstInvalid = useFirstInvalidFocus();
  // Phones keep Confirm in a bar at the bottom; wider screens under the summary.
  const isPhone = useMatchMedia('(max-width: 767px), (max-height: 500px) and (pointer: coarse)');
  // Phone widths open with the essentials (index.css hides .phone-extra below 768px).
  const isNarrow = useMatchMedia('(max-width: 767px)');
  const isLoading = inventoryLoading || platformsLoading;
  // Only items with stock available
  const inventory = rawInventory.filter(i => i.qty_on_hand > 0);

  const location = useLocation();
  const scrollRef = useRef(null);
  const preselected = useRef(false);
  const [selectedItem, setSelectedItem] = useState(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [saleTab, setSaleTab] = useState('cashout');
  const [showExtra, setShowExtra] = useState(false);
  // What was just recorded, shown in place of the form.
  const [saved, setSaved] = useState(null);

  const [formData, setFormData] = useState(blankSale);
  // More items sold in the same deal: { item, quantity, unit_price }. The
  // first item is `selectedItem` with formData's quantity and price.
  const [extra, setExtra] = useState([]);
  // Picking another item from stock for this sale.
  const [picking, setPicking] = useState(false);
  // With several items: one total for all of them ('total', shared out by
  // what each cost) or a price for each item ('each').
  const [priceMode, setPriceMode] = useState('total');
  const [bundleTotal, setBundleTotal] = useState('');

  const noteAutoFilledRef = useRef(false);

  // Note hooks — keyed to the selected item's product name
  const { data: noteData } = useProductNote(selectedItem?.product_name);
  const { upsert: upsertNote, remove: removeNote } = useProductNoteMutations(selectedItem?.product_name);

  // Auto-populate note field when a selected item has an existing note
  useEffect(() => {
    if (!selectedItem) {
      noteAutoFilledRef.current = false;
      return;
    }
    if (noteData?.note && !noteAutoFilledRef.current) {
      setFormData(prev => ({ ...prev, note: noteData.note }));
      noteAutoFilledRef.current = true;
    }
    if (!noteData?.note) {
      noteAutoFilledRef.current = false;
    }
  }, [noteData, selectedItem]);

  const toTop = () => scrollRef.current?.scrollTo?.({ top: 0 });

  // Update selected item resets form quantity defaults and note auto-fill
  const handleSelect = (item) => {
    if (picking) {
      addLine(item);
      return;
    }
    setSelectedItem(item);
    noteAutoFilledRef.current = false;
    setFormData(prev => ({ ...prev, quantity: 1, unit_price: '', note: '' }));
    // The list gives way to the form, so start at the top of it.
    toTop();
  };

  const changeItem = () => {
    setSelectedItem(null);
    toTop();
  };

  // Inventory's Sell button arrives with the batch already chosen.
  const preselectId = location.state?.inventoryId;
  useEffect(() => {
    if (!preselectId || preselected.current) return;
    const item = inventory.find(i => i.id === preselectId);
    if (item) {
      preselected.current = true;
      // The stock list loads after this page opens, so this can't happen at first render.
      handleSelect(item);
    }
  });

  const multi = extra.length > 0;
  const lines = selectedItem
    ? [{ item: selectedItem, quantity: formData.quantity, unit_price: formData.unit_price }, ...extra]
    : [];

  // The platform's fee on a sale total, as the single-item form fills it in.
  const autoFee = (platformId, total) => {
    const plat = platforms.find(p => p.id === platformId);
    if (!plat || !(plat.fee_pct > 0)) return '';
    const fee = total * (plat.fee_pct / 100);
    return fee > 0 ? fee.toFixed(2) : '';
  };

  // Several items: each one's unit price and line total, and what they add to.
  const pricing = (ls = lines, mode = priceMode, total = bundleTotal) => {
    if (mode === 'total') return unitPricesFromTotal(parseFloat(total) || 0, ls);
    const lineTotals = lineTotalsFromEach(ls);
    return { unitPrices: ls.map(l => parseFloat(l.unit_price) || 0), lineTotals, total: lineTotals.reduce((a, b) => a + b, 0) };
  };
  const refreshFee = (ls, mode, total, platformId = formData.platform_id) => {
    setFormData(prev => ({ ...prev, commission_fee: autoFee(platformId, pricing(ls, mode, total).total) }));
  };

  // Adds an item to this sale. The first extra one turns the form into a
  // several-item sale: what the first item was going for starts the total.
  const addLine = (item) => {
    const next = [...extra, { item, quantity: 1, unit_price: '' }];
    let total = bundleTotal;
    if (!multi && priceMode === 'total') {
      const first = (parseFloat(formData.unit_price) || 0) * (parseInt(formData.quantity) || 1);
      total = first > 0 ? first.toFixed(2) : '';
      setBundleTotal(total);
    }
    setExtra(next);
    setPicking(false);
    setSearchQuery('');
    refreshFee([lines[0], ...next], priceMode, total);
    toTop();
  };
  const updateLine = (index, updates) => {
    const next = extra.map((line, i) => (i === index ? { ...line, ...updates } : line));
    setExtra(next);
    refreshFee([lines[0], ...next], priceMode, bundleTotal);
  };
  const removeLine = (index) => {
    const next = extra.filter((_, i) => i !== index);
    setExtra(next);
    // Back to one item: its price is what the sale went for.
    if (!next.length && priceMode === 'total' && parseFloat(bundleTotal) > 0) {
      const qty = parseInt(formData.quantity) || 1;
      const each = (parseFloat(bundleTotal) / qty).toFixed(2);
      setFormData(prev => ({ ...prev, unit_price: each, commission_fee: autoFee(prev.platform_id, each * qty) }));
    } else {
      refreshFee([lines[0], ...next], priceMode, bundleTotal);
    }
  };
  const switchPriceMode = (mode) => {
    if (mode === priceMode) return;
    if (mode === 'each') {
      // Start each item at its share of the total.
      const { unitPrices } = pricing(lines, 'total', bundleTotal);
      const priced = (i) => (unitPrices[i] > 0 ? unitPrices[i].toFixed(2) : '');
      setFormData(prev => ({ ...prev, unit_price: priced(0) }));
      setExtra(extra.map((line, i) => ({ ...line, unit_price: priced(i + 1) })));
    } else {
      const { total } = pricing(lines, 'each');
      setBundleTotal(total > 0 ? total.toFixed(2) : '');
    }
    setPriceMode(mode);
  };

  const updateFormData = (updates) => {
    setFormData(prev => {
      const next = { ...prev, ...updates };
      if (('platform_id' in updates || 'unit_price' in updates || 'quantity' in updates) && extra.length > 0) {
        if (!('commission_fee' in updates)) {
          const ls = [{ item: selectedItem, quantity: next.quantity, unit_price: next.unit_price }, ...extra];
          next.commission_fee = autoFee(next.platform_id, pricing(ls).total);
        }
      } else if ('platform_id' in updates || 'unit_price' in updates || 'quantity' in updates) {
        if (!('commission_fee' in updates)) {
          const plat = platforms.find(p => p.id === next.platform_id);
          if (plat && plat.fee_pct > 0) {
            const price = parseFloat(next.unit_price) || 0;
            const qty = parseInt(next.quantity) || 1;
            const fee = (price * qty) * (plat.fee_pct / 100);
            next.commission_fee = fee > 0 ? fee.toFixed(2) : '';
          } else if ('platform_id' in updates) {
            next.commission_fee = '';
          }
        }
      }
      return next;
    });
  };

  const handleChange = (e) => {
    const { name, value } = e.target;
    updateFormData({ [name]: value });
  };

  // What the sale comes to with what's typed so far. Profit includes the card
  // cashback this item earned when it was bought (its share for these units).
  const figures = () => {
    if (!selectedItem) return null;
    if (multi) {
      const { unitPrices, lineTotals, total } = pricing();
      const parts = splitSaleAmounts(lineTotals, formData);
      const per = lines.map((line, i) => saleEconomics(line.item, {
        ...formData, ...parts[i], quantity: parseInt(line.quantity) || 1, unit_price: unitPrices[i],
      }));
      const sum = (key) => per.reduce((acc, e) => acc + (Number(e[key]) || 0), 0);
      return {
        multi: true,
        price: total,
        qty: lines.reduce((acc, l) => acc + (parseInt(l.quantity) || 1), 0),
        saleTotal: total,
        fees: parseFloat(formData.commission_fee) || 0,
        shipping: parseFloat(formData.sale_shipping) || 0,
        cost: sum('cost'),
        cashback: sum('cashback'),
        gross: sum('grossProfit'),
        net: sum('netProfit'),
        unitPrices,
        lineTotals,
        parts,
      };
    }
    const price = parseFloat(formData.unit_price) || 0;
    const qty = parseInt(formData.quantity) || 1;
    const economics = saleEconomics(selectedItem, { ...formData, quantity: qty, unit_price: price });
    return {
      price,
      qty,
      saleTotal: price * qty,
      fees: parseFloat(formData.commission_fee) || 0,
      shipping: parseFloat(formData.sale_shipping) || 0,
      cost: economics.cost,
      cashback: economics.cashback,
      gross: economics.grossProfit,
      net: economics.netProfit,
    };
  };

  const submitMulti = () => {
    const result = figures();
    const platformName = platforms.find(p => p.id === formData.platform_id)?.name;
    const { note: _note, ...shared } = formData;
    const items = lines.map((line, i) => ({
      ...shared,
      ...result.parts[i],
      inventory_id: line.item.id,
      quantity: parseInt(line.quantity) || 1,
      unit_price: result.unitPrices[i].toFixed(2),
    }));
    const toastId = toast.loading('Recording sale...');
    apiFetch('/api/sales/batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ items }),
    }).then(async (res) => {
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      return body;
    }).then((savedSale) => {
      invalidate.all();
      toastWithUndo(`Sale of ${lines.length} items recorded`, savedSale?.activity_id, invalidate.all, { id: toastId });
      setSaved({ name: `${lines.length} items`, platformName, ...result });
      toTop();
    }, (err) => toast.error(`Couldn't record the sale: ${err.message}`, { id: toastId }));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!selectedItem) return;
    if (multi) {
      submitMulti();
      return;
    }
    const item = selectedItem;
    const result = figures();
    const platformName = platforms.find(p => p.id === formData.platform_id)?.name;

    const payload = {
      ...formData,
      inventory_id: item.id,
    };

    const submitPromise = apiFetch(`/api/sales`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify(payload)
    }).then(async (res) => {
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `HTTP ${res.status}`);
      }
      return res.json().catch(() => ({}));
    });

    // A loading toast that turns into the success toast, which carries Undo
    // (removes the sale and puts its units back in stock).
    const toastId = toast.loading('Recording sale...');
    submitPromise.then((savedSale) => {
      // Save or clear the product note independently (fire-and-forget)
      const noteText = formData.note?.trim();
      if (noteText) {
        upsertNote.mutate({ note: noteText });
      } else if (noteData?.note) {
        removeNote.mutate();
      }
      invalidate.all();
      toastWithUndo(`Sale recorded for ${item.product_name}`, savedSale?.activity_id, invalidate.all, { id: toastId });
      setSaved({ name: item.product_name, platformName, ...result });
      toTop();
    }, (err) => toast.error(`Couldn't record the sale: ${err.message}`, { id: toastId }));
  };

  const recordAnother = () => {
    setSaved(null);
    setSelectedItem(null);
    setExtra([]);
    setPicking(false);
    setPriceMode('total');
    setBundleTotal('');
    setSearchQuery('');
    setShowExtra(false);
    setFormData(blankSale());
    toTop();
  };

  if (inventoryFailed || platformsFailed) {
    return (
      <LoadError
        title="Record Sale"
        what="your in-stock items"
        onRetry={() => {
          if (inventoryFailed) refetchInventory();
          if (platformsFailed) refetchPlatforms();
        }}
      />
    );
  }

  const destinations = platforms.filter(p => (saleTab === 'cashout' ? p.type === 'Cashout' : p.type === 'Marketplace'));
  const chosenPlatform = platforms.find(p => p.id === formData.platform_id);
  const f = figures();
  const profitText = f && f.price > 0 ? formatSignedDollars(f.net) : '—';
  const profitTone = !f || f.price <= 0 ? 'text-gray-400' : f.net >= 0 ? 'pt-gain' : 'pt-loss';

  return (
    <div ref={scrollRef} className="h-full overflow-y-auto max-md:scroll-pb-24">
    <div className="pt-form w-full max-w-7xl mx-auto px-4 py-6 sm:px-6">

      <div className="mb-6">
        <h1 className="text-2xl font-bold text-white">Record Sale</h1>
        <p className="text-gray-400 text-sm mt-1">
          {saved ? 'Saved. Undo is on the message at the bottom for a few seconds.'
            : picking ? 'Pick another item sold in this same sale.'
              : selectedItem ? (multi ? 'Enter what the items sold for. The profit updates as you type.' : 'Enter what it sold for. The profit updates as you type.')
                : 'Pick the item you sold.'}
        </p>
      </div>

      {saved ? (
        <SaveResult
          title="Sale recorded"
          detail={`${saved.multi ? saved.name : `${saved.qty} × ${saved.name}`}${saved.platformName ? ` on ${saved.platformName}` : ''}`}
          rows={[
            { label: 'Sale', value: `$${formatMoney(saved.saleTotal)}` },
            ...(saved.cashback > 0 ? [{ label: 'Card cashback', value: `+$${formatMoney(saved.cashback)}`, tone: 'plus' }] : []),
            { label: 'Est. profit', value: formatSignedDollars(saved.net), strong: true, tone: saved.net >= 0 ? 'gain' : 'loss' },
          ]}
          primaryLabel="Record another sale"
          onPrimary={recordAnother}
          secondaryLabel="View in Transactions"
          onSecondary={() => navigate('/transactions')}
        />
      ) : picking ? (
        <div className="space-y-4">
          <button type="button" onClick={() => { setPicking(false); setSearchQuery(''); }} className="page-btn page-btn-secondary page-btn-sm pt-press">
            <ArrowLeft className="w-4 h-4" aria-hidden="true" /> Back to the sale
          </button>
          <SalePicker
            inventory={inventory.filter(i => !lines.some(l => l.item.id === i.id))}
            isLoading={isLoading}
            onSelect={handleSelect}
            searchQuery={searchQuery}
            onSearch={setSearchQuery}
          />
        </div>
      ) : !selectedItem ? (
        <SalePicker
          inventory={inventory}
          isLoading={isLoading}
          onSelect={handleSelect}
          searchQuery={searchQuery}
          onSearch={setSearchQuery}
        />
      ) : (
        // ── The sale ──────────────────────────────────────────────────
        <form onSubmit={handleSubmit} onInvalidCapture={focusFirstInvalid} data-show-extra={showExtra}>
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <div className="lg:col-span-2 space-y-5 pt-form-in">

              <div className="card p-5 flex flex-wrap items-start gap-x-4 gap-y-3">
                <div className="w-11 h-11 rounded-full grid place-items-center shrink-0 bg-[var(--dp-accent-bg)]">
                  <Package className="w-5 h-5 pt-section-icon" aria-hidden="true" />
                </div>
                <div className="min-w-[10rem] flex-1">
                  <h2 className="text-base font-semibold text-white line-clamp-2 break-words">{selectedItem.product_name}</h2>
                  <p className="text-sm text-gray-400 mt-0.5 tabular-nums">
                    {selectedItem.qty_on_hand} in stock · ${formatMoney(allocatedCost(selectedItem, 1))} cost each
                    {selectedItem.vendor?.name ? ` · ${selectedItem.vendor.name}` : ''}
                  </p>
                  <ReturnWindowBadge item={selectedItem} className="mt-1.5" />
                </div>
                {!multi && (
                <button type="button" onClick={changeItem} className="page-btn page-btn-secondary page-btn-sm pt-press">
                  Change item
                </button>
                )}
              </div>

              {extra.map((line, i) => (
                <div key={line.item.id} className="card p-5 flex items-start gap-x-4 gap-y-3">
                  <div className="w-11 h-11 rounded-full grid place-items-center shrink-0 bg-[var(--dp-accent-bg)]">
                    <Package className="w-5 h-5 pt-section-icon" aria-hidden="true" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <h2 className="text-base font-semibold text-white line-clamp-2 break-words">{line.item.product_name}</h2>
                    <p className="text-sm text-gray-400 mt-0.5 tabular-nums">
                      {line.item.qty_on_hand} in stock · ${formatMoney(allocatedCost(line.item, 1))} cost each
                      {line.item.vendor?.name ? ` · ${line.item.vendor.name}` : ''}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => removeLine(i)}
                    aria-label={`Take ${line.item.product_name} off this sale`}
                    className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-white/10 text-gray-400 hover:text-white hover:bg-white/5 pointer-coarse:h-11 pointer-coarse:w-11"
                  >
                    <X className="w-4 h-4" aria-hidden="true" />
                  </button>
                </div>
              ))}

              {lines.length < 25 && (
              <button type="button" onClick={() => { setPicking(true); setSearchQuery(''); toTop(); }} className="page-btn page-btn-secondary pt-press w-full">
                <Plus className="w-4 h-4" aria-hidden="true" />
                Add another item to this sale
              </button>
              )}

              <div className="card p-5 space-y-4">
                <SectionTitle icon={Globe}>Where it sold</SectionTitle>
                <SlideTabs
                  label="Sold through"
                  tabs={SALE_TABS}
                  value={saleTab}
                  onChange={(id) => {
                    setSaleTab(id);
                    updateFormData({ platform_id: '' }); // reset platform selection
                  }}
                />
                {destinations.length === 0 ? (
                  <p className="text-sm text-gray-400">
                    No {saleTab === 'cashout' ? 'cashout services' : 'marketplaces'} saved yet.{' '}
                    <Link to="/settings" state={DATA_SETUP_STATE} className="font-medium text-[var(--dp-accent-text)] underline underline-offset-2">
                      Add one in Data Setup
                    </Link>
                    {saleTab === 'cashout' ? ', or switch to Marketplace.' : ', or switch to Cashout.'}
                  </p>
                ) : (
                  <Field
                    label={saleTab === 'cashout' ? 'Cashout Service *' : 'Marketplace *'}
                    requiredText={saleTab === 'cashout' ? 'Choose the cashout service.' : 'Choose the marketplace.'}
                  >
                    <select name="platform_id" value={formData.platform_id} onChange={handleChange} className={`${inputCls()} appearance-none`} required>
                      <option value="">{saleTab === 'cashout' ? 'Choose a cashout service' : 'Choose a marketplace'}</option>
                      {destinations.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </select>
                  </Field>
                )}
              </div>

              <div className="card p-5 space-y-4">
                <SectionTitle icon={DollarSign}>Price and fees</SectionTitle>
                {multi && (
                <div className="space-y-4">
                  <SlideTabs
                    label="How the price is entered"
                    tabs={[{ id: 'total', label: 'One total' }, { id: 'each', label: 'Price each item' }]}
                    value={priceMode}
                    onChange={switchPriceMode}
                  />
                  {priceMode === 'total' && (
                    <Field label="Total for all items *" requiredText="Enter what the buyer paid for all of it." hint="Shared out by what each item cost you (by units if an item has no cost). Switch to Price each item to set them yourself.">
                      <MoneyInput
                        name="bundle_total"
                        value={bundleTotal}
                        onChange={(e) => { setBundleTotal(e.target.value); refreshFee(lines, 'total', e.target.value); }}
                        required
                        min="0"
                      />
                    </Field>
                  )}
                  <ul className="divide-y divide-white/[0.06] rounded-xl border border-white/10" aria-label="Items in this sale">
                    {lines.map((line, i) => {
                      const qty = parseInt(line.quantity) || 1;
                      const setQty = (value) => (i === 0 ? updateFormData({ quantity: value }) : updateLine(i - 1, { quantity: value }));
                      const share = f?.lineTotals?.[i] ?? 0;
                      return (
                        <li key={line.item.id} className="p-3 space-y-2.5">
                          <p className="text-sm font-medium text-white line-clamp-2 break-words">{line.item.product_name}</p>
                          <div className={`grid gap-3 items-end ${priceMode === 'each' ? 'grid-cols-1 min-[400px]:grid-cols-2' : 'grid-cols-2'}`}>
                            <Field label="Units" hint={`${line.item.qty_on_hand} in stock`}>
                              <QtyStepper
                                label={`units of ${line.item.product_name}`}
                                value={line.quantity}
                                max={line.item.qty_on_hand}
                                onStep={(d) => setQty(Math.min(line.item.qty_on_hand, Math.max(1, qty + d)))}
                                onInput={e => setQty(e.target.value === '' ? '' : Math.min(line.item.qty_on_hand, parseInt(e.target.value) || 1))}
                              />
                            </Field>
                            {priceMode === 'each' ? (
                              <Field label="Price (each) *" requiredText="Enter what each unit sold for.">
                                <MoneyInput
                                  name={`unit_price_${i}`}
                                  value={line.unit_price}
                                  onChange={(e) => (i === 0 ? updateFormData({ unit_price: e.target.value }) : updateLine(i - 1, { unit_price: e.target.value }))}
                                  required
                                  min="0"
                                />
                              </Field>
                            ) : (
                              <div className="pb-2 text-right">
                                <p className="text-xs text-gray-400">Its share</p>
                                <p className="text-sm font-semibold tabular-nums text-white">${formatMoney(share)}</p>
                                {qty > 1 && <p className="text-xs text-gray-500 tabular-nums">${formatMoney(f?.unitPrices?.[i] ?? 0)} each</p>}
                              </div>
                            )}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                  {priceMode === 'total' && f && Math.round(f.saleTotal * 100) !== Math.round((parseFloat(bundleTotal) || 0) * 100) && (
                    <p className="pt-field-hint">
                      Every item here sells more than one unit, so the total can't split into whole cents: it comes to ${formatMoney(f.saleTotal)}. Switch to Price each item to set exact prices.
                    </p>
                  )}
                </div>
                )}
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
                  {!multi && (
                  <Field label="Units Sold" hint={`${selectedItem.qty_on_hand} in stock`}>
                    <QtyStepper
                      label="units sold"
                      value={formData.quantity}
                      max={selectedItem.qty_on_hand}
                      onStep={(d) => updateFormData({ quantity: Math.min(selectedItem.qty_on_hand, Math.max(1, (parseInt(formData.quantity) || 1) + d)) })}
                      onInput={e => updateFormData({ quantity: e.target.value === '' ? '' : Math.min(selectedItem.qty_on_hand, parseInt(e.target.value) || 1) })}
                    />
                  </Field>
                  )}
                  {!multi && (
                  <Field label="Sale Price (each) *" requiredText="Enter what each unit sold for.">
                    <MoneyInput name="unit_price" value={formData.unit_price} onChange={handleChange} required min="0" />
                  </Field>
                  )}
                  <Field
                    label="Platform Fees"
                    className="col-span-2 sm:col-span-1"
                    hint={chosenPlatform?.fee_pct > 0 ? `Filled in at ${chosenPlatform.fee_pct}% for ${chosenPlatform.name}. You can change it.` : multi ? 'For the whole sale. Shared out by each item\'s price.' : undefined}
                  >
                    <MoneyInput name="commission_fee" value={formData.commission_fee} onChange={handleChange} min="0" />
                  </Field>
                  <Field label="Shipping Label">
                    <MoneyInput name="sale_shipping" value={formData.sale_shipping} onChange={handleChange} min="0" />
                  </Field>
                  <Field label="Label Paid With" className="col-span-2 sm:col-span-2" hint="From payout: the platform took it out of what it paid you.">
                    <select id="sale-label-card" name="sale_shipping_payment_method_id" value={formData.sale_shipping_payment_method_id} onChange={handleChange} className={`${inputCls()} appearance-none`}>
                      <option value="">From payout</option>
                      {paymentMethods.map(pm => <option key={pm.id} value={pm.id}>{pm.name}</option>)}
                    </select>
                  </Field>
                </div>
              </div>

              {isNarrow && (
              <button
                type="button"
                onClick={() => setShowExtra(open => !open)}
                aria-expanded={showExtra}
                className="page-btn page-btn-secondary pt-press w-full"
              >
                {showExtra ? 'Hide dates, tax and note' : 'Dates, tax and note'}
                <ChevronDown className={`w-4 h-4 transition-transform duration-300 ${showExtra ? 'rotate-180' : ''}`} aria-hidden="true" />
              </button>
              )}

              <div className="phone-extra card p-5 space-y-4">
                <SectionTitle icon={Calendar}>Dates</SectionTitle>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <Field label="Sale Date">
                    <input name="sale_date" type="date" value={formData.sale_date} onChange={handleChange} className={inputCls()} />
                  </Field>
                  <Field label="Expected Payout Date">
                    <input name="payout_date" type="date" value={formData.payout_date} onChange={handleChange} className={inputCls()} />
                  </Field>
                </div>
              </div>

              <div className="phone-extra card p-5 space-y-4">
                <SectionTitle icon={Landmark}>Sales tax</SectionTitle>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <Field label="Tax Collected">
                    <MoneyInput name="sale_tax_collected" value={formData.sale_tax_collected} onChange={handleChange} min="0" />
                  </Field>
                  <Field label="Exemption Type" hint={formData.customer_tax_exempt ? undefined : 'Tick "Customer is tax exempt" to fill this in.'}>
                    <input name="exemption_type" type="text" value={formData.exemption_type} onChange={handleChange} className={inputCls()} placeholder="e.g. Resale, Nonprofit" disabled={!formData.customer_tax_exempt} />
                  </Field>
                </div>
                <div className="flex flex-wrap gap-x-6">
                  <label className="flex items-center gap-2.5 min-h-[44px] cursor-pointer select-none">
                    <input type="checkbox" checked={formData.taxable} onChange={e => setFormData(p => ({ ...p, taxable: e.target.checked }))} className="w-4 h-4 rounded" />
                    <span className="text-sm text-gray-300">Taxable sale</span>
                  </label>
                  <label className="flex items-center gap-2.5 min-h-[44px] cursor-pointer select-none">
                    <input type="checkbox" checked={formData.customer_tax_exempt} onChange={e => setFormData(p => ({ ...p, customer_tax_exempt: e.target.checked, exemption_type: e.target.checked ? p.exemption_type : '' }))} className="w-4 h-4 rounded" />
                    <span className="text-sm text-gray-300">Customer is tax exempt</span>
                  </label>
                </div>
              </div>

              {!multi && (
              <div className="phone-extra card p-5 space-y-4">
                <SectionTitle icon={StickyNote}>Product note</SectionTitle>
                <Field label="Note (shared by every item with this name)" hint={`${(formData.note || '').length}/2000`}>
                  <textarea
                    name="note"
                    value={formData.note}
                    onChange={(e) => {
                      noteAutoFilledRef.current = true;
                      handleChange(e);
                    }}
                    rows={3}
                    maxLength={2000}
                    placeholder="e.g. Check eBay comps before listing"
                    className={`${inputCls()} resize-none`}
                  />
                </Field>
              </div>
              )}
            </div>

            {/* ── Summary ─────────────────────────────────────────── */}
            <div className="lg:col-span-1">
              <div className="lg:sticky lg:top-6 space-y-4 pt-reveal">
                <div className="card p-5 space-y-3 pt-summary">
                  <SectionTitle icon={Receipt}>Sale summary</SectionTitle>
                  <div className="space-y-2">
                    <SumRow label={f.multi ? `Sale (${lines.length} items, ${f.qty} units)` : `Sale (${f.qty} × $${formatMoney(f.price)})`} value={`$${formatMoney(f.saleTotal)}`} />
                    {f.fees > 0 && <SumRow label="Platform Fees" value={`-$${formatMoney(f.fees)}`} tone="minus" />}
                    {f.shipping > 0 && <SumRow label="Shipping Label" value={`-$${formatMoney(f.shipping)}`} tone="minus" />}
                    <SumRow label={`Cost of ${f.qty} ${f.multi ? 'units ' : ''}sold`} value={`-$${formatMoney(f.cost)}`} tone="minus" />
                    {f.cashback > 0 && <SumRow label="Card cashback" value={`+$${formatMoney(f.cashback)}`} tone="plus" />}
                  </div>
                  <div className="border-t border-white/[0.06] pt-3">
                    <p className="text-sm text-gray-400">Est. profit</p>
                    <p className={`pt-summary-total mt-0.5 ${profitTone}`}>
                      {f.price > 0 ? <CountUp value={profitText} /> : '—'}
                    </p>
                    <p className="pt-field-hint">
                      {f.price <= 0 ? (f.multi ? 'Enter what the items sold for to see the profit.' : 'Enter the sale price to see the profit.')
                        : f.cashback > 0 ? `Includes $${formatMoney(f.cashback)} card cashback · ${formatSignedDollars(f.gross)} before cashback`
                          : f.multi ? 'No card cashback on these items.' : 'No card cashback on this item.'}
                    </p>
                  </div>
                </div>
                {!isPhone && (
                <button type="submit" className="page-btn page-btn-primary pt-press w-full" style={{ height: 44 }}>
                  <Check className="w-4 h-4" aria-hidden="true" />
                  Confirm Sale
                </button>
                )}
              </div>
            </div>
          </div>

          {/* Phones: the profit and Confirm stay in reach instead of at the end of the page */}
          {isPhone && (
          <div className="sticky bottom-0 z-10 -mx-4 sm:-mx-6 mt-4 flex items-center gap-3 border-t border-white/10 bg-[var(--dp-bg)] px-4 sm:px-6 py-2">
            <div className="min-w-0">
              <p className="text-xs text-gray-400">Est. profit</p>
              <p className={`text-sm font-semibold tabular-nums ${profitTone}`}>{f.price > 0 ? <CountUp value={profitText} /> : '—'}</p>
            </div>
            <button type="submit" className="page-btn page-btn-primary pt-press ml-auto">
              <Check className="w-4 h-4" aria-hidden="true" />
              Confirm Sale
            </button>
          </div>
          )}
        </form>
      )}

    </div>
    </div>
  );
};

export default AddSale;
