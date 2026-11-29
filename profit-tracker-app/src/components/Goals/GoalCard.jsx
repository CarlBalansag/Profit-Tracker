import React from 'react';
import { Gift, Pencil, Plus } from 'lucide-react';
import CountUp from '../UI/CountUp';
import { GoalBar, StatusPill } from './GoalVisuals';
import { typeOf, goalName, formatValue, neededText, daysLeftText, whenText } from './goalMeta';
import { formatWholeDollars } from '../../utils/money';

/**
 * One goal on the Goals page: its type, status, how far it has got against
 * its target, a bar with today's pace mark, what each remaining day needs,
 * days left, and the bonus a card goal earns. Edit opens the goal builder; a
 * custom goal also gets "Update" to enter its progress.
 */
export default function GoalCard({ goal, cards, onEdit, onUpdateProgress, delay = 0 }) {
  const type = typeOf(goal.metric);
  const Icon = type.icon;
  const p = goal.progress || {};
  const paused = goal.active === false;
  return (
    <article className={`flex min-w-0 flex-col gap-3 rounded-[24px] bg-[var(--dp-card-bg)] p-5 dp-elevated ${paused ? 'opacity-60' : ''}`}>
      <div className="flex items-start justify-between gap-2">
        <span className="inline-flex min-w-0 items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--dp-text-label)]">
          <span className="grid h-7 w-7 shrink-0 place-items-center rounded-[9px] bg-[var(--dp-bg)] text-[var(--dp-text-secondary)]">
            <Icon size={14} aria-hidden="true" />
          </span>
          <span className="truncate">{type.short}</span>
        </span>
        {paused ? <span className="rounded-full bg-[var(--dp-hover-bg)] px-2 py-0.5 text-[11px] font-bold text-[var(--dp-text-secondary)]">Paused</span> : <StatusPill status={p.status} />}
      </div>

      <h3 className="line-clamp-2 text-[15px] font-bold leading-snug text-[var(--dp-text-primary)]">{goalName(goal, cards)}</h3>

      <p className="flex flex-wrap items-baseline gap-x-2 gap-y-1 tabular-nums">
        <span className="text-[28px] font-extrabold leading-none text-[var(--dp-text-primary)]">
          <CountUp value={formatValue(goal, p.current)} />
        </span>
        <span className="text-[13px] text-[var(--dp-text-secondary)]">of {formatValue(goal, goal.target)}</span>
      </p>

      <GoalBar goal={goal} delay={delay} />

      <dl className="grid grid-cols-2 gap-2 rounded-[14px] bg-[var(--dp-bg)] px-3 py-2.5 text-[12px]">
        <div className="min-w-0">
          <dt className="text-[var(--dp-text-label)]">{p.status === 'done' || p.status === 'missed' ? 'Result' : 'Needed'}</dt>
          <dd className="mt-0.5 truncate text-[14px] font-bold tabular-nums text-[var(--dp-text-primary)]">{neededText(goal)}</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-[var(--dp-text-label)]">{whenText(goal)}</dt>
          <dd className="mt-0.5 truncate text-[14px] font-bold tabular-nums text-[var(--dp-text-primary)]">{daysLeftText(goal)}</dd>
        </div>
      </dl>

      {goal.reward && (
        <p className="flex items-center gap-2 text-[12px] text-[var(--dp-text-secondary)]">
          <Gift size={14} aria-hidden="true" className="shrink-0 text-[var(--dp-accent-text)]" />
          <span className="min-w-0">
            Earns <b className="text-[var(--dp-text-primary)]">{goal.reward}</b>
            {goal.reward_value ? ` (about ${formatWholeDollars(goal.reward_value)})` : ''}
          </span>
        </p>
      )}

      <div className="mt-auto flex flex-wrap justify-end gap-2 pt-1">
        {goal.metric === 'custom' && (
          <button type="button" onClick={() => onUpdateProgress(goal)} className="page-btn inline-flex items-center gap-1.5 rounded-xl border border-[color:var(--dp-border)] px-3 py-2 text-[13px] font-semibold text-[var(--dp-text-primary)] hover:bg-[var(--dp-hover-bg)]">
            <Plus size={14} aria-hidden="true" /> Update
          </button>
        )}
        <button type="button" onClick={() => onEdit(goal)} aria-label={`Edit ${goalName(goal, cards)}`} className="page-btn inline-flex items-center gap-1.5 rounded-xl border border-[color:var(--dp-border)] px-3 py-2 text-[13px] font-semibold text-[var(--dp-text-primary)] hover:bg-[var(--dp-hover-bg)]">
          <Pencil size={14} aria-hidden="true" /> Edit
        </button>
      </div>
    </article>
  );
}
