// The record an automatic change touched, drawn like the Add Transaction form
// but read-only. Sections the change didn't touch are greyed out; in the
// section it did, each field it wrote is highlighted with what it was before.
import React from 'react';
import { BadgeDollarSign, MapPin, Package, ShoppingCart, StickyNote, Truck } from 'lucide-react';
import { PURCHASE_SECTIONS, SALE_SECTIONS, formatValue, writtenFields } from '../../utils/recordForm';

const ICONS = { product: Package, details: ShoppingCart, location: MapPin, sale: BadgeDollarSign, payment: Truck, notes: StickyNote };

function Field({ label, type, wide, value, change, isNew }) {
  const shown = formatValue(type, change ? change.after : value);
  const written = Boolean(change) || (isNew && shown != null);
  const before = change ? formatValue(type, change.before) : null;
  return (
    <div className={wide ? 'col-span-2' : ''}>
      <p className={`mb-1 text-xs font-medium ${written ? 'text-[var(--dp-accent-text)]' : 'text-gray-400'}`}>{label}</p>
      <div
        className={`flex rounded-lg border px-3 text-sm [overflow-wrap:anywhere] ${type === 'long' ? 'min-h-[40px] items-start whitespace-pre-line py-2' : 'min-h-[40px] items-center py-1.5'} ${written
          ? 'border-[color:var(--dp-accent-text)] bg-[var(--accent-bg)] font-semibold text-[var(--dp-text-primary)]'
          : 'border-[color:var(--dp-border)] bg-white/[0.02] text-gray-300'}`}
      >
        {shown ?? <span className="font-normal text-gray-600">—</span>}
      </div>
      {change && !isNew && (
        <p className="mt-0.5 text-[11px] text-gray-500">
          {before == null ? 'Was blank' : <>Was <span className="line-through decoration-gray-600">{before}</span></>}
        </p>
      )}
      {written && <span className="sr-only">(written by this change)</span>}
    </div>
  );
}

function Section({ section, values, changes, isNew }) {
  const Icon = ICONS[section.id];
  const touched = isNew || section.fields.some(([key]) => changes[key]);
  return (
    <section
      aria-label={`${section.title}${touched ? ', changed' : ', not changed'}`}
      className={`rounded-2xl border px-4 pb-4 pt-3.5 transition-opacity ${touched ? 'border-[color:var(--dp-border)] bg-[var(--dp-card-bg)]' : 'border-[color:var(--dp-border)] opacity-40'}`}
    >
      <h3 className="mb-3 flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-[var(--dp-text-primary)]">
        {Icon && <Icon size={14} aria-hidden="true" className={touched ? 'text-[var(--dp-accent-text)]' : 'text-gray-500'} />}
        {section.title}
        {touched && !isNew && <span className="ml-auto rounded-full bg-[var(--accent-bg)] px-2 py-0.5 text-[10px] normal-case tracking-normal text-[var(--dp-accent-text)]">Changed</span>}
      </h3>
      <div className="grid grid-cols-2 gap-x-3 gap-y-3">
        {section.fields.map(([key, label, type, wide]) => (
          <Field key={key} label={label} type={type} wide={wide} value={values?.[key]} change={changes[key]} isNew={isNew} />
        ))}
      </div>
    </section>
  );
}

export default function RecordForm({ entry }) {
  const written = writtenFields(entry);
  const record = entry.record || {};
  const isSale = Boolean(record.sale) || entry.record_type === 'sale' || Object.keys(written.sale).length > 0 || written.allNew === 'sale';
  const purchaseValues = { product_name: entry.detail?.product_name, ...record.purchase };
  const sections = isSale
    ? [{ section: PURCHASE_SECTIONS[0], values: purchaseValues, changes: written.purchase, isNew: false },
      ...SALE_SECTIONS.map((section) => ({ section, values: record.sale, changes: written.sale, isNew: written.allNew === 'sale' }))]
    : PURCHASE_SECTIONS.map((section) => ({ section, values: purchaseValues, changes: written.purchase, isNew: written.allNew === 'purchase' }));
  // The sections the change touched come first, so the phone shows them without scrolling.
  const touched = (s) => s.isNew || s.section.fields.some(([key]) => s.changes[key]);
  const ordered = [...sections.filter(touched), ...sections.filter((s) => !touched(s))];
  return (
    <div className="space-y-3">
      {ordered.map((s) => <Section key={s.section.id} {...s} />)}
    </div>
  );
}
