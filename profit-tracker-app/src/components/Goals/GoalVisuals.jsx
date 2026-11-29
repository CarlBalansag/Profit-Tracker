import React from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { Check } from 'lucide-react';
import { STATUS } from './goalMeta';

// Capitalised so the linter sees them used in JSX.
const MotionSpan = motion.span;
const MotionCircle = motion.circle;
const EASE = [0.16, 1, 0.3, 1];

/**
 * A goal's progress bar: fills from empty to its share, with a thin mark at
 * where it should be today (its pace). `delay` staggers a list of them.
 */
export function GoalBar({ goal, thin = false, delay = 0 }) {
  const reduce = useReducedMotion();
  const p = goal.progress || {};
  const pct = Math.max(0, Math.min(100, p.pct ?? 0));
  const color = (STATUS[p.status] || STATUS.on).bar;
  const showPace = p.status !== 'done' && p.status !== 'upcoming' && goal.metric !== 'roi' && p.pace_pct > 0 && p.pace_pct < 100;
  return (
    <div
      role="img"
      aria-label={`${Math.round(p.pct ?? 0)}% done${showPace ? `, ${Math.round(p.pace_pct)}% of the time gone` : ''}`}
      className={`relative w-full rounded-full bg-[var(--dp-bg)] ${thin ? 'h-1.5' : 'h-2.5'}`}
    >
      <MotionSpan
        className="absolute inset-y-0 left-0 rounded-full"
        style={{ background: color }}
        initial={reduce ? false : { width: '0%' }}
        animate={{ width: `${pct}%` }}
        transition={{ duration: 1.1, ease: EASE, delay }}
      />
      {showPace && (
        <MotionSpan
          aria-hidden="true"
          title="Where you should be today"
          className="absolute -inset-y-1 w-0.5 rounded-full bg-[var(--dp-text-primary)] opacity-55"
          style={{ left: `calc(${p.pace_pct}% - 1px)` }}
          initial={reduce ? false : { opacity: 0 }}
          animate={{ opacity: 0.55 }}
          transition={{ duration: 0.4, delay: delay + 0.9 }}
        />
      )}
    </div>
  );
}

/** A small ring for a goal's share done, with the percent inside. */
export function GoalRing({ goal, size = 52, delay = 0 }) {
  const reduce = useReducedMotion();
  const p = goal.progress || {};
  const pct = Math.max(0, Math.min(100, p.pct ?? 0));
  const stroke = 4;
  const r = (size - stroke) / 2;
  const circumference = 2 * Math.PI * r;
  const color = (STATUS[p.status] || STATUS.on).bar;
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} style={{ transform: 'rotate(-90deg)' }} aria-hidden="true">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--dp-bg)" strokeWidth={stroke} />
        <MotionCircle
          cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth={stroke} strokeLinecap="round"
          strokeDasharray={circumference}
          initial={reduce ? false : { strokeDashoffset: circumference }}
          animate={{ strokeDashoffset: circumference * (1 - pct / 100) }}
          transition={{ duration: 1.1, ease: EASE, delay }}
        />
      </svg>
      {/* A reached goal shows a check, not "4194%", which no ring can hold. */}
      <span className="absolute inset-0 flex items-center justify-center text-[10px] font-bold tabular-nums text-[var(--dp-text-primary)]">
        {p.status === 'done' || pct >= 100
          ? <><Check size={Math.round(size * 0.36)} strokeWidth={3} aria-hidden="true" style={{ color }} /><span className="sr-only">Done</span></>
          : `${Math.round(p.pct ?? 0)}%`}
      </span>
    </div>
  );
}

/** The status pill: Done, Ahead, On pace, Behind, At risk, Missed. */
export function StatusPill({ status }) {
  const s = STATUS[status] || STATUS.on;
  return (
    <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-bold" style={{ color: s.text, background: s.bg }}>
      {s.label}
    </span>
  );
}
