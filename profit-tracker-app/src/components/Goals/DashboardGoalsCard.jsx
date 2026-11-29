import React from 'react';
import { Target } from 'lucide-react';
import CountUp from '../UI/CountUp';
import { GoalBar, GoalRing, StatusPill } from './GoalVisuals';
import { byUrgency, goalName, formatValue, neededText, daysLeftText } from './goalMeta';

/**
 * The Dashboard's Goals card (fits its 300px column): the goal that needs
 * you most in full, then the next three as small rings. "View all" opens the
 * Goals page. Goals that are done or haven't started yet come last.
 */
export default function DashboardGoalsCard({ goals, onNavigate, className = '' }) {
  const list = byUrgency(goals.filter((g) => g.progress && g.active !== false && g.progress?.status !== 'no_target'));
  if (list.length === 0) return null;
  const [top, ...rest] = list;
  const p = top.progress;
  return (
    <section aria-labelledby="dashboard-goals" className={`flex h-full flex-col rounded-[24px] bg-[var(--dp-card-bg)] p-[22px] dp-elevated animate-in fade-in duration-500 fill-mode-both ${className}`}>
      <div className="mb-3 flex items-center justify-between gap-2">
        <h3 id="dashboard-goals" className="flex items-center gap-2 text-[11px] font-medium uppercase tracking-[0.1em] text-[var(--dp-text-label)]">
          <Target size={12} aria-hidden="true" className="text-[var(--dp-accent)]" /> Goals
        </h3>
        <button type="button" onClick={onNavigate} className="text-[11px] text-[var(--dp-text-secondary)] transition-colors hover:text-[var(--dp-accent-text)]">
          View all {list.length > 1 ? list.length : ''} →
        </button>
      </div>

      <div className="flex items-start justify-between gap-2">
        <p className="line-clamp-2 text-[14px] font-bold leading-snug text-[var(--dp-text-primary)]">{goalName(top)}</p>
        <StatusPill status={p.status} />
      </div>
      <p className="mt-1 flex flex-wrap items-baseline gap-x-1.5 tabular-nums">
        <span className="text-[22px] font-extrabold leading-tight text-[var(--dp-text-primary)]"><CountUp value={formatValue(top, p.current)} /></span>
        <span className="text-[12px] text-[var(--dp-text-secondary)]">of {formatValue(top, top.target)}</span>
      </p>
      <div className="mt-2"><GoalBar goal={top} /></div>
      <div className="mt-1.5 flex justify-between gap-2 text-[12px] tabular-nums text-[var(--dp-text-secondary)]">
        <span className="truncate">{neededText(top)}</span>
        <span className="shrink-0">{daysLeftText(top)}</span>
      </div>

      {rest.length > 0 && (
        <ul className="mt-3 grid grid-cols-3 gap-2 border-t border-[color:var(--dp-border)] pt-3">
          {rest.slice(0, 3).map((goal, i) => (
            <li key={goal.id} className="flex min-w-0 flex-col items-center gap-1 text-center">
              <GoalRing goal={goal} delay={0.1 + i * 0.07} />
              <span className="line-clamp-2 w-full text-[11px] leading-tight text-[var(--dp-text-secondary)]">{goalName(goal)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
