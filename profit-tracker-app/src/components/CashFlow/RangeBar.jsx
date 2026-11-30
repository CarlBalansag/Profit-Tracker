// The Cash Flow tiles' date range: the Dashboard's 7 Days / 30 Days / YTD /
// All Time buttons plus Custom, which opens the same calendar. `value` comes
// from useCashFlowRange.
import React, { useRef, useState } from 'react';
import { motion, MotionConfig } from 'motion/react';
import { Calendar, ChevronDown } from 'lucide-react';
import DateRangePicker from '../Dashboard/DateRangePicker';
import { useMatchMedia } from '../../hooks/useMatchMedia';
import { RANGE_PRESETS } from '../../hooks/useCashFlowRange';

const MotionSpan = motion.span;
const GLIDE = { duration: 0.35, ease: [0.16, 1, 0.3, 1] };
export default function RangeBar({ value }) {
  const isPhone = useMatchMedia('(max-width: 639px)');
  const [open, setOpen] = useState(false);
  const customRef = useRef(null);
  const btn = (active) => `relative py-1 text-[12px] font-medium rounded-full whitespace-nowrap transition-colors ${isPhone ? 'flex-1 px-1' : 'px-[10px]'} ${active ? 'font-semibold text-[var(--dp-text-primary)]' : 'text-[var(--dp-text-secondary)] hover:text-[var(--dp-text-primary)]'}`;
  const pill = <MotionSpan layoutId="cashflow-date-pill" aria-hidden="true" data-filter-pill="" className="absolute inset-0 rounded-full bg-[var(--dp-accent-bg)]" />;
  return (
    <div className={isPhone ? 'w-full space-y-2' : ''}>
      <MotionConfig reducedMotion="user" transition={GLIDE}>
        <div role="group" aria-label="Date range" className={`flex items-center rounded-full bg-[var(--dp-card-bg)] p-1 dp-elevated ${isPhone ? 'w-full gap-0.5' : 'gap-1'}`}>
          {!isPhone && <Calendar className="w-3.5 h-3.5 text-[var(--dp-text-label)] ml-1.5" aria-hidden="true" />}
          {RANGE_PRESETS.map((f) => (
            <button key={f} type="button" aria-pressed={value.date === f} onClick={() => value.setDate(f)} className={btn(value.date === f)}>
              {value.date === f && pill}
              <span className="relative">{f}</span>
            </button>
          ))}
          <button
            ref={customRef}
            type="button"
            aria-haspopup="dialog"
            aria-expanded={open}
            aria-pressed={value.isCustom}
            onClick={() => setOpen(true)}
            className={btn(value.isCustom)}
          >
            {value.isCustom && pill}
            <span className="relative flex items-center justify-center gap-1">
              {value.isCustom && !isPhone ? value.label : 'Custom'}
              {!isPhone && <ChevronDown className="w-3 h-3" aria-hidden="true" />}
            </span>
          </button>
        </div>
      </MotionConfig>
      {isPhone && value.isCustom && (
        <button type="button" onClick={() => setOpen(true)} className="flex items-center gap-1.5 px-1 text-[13px] font-medium text-[var(--dp-text-primary)]">
          <Calendar className="w-3.5 h-3.5 text-[var(--dp-text-label)]" aria-hidden="true" />
          {value.label}
          <span className="text-[var(--dp-accent-text)]">Change</span>
        </button>
      )}
      <DateRangePicker
        open={open}
        anchorRef={customRef}
        value={value.range}
        onApply={(range) => { value.applyRange(range); setOpen(false); }}
        onClose={() => setOpen(false)}
      />
    </div>
  );
}
