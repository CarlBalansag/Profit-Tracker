import { formatMoney, formatSignedDollars } from '../utils/money';
import { allocatedCost, countsAsPurchase, saleEconomics } from '../../../shared/finance.mjs';
import React, { useState, useRef } from 'react';
import { toast } from 'sonner';
import { toastWithUndo } from '../utils/undoToast';
import {
  DollarSign, Globe, Calendar, StickyNote, Landmark, Receipt, Check, ChevronDown, Plus, X, ArrowLeft, Truck, ShoppingBag,
} from 'lucide-react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import ReturnWindowBadge from '../components/ReturnWindowBadge';
import SalePicker from '../components/Sales/SalePicker';
import { groupByProduct, productKey } from '../utils/saleProducts';
import { localToday } from '../utils/returnWindow';
import { useInventory, usePlatforms, usePaymentMethods, useInvalidate, apiFetch, useProductNote, useProductNoteMutations } from '../hooks/useApi';
import LoadError from '../components/UI/LoadError';
import { useMatchMedia } from '../hooks/useMatchMedia';
import CountUp from '../components/UI/CountUp';
import {
  Field, MoneyInput, QtyStepper, SlideTabs, SectionTitle, SumRow, SaveResult,
} from '../components/UI/FormBits';
import { inputCls, useFirstInvalidFocus } from '../utils/formHelpers';
import { splitSaleAmounts, takeFromBatches } from '../utils/saleSplit';
import { taxBoxesFor } from '../utils/saleTax';
import { boxesForSave } from '../utils/handoff';
import { HandoffInput } from '../components/Sales/CarrierHandoff';
import { newRequestId } from '../utils/requestId';

const SALE_TABS = [{ id: 'cashout', label: 'Cashout' }, { id: 'marketplace', label: 'Marketplace' }];
const DATA_SETUP_STATE = { tab: 'datasetup' };
// Most sale rows one sale can hold (the server's limit); a product sold from
// several batches takes one row per batch.
const MAX_ROWS = 25;

const blankSale = () => ({
  platform_id: '',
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

let boxKeys = 0;
const blankBox = () => ({ key: ++boxKeys, number: '', handoff: '' });

const qtyOf = (line) => Math.max(1, parseInt(line.quantity, 10) || 1);
const priceOf = (line) => Math.round((parseFloat(line.unit_price) || 0) * 100) / 100;
const inStock = (line) => line.batches.reduce((s, b) => s + (Number(b.qty_on_hand) || 0), 0);
// A product's batches, oldest first, except the one Inventory's Sell button
// came from, which goes first.
const orderedBatches = (line) => (line.preferId
  ? [...line.batches.filter(b => b.id === line.preferId), ...line.batches.filter(b => b.id !== line.preferId)]
  : line.batches);

const AddSale = () => {
  const navigate = useNavigate();
  const { data: rawInventory = [], isLoading: inventoryLoading, isLoadingError: inventoryFailed, refetch: refetchInventory } = useInventory();
  const { data: platforms = [], isLoading: platformsLoading, isLoadingError: platformsFailed, refetch: refetchPlatforms } = usePlatforms();
  const { data: paymentMethods = [] } = usePaymentMethods();
  const invalidate = useInvalidate();
  const focusFirstInvalid = useFirstInvalidFocus();
  // From 1024px the item list and the sale sit side by side; below it the
  // list fills the screen and the sale opens from a bar at the bottom.
  const isWide = useMatchMedia('(min-width: 1024px)');
  // Phone widths open with the essentials (index.css hides .phone-extra below 768px).
  const isNarrow = useMatchMedia('(max-width: 767px)');
  const isLoading = inventoryLoading || platformsLoading;
  // A cancelled purchase can't be sold, even an old one still holding stock.
  const inventory = rawInventory.filter(i => i.qty_on_hand > 0 && countsAsPurchase(i));

  const location = useLocation();
  const scrollRef = useRef(null);
  const [preselected, setPreselected] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [saleTab, setSaleTab] = useState('cashout');
  const [showExtra, setShowExtra] = useState(false);
  // Below 1024px: the sale is open instead of the item list.
  const [panelOpen, setPanelOpen] = useState(false);
  // What was just recorded, shown in place of the page.
  const [saved, setSaved] = useState(null);
  const [formData, setFormData] = useState(blankSale);
  // The products in this sale: { key, name, batches, preferId, quantity, unit_price }.
  const [lines, setLines] = useState([]);
  // One tracking number per box; the first is the sale's tracking number.
  // `handoff` is the second number of a box that changes carrier.
  const [boxes, setBoxes] = useState(() => [blankBox()]);
  // One save per tap: Confirm Sale is off while the sale saves (a second tap
  // does nothing), and each sale carries a request_id, so a retry the server
  // already saved answers with that sale instead of saving again. Only the
  // very same sale sent again is a retry: a sale changed after a failed save
  // is a new request.
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const lastRequestRef = useRef(null);

  const single = lines.length === 1 ? lines[0] : null;
  const { data: noteData } = useProductNote(single?.name);
  const { upsert: upsertNote, remove: removeNote } = useProductNoteMutations(single?.name);
  // One product in the sale: its saved product note fills in once (the
  // product it was filled for), and typing over it is kept.
  const [noteFilledFor, setNoteFilledFor] = useState(null);
  if (single && noteData?.note && noteFilledFor !== single.key) {
    setNoteFilledFor(single.key);
    setFormData(prev => ({ ...prev, note: noteData.note }));
  }

  const toTop = () => scrollRef.current?.scrollTo?.({ top: 0 });

  // The platform's fee on a sale total.
  const autoFee = (platformId, total) => {
    const plat = platforms.find(p => p.id === platformId);
    if (!plat || !(plat.fee_pct > 0)) return null;
    const fee = total * (plat.fee_pct / 100);
    return fee > 0 ? fee.toFixed(2) : '';
  };
  const totalOf = (ls) => ls.reduce((s, l) => s + qtyOf(l) * priceOf(l), 0);
  // Lines changed: a platform with a fee % fills the fee in again.
  const applyLines = (next) => {
    setLines(next);
    const fee = autoFee(formData.platform_id, totalOf(next));
    if (fee !== null) setFormData(prev => ({ ...prev, commission_fee: fee }));
  };

  // Clicking a product adds it; clicking one already in the sale takes it
  // off, like its X.
  const addProduct = (group, preferId = null) => {
    if (lines.some(l => l.key === group.key)) {
      removeLine(group.key);
      return;
    }
    applyLines([...lines, { key: group.key, name: group.name, batches: group.batches, preferId, quantity: 1, unit_price: '' }]);
  };
  const updateLine = (key, updates) => applyLines(lines.map(l => (l.key === key ? { ...l, ...updates } : l)));
  const removeLine = (key) => {
    const next = lines.filter(l => l.key !== key);
    applyLines(next);
    if (!next.length) { setPanelOpen(false); setFormData(prev => ({ ...prev, note: '' })); }
  };

  // Inventory's Sell button arrives with the batch already chosen. The stock
  // list loads after this page opens, so it's added once that list is here.
  const preselectId = location.state?.inventoryId;
  const preselectItem = preselectId && !preselected ? inventory.find(i => i.id === preselectId) : null;
  if (preselectItem) {
    setPreselected(true);
    const group = groupByProduct(inventory).find(g => g.key === productKey(preselectItem));
    setLines([{ key: group.key, name: group.name, batches: group.batches, preferId: preselectItem.id, quantity: 1, unit_price: '' }]);
    setPanelOpen(true);
  }

  const updateFormData = (updates) => {
    setFormData(prev => {
      const next = { ...prev, ...updates };
      if ('platform_id' in updates && !('commission_fee' in updates)) {
        const fee = autoFee(next.platform_id, totalOf(lines));
        next.commission_fee = fee === null ? '' : fee;
      }
      // A Tax Exempt group ticks the tax boxes; the user can still change them.
      if ('platform_id' in updates) Object.assign(next, taxBoxesFor(platforms.find(p => p.id === next.platform_id)));
      return next;
    });
  };
  const handleChange = (e) => updateFormData({ [e.target.name]: e.target.value });

  // Every sale row this records: each product's units from its batches,
  // oldest first, at that product's price.
  const rows = lines.flatMap(line => takeFromBatches(orderedBatches(line), qtyOf(line))
    .map(r => ({ ...r, unit_price: priceOf(line) })));

  // What the sale comes to with what's typed so far. Profit includes the card
  // cashback each batch earned when it was bought (its share for these units).
  const figures = () => {
    const lineTotals = rows.map(r => r.quantity * r.unit_price);
    const parts = splitSaleAmounts(lineTotals, formData);
    const per = rows.map((r, i) => saleEconomics(r.item, { ...formData, ...parts[i], quantity: r.quantity, unit_price: r.unit_price }));
    const sum = (key) => per.reduce((acc, e) => acc + (Number(e[key]) || 0), 0);
    const saleTotal = lineTotals.reduce((a, b) => a + b, 0);
    return {
      saleTotal,
      qty: rows.reduce((s, r) => s + r.quantity, 0),
      fees: parseFloat(formData.commission_fee) || 0,
      shipping: parseFloat(formData.sale_shipping) || 0,
      cost: sum('cost'),
      cashback: sum('cashback'),
      gross: sum('grossProfit'),
      net: sum('netProfit'),
      parts,
    };
  };

  const setBox = (i, change) => setBoxes(prev => prev.map((b, j) => (j === i ? { ...b, ...change } : b)));

  const handleSubmit = (e) => {
    e.preventDefault();
    if (submittingRef.current || !rows.length) return;
    if (rows.length > MAX_ROWS) {
      toast.error(`One sale can hold up to ${MAX_ROWS} batches. Record the rest as another sale.`);
      return;
    }
    const result = figures();
    const platformName = platforms.find(p => p.id === formData.platform_id)?.name;
    const tracking = boxesForSave(boxes);
    const { note: _note, ...shared } = formData;
    const items = rows.map((r, i) => ({
      ...shared,
      ...result.parts[i],
      inventory_id: r.item.id,
      quantity: r.quantity,
      unit_price: r.unit_price.toFixed(2),
      ...tracking,
    }));
    const name = single ? single.name : `${lines.length} items`;
    const [path, payload] = items.length === 1 ? ['/api/sales', items[0]] : ['/api/sales/batch', { items }];
    const sent = JSON.stringify([path, payload]);
    const request_id = lastRequestRef.current?.sent === sent ? lastRequestRef.current.id : newRequestId();
    lastRequestRef.current = { sent, id: request_id };
    submittingRef.current = true;
    setSubmitting(true);
    const toastId = toast.loading('Recording sale...');
    apiFetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'include', body: JSON.stringify({ ...payload, request_id }) }).then(async (res) => {
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      return body;
    }).then((savedSale) => {
      // The next sale is a new request.
      lastRequestRef.current = null;
      // One product: its note is saved or cleared alongside (fire-and-forget).
      if (single) {
        const noteText = formData.note?.trim();
        if (noteText) upsertNote.mutate({ note: noteText });
        else if (noteData?.note) removeNote.mutate();
      }
      invalidate.all();
      toastWithUndo(single ? `Sale recorded for ${single.name}` : `Sale of ${lines.length} items recorded`, savedSale?.activity_id, invalidate.all, { id: toastId });
      setSaved({ name, single: !!single, platformName, ...result });
      toTop();
    }, (err) => toast.error(`Couldn't record the sale: ${err.message}`, { id: toastId }))
      .finally(() => {
        submittingRef.current = false;
        setSubmitting(false);
      });
  };

  const recordAnother = () => {
    setSaved(null);
    setLines([]);
    setBoxes([blankBox()]);
    setPanelOpen(false);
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
  const priced = f.saleTotal > 0;
  const profitText = priced ? formatSignedDollars(f.net) : '—';
  const profitTone = !priced ? 'text-gray-400' : f.net >= 0 ? 'pt-gain' : 'pt-loss';
  const inSale = new Set(lines.map(l => l.key));
  const showPanel = isWide || panelOpen;
  const units = lines.reduce((s, l) => s + qtyOf(l), 0);

  const list = (
    <SalePicker
      inventory={inventory}
      isLoading={isLoading}
      onAdd={(g) => addProduct(g)}
      inSale={inSale}
      searchQuery={searchQuery}
      onSearch={setSearchQuery}
    />
  );

  const panel = lines.length === 0 ? (
    <div className="card p-8 text-center">
      <ShoppingBag className="w-6 h-6 text-gray-500 mx-auto mb-3" aria-hidden="true" />
      <p className="text-sm font-medium text-gray-200">Nothing in this sale yet</p>
      <p className="text-sm text-gray-400 mt-1">Click the items you sold on the left. Each one you click is added here.</p>
    </div>
  ) : (
    <form onSubmit={handleSubmit} onInvalidCapture={focusFirstInvalid} data-show-extra={showExtra} className="space-y-4">
      <ul className="space-y-3" aria-label="Items in this sale">
        {lines.map(line => {
          const stock = inStock(line);
          const costs = line.batches.map(b => allocatedCost(b, 1));
          const lo = Math.min(...costs);
          const hi = Math.max(...costs);
          const qty = qtyOf(line);
          const setQty = (value) => updateLine(line.key, { quantity: value });
          const stores = [...new Set(line.batches.map(b => b.vendor?.name).filter(Boolean))].join(', ');
          return (
            <li key={line.key} id={`sale-line-${line.batches[0].id}`} className="card p-4 space-y-3 pt-form-in">
              <div className="flex items-start gap-3">
                <div className="min-w-0 flex-1">
                  <h2 className="text-[15px] font-semibold text-white leading-snug line-clamp-2 break-words">{line.name}</h2>
                  <p className="text-[13px] text-gray-400 mt-0.5 tabular-nums">
                    {stock} in stock · {lo === hi ? `$${formatMoney(lo)}` : `$${formatMoney(lo)}–$${formatMoney(hi)}`} cost each
                    {stores ? ` · ${stores}` : ''}
                  </p>
                  {line.batches.length > 1 && <p className="text-xs text-gray-500 mt-0.5">Units come out of the oldest batch first.</p>}
                  <ReturnWindowBadge item={line.batches[0]} className="mt-1.5" />
                </div>
                <button
                  type="button"
                  onClick={() => removeLine(line.key)}
                  aria-label={`Take ${line.name} off this sale`}
                  className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-white/10 text-gray-400 hover:text-white hover:bg-white/5 pointer-coarse:h-11 pointer-coarse:w-11 pointer-coarse:min-h-11 pointer-coarse:min-w-11"
                >
                  <X className="w-4 h-4" aria-hidden="true" />
                </button>
              </div>
              <div className="grid grid-cols-1 min-[360px]:grid-cols-2 gap-3">
                <Field label="Units" hint={`${stock} in stock`}>
                  <QtyStepper
                    label={`units of ${line.name}`}
                    value={line.quantity}
                    max={stock}
                    onStep={(d) => setQty(Math.min(stock, Math.max(1, qty + d)))}
                    onInput={e => setQty(e.target.value === '' ? '' : Math.min(stock, parseInt(e.target.value) || 1))}
                  />
                </Field>
                <Field label="Sold for (each) *" requiredText="Enter what each unit sold for." hint={priceOf(line) > 0 && qty > 1 ? `$${formatMoney(qty * priceOf(line))} for ${qty}` : undefined}>
                  <MoneyInput
                    name="unit_price"
                    ariaLabel={`Sold for (each), ${line.name}`}
                    value={line.unit_price}
                    onChange={(e) => updateLine(line.key, { unit_price: e.target.value })}
                    required
                    min="0"
                  />
                </Field>
              </div>
            </li>
          );
        })}
      </ul>

      <div className="card p-5 space-y-4">
        <SectionTitle icon={Globe}>Where it sold</SectionTitle>
        <SlideTabs
          label="Sold through"
          tabs={SALE_TABS}
          value={saleTab}
          onChange={(id) => { setSaleTab(id); updateFormData({ platform_id: '' }); }}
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
        <SectionTitle icon={DollarSign}>Fees and shipping</SectionTitle>
        <div className="grid grid-cols-1 min-[360px]:grid-cols-2 gap-4">
          <Field
            label="Platform Fee"
            hint={chosenPlatform?.fee_pct > 0 ? `Filled in at ${chosenPlatform.fee_pct}% for ${chosenPlatform.name}. You can change it.` : 'One fee for the whole sale.'}
          >
            <MoneyInput name="commission_fee" value={formData.commission_fee} onChange={handleChange} min="0" />
          </Field>
          <Field label="Shipping Label" hint="One label cost for the whole sale.">
            <MoneyInput name="sale_shipping" value={formData.sale_shipping} onChange={handleChange} min="0" />
          </Field>
          <Field label="Label Paid With" className="min-[360px]:col-span-2" hint="From payout: the platform took it out of what it paid you.">
            <select id="sale-label-card" name="sale_shipping_payment_method_id" value={formData.sale_shipping_payment_method_id} onChange={handleChange} className={`${inputCls()} appearance-none`}>
              <option value="">From payout</option>
              {paymentMethods.map(pm => <option key={pm.id} value={pm.id}>{pm.name}</option>)}
            </select>
          </Field>
        </div>
      </div>

      <div className="card p-5 space-y-3">
        <SectionTitle icon={Truck}>Tracking</SectionTitle>
        <p className="text-xs text-gray-400">Optional. Adding one marks the sale shipped. Shipped in more than one box? Add each box's number.</p>
        <ul className="space-y-2" aria-label="Tracking numbers">
          {boxes.map((box, i) => (
            <li key={box.key} className="space-y-2">
              <div className="flex items-center gap-2">
              <input
                type="text"
                value={box.number}
                onChange={(e) => setBox(i, { number: e.target.value })}
                aria-label={boxes.length > 1 ? `Tracking number, box ${i + 1}` : 'Tracking number'}
                placeholder={boxes.length > 1 ? `Box ${i + 1}` : 'e.g. 1Z999AA10123456784'}
                className={`${inputCls()} flex-1 min-w-0 tabular-nums`}
              />
              {boxes.length > 1 && (
                <button
                  type="button"
                  onClick={() => setBoxes(boxes.filter((_, j) => j !== i))}
                  aria-label={`Remove box ${i + 1}`}
                  className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-white/10 text-gray-400 hover:text-white hover:bg-white/5 pointer-coarse:h-11 pointer-coarse:w-11 pointer-coarse:min-h-11 pointer-coarse:min-w-11"
                >
                  <X className="w-4 h-4" aria-hidden="true" />
                </button>
              )}
              </div>
              {box.number.trim() && (
                <HandoffInput
                  value={box.handoff}
                  onChange={(handoff) => setBox(i, { handoff })}
                  boxLabel={boxes.length > 1 ? `box ${i + 1}` : ''}
                />
              )}
            </li>
          ))}
        </ul>
        {boxes.length < 21 && (
          <button type="button" onClick={() => setBoxes([...boxes, blankBox()])} className="page-btn page-btn-secondary page-btn-sm pt-press">
            <Plus className="w-4 h-4" aria-hidden="true" /> Add another box
          </button>
        )}
      </div>

      {isNarrow && (
        <button
          type="button"
          onClick={() => setShowExtra(open => !open)}
          aria-expanded={showExtra}
          className="page-btn page-btn-secondary pt-press w-full"
        >
          {showExtra ? (single ? 'Hide dates, tax and note' : 'Hide dates and tax') : (single ? 'Dates, tax and note' : 'Dates and tax')}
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

      {single && (
        <div className="phone-extra card p-5 space-y-4">
          <SectionTitle icon={StickyNote}>Product note</SectionTitle>
          <Field label="Note (shared by every item with this name)" hint={`${(formData.note || '').length}/2000`}>
            <textarea
              name="note"
              value={formData.note}
              onChange={handleChange}
              rows={3}
              maxLength={2000}
              placeholder="e.g. Check eBay comps before listing"
              className={`${inputCls()} resize-none`}
            />
          </Field>
        </div>
      )}

      <div className="card p-5 space-y-3 pt-summary">
        <SectionTitle icon={Receipt}>Sale summary</SectionTitle>
        <div className="space-y-2">
          <SumRow label={single ? `Sale (${f.qty} × $${formatMoney(priceOf(single))})` : `Sale (${lines.length} items, ${f.qty} units)`} value={`$${formatMoney(f.saleTotal)}`} />
          {f.fees > 0 && <SumRow label="Platform Fee" value={`-$${formatMoney(f.fees)}`} tone="minus" />}
          {f.shipping > 0 && <SumRow label="Shipping Label" value={`-$${formatMoney(f.shipping)}`} tone="minus" />}
          <SumRow label={`Cost of ${f.qty} ${f.qty === 1 ? 'unit' : 'units'} sold`} value={`-$${formatMoney(f.cost)}`} tone="minus" />
          {f.cashback > 0 && <SumRow label="Card cashback" value={`+$${formatMoney(f.cashback)}`} tone="plus" />}
        </div>
        <div className="border-t border-white/[0.06] pt-3">
          <p className="text-sm text-gray-400">Est. profit</p>
          <p className={`pt-summary-total mt-0.5 ${profitTone}`}>{priced ? <CountUp value={profitText} /> : '—'}</p>
          <p className="pt-field-hint">
            {!priced ? 'Enter what each item sold for to see the profit.'
              : f.cashback > 0 ? `Includes $${formatMoney(f.cashback)} card cashback · ${formatSignedDollars(f.gross)} before cashback`
                : 'No card cashback on this sale.'}
          </p>
        </div>
      </div>

      {/* The profit and Confirm stay in reach at the bottom */}
      <div className="sticky bottom-0 z-10 -mx-4 sm:-mx-6 lg:mx-0 flex items-center gap-3 border-t border-white/10 bg-[var(--dp-bg)] px-4 sm:px-6 lg:px-0 py-2">
        <div className="min-w-0">
          <p className="text-xs text-gray-400">Est. profit</p>
          <p className={`text-sm font-semibold tabular-nums ${profitTone}`}>{priced ? <CountUp value={profitText} /> : '—'}</p>
        </div>
        <button type="submit" disabled={submitting} className="page-btn page-btn-primary pt-press ml-auto">
          <Check className="w-4 h-4" aria-hidden="true" />
          Confirm Sale
        </button>
      </div>
    </form>
  );

  return (
    <div ref={scrollRef} className="h-full overflow-y-auto lg:overflow-hidden max-md:scroll-pb-24">
    <div className="pt-form w-full max-w-[1800px] mx-auto px-4 pt-6 sm:px-6 lg:px-8 lg:h-full lg:flex lg:flex-col">

      <div className="mb-5 lg:shrink-0">
        <h1 className="text-2xl font-bold text-white">Record Sale</h1>
        <p className="text-gray-400 text-sm mt-1">
          {saved ? 'Saved. Undo is on the message at the bottom for a few seconds.'
            : isWide ? 'Click each item you sold to add it to the sale on the right. Click it again to take it off.'
              : panelOpen ? 'Enter what each item sold for. The profit updates as you type.'
                : 'Tap each item you sold (tap again to take it off), then open the sale.'}
        </p>
      </div>

      {saved ? (
        <div className="pb-6">
          <SaveResult
            title="Sale recorded"
            detail={`${saved.single ? `${saved.qty} × ${saved.name}` : saved.name}${saved.platformName ? ` on ${saved.platformName}` : ''}`}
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
        </div>
      ) : isWide ? (
        // The list takes about two fifths of the width and the sale the rest.
        // Each scrolls on its own, with room between the list's scrollbar
        // and the sale.
        <div className="flex-1 min-h-0 grid grid-cols-[minmax(320px,2fr)_minmax(0,3fr)] gap-8 xl:gap-10">
          <section aria-label="Items in stock" className="min-h-0 overflow-y-auto pr-4 pb-6">{list}</section>
          <section aria-label="This sale" className="min-h-0 overflow-y-auto pr-4 pb-0">
            {lines.length > 0 && (
              <p className="mb-3 text-sm text-gray-400 tabular-nums">
                This sale: <span className="text-white font-semibold">{lines.length}</span> {lines.length === 1 ? 'item' : 'items'},{' '}
                <span className="text-white font-semibold">{units}</span> {units === 1 ? 'unit' : 'units'}
              </p>
            )}
            {panel}
            {lines.length === 0 && <div className="h-6" />}
          </section>
        </div>
      ) : showPanel ? (
        <div>
          <button type="button" onClick={() => { setPanelOpen(false); toTop(); }} className="page-btn page-btn-secondary page-btn-sm pt-press mb-4">
            <ArrowLeft className="w-4 h-4" aria-hidden="true" /> Add more items
          </button>
          {panel}
        </div>
      ) : (
        <div className="pb-6">
          {list}
          {lines.length > 0 && (
            <div className="sticky bottom-0 z-10 -mx-4 sm:-mx-6 mt-4 flex items-center gap-3 border-t border-white/10 bg-[var(--dp-bg)] px-4 sm:px-6 py-2" role="region" aria-label="This sale">
              <p className="min-w-0 text-sm text-gray-300 tabular-nums mr-auto" data-testid="sale-bar">
                Sale · <span className="text-white font-semibold">{lines.length}</span> {lines.length === 1 ? 'item' : 'items'}
              </p>
              <button type="button" onClick={() => { setPanelOpen(true); toTop(); }} className="page-btn page-btn-primary pt-press">
                Open sale
              </button>
            </div>
          )}
        </div>
      )}

    </div>
    </div>
  );
};

export default AddSale;
