import React from 'react';
import { ChevronRight } from 'lucide-react';
import CountUp from '../UI/CountUp';
import { GoalBar, StatusPill } from './GoalVisuals';
import { typeOf, formatValue, neededText, daysLeftText, periodTitle } from './goalMeta';

/**
 * Repeating goals of one type on one card (net profit this week, this month,
 * this year), one row each: period, status, how far it has got, a thin bar
 * with the pace mark, and what is needed. Tapping a row edits that goal.
 */
export default function GoalGroupCard({ goals, onEdit, delay = 0 }) {
  const type = typeOf(goals[0].metric);
  const Icon = type.icon;
  const paused = goals[0].active === false;
  return (
    <article className={`flex min-w-0 flex-col rounded-[24px] bg-[var(--dp-card-bg)] p-5 dp-elevated ${paused ? 'opacity-60' : ''}`}>
      <h3 className="mb-2 flex items-center gap-2 text-[15px] font-bold text-[var(--dp-text-primary)]">
        <span className="grid h-7 w-7 shrink-0 place-items-center rounded-[9px] bg-[var(--dp-bg)] text-[var(--dp-text-secondary)]">
          <Icon size={14} aria-hidden="true" />
        </span>
        <span className="truncate">{type.label}</span>
        {paused && <span className="ml-auto rounded-full bg-[var(--dp-hover-bg)] px-2 py-0.5 text-[11px] font-bold text-[var(--dp-text-secondary)]">Paused</span>}
      </h3>
      <ul className="divide-y divide-[color:var(--dp-border)]">
        {goals.map((goal, i) => {
          const p = goal.progress || {};
          const done = p.status === 'done';
          return (
            <li key={goal.id}>
              <button type="button" onClick={() => onEdit(goal)} aria-label={`Edit ${type.label} ${periodTitle(goal).toLowerCase()}`}
                className="group -mx-2 flex w-[calc(100%+16px)] min-w-0 flex-col gap-1.5 rounded-xl px-2 py-3 text-left transition-colors hover:bg-[var(--dp-hover-bg)]">
                <span className="flex w-full items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--dp-text-label)]">{periodTitle(goal)}</span>
                  <span className="flex items-center gap-1">
                    {!paused && <StatusPill status={p.status} />}
                    <ChevronRight size={14} aria-hidden="true" className="text-[var(--dp-text-label)] transition-transform group-hover:translate-x-0.5" />
                  </span>
                </span>
                <span className="flex w-full flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 tabular-nums">
                  <span className="flex items-baseline gap-1.5">
                    <span className="text-[20px] font-extrabold leading-tight text-[var(--dp-text-primary)]"><CountUp value={formatValue(goal, p.current)} /></span>
                    <span className="text-[12px] text-[var(--dp-text-secondary)]">of {formatValue(goal, goal.target)}</span>
                  </span>
                  <span className="text-[12px] text-[var(--dp-text-secondary)]">
                    {done ? daysLeftText(goal) : `${neededText(goal)} · ${daysLeftText(goal)}`}
                  </span>
                </span>
                <GoalBar goal={goal} thin delay={delay + i * 0.07} />
              </button>
            </li>
          );
        })}
      </ul>
    </article>
  );
}
