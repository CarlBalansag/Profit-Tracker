import React, { useEffect, useState } from 'react';
import { useInventory, useSales, useInvalidate, apiFetch } from '../hooks/useApi';
import { detectCarrier, carrierTrackingUrl } from '../utils/carrier';
import { toast } from 'sonner';
import { RefreshCw, ExternalLink, Save, ChevronRight, Pencil } from 'lucide-react';
import LoadError from '../components/UI/LoadError';
import ExtraBoxes from '../components/Sales/ExtraBoxes';
import { handoffNumber, handoffSteps } from '../utils/handoff';
import { NOT_TRACKABLE_MESSAGE } from '../utils/trackingStatus';
import ItemNameButton from '../components/UI/ItemNameButton';
import { useShownAccount } from '../hooks/useShownAccount';
import QuickStatusSelect from '../components/UI/QuickStatusSelect';
import GroupStatusChange from '../components/UI/GroupStatusChange';
import { normalizeTracking } from '../data/groupStatusChange';

// ─── Helpers ────────────────────────────────────────────────────────────────────
function timeAgo(iso) {
  if (!iso) return null;
  const diffMs = Date.now() - new Date(iso).getTime();
  const mins = Math.round(diffMs / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  return `${days}d ago`;
}

function formatEta(iso) {
  if (!iso) return null;
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

const STATUS_COLORS = {
  'Delivered': 'text-emerald-400',
  'Out for Delivery': 'text-sky-400',
  'In Transit': 'text-blue-400',
  'Pre-Transit': 'text-indigo-400',
  'Exception': 'text-red-400',
  'Unknown': 'text-gray-400',
};

// ─── Which records belong on this page ──────────────────────────────────────────
// Shipping is the tracking-number desk, not a ledger. A record belongs here only
// while it sits in the window where a tracking number is what it is waiting on:
//   inbound  PRE_ORDER / PURCHASED (no number yet) and INBOUND (number, in transit)
//   outbound AWAITING_SHIPMENT (no number yet) and OUTBOUND (number, in transit)
// Everything past that window (a received purchase, a paid sale), beside it (a
// DIRECT_LOCAL handoff, which never ships) or off it (any exception status) drops
// out, so a long-settled sale stops cluttering the list forever.
//
// A row with no stored receiving_status/workflow_status at all — the pre-workflow
// backfill gap — is excluded as well: there is no way to tell whether it is in a
// trackable window, and the Statuses page, not this one, is where a record's
// missing status gets resolved.
const INBOUND_RECEIVING_STATUSES = ['PRE_ORDER', 'PURCHASED', 'INBOUND'];
const OUTBOUND_WORKFLOW_STATUSES = ['AWAITING_SHIPMENT', 'OUTBOUND'];

// The store account a sold item was bought on (e.g. which Amazon account),
// worded like the Statuses page: "from Amazon · CBAmazon". Null without one,
// or when the store has only one account (shownAccount says which).
function storeAccountOf(sale, shownAccount) {
  const account = shownAccount(sale.inventory?.account?.name, sale.inventory?.vendor_id ?? sale.inventory?.vendor?.id);
  if (!account) return null;
  const store = sale.inventory?.vendor?.name;
  return store ? `from ${store} · ${account}` : `from ${account}`;
}

// The number and last check that say where a row's package is now: the second
// carrier's once it has the box, else the row's own.
const currentTracking = (row) => handoffSteps(row.sale)?.current
  ?? { number: row.trackingNumber, info: row.trackingInfo };

// ─── Status cell ────────────────────────────────────────────────────────────────
function TrackingStatusCell({ trackingNumber, trackingInfo }) {
  const carrier = trackingInfo?.carrier ?? detectCarrier(trackingNumber)?.label ?? null;
  const url = carrierTrackingUrl(carrier, trackingNumber);

  if (!trackingInfo) {
    return <span className="text-xs text-gray-600">Not checked yet</span>;
  }

  if (!trackingInfo.trackable) {
    return (
      <div className="flex items-center gap-2">
        <span className="text-xs text-gray-500">{NOT_TRACKABLE_MESSAGE[trackingInfo.reason] || 'Unavailable'}</span>
        {url && (
          <a href={url} target="_blank" rel="noreferrer" className="flex items-center gap-1 text-xs text-indigo-400 hover:text-indigo-300">
            Open on {carrier} <ExternalLink className="w-3 h-3" />
          </a>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col">
      <span className={`text-xs font-semibold ${STATUS_COLORS[trackingInfo.status] || 'text-gray-300'}`}>{trackingInfo.status}</span>
      {trackingInfo.estimatedDelivery && trackingInfo.status !== 'Delivered' && (
        <span className="text-[11px] text-gray-500">Est. arrival {formatEta(trackingInfo.estimatedDelivery)}</span>
      )}
      <span className="text-[11px] text-gray-600">checked {timeAgo(trackingInfo.checkedAt)}</span>
    </div>
  );
}

// ─── Inline field label shown only in the stacked mobile card layout ─────────────
function CellLabel({ children }) {
  return <span className="md:hidden text-[11px] uppercase font-semibold text-gray-500 tracking-wider mr-2">{children}</span>;
}

// The Item cell's second line. Outbound rows show the store account the item
// was bought on ("from Amazon · CBAmazon"), since where it goes has its own
// Sent to column; inbound rows show the store it comes from.
function ItemSubline({ row, showSentTo }) {
  if (!showSentTo) return <p className="text-xs text-gray-500 line-clamp-2 break-words">{row.counterpart}{row.storeAccount && <span data-store-account>{` · ${row.storeAccount}`}</span>}</p>;
  if (!row.storeAccount) return null;
  return <p data-store-account className="text-xs text-gray-500 line-clamp-2 break-words">{row.storeAccount}</p>;
}

// Where an outbound package is going: the sale's platform (eBay, a cash-out)
// or, for a direct sale, the buyer. Blank when the sale names neither.
function SentToCell({ sentTo }) {
  return (
    <td className={`${sentTo ? 'block' : 'hidden'} md:table-cell px-4 py-2 md:py-3`}>
      <CellLabel>Sent to</CellLabel>
      {sentTo && <span className="text-xs text-gray-300 break-words">{sentTo}</span>}
    </td>
  );
}

// Shared responsive classes: a bordered card block below md, a plain table row at md+.
const ROW_CLASS = 'block md:table-row mb-3 last:mb-0 md:mb-0 rounded-xl md:rounded-none border border-white/10 md:border-0 md:border-b md:border-white/5 overflow-hidden hover:bg-white/2 transition-colors';
const CELL_FIRST = 'block md:table-cell px-4 pt-3 md:py-3';
const CELL_MID = 'block md:table-cell px-4 py-2 md:py-3';
const CELL_LAST = 'block md:table-cell px-4 pb-3 md:py-3 md:text-right';

// The tracking-number input and its Save button, shared by the "Needs Tracking #"
// row (first-time add) and the Tracked row's inline correction so the two look and
// behave identically.
const TRACKING_INPUT = 'flex-1 min-w-0 bg-[#0d0d18] border border-white/10 rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-indigo-500/50';
const TRACKING_SAVE = 'flex items-center justify-center gap-1.5 px-3 h-7 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-medium transition-colors shrink-0';
const TRACKING_FORM = 'flex flex-col sm:flex-row items-stretch sm:items-center gap-2 mt-1 md:mt-0 md:max-w-sm';

// ─── One row in the "Tracked" view ───────────────────────────────────────────────
// The tracking number is editable in place: a wrong number is otherwise permanent
// here, since the only other entry point (the "Needs Tracking #" tab) is gone the
// moment a number exists. The save is the ordinary PUT /api/{inventory,sales}/:id
// the Needs tab already uses -- both routes exempt *replacing* an existing number
// from the add-tracking status gate on purpose, so no new endpoint is involved.
//
// A GroupedTrackedRow's collapsed header deliberately has no edit control:
// changing a shared number means rewriting every member of the package in one
// go, which needs backend support that does not exist yet. An expanded
// member, though, is a full TrackedRow (below) and gets the real edit
// control -- correcting one item's number there is an ordinary single-record
// edit, and if the result no longer matches its siblings it correctly leaves
// the group on the next render instead of being held together artificially.
function TrackedRow({ row, onCheck, checking, checkDisabled, onSave, saving, inPackage = false, showSentTo = false, onCheckBox, checkingBoxes }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(row.trackingNumber || '');
  const chip = detectCarrier(row.trackingNumber);
  const url = carrierTrackingUrl(chip?.label, row.trackingNumber);
  const current = currentTracking(row);

  const startEdit = () => { setValue(row.trackingNumber || ''); setEditing(true); };
  // Cancel throws the draft away: the row goes back to showing the stored number
  // exactly as it was, with nothing sent.
  const cancelEdit = () => { setValue(row.trackingNumber || ''); setEditing(false); };
  // Only a successful save closes the editor, so a failed one keeps the typed
  // value around to retry instead of silently discarding it.
  const submitEdit = async () => {
    const saved = await onSave(row.id, value);
    if (saved) setEditing(false);
  };

  return (
    <tr className={ROW_CLASS}>
      <td className={CELL_FIRST}>
        <p className="text-sm font-medium text-gray-100 md:truncate md:max-w-40 2xl:max-w-60"><ItemNameButton inventoryId={row.inventoryId} saleId={row.saleId} lines="md">{row.product}</ItemNameButton></p>
        <ItemSubline row={row} showSentTo={showSentTo} />
      </td>
      <td className={CELL_MID}>
        <CellLabel>Tracking #</CellLabel>
        {editing ? (
          <div className={TRACKING_FORM}>
            <input
              type="text"
              aria-label="Tracking number"
              value={value}
              onChange={e => setValue(e.target.value)}
              placeholder="Enter tracking number…"
              className={TRACKING_INPUT}
            />
            <div className="flex items-center gap-2 shrink-0">
              <button
                onClick={submitEdit}
                /* An empty value is not a removal: clearing tracking entirely is a
                   separate feature, so this only ever replaces one number with
                   another -- same rule the Needs Tracking # row applies. */
                disabled={saving || !value.trim()}
                className={TRACKING_SAVE}
              >
                <Save className="w-3.5 h-3.5" /> Save
              </button>
              <button
                type="button"
                onClick={cancelEdit}
                disabled={saving}
                className="px-2 h-7 rounded-lg border border-white/10 text-xs font-medium text-gray-300 hover:bg-white/5 disabled:opacity-50 transition-colors shrink-0"
              >
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <>
            {chip && (
              <button
                type="button"
                title={`Copy: ${row.trackingNumber}`}
                onClick={() => { navigator.clipboard.writeText(row.trackingNumber); toast.success('Tracking number copied'); }}
                className={`px-2 py-0.5 rounded text-[11px] font-bold tracking-wider border cursor-pointer hover:opacity-80 transition-opacity ${chip.color}`}
              >
                {chip.label}
              </button>
            )}
            <div className="flex items-start gap-1 mt-1">
              <p className="text-xs text-gray-400 tabular-nums break-all">{row.trackingNumber}</p>
              <button
                type="button"
                aria-label="Edit tracking number"
                title="Edit tracking number"
                onClick={startEdit}
                className="p-1 -mt-0.5 rounded hover:bg-white/10 text-gray-500 hover:text-white transition-colors shrink-0"
              >
                <Pencil className="w-3 h-3" />
              </button>
            </div>
            {/* Under a shared-number summary the boxes show once, up there. */}
            {row.sale && !inPackage && (
              <ExtraBoxes
                sale={row.sale}
                onCheckBox={onCheckBox && (n => onCheckBox(row.id, n))}
                checkingBox={checkingBoxes?.get(row.id) ?? null}
                checkDisabled={checkDisabled}
              />
            )}
          </>
        )}
      </td>
      {showSentTo && <SentToCell sentTo={row.sentTo} />}
      <td className={CELL_MID}>
        <CellLabel>Status</CellLabel>
        <TrackingStatusCell trackingNumber={current.number} trackingInfo={current.info} />
      </td>
      <td className={CELL_LAST}>
        <div className="flex items-center md:justify-end gap-2">
          <button
            onClick={() => onCheck(row.id)}
            disabled={checking || checkDisabled}
            title={checkDisabled ? 'Tracking check limit reached — try again later' : undefined}
            className="flex items-center gap-1.5 px-3 h-7 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-medium transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${checking ? 'animate-spin' : ''}`} />
            {checking ? 'Checking…' : 'Check Status'}
          </button>
          {url && (
            <a href={url} target="_blank" rel="noreferrer" className="p-1.5 rounded-lg hover:bg-white/10 text-gray-500 hover:text-white transition-colors" title={`View on ${chip.label}.com`}>
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          )}
        </div>
        {/* This item's own status, the same dropdown a Statuses card has. */}
        {row.record && (
          <QuickStatusSelect record={row.record} kind={row.kind} className="mt-2 md:ml-auto md:max-w-56" />
        )}
      </td>
    </tr>
  );
}

// ─── Group rows that share a tracking number (same physical package) ─────────────
function groupByTracking(rows) {
  const order = [];
  const map = new Map();
  for (const row of rows) {
    // Same number typed differently (case, spaces) is the same package.
    const key = normalizeTracking(row.trackingNumber);
    if (!map.has(key)) { map.set(key, []); order.push(key); }
    map.get(key).push(row);
  }
  return order.map(key => map.get(key));
}

// ─── A collapsible row for multiple entries sharing one tracking number ──────────
function GroupedTrackedRow({ items, onCheck, checkingIds, checkDisabled, onSave, savingId, showSentTo = false, onCheckBox, checkingBoxes }) {
  const [expanded, setExpanded] = useState(false);
  const first = items[0];
  const chip = detectCarrier(first.trackingNumber);
  const url = carrierTrackingUrl(chip?.label, first.trackingNumber);
  // The item that carries the box's second number, when one does.
  const boxRow = items.find(r => r.sale && handoffNumber(r.sale)) || first;
  const current = currentTracking(boxRow);
  const combinedQty = items.reduce((sum, r) => sum + (Number(r.qty) || 0), 0);
  const sameProduct = items.every(r => r.product === first.product);
  // Items of one sale (or sold to the same place) say where they went.
  const samePlace = items.every(r => r.counterpart === first.counterpart);
  const label = sameProduct ? first.product : `${items.length} items${first.sale && samePlace && first.counterpart !== '—' ? ` to ${first.counterpart}` : ''}`;
  const names = [...new Set(items.map(r => r.product))];
  const contents = names.length > 1 ? `${names.slice(0, 2).join(', ')}${names.length > 2 ? ` + ${names.length - 2} more` : ''}` : null;
  const anyChecking = items.some(r => checkingIds.has(r.id));
  const places = [...new Set(items.map(r => r.sentTo).filter(Boolean))];
  const accounts = [...new Set(items.map(r => r.storeAccount))];
  const sharedAccount = accounts.length === 1 ? accounts[0] : null;

  return (
    <>
      <tr className={`${ROW_CLASS} cursor-pointer`} onClick={() => setExpanded(e => !e)}>
        <td className={CELL_FIRST}>
          <div className="flex items-center gap-2">
            <button
              type="button"
              aria-expanded={expanded}
              aria-label={`${expanded ? 'Hide' : 'Show'} entries for ${label}`}
              onClick={(e) => { e.stopPropagation(); setExpanded(v => !v); }}
              className="-m-1 p-1 rounded shrink-0"
            >
              <ChevronRight className={`w-3.5 h-3.5 text-gray-500 transition-transform ${expanded ? 'rotate-90' : ''}`} />
            </button>
            <div>
              <p className="text-sm font-medium text-gray-100 md:truncate md:max-w-40 2xl:max-w-60">{label}</p>
              {contents && <p className="text-xs text-gray-400 md:truncate md:max-w-40 2xl:max-w-60">{contents}</p>}
              <p className="text-xs text-gray-500">{sameProduct ? `${items.length} entries` : `${items.length} items`}{combinedQty ? ` · ${combinedQty} units` : ''}</p>
              {showSentTo && sharedAccount && <p data-store-account className="text-xs text-gray-500 line-clamp-2 break-words">{sharedAccount}</p>}
            </div>
          </div>
        </td>
        <td className={CELL_MID}>
          <CellLabel>Tracking #</CellLabel>
          {chip && (
            <button
              type="button"
              title={`Copy: ${first.trackingNumber}`}
              onClick={e => { e.stopPropagation(); navigator.clipboard.writeText(first.trackingNumber); toast.success('Tracking number copied'); }}
              className={`px-2 py-0.5 rounded text-[11px] font-bold tracking-wider border cursor-pointer hover:opacity-80 transition-opacity ${chip.color}`}
            >
              {chip.label}
            </button>
          )}
          <p className="text-xs text-gray-400 mt-1 tabular-nums break-all">{first.trackingNumber}</p>
          {boxRow.sale && (
            <ExtraBoxes
              sale={boxRow.sale}
              onCheckBox={onCheckBox && (n => onCheckBox(boxRow.id, n))}
              checkingBox={checkingBoxes?.get(boxRow.id) ?? null}
              checkDisabled={checkDisabled}
            />
          )}
        </td>
        {showSentTo && <SentToCell sentTo={places.join(', ')} />}
        <td className={CELL_MID}>
          <CellLabel>Status</CellLabel>
          <TrackingStatusCell trackingNumber={current.number} trackingInfo={current.info} />
        </td>
        <td className={CELL_LAST}>
          <div className="flex items-center md:justify-end gap-2" onClick={e => e.stopPropagation()}>
            <button
              onClick={() => onCheck(items.map(i => i.id))}
              disabled={anyChecking || checkDisabled}
              title={checkDisabled ? 'Tracking check limit reached — try again later' : undefined}
              className="flex items-center gap-1.5 px-3 h-7 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-medium transition-colors"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${anyChecking ? 'animate-spin' : ''}`} />
              {anyChecking ? 'Checking…' : 'Check Status'}
            </button>
            {url && (
              <a href={url} target="_blank" rel="noreferrer" className="p-1.5 rounded-lg hover:bg-white/10 text-gray-500 hover:text-white transition-colors" title={`View on ${chip.label}.com`}>
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            )}
          </div>
          {/* Every item in this package to one status at once. Each item still
              has its own dropdown once the package is opened. */}
          {first.record && items.every(i => i.kind === first.kind && i.record) && (
            <GroupStatusChange
              records={items.map(i => i.record)}
              kind={first.kind}
              trackingNumber={first.trackingNumber}
              className="mt-2 md:ml-auto md:max-w-56"
            />
          )}
        </td>
      </tr>
      {/* Each member is the exact same TrackedRow a standalone tracked item
          gets -- same Check Status, same edit-the-tracking-number pencil --
          just revealed under the shared-number summary above. Editing one
          member's number here is a normal single-record edit: if the new
          value no longer matches its siblings, it correctly leaves the group
          on the next render instead of being force-kept together. */}
      {expanded && items.map(item => (
        <TrackedRow
          key={item.id}
          row={item}
          onCheck={onCheck}
          checking={checkingIds.has(item.id)}
          checkDisabled={checkDisabled}
          onSave={onSave}
          saving={savingId === item.id}
          inPackage
          showSentTo={showSentTo}
        />
      ))}
    </>
  );
}

// ─── One row in the "Needs Tracking #" view ──────────────────────────────────────
function UntrackedRow({ row, onSave, saving }) {
  const [value, setValue] = useState('');
  return (
    <tr className={ROW_CLASS}>
      <td className={CELL_FIRST}>
        <p className="text-sm font-medium text-gray-100 md:truncate md:max-w-40 2xl:max-w-60"><ItemNameButton inventoryId={row.inventoryId} saleId={row.saleId} lines="md">{row.product}</ItemNameButton></p>
        {row.saleId ? (
          <>
            <p className="text-xs text-gray-500">{row.counterpart}</p>
            {row.storeAccount && <p data-store-account className="text-xs text-gray-500 line-clamp-2 break-words">{row.storeAccount}</p>}
          </>
        ) : (
          <p className="text-xs text-gray-500 line-clamp-2 break-words">{row.counterpart}{row.storeAccount && <span data-store-account>{` · ${row.storeAccount}`}</span>}</p>
        )}
        {row.shipped && <p className="text-xs text-gray-400">Shipped. Add the tracking number when you have it.</p>}
      </td>
      <td className={CELL_MID}>
        <CellLabel>Date</CellLabel>
        <span className="text-xs text-gray-400">{row.date ? new Date(row.date).toLocaleDateString() : '—'}</span>
      </td>
      <td className="block md:table-cell px-4 pb-3 md:py-3" colSpan={2}>
        <CellLabel>Add Tracking #</CellLabel>
        <div className={TRACKING_FORM}>
          <input
            type="text"
            value={value}
            onChange={e => setValue(e.target.value)}
            placeholder="Enter tracking number…"
            className={TRACKING_INPUT}
          />
          <button
            onClick={() => onSave(row.id, value)}
            disabled={saving || !value.trim()}
            className={TRACKING_SAVE}
          >
            <Save className="w-3.5 h-3.5" /> Save
          </button>
        </div>
      </td>
    </tr>
  );
}

// ─── One Inbound/Outbound section ────────────────────────────────────────────────
function ShippingSection({ title, subtitle, rows, onSave, onCheck, checkingIds, savingId, checkDisabled, showSentTo = false, onCheckBox, checkingBoxes }) {
  const [view, setView] = useState('tracked');
  const tracked = rows.filter(r => r.trackingNumber);
  const untracked = rows.filter(r => !r.trackingNumber);
  const current = view === 'tracked' ? tracked : untracked;
  const trackedGroups = view === 'tracked' ? groupByTracking(tracked) : [];

  return (
    <div className="card bg-[#0f1115] rounded-xl border border-white/6">
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-4 border-b border-white/6">
        <div>
          <h2 className="text-base font-semibold text-white">{title}</h2>
          <p className="text-xs text-gray-500 mt-0.5">{subtitle}</p>
        </div>
        <div className="flex gap-1 p-1 rounded-xl bg-[#111318] border border-white/5">
          {[
            { key: 'tracked', label: 'Tracked', count: tracked.length },
            { key: 'needs', label: 'Needs Tracking #', count: untracked.length },
          ].map(({ key, label, count }) => (
            <button
              key={key}
              onClick={() => setView(key)}
              className={`flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
                view === key
                  ? 'text-white bg-white/8 border border-white/10 shadow-sm'
                  : 'text-gray-400 hover:text-gray-200 border border-transparent hover:bg-white/5'
              }`}
            >
              {label}
              <span className={`text-[11px] px-1.5 py-0.5 rounded-full font-semibold ${
                view === key ? 'bg-white/10 text-white' : 'bg-white/5 text-gray-500'
              }`}>{count}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="overflow-x-auto px-3 py-3 md:p-0">
        <table className="w-full text-left block md:table">
          <thead className="hidden md:table-header-group">
            <tr className="text-[11px] uppercase font-semibold text-gray-500 tracking-widest">
              <th className="px-4 py-2.5">Item</th>
              {view === 'tracked' ? (
                <>
                  <th className="px-4 py-2.5">Tracking #</th>
                  {showSentTo && <th className="px-4 py-2.5">Sent to</th>}
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5 text-right">Actions</th>
                </>
              ) : (
                <>
                  <th className="px-4 py-2.5">Date</th>
                  <th className="px-4 py-2.5" colSpan={2}>Add Tracking #</th>
                </>
              )}
            </tr>
          </thead>
          <tbody className="block md:table-row-group">
            {current.length === 0 && (
              <tr>
                <td colSpan={view === 'tracked' && showSentTo ? 5 : 4} className="block md:table-cell px-4 py-8 text-center text-sm text-gray-500">
                  {view === 'tracked' ? 'Nothing in transit right now.' : 'Nothing is waiting on a tracking number.'}
                </td>
              </tr>
            )}
            {view === 'tracked'
              ? trackedGroups.map(items => items.length === 1
                  ? <TrackedRow key={items[0].id} row={items[0]} onCheck={onCheck} checking={checkingIds.has(items[0].id)} checkDisabled={checkDisabled} onSave={onSave} saving={savingId === items[0].id} showSentTo={showSentTo} onCheckBox={onCheckBox} checkingBoxes={checkingBoxes} />
                  : <GroupedTrackedRow key={items[0].trackingNumber} items={items} onCheck={onCheck} checkingIds={checkingIds} checkDisabled={checkDisabled} onSave={onSave} savingId={savingId} showSentTo={showSentTo} onCheckBox={onCheckBox} checkingBoxes={checkingBoxes} />)
              : current.map(row => <UntrackedRow key={row.id} row={row} onSave={onSave} saving={savingId === row.id} />)}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ─── Page ─────────────────────────────────────────────────────────────────────────
export default function Shipping() {
  const { data: inventory = [], isLoading: loadingInventory, isLoadingError: inventoryFailed, refetch: refetchInventory } = useInventory();
  const { data: sales = [], isLoading: loadingSales, isLoadingError: salesFailed, refetch: refetchSales } = useSales();
  const invalidate = useInvalidate();
  const shownAccount = useShownAccount();
  const [checkingIds, setCheckingIds] = useState(() => new Set());
  // Extra boxes being checked on their own: sale id -> box number.
  const [checkingBoxes, setCheckingBoxes] = useState(() => new Map());
  const [savingId, setSavingId] = useState(null);
  const [rateLimit, setRateLimit] = useState(null); // { remaining, resetAt } | null

  // Once the limit is hit, automatically re-enable checks when the window resets.
  useEffect(() => {
    if (!rateLimit || rateLimit.remaining > 0) return;
    const ms = new Date(rateLimit.resetAt).getTime() - Date.now();
    if (ms <= 0) { setRateLimit(null); return; }
    const timer = setTimeout(() => setRateLimit(null), ms);
    return () => clearTimeout(timer);
  }, [rateLimit]);

  const rateLimited = Boolean(rateLimit && rateLimit.remaining <= 0);
  const rateLimitMinutes = rateLimited ? Math.max(1, Math.ceil((new Date(rateLimit.resetAt).getTime() - Date.now()) / 60000)) : null;

  // Scoped before the tracked/untracked split below, so that split only ever
  // operates inside the window above. qty_on_hand > 0 excludes a purchase
  // that sold out before ever being marked received (recorded via the
  // Transactions page, not this page) -- its receiving_status never leaves
  // PRE_ORDER/PURCHASED/INBOUND, but there's nothing left to receive, and its
  // story is already told by the sale that consumed it (same rule the
  // Statuses board applies to its own Incoming column).
  const inboundRows = inventory.filter(inv => INBOUND_RECEIVING_STATUSES.includes(inv.receiving_status)
    && Number(inv.qty_on_hand) > 0).map(inv => ({
    id: inv.id,
    inventoryId: inv.id,
    product: inv.product_name,
    counterpart: inv.vendor?.name || 'Direct',
    // Which login at that store, when it has more than one (shown after the store).
    storeAccount: shownAccount(inv.account?.name, inv.vendor_id),
    date: inv.purchase_date,
    qty: inv.qty_purchased,
    trackingNumber: inv.tracking_number || null,
    trackingInfo: inv.tracking_info || null,
    // Shipped (the store said so) but the number isn't known yet.
    shipped: inv.receiving_status === 'INBOUND',
    kind: 'inventory',
    record: inv,
  }));

  const outboundRows = sales.filter(sale => OUTBOUND_WORKFLOW_STATUSES.includes(sale.workflow_status)).map(sale => ({
    id: sale.id,
    inventoryId: sale.inventory_id || sale.inventory?.id || null,
    saleId: sale.id,
    product: sale.inventory?.product_name || 'Item',
    counterpart: sale.platform?.name || sale.buyer?.name || '—',
    sentTo: sale.platform?.name || sale.buyer?.name || null,
    storeAccount: storeAccountOf(sale, shownAccount),
    date: sale.sale_date,
    qty: sale.quantity,
    trackingNumber: sale.tracking_number || null,
    trackingInfo: sale.tracking_info || null,
    // For the boxes beyond the first, when it shipped in more than one.
    sale,
    kind: 'sale',
    record: sale,
  }));

  // Returns true only when the write landed. The Tracked row's inline editor uses
  // that to decide whether to close (a failed save keeps the typed value so it can
  // simply be retried); the Needs Tracking # row ignores it, exactly as before.
  const saveTracking = async (endpoint, id, invalidateFn, trackingNumber) => {
    setSavingId(id);
    try {
      const res = await apiFetch(`${endpoint}/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tracking_number: trackingNumber.trim() }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      invalidateFn();
      // Not a react-query mutation, so the To-Do badges are refreshed here.
      invalidate.todos();
      toast.success('Tracking number saved');
      return true;
    } catch (err) {
      toast.error('Failed to save tracking number: ' + err.message);
      return false;
    } finally {
      setSavingId(null);
    }
  };

  const checkTrackingOne = async (endpoint, id, box) => {
    if (box) setCheckingBoxes(prev => new Map(prev).set(id, box));
    else setCheckingIds(prev => new Set(prev).add(id));
    try {
      const res = await apiFetch(`${endpoint}/${id}/track`, box
        ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ box }) }
        : { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (res.status === 429) {
        setRateLimit({ remaining: 0, resetAt: new Date(Date.now() + (data.retryAfterSeconds || 3600) * 1000).toISOString() });
        toast.error(data.error || 'Too many tracking checks. Please try again later.');
        return false; // stop checking further ids in this batch
      }
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      if (data.rate_limit) setRateLimit(data.rate_limit);
      return true;
    } catch (err) {
      toast.error('Failed to check status: ' + err.message);
      return true; // already surfaced — keep going for the rest of the group
    } finally {
      if (box) setCheckingBoxes(prev => { const next = new Map(prev); next.delete(id); return next; });
      else setCheckingIds(prev => { const next = new Set(prev); next.delete(id); return next; });
    }
  };

  // One extra box of a sale, checked on its own.
  const checkBox = async (saleId, box) => {
    await checkTrackingOne('/api/sales', saleId, box);
    invalidate.sales();
  };

  // Accepts either a single record id or an array (a group sharing one
  // tracking number checks every member, since they're the same package).
  const checkTracking = async (endpoint, idOrIds, invalidateFn) => {
    const ids = Array.isArray(idOrIds) ? idOrIds : [idOrIds];
    for (const id of ids) {
      const shouldContinue = await checkTrackingOne(endpoint, id);
      if (!shouldContinue) break;
    }
    invalidateFn();
    // A check can move the record to Delivered, which can finish a To-Do.
    invalidate.todos();
  };

  if (inventoryFailed || salesFailed) {
    return (
      <LoadError
        title="Shipping"
        what="your shipments"
        onRetry={() => {
          if (inventoryFailed) refetchInventory();
          if (salesFailed) refetchSales();
        }}
      />
    );
  }

  return (
    <div className="space-y-5 animate-in fade-in duration-300 h-full overflow-auto px-4 py-6 sm:px-6">
      <div>
        <h1 className="text-2xl font-bold text-white">Shipping</h1>
        <p className="text-sm text-gray-400 mt-1">Track packages coming in from vendors and going out to buyers.</p>
      </div>

      {rateLimited && (
        <div className="px-4 py-2.5 rounded-lg bg-amber-500/10 border border-amber-500/20 text-amber-400 text-xs font-medium">
          Tracking check limit reached — try again in {rateLimitMinutes}m.
        </div>
      )}

      {(loadingInventory || loadingSales) ? (
        <div className="flex items-center justify-center py-16 text-sm text-gray-500">Loading…</div>
      ) : (
        <div className="grid grid-cols-1 2xl:grid-cols-2 gap-5 items-start">
          <ShippingSection
            title="Inbound Shipping"
            subtitle="Purchases on their way to you — they leave this list once received"
            rows={inboundRows}
            onCheck={idOrIds => checkTracking('/api/inventory', idOrIds, invalidate.inventory)}
            onSave={(id, trackingNumber) => saveTracking('/api/inventory', id, invalidate.inventory, trackingNumber)}
            checkingIds={checkingIds}
            savingId={savingId}
            checkDisabled={rateLimited}
          />
          <ShippingSection
            title="Outbound Shipping"
            subtitle="Sales on their way to the buyer — they leave this list once delivered"
            rows={outboundRows}
            onCheck={idOrIds => checkTracking('/api/sales', idOrIds, invalidate.sales)}
            onSave={(id, trackingNumber) => saveTracking('/api/sales', id, invalidate.sales, trackingNumber)}
            checkingIds={checkingIds}
            savingId={savingId}
            checkDisabled={rateLimited}
            showSentTo
            onCheckBox={checkBox}
            checkingBoxes={checkingBoxes}
          />
        </div>
      )}
    </div>
  );
}
