import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { X, Eye, EyeOff, ChevronUp, ChevronDown, Info, Plus, Minus } from 'lucide-react';
import { toast } from 'sonner';
import { useModalKeyboard } from '../hooks/useModalKeyboard';
import {
  STAT_CARD_REGISTRY,
  PIPELINE_CARD_REGISTRY,
  CHART_SERIES_REGISTRY,
  DASHBOARD_SECTION_REGISTRY,
  RECENT_SALES_COLUMN_REGISTRY,
  DEFAULT_DASHBOARD_SETTINGS,
  PIPELINE_STEPS,
  PIPELINE_EMPTY_STEP_OPTIONS,
  RECENT_SALES_ROW_OPTIONS,
  RECENT_SALES_SHOW_OPTIONS,
} from '../data/dashboardRegistry';
import { displayLabel } from '../data/statusWorkflow';

const DATE_OPTIONS = ['7 Days', '30 Days', 'YTD', 'All Time'];
const GLASS_METRIC_OPTIONS = [
  { id: 'items', label: 'Items' },
  { id: 'margin', label: 'Margin' },
  { id: 'avgCost', label: 'Avg Cost' },
  { id: 'roi', label: 'ROI' },
  { id: 'revenue', label: 'Revenue' },
  { id: 'cashback', label: 'Cashback' },
  { id: 'sold', label: 'Sold' },
  { id: 'tax', label: 'Tax' },
  { id: 'inventory', label: 'Inventory' },
  { id: 'qty', label: 'Qty' },
  { id: 'avgSale', label: 'Avg Sale' },
  { id: 'netProfit', label: 'Net Profit' },
];
const DEFAULT_GLASS_METRIC_PANEL = ['items', 'margin', 'avgCost', 'roi'];
const GLASS_BASE_LAYOUT_ITEMS = ['statCards', 'radarGraph', 'trendChart', 'paymentMethods', 'recentSales'];
const GLASS_LAYOUT_LABELS = {
  statCards: 'Summary Cards',
  radarGraph: 'Radar Graph',
  trendChart: 'Middle Graph',
  paymentMethods: 'Payment Methods',
  recentSales: 'Recent Sales',
};

function normalizeGlassLayoutOrder(glass = {}) {
  const count = Math.max(1, Math.min(4, glass.metricPanelCount || 1));
  const metricIds = Array.from({ length: count }, (_, index) => `metric-${index}`);
  const valid = new Set([...GLASS_BASE_LAYOUT_ITEMS, ...metricIds]);
  const existing = (glass.layoutOrder || [])
    .map(id => id === 'pipeline' ? 'radarGraph' : id)
    .filter(id => valid.has(id));
  return [...existing, ...[...valid].filter(id => !existing.includes(id))];
}

function FormulaPopup({ formula = [], label, description, onClose }) {
  const ref = useModalKeyboard(true, onClose);
  const calculation = formula.join(' ');

  useEffect(() => {
    function handler(e) {
      if (ref.current && !ref.current.contains(e.target)) onClose();
    }
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [onClose, ref]);

  return (
    <div
      ref={ref}
      className="absolute right-8 top-1/2 z-10 w-64 -translate-y-1/2 rounded-xl border border-[color:var(--dp-border)] bg-[var(--dp-card-bg)] p-4 dp-elevated"
    >
      <p className="text-xs font-semibold uppercase tracking-wider text-[var(--dp-accent)]">{label}</p>
      <div className="mt-3 space-y-3">
        {formula.length > 0 && (
          <div>
            <p className="text-[11px] font-bold uppercase tracking-wider text-[var(--dp-text-label)]">Calculation</p>
            <p className="mt-1 text-xs font-semibold leading-relaxed text-[var(--dp-text-primary)]">{calculation}</p>
          </div>
        )}
        <div>
          <p className="text-[11px] font-bold uppercase tracking-wider text-[var(--dp-text-label)]">What It Means</p>
          <p className="mt-1 text-xs leading-relaxed text-[var(--dp-text-primary)]">{description || `${label} is available in the selected dashboard view.`}</p>
        </div>
      </div>
      <ul className="hidden" aria-hidden="true">
        {formula.map((line, i) => (
          <li key={i} className="flex items-start gap-1.5">
            <span className="mt-px text-[11px] text-[var(--dp-accent-text)]">›</span>
            <span className="text-[11px] leading-relaxed text-[var(--dp-text-primary)]">{line}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

// Paid is called Completed on the pipeline.
const stepLabel = (step) => (step === 'PAID' ? 'Completed' : displayLabel(step));

// A row of choices, one picked. Wraps on a narrow screen.
function Choice({ label, options, value, onChange }) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-1.5">
      {options.map(([optionValue, optionLabel]) => (
        <button
          key={optionValue}
          type="button"
          aria-pressed={value === optionValue}
          onClick={() => onChange(optionValue)}
          className={`min-h-8 rounded-full border px-3 text-[12px] font-medium transition-colors ${
            value === optionValue
              ? 'border-[color:var(--dp-accent)] bg-[var(--dp-accent-bg)] text-[var(--dp-accent-text)]'
              : 'border-[color:var(--dp-border)] text-[var(--dp-text-secondary)] hover:bg-[var(--dp-hover-bg)] hover:text-[var(--dp-text-primary)]'
          }`}
        >
          {optionLabel}
        </button>
      ))}
    </div>
  );
}

// Show / hide eye button.
function EyeToggle({ visible, label, onClick, className = 'h-8 w-8' }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={`${visible ? 'Hide' : 'Show'} ${label}`}
      aria-pressed={visible}
      title={`${visible ? 'Hide' : 'Show'} ${label}`}
      className={`flex shrink-0 items-center justify-center rounded-lg transition-colors ${className} ${
        visible
          ? 'text-[var(--dp-accent-text)] hover:bg-[var(--dp-accent-bg)]'
          : 'text-[var(--dp-text-label)] hover:bg-[var(--dp-hover-bg)] hover:text-[var(--dp-text-primary)]'
      }`}
    >
      {visible ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
    </button>
  );
}

// A dashboard part with only an on/off switch (no options of its own).
function InlineToggle({ label, visible, onToggle }) {
  return (
    <div className="flex min-w-0 items-center justify-between gap-2 rounded-xl border border-[color:var(--dp-border)] bg-[var(--dp-bg)] py-2 pl-3 pr-1.5 sm:min-w-[200px] sm:gap-4 sm:px-4 sm:py-4">
      <div className="min-w-0">
        <p className="text-[11px] font-bold uppercase tracking-widest text-[var(--dp-text-label)]">{label}</p>
        <p className="mt-0.5 text-[11px] text-[var(--dp-text-secondary)]">{visible ? 'Shown' : 'Hidden'}</p>
      </div>
      <EyeToggle visible={visible} label={label} onClick={onToggle} />
    </div>
  );
}

function CardRow({ item, def, onToggle, onMoveUp, onMoveDown, isFirst, isLast }) {
  const Icon = def.icon;
  const [showInfo, setShowInfo] = useState(false);
  const hasFormula = Array.isArray(def.formula) && def.formula.length > 0;
  const hasInfo = hasFormula || Boolean(def.description);
  const iconStyle = typeof def.color === 'string' && def.color.startsWith('#') ? { color: def.color } : undefined;

  return (
    <div className={`relative flex items-center gap-2 rounded-lg border px-2 py-2 sm:gap-3 sm:px-3 sm:py-2.5 transition-colors ${
      item.visible
        ? 'border-[color:var(--dp-border)] bg-[var(--dp-card-bg)]'
        : 'border-transparent bg-transparent'
    } ${!item.visible && !showInfo ? 'opacity-50' : 'opacity-100'} ${showInfo ? 'z-50' : 'z-0'}`}>
      <div className="flex flex-col gap-0.5">
        <button aria-label="Move up"
          onClick={onMoveUp}
          disabled={isFirst}
          className="text-[var(--dp-text-label)] transition-colors hover:text-[var(--dp-text-primary)] disabled:cursor-not-allowed disabled:opacity-45"
          type="button"
        >
          <ChevronUp className="h-3 w-3" />
        </button>
        <button aria-label="Move down"
          onClick={onMoveDown}
          disabled={isLast}
          className="text-[var(--dp-text-label)] transition-colors hover:text-[var(--dp-text-primary)] disabled:cursor-not-allowed disabled:opacity-45"
          type="button"
        >
          <ChevronDown className="h-3 w-3" />
        </button>
      </div>

      <div className="hidden h-7 w-7 flex-shrink-0 items-center justify-center rounded-md bg-[var(--dp-bg)] sm:flex">
        <Icon className="h-3.5 w-3.5 text-[var(--dp-text-secondary)]" style={iconStyle} />
      </div>

      <span className={`min-w-0 flex-1 line-clamp-2 text-sm sm:truncate ${item.visible ? 'text-[var(--dp-text-primary)]' : 'text-[var(--dp-text-secondary)]'}`}>{def.label}</span>

      {hasInfo && (
        <button
          onClick={() => setShowInfo(v => !v)}
          className={`flex h-6 w-6 items-center justify-center rounded-md transition-colors ${
            showInfo ? 'bg-[var(--dp-accent-bg)] text-[var(--dp-accent-text)]' : 'text-[var(--dp-text-label)] hover:bg-[var(--dp-hover-bg)] hover:text-[var(--dp-text-primary)]'
          }`}
          type="button"
          title={`About ${def.label}`}
        >
          <Info className="h-3 w-3" />
        </button>
      )}

      <EyeToggle visible={item.visible} label={def.label} onClick={onToggle} />

      {showInfo && hasInfo && (
        <FormulaPopup formula={def.formula} label={def.label} description={def.description} onClose={() => setShowInfo(false)} />
      )}
    </div>
  );
}

function SectionPanel({
  title,
  meta,
  collapsed,
  onToggle,
  onMoveUp,
  onMoveDown,
  isFirst,
  isLast,
  children,
  visible,
  onToggleVisible,
}) {
  return (
    <section className="rounded-xl border border-[color:var(--dp-border)] bg-[var(--dp-bg)] p-4">
      <div className={`flex items-center gap-3 ${collapsed ? '' : 'mb-3'}`}>
        <div className="flex flex-col gap-0.5">
          <button
            onClick={onMoveUp}
            disabled={isFirst}
            className="text-[var(--dp-text-label)] transition-colors hover:text-[var(--dp-text-primary)] disabled:cursor-not-allowed disabled:opacity-45"
            type="button"
            title="Move section up"
          >
            <ChevronUp className="h-3.5 w-3.5" />
          </button>
          <button
            onClick={onMoveDown}
            disabled={isLast}
            className="text-[var(--dp-text-label)] transition-colors hover:text-[var(--dp-text-primary)] disabled:cursor-not-allowed disabled:opacity-45"
            type="button"
            title="Move section down"
          >
            <ChevronDown className="h-3.5 w-3.5" />
          </button>
        </div>
        <button
          type="button"
          onClick={onToggle}
          className="flex min-w-0 flex-1 items-center justify-between gap-3 text-left"
        >
          <p className={`truncate text-[11px] font-bold uppercase tracking-widest ${visible === false ? 'text-[var(--dp-text-secondary)]' : 'text-[var(--dp-text-label)]'}`}>{title}</p>
          <span className="flex shrink-0 items-center gap-2">
            {meta && <span className="text-[11px] text-[var(--dp-text-secondary)]">{meta}</span>}
            {collapsed ? (
              <ChevronDown className="h-3.5 w-3.5 text-[var(--dp-text-secondary)]" />
            ) : (
              <ChevronUp className="h-3.5 w-3.5 text-[var(--dp-text-label)]" />
            )}
          </span>
        </button>
        {onToggleVisible !== undefined && (
          <EyeToggle visible={visible !== false} label={title} onClick={onToggleVisible} />
        )}
      </div>
      {!collapsed && children}
    </section>
  );
}

function InfoPreviewCard({ variant, title, children }) {
  return (
    <div className="rounded-xl border border-[color:var(--dp-border)] bg-[#151820] p-4 shadow-xl">
      <div className="mb-3 flex items-center justify-between gap-3">
        <p className="text-[11px] font-bold uppercase tracking-widest text-[var(--dp-text-label)]">Style {variant}</p>
        <span className="rounded-full border border-[color:var(--dp-border)] bg-[var(--dp-card-bg)] px-2 py-0.5 text-[11px] text-[var(--dp-text-label)]">
          {title}
        </span>
      </div>
      {children}
    </div>
  );
}

function InfoPopoverPreviews() {
  return (
    <section className="rounded-xl border border-[color:var(--dp-border)] bg-[var(--dp-bg)] p-4">
      <div className="mb-3">
        <p className="text-[11px] font-bold uppercase tracking-widest text-[var(--dp-text-label)]">Info Popover Preview</p>
        <p className="mt-1 text-[11px] text-[var(--dp-text-secondary)]">Visual options for the small explanation popups on dashboard metrics.</p>
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
        <InfoPreviewCard variant="1" title="Formula Card">
          <p className="text-xs font-semibold uppercase tracking-wider text-blue-300">Total Cost</p>
          <div className="mt-3 rounded-lg bg-black/20 p-3">
            <p className="text-[11px] font-bold uppercase tracking-wider text-[var(--dp-text-label)]">Formula</p>
            <p className="mt-1 text-sm font-semibold text-white">Item Cost + Tax + Shipping</p>
          </div>
          <div className="mt-3 space-y-1.5 text-xs text-[var(--dp-text-secondary)]">
            <p><span className="text-[var(--dp-text-primary)]">Item Cost</span> = Unit Price x Quantity</p>
            <p><span className="text-[var(--dp-text-primary)]">Tax</span> = Purchase sales tax</p>
            <p><span className="text-[var(--dp-text-primary)]">Shipping</span> = Inbound shipping cost</p>
          </div>
        </InfoPreviewCard>

        <InfoPreviewCard variant="2" title="Plain English">
          <p className="text-xs font-semibold uppercase tracking-wider text-blue-300">Total Cost</p>
          <p className="mt-3 text-sm font-medium text-white">The full amount spent to buy this inventory.</p>
          <div className="mt-4">
            <p className="mb-2 text-[11px] font-bold uppercase tracking-wider text-[var(--dp-text-label)]">Includes</p>
            <div className="flex flex-wrap gap-2">
              {['Item price', 'Sales tax', 'Inbound shipping'].map(item => (
                <span key={item} className="rounded-md border border-[color:var(--dp-border)] bg-white/[0.04] px-2 py-1 text-xs text-[var(--dp-text-primary)]">{item}</span>
              ))}
            </div>
          </div>
        </InfoPreviewCard>

        <InfoPreviewCard variant="3" title="Metric Definition">
          <p className="text-xs font-semibold uppercase tracking-wider text-blue-300">Total Cost</p>
          <div className="mt-3 space-y-3">
            <div>
              <p className="text-[11px] font-bold uppercase tracking-wider text-[var(--dp-text-label)]">Definition</p>
              <p className="mt-1 text-xs leading-relaxed text-[var(--dp-text-primary)]">Total purchase spend for inventory in the selected date range.</p>
            </div>
            <div>
              <p className="text-[11px] font-bold uppercase tracking-wider text-[var(--dp-text-label)]">Calculation</p>
              <p className="mt-1 text-xs font-semibold text-white">(Unit Price x Qty) + Tax + Shipping</p>
            </div>
            <div>
              <p className="text-[11px] font-bold uppercase tracking-wider text-[var(--dp-text-label)]">Used For</p>
              <p className="mt-1 text-xs leading-relaxed text-[var(--dp-text-primary)]">Tracking how much cash went into inventory.</p>
            </div>
          </div>
        </InfoPreviewCard>

        <InfoPreviewCard variant="4" title="Compact Breakdown">
          <p className="text-xs font-semibold uppercase tracking-wider text-blue-300">Total Cost</p>
          <div className="mt-3 space-y-2">
            {['Item cost', '+ Tax', '+ Shipping'].map((line, index) => (
              <div key={line} className="flex items-center gap-2">
                <span className={`h-1.5 w-1.5 rounded-full ${index === 0 ? 'bg-blue-400' : 'bg-gray-500'}`} />
                <span className={`text-sm ${index === 0 ? 'font-semibold text-white' : 'text-[var(--dp-text-primary)]'}`}>{line}</span>
              </div>
            ))}
          </div>
          <p className="mt-4 border-t border-[color:var(--dp-border)] pt-3 text-xs text-[var(--dp-text-label)]">Full purchase cost of inventory.</p>
        </InfoPreviewCard>

        <InfoPreviewCard variant="5" title="Example-Based">
          <p className="text-xs font-semibold uppercase tracking-wider text-blue-300">Total Cost</p>
          <p className="mt-3 text-xs text-[var(--dp-text-label)]">Formula</p>
          <p className="mt-1 text-sm font-semibold text-white">Item Cost + Tax + Shipping</p>
          <div className="mt-4 rounded-lg border border-emerald-400/15 bg-emerald-400/[0.04] p-3">
            <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-300">Example</p>
            <p className="mt-1 text-xs leading-relaxed text-[var(--dp-text-primary)]">$100 item + $8 tax + $5 shipping = <span className="font-semibold text-emerald-300">$113 total cost</span></p>
          </div>
        </InfoPreviewCard>
      </div>
    </section>
  );
}

function reorder(list, index, dir) {
  const next = [...list];
  const target = index + dir;
  if (target < 0 || target >= next.length) return list;
  [next[index], next[target]] = [next[target], next[index]];
  return next.map((item, i) => ({ ...item, order: i }));
}

export default function DashboardSettingsModal({ settings, onClose, onSave, uiStyle = 'neon-dark' }) {
  const isGlass = uiStyle === 'glassmorphism-brown';
  const [local, setLocal] = useState(() => ({
    defaultDateFilter: settings.defaultDateFilter,
    dashboardSections: [
      ...((settings.dashboardSections?.length ? settings.dashboardSections : DEFAULT_DASHBOARD_SETTINGS.dashboardSections) || []),
    ].sort((a, b) => a.order - b.order),
    statCards: [...settings.statCards].sort((a, b) => a.order - b.order),
    pipelineCards: [...settings.pipelineCards].sort((a, b) => a.order - b.order),
    chartSeries: [...(settings.chartSeries || [])].sort((a, b) => a.order - b.order),
    recentSalesColumns: [...(settings.recentSalesColumns || DEFAULT_DASHBOARD_SETTINGS.recentSalesColumns)].sort((a, b) => a.order - b.order),
    pipeline: { ...DEFAULT_DASHBOARD_SETTINGS.pipeline, ...(settings.pipeline || {}) },
    recentSales: { ...DEFAULT_DASHBOARD_SETTINGS.recentSales, ...(settings.recentSales || {}) },
    glass: {
      metricPanelCount: 1,
      metricPanels: [DEFAULT_GLASS_METRIC_PANEL],
      ...(settings.glass || {}),
      layoutOrder: normalizeGlassLayoutOrder(settings.glass || {}),
    },
  }));

  const visibleStatCount = local.statCards.filter(c => c.visible).length;
  const visibleChartCount = local.chartSeries.filter(c => c.visible).length;
  const visibleRecentSalesColumnCount = local.recentSalesColumns.filter(c => c.visible).length;
  const modalRef = useModalKeyboard(true, onClose);
  const [collapsedSections, setCollapsedSections] = useState({
    summaryCards: false,
    pipeline: false,
    graph: false,
    paymentMethods: false,
    recentSales: false,
  });

  function toggleSection(section) {
    setCollapsedSections(prev => ({ ...prev, [section]: !prev[section] }));
  }

  function toggleSectionVisible(sectionId) {
    setLocal(prev => ({
      ...prev,
      dashboardSections: prev.dashboardSections.map(s =>
        s.id === sectionId ? { ...s, visible: s.visible === false ? true : false } : s
      ),
    }));
  }

  function toggleListItem(listName, id) {
    setLocal(prev => ({
      ...prev,
      [listName]: prev[listName].map(item => item.id === id ? { ...item, visible: !item.visible } : item),
    }));
  }

  function togglePipelineStep(step) {
    setLocal(prev => {
      const hidden = prev.pipeline.hiddenSteps || [];
      return {
        ...prev,
        pipeline: {
          ...prev.pipeline,
          hiddenSteps: hidden.includes(step) ? hidden.filter(s => s !== step) : [...hidden, step],
        },
      };
    });
  }

  function setOption(group, key, value) {
    setLocal(prev => ({ ...prev, [group]: { ...prev[group], [key]: value } }));
  }

  function sectionVisible(sectionId) {
    const section = local.dashboardSections.find(s => s.id === sectionId);
    return section ? section.visible !== false : true;
  }

  function moveListItem(listName, index, dir) {
    setLocal(prev => ({ ...prev, [listName]: reorder(prev[listName], index, dir) }));
  }

  function moveSection(index, dir) {
    setLocal(prev => ({ ...prev, dashboardSections: reorder(prev.dashboardSections, index, dir) }));
  }

  function updateGlassMetricPanelCount(delta) {
    setLocal(prev => {
      const current = prev.glass?.metricPanelCount || 1;
      const nextCount = Math.max(1, Math.min(4, current + delta));
      const currentPanels = prev.glass?.metricPanels || [DEFAULT_GLASS_METRIC_PANEL];
      const metricPanels = Array.from({ length: nextCount }, (_, index) => (
        currentPanels[index] || DEFAULT_GLASS_METRIC_PANEL
      ));
      const nextGlass = {
        ...(prev.glass || {}),
        metricPanelCount: nextCount,
        metricPanels,
      };
      return {
        ...prev,
        glass: {
          ...nextGlass,
          layoutOrder: normalizeGlassLayoutOrder(nextGlass),
        },
      };
    });
  }

  function moveGlassLayoutItem(itemId, dir) {
    setLocal(prev => {
      const layoutOrder = normalizeGlassLayoutOrder(prev.glass || {});
      const index = layoutOrder.indexOf(itemId);
      const target = index + dir;
      if (index < 0 || target < 0 || target >= layoutOrder.length) return prev;
      const next = [...layoutOrder];
      [next[index], next[target]] = [next[target], next[index]];
      return {
        ...prev,
        glass: {
          ...(prev.glass || {}),
          layoutOrder: next,
        },
      };
    });
  }

  function dashboardSectionIdFromGlassItem(itemId) {
    return itemId === 'radarGraph' ? 'pipeline' : itemId;
  }

  function isGlassBaseItemVisible(itemId) {
    const sectionId = dashboardSectionIdFromGlassItem(itemId);
    const section = local.dashboardSections.find(s => s.id === sectionId);
    return section ? section.visible !== false : true;
  }

  function updateGlassMetric(panelIndex, metricIndex, metricId) {
    setLocal(prev => {
      const count = prev.glass?.metricPanelCount || 1;
      const panels = Array.from({ length: count }, (_, index) => [
        ...(prev.glass?.metricPanels?.[index] || DEFAULT_GLASS_METRIC_PANEL),
      ]);
      const selectedElsewhere = panels.some((panel, pIndex) =>
        panel.some((id, mIndex) => id === metricId && (pIndex !== panelIndex || mIndex !== metricIndex))
      );

      if (selectedElsewhere) {
        toast.message('That metric is already selected in another Glass Metric tile.');
      }

      panels[panelIndex][metricIndex] = metricId;
      return {
        ...prev,
        glass: {
          ...(prev.glass || {}),
          metricPanelCount: count,
          metricPanels: panels,
        },
      };
    });
  }

  function renderRows(items, registry, listName) {
    return items.map((item, i) => {
      const def = registry[item.id];
      if (!def) return null;
      return (
        <CardRow
          key={item.id}
          item={item}
          def={def}
          onToggle={() => toggleListItem(listName, item.id)}
          onMoveUp={() => moveListItem(listName, i, -1)}
          onMoveDown={() => moveListItem(listName, i, 1)}
          isFirst={i === 0}
          isLast={i === items.length - 1}
        />
      );
    });
  }

  function renderSection(section, index) {
    const sectionCount = local.dashboardSections.length;

    if (section.id === 'statCards') {
      return (
        <SectionPanel
          key={section.id}
          title={DASHBOARD_SECTION_REGISTRY.statCards.label}
          meta={`${visibleStatCount} visible`}
          collapsed={collapsedSections.summaryCards}
          onToggle={() => toggleSection('summaryCards')}
          onMoveUp={() => moveSection(index, -1)}
          onMoveDown={() => moveSection(index, 1)}
          isFirst={index === 0}
          isLast={index === sectionCount - 1}
          visible={section.visible !== false}
          onToggleVisible={() => toggleSectionVisible(section.id)}
        >
          <div className="grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
            {renderRows(local.statCards, STAT_CARD_REGISTRY, 'statCards')}
          </div>
        </SectionPanel>
      );
    }

    if (section.id === 'pipeline') {
      return (
        <SectionPanel
          key={section.id}
          title={isGlass ? 'Radar Graph Statuses' : DASHBOARD_SECTION_REGISTRY.pipeline.label}
          meta={isGlass ? 'Toggle and reorder' : `${PIPELINE_STEPS.length - (local.pipeline.hiddenSteps || []).length} of ${PIPELINE_STEPS.length} steps`}
          collapsed={collapsedSections.pipeline}
          onToggle={() => toggleSection('pipeline')}
          onMoveUp={() => moveSection(index, -1)}
          onMoveDown={() => moveSection(index, 1)}
          isFirst={index === 0}
          isLast={index === sectionCount - 1}
          visible={section.visible !== false}
          onToggleVisible={() => toggleSectionVisible(section.id)}
        >
          {isGlass ? (
            <div className="grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
              {renderRows(local.pipelineCards, PIPELINE_CARD_REGISTRY, 'pipelineCards')}
            </div>
          ) : (
            <div className="space-y-4">
              <div>
                <p className="mb-2 text-[12px] text-[var(--dp-text-secondary)]">Steps to show. Each view (All, Cashout, Marketplace) shows the ones that belong to it.</p>
                <div role="group" aria-label="Pipeline steps" className="flex flex-wrap gap-1.5">
                  {PIPELINE_STEPS.map(step => {
                    const shown = !(local.pipeline.hiddenSteps || []).includes(step);
                    return (
                      <button
                        key={step}
                        type="button"
                        aria-pressed={shown}
                        onClick={() => togglePipelineStep(step)}
                        className={`inline-flex min-h-8 items-center gap-1.5 rounded-full border px-3 text-[12px] font-medium transition-colors ${
                          shown
                            ? 'border-[color:var(--dp-accent)] bg-[var(--dp-accent-bg)] text-[var(--dp-accent-text)]'
                            : 'border-[color:var(--dp-border)] text-[var(--dp-text-label)] line-through hover:bg-[var(--dp-hover-bg)]'
                        }`}
                      >
                        {shown ? <Eye className="h-3 w-3" aria-hidden="true" /> : <EyeOff className="h-3 w-3" aria-hidden="true" />}
                        {stepLabel(step)}
                      </button>
                    );
                  })}
                </div>
              </div>
              <div>
                <p className="mb-2 text-[11px] font-bold uppercase tracking-widest text-[var(--dp-text-label)]">Empty steps</p>
                <Choice
                  label="Empty steps"
                  options={PIPELINE_EMPTY_STEP_OPTIONS}
                  value={local.pipeline.emptySteps}
                  onChange={(value) => setOption('pipeline', 'emptySteps', value)}
                />
              </div>
            </div>
          )}
        </SectionPanel>
      );
    }

    if (section.id === 'goals') return null; // handled by inline toggle above
    if (section.id === 'todo') return null; // handled by inline toggle above

    if (section.id === 'trendChart') {
      return (
        <SectionPanel
          key={section.id}
          title={DASHBOARD_SECTION_REGISTRY.trendChart.label}
          meta={`${visibleChartCount} active`}
          collapsed={collapsedSections.graph}
          onToggle={() => toggleSection('graph')}
          onMoveUp={() => moveSection(index, -1)}
          onMoveDown={() => moveSection(index, 1)}
          isFirst={index === 0}
          isLast={index === sectionCount - 1}
          visible={section.visible !== false}
          onToggleVisible={() => toggleSectionVisible(section.id)}
        >
          <p className="mb-3 text-[11px] text-[var(--dp-text-secondary)]">Choose which lines appear in the Profit & Cost Trend chart.</p>
          <div className="grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
            {renderRows(local.chartSeries, CHART_SERIES_REGISTRY, 'chartSeries')}
          </div>
        </SectionPanel>
      );
    }


    if (section.id === 'paymentMethods') return null;

    if (section.id === 'recentSales') {
      return (
        <SectionPanel
          key={section.id}
          title={DASHBOARD_SECTION_REGISTRY.recentSales.label}
          meta={`${visibleRecentSalesColumnCount}/7 columns`}
          collapsed={collapsedSections.recentSales}
          onToggle={() => toggleSection('recentSales')}
          onMoveUp={() => moveSection(index, -1)}
          onMoveDown={() => moveSection(index, 1)}
          isFirst={index === 0}
          isLast={index === sectionCount - 1}
          visible={section.visible !== false}
          onToggleVisible={() => toggleSectionVisible(section.id)}
        >
          <div className="mb-4 flex flex-wrap gap-x-6 gap-y-3">
            <div>
              <p className="mb-2 text-[11px] font-bold uppercase tracking-widest text-[var(--dp-text-label)]">Rows</p>
              <Choice
                label="Rows"
                options={RECENT_SALES_ROW_OPTIONS.map(n => [n, String(n)])}
                value={local.recentSales.rows}
                onChange={(value) => setOption('recentSales', 'rows', value)}
              />
            </div>
            <div>
              <p className="mb-2 text-[11px] font-bold uppercase tracking-widest text-[var(--dp-text-label)]">Show</p>
              <Choice
                label="Which sales"
                options={RECENT_SALES_SHOW_OPTIONS}
                value={local.recentSales.show}
                onChange={(value) => setOption('recentSales', 'show', value)}
              />
            </div>
          </div>
          <p className="mb-3 text-[11px] text-[var(--dp-text-secondary)]">Choose which columns appear in the Recent Sales table.</p>
          <div className="grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
            {renderRows(local.recentSalesColumns, RECENT_SALES_COLUMN_REGISTRY, 'recentSalesColumns')}
          </div>
        </SectionPanel>
      );
    }

    return null;
  }

  function renderGlassLayoutPanel(itemId, index, layoutOrder) {
    const isFirst = index === 0;
    const isLast = index === layoutOrder.length - 1;

    if (itemId.startsWith('metric-')) {
      const panelIndex = Number(itemId.replace('metric-', ''));
      if (!Number.isInteger(panelIndex) || panelIndex < 0 || panelIndex >= (local.glass?.metricPanelCount || 1)) return null;
      const panel = local.glass?.metricPanels?.[panelIndex] || DEFAULT_GLASS_METRIC_PANEL;

      return (
        <SectionPanel
          key={itemId}
          title={`Glass Metric Group ${panelIndex + 1}`}
          meta="2x2 tile group"
          collapsed={collapsedSections[itemId]}
          onToggle={() => toggleSection(itemId)}
          onMoveUp={() => moveGlassLayoutItem(itemId, -1)}
          onMoveDown={() => moveGlassLayoutItem(itemId, 1)}
          isFirst={isFirst}
          isLast={isLast}
          visible
        >
          <p className="mb-3 text-[11px] text-[var(--dp-text-secondary)]">Choose the four metrics shown in this separate 2x2 group.</p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {Array.from({ length: 4 }).map((__, metricIndex) => (
              <select
                key={metricIndex}
                value={panel[metricIndex] || DEFAULT_GLASS_METRIC_PANEL[metricIndex]}
                onChange={(event) => updateGlassMetric(panelIndex, metricIndex, event.target.value)}
                className="w-full appearance-none rounded-lg border border-[color:var(--dp-border)] bg-[#0d0d10] px-3 py-2 text-xs text-[var(--dp-text-primary)] transition-colors focus:border-[color:var(--dp-accent)] focus:outline-none"
              >
                {GLASS_METRIC_OPTIONS.map(option => (
                  <option key={option.id} value={option.id}>{option.label}</option>
                ))}
              </select>
            ))}
          </div>
        </SectionPanel>
      );
    }

    const sectionId = dashboardSectionIdFromGlassItem(itemId);
    const visible = isGlassBaseItemVisible(itemId);
    const title = GLASS_LAYOUT_LABELS[itemId] || itemId;

    if (itemId === 'statCards') {
      return (
        <SectionPanel
          key={itemId}
          title={title}
          meta={`${visibleStatCount} visible`}
          collapsed={collapsedSections[itemId]}
          onToggle={() => toggleSection(itemId)}
          onMoveUp={() => moveGlassLayoutItem(itemId, -1)}
          onMoveDown={() => moveGlassLayoutItem(itemId, 1)}
          isFirst={isFirst}
          isLast={isLast}
          visible={visible}
          onToggleVisible={() => toggleSectionVisible(sectionId)}
        >
          <div className="grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
            {renderRows(local.statCards, STAT_CARD_REGISTRY, 'statCards')}
          </div>
        </SectionPanel>
      );
    }

    if (itemId === 'radarGraph') {
      return (
        <SectionPanel
          key={itemId}
          title={title}
          meta="Toggle statuses"
          collapsed={collapsedSections[itemId]}
          onToggle={() => toggleSection(itemId)}
          onMoveUp={() => moveGlassLayoutItem(itemId, -1)}
          onMoveDown={() => moveGlassLayoutItem(itemId, 1)}
          isFirst={isFirst}
          isLast={isLast}
          visible={visible}
          onToggleVisible={() => toggleSectionVisible(sectionId)}
        >
          <div className="grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
            {renderRows(local.pipelineCards, PIPELINE_CARD_REGISTRY, 'pipelineCards')}
          </div>
        </SectionPanel>
      );
    }

    if (itemId === 'trendChart') {
      return (
        <SectionPanel
          key={itemId}
          title={title}
          meta={`${visibleChartCount} active`}
          collapsed={collapsedSections[itemId]}
          onToggle={() => toggleSection(itemId)}
          onMoveUp={() => moveGlassLayoutItem(itemId, -1)}
          onMoveDown={() => moveGlassLayoutItem(itemId, 1)}
          isFirst={isFirst}
          isLast={isLast}
          visible={visible}
          onToggleVisible={() => toggleSectionVisible(sectionId)}
        >
          <p className="mb-3 text-[11px] text-[var(--dp-text-secondary)]">Choose which lines appear in the Profit & Cost Trend chart.</p>
          <div className="grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
            {renderRows(local.chartSeries, CHART_SERIES_REGISTRY, 'chartSeries')}
          </div>
        </SectionPanel>
      );
    }

    if (itemId === 'paymentMethods') {
      return (
        <SectionPanel
          key={itemId}
          title={title}
          meta={visible ? 'Visible on dashboard' : 'Hidden from dashboard'}
          collapsed={collapsedSections[itemId]}
          onToggle={() => toggleSection(itemId)}
          onMoveUp={() => moveGlassLayoutItem(itemId, -1)}
          onMoveDown={() => moveGlassLayoutItem(itemId, 1)}
          isFirst={isFirst}
          isLast={isLast}
          visible={visible}
          onToggleVisible={() => toggleSectionVisible(sectionId)}
        >
          <p className="text-[11px] text-[var(--dp-text-secondary)]">Payment Methods uses the live payment-card totals from dashboard analytics.</p>
        </SectionPanel>
      );
    }

    if (itemId === 'recentSales') {
      return (
        <SectionPanel
          key={itemId}
          title={title}
          meta={`${visibleRecentSalesColumnCount}/7 visible`}
          collapsed={collapsedSections[itemId]}
          onToggle={() => toggleSection(itemId)}
          onMoveUp={() => moveGlassLayoutItem(itemId, -1)}
          onMoveDown={() => moveGlassLayoutItem(itemId, 1)}
          isFirst={isFirst}
          isLast={isLast}
          visible={visible}
          onToggleVisible={() => toggleSectionVisible(sectionId)}
        >
          <p className="mb-3 text-[11px] text-[var(--dp-text-secondary)]">Choose which columns appear in the Recent Sales table.</p>
          <div className="grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
            {renderRows(local.recentSalesColumns, RECENT_SALES_COLUMN_REGISTRY, 'recentSalesColumns')}
          </div>
        </SectionPanel>
      );
    }

    return null;
  }

  // Drawn at the page root so the sidebar can't sit on top of it.
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-[var(--dp-modal-backdrop)] backdrop-blur-xs" onClick={onClose} />

      <div ref={modalRef} role="dialog" aria-modal="true" aria-label="Dashboard Settings" className="relative flex h-[90vh] sm:h-[80vh] w-full sm:w-[min(1180px,92vw)] flex-col overflow-hidden sm:rounded-2xl border border-[color:var(--dp-border)] bg-[var(--dp-card-bg)] dp-elevated text-[var(--dp-text-primary)]">
        <div className="flex shrink-0 items-center justify-between border-b border-[color:var(--dp-border)] px-4 sm:px-6 py-4">
          <div>
            <h2 className="text-base font-semibold text-[var(--dp-text-primary)]">Dashboard Settings</h2>
            <p className="mt-0.5 text-[11px] text-[var(--dp-text-secondary)]">Customize dashboard layout, cards, and chart visibility.</p>
          </div>
          <button aria-label="Close"
            onClick={onClose}
            className="flex h-7 w-7 items-center justify-center rounded-lg text-[var(--dp-text-secondary)] transition-colors hover:bg-[var(--dp-hover-bg)] hover:text-[var(--dp-text-primary)]"
            type="button"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-5 theme-scrollbar">
          <div className="space-y-5">
            <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:gap-3">
              <div className="col-span-2 w-full sm:max-w-xs rounded-xl border border-[color:var(--dp-border)] bg-[var(--dp-bg)] p-4">
                <p className="mb-2 text-[11px] font-bold uppercase tracking-widest text-[var(--dp-text-label)]">Default Time Frame</p>
                <select
                  value={local.defaultDateFilter}
                  onChange={e => setLocal(prev => ({ ...prev, defaultDateFilter: e.target.value }))}
                  className="w-full appearance-none rounded-lg border border-[color:var(--dp-border)] bg-[var(--dp-bg)] px-3 py-2 text-sm text-[var(--dp-text-primary)] transition-colors focus:border-[color:var(--dp-accent)] focus:outline-none"
                >
                  {DATE_OPTIONS.map(option => <option key={option} value={option}>{option}</option>)}
                </select>
              </div>

              {/* Parts with only an on/off switch. */}
              {!isGlass && [['todo', 'To-Do'], ['goals', 'Goals'], ['paymentMethods', 'Payment Methods']].map(([id, label]) => (
                <InlineToggle key={id} label={label} visible={sectionVisible(id)} onToggle={() => toggleSectionVisible(id)} />
              ))}

              {isGlass && (() => {
                const count = local.glass?.metricPanelCount || 1;
                return (
                  <div className="flex items-center justify-between gap-4 rounded-xl border border-[color:var(--dp-border)] bg-[var(--dp-bg)] px-4 py-4 self-stretch min-w-[280px]">
                    <div>
                      <p className="text-[11px] font-bold uppercase tracking-widest text-[var(--dp-text-label)]">Glass Metric</p>
                      <p className="mt-0.5 text-[11px] text-[var(--dp-text-secondary)]">{count} tile group{count > 1 ? 's' : ''}</p>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => updateGlassMetricPanelCount(-1)}
                        disabled={count <= 1}
                        className="flex h-7 w-7 items-center justify-center rounded-lg text-[var(--dp-text-label)] transition-colors hover:bg-[var(--dp-hover-bg)] hover:text-[var(--dp-text-primary)] disabled:cursor-not-allowed disabled:opacity-40"
                        title="Remove metric tile group"
                      >
                        <Minus className="h-3.5 w-3.5" />
                      </button>
                      <span className="min-w-5 text-center text-xs font-semibold text-[var(--dp-text-primary)]">{count}</span>
                      <button
                        type="button"
                        onClick={() => updateGlassMetricPanelCount(1)}
                        disabled={count >= 4}
                        className="flex h-7 w-7 items-center justify-center rounded-lg text-[var(--dp-text-label)] transition-colors hover:bg-[var(--dp-hover-bg)] hover:text-[var(--dp-text-primary)] disabled:cursor-not-allowed disabled:opacity-40"
                        title="Add metric tile group"
                      >
                        <Plus className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })()}
            </div>

            {isGlass
              ? normalizeGlassLayoutOrder(local.glass || {}).map((itemId, index, layoutOrder) =>
                  renderGlassLayoutPanel(itemId, index, layoutOrder)
                )
              : local.dashboardSections.map((section, index) => renderSection(section, index))}

          </div>
        </div>

        <div className="flex shrink-0 items-center justify-end gap-3 border-t border-[color:var(--dp-border)] px-4 sm:px-6 py-4">
          <button
            onClick={onClose}
            className="page-btn page-btn-secondary"
            type="button"
          >
            Cancel
          </button>
          <button
            onClick={() => onSave(local)}
            className="page-btn page-btn-primary"
            type="button"
          >
            Save Changes
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
