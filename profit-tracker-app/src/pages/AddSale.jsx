import { formatMoney, formatSignedDollars } from '../utils/money';
import { allocatedCost, saleEconomics } from '../../../shared/finance.mjs';
import React, { useState, useEffect, useRef } from 'react';
import { toast } from 'sonner';
import { toastWithUndo } from '../utils/undoToast';
import {
  Package, DollarSign, Search, Store, Globe, Calendar, StickyNote, Landmark, Receipt, Check, ChevronDown,
} from 'lucide-react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import ReturnWindowBadge from '../components/ReturnWindowBadge';
import { localToday } from '../utils/returnWindow';
import { useInventory, usePlatforms, usePaymentMethods, useInvalidate, apiFetch, useProductNote, useProductNoteMutations } from '../hooks/useApi';
import LoadError from '../components/UI/LoadError';
import { useMatchMedia } from '../hooks/useMatchMedia';
import CountUp from '../components/UI/CountUp';
import {
  Field, MoneyInput, QtyStepper, SlideTabs, SectionTitle, SumRow, SaveResult,
} from '../components/UI/FormBits';
import { inputCls, useFirstInvalidFocus } from '../utils/formHelpers';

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
      // eslint-disable-next-line react-hooks/set-state-in-effect
      handleSelect(item);
    }
  });

  const filteredInventory = inventory.filter(item =>
    item.product_name.toLowerCase().includes(searchQuery.toLowerCase())
  );

  const updateFormData = (updates) => {
    setFormData(prev => {
      const next = { ...prev, ...updates };
      if ('platform_id' in updates || 'unit_price' in updates || 'quantity' in updates) {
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

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!selectedItem) return;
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
            : selectedItem ? 'Enter what it sold for. The profit updates as you type.'
              : 'Pick the item you sold.'}
        </p>
      </div>

      {saved ? (
        <SaveResult
          title="Sale recorded"
          detail={`${saved.qty} × ${saved.name}${saved.platformName ? ` on ${saved.platformName}` : ''}`}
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
      ) : !selectedItem ? (
        // ── Pick the item ─────────────────────────────────────────────
        <div className="space-y-4" data-testid="sale-picker">
          <div className="relative max-w-md">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-500 pointer-events-none" />
            <input
              type="search"
              aria-label="Search in-stock items" placeholder="Search in-stock items"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className={`${inputCls()} pl-9`}
            />
          </div>

          {isLoading ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3" aria-busy="true">
              {Array.from({ length: 6 }).map((_, i) => (
                <div key={i} className="card p-4 animate-pulse">
                  <div className="h-3.5 bg-white/10 rounded w-3/4 mb-3" />
                  <div className="h-3 bg-white/6 rounded w-1/2 mb-4" />
                  <div className="h-3 bg-white/6 rounded w-1/3" />
                </div>
              ))}
            </div>
          ) : filteredInventory.length > 0 ? (
            <div className="pt-form-in grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3">
              {filteredInventory.map(item => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleSelect(item)}
                  className="card dp-clickable-card pt-press w-full text-left p-4 flex flex-col gap-2"
                >
                  <span className="text-sm font-semibold text-white line-clamp-2 break-words">{item.product_name}</span>
                  <span className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-gray-400 tabular-nums">
                    <span><span className="text-gray-200 font-medium">{item.qty_on_hand}</span> in stock</span>
                    <span><span className="text-gray-200 font-medium">${formatMoney(allocatedCost(item, 1))}</span> cost each</span>
                  </span>
                  <ReturnWindowBadge item={item} />
                  <span className="mt-auto pt-2 border-t border-white/5 flex items-center gap-2 text-xs text-gray-500 min-w-0">
                    <Store className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span className="truncate">{item.vendor?.name || 'No store'} · {new Date(item.purchase_date).toLocaleDateString()}</span>
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <div className="card p-8 text-center">
              <Package className="w-6 h-6 text-gray-500 mx-auto mb-3" aria-hidden="true" />
              {inventory.length === 0 ? (
                <>
                  <p className="text-sm font-medium text-gray-200">Nothing in stock to sell</p>
                  <p className="text-sm text-gray-400 mt-1">Items you log with Add Transaction show up here.</p>
                  <Link to="/add-transaction" className="page-btn page-btn-secondary mt-4">Add Transaction</Link>
                </>
              ) : (
                <p className="text-sm text-gray-400">No in-stock item matches &ldquo;{searchQuery}&rdquo;.</p>
              )}
            </div>
          )}
        </div>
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
                <button type="button" onClick={changeItem} className="page-btn page-btn-secondary page-btn-sm pt-press">
                  Change item
                </button>
              </div>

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
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
                  <Field label="Units Sold" hint={`${selectedItem.qty_on_hand} in stock`}>
                    <QtyStepper
                      label="units sold"
                      value={formData.quantity}
                      max={selectedItem.qty_on_hand}
                      onStep={(d) => updateFormData({ quantity: Math.min(selectedItem.qty_on_hand, Math.max(1, (parseInt(formData.quantity) || 1) + d)) })}
                      onInput={e => updateFormData({ quantity: e.target.value === '' ? '' : Math.min(selectedItem.qty_on_hand, parseInt(e.target.value) || 1) })}
                    />
                  </Field>
                  <Field label="Sale Price (each) *" requiredText="Enter what each unit sold for.">
                    <MoneyInput name="unit_price" value={formData.unit_price} onChange={handleChange} required min="0" />
                  </Field>
                  <Field
                    label="Platform Fees"
                    className="col-span-2 sm:col-span-1"
                    hint={chosenPlatform?.fee_pct > 0 ? `Filled in at ${chosenPlatform.fee_pct}% for ${chosenPlatform.name}. You can change it.` : undefined}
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
            </div>

            {/* ── Summary ─────────────────────────────────────────── */}
            <div className="lg:col-span-1">
              <div className="lg:sticky lg:top-6 space-y-4 pt-reveal">
                <div className="card p-5 space-y-3 pt-summary">
                  <SectionTitle icon={Receipt}>Sale summary</SectionTitle>
                  <div className="space-y-2">
                    <SumRow label={`Sale (${f.qty} × $${formatMoney(f.price)})`} value={`$${formatMoney(f.saleTotal)}`} />
                    {f.fees > 0 && <SumRow label="Platform Fees" value={`-$${formatMoney(f.fees)}`} tone="minus" />}
                    {f.shipping > 0 && <SumRow label="Shipping Label" value={`-$${formatMoney(f.shipping)}`} tone="minus" />}
                    <SumRow label={`Cost of ${f.qty} sold`} value={`-$${formatMoney(f.cost)}`} tone="minus" />
                    {f.cashback > 0 && <SumRow label="Card cashback" value={`+$${formatMoney(f.cashback)}`} tone="plus" />}
                  </div>
                  <div className="border-t border-white/[0.06] pt-3">
                    <p className="text-sm text-gray-400">Est. profit</p>
                    <p className={`pt-summary-total mt-0.5 ${profitTone}`}>
                      {f.price > 0 ? <CountUp value={profitText} /> : '—'}
                    </p>
                    <p className="pt-field-hint">
                      {f.price <= 0 ? 'Enter the sale price to see the profit.'
                        : f.cashback > 0 ? `Includes $${formatMoney(f.cashback)} card cashback · ${formatSignedDollars(f.gross)} before cashback`
                          : 'No card cashback on this item.'}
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
