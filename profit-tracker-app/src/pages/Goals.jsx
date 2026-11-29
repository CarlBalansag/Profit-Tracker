import React, { useRef, useState } from 'react';
import { Plus, Target, X } from 'lucide-react';
import { useGoals, useGoalsMutations, usePaymentMethods } from '../hooks/useApi';
import { useModalKeyboard } from '../hooks/useModalKeyboard';
import { PageLoader } from '../components/PageLoader';
import LoadError from '../components/UI/LoadError';
import GoalCard from '../components/Goals/GoalCard';
import GoalBuilder from '../components/Goals/GoalBuilder';
import GoalGroupCard from '../components/Goals/GoalGroupCard';
import { FILTERS, typeOf, goalName, formatValue, groupGoals } from '../components/Goals/goalMeta';

// A custom goal's progress is whatever the user says it is.
function UpdateProgress({ goal, cards, mutations, onClose }) {
  const [value, setValue] = useState(String(goal.manual_progress ?? 0));
  const [error, setError] = useState('');
  const inputRef = useRef(null);
  const saving = mutations.update.isPending;
  const modalRef = useModalKeyboard(true, () => { if (!saving) onClose(); }, inputRef);
  const save = (e) => {
    e.preventDefault();
    mutations.update.mutate({ id: goal.id, manual_progress: value === '' ? 0 : value }, { onSuccess: onClose, onError: (err) => setError(err.message) });
  };
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 backdrop-blur-sm sm:items-center sm:p-4" onMouseDown={(e) => { if (e.target === e.currentTarget && !saving) onClose(); }}>
      <form ref={modalRef} onSubmit={save} className="w-full max-w-sm rounded-t-[22px] border border-[color:var(--dp-border)] bg-[var(--dp-card-bg)] p-5 shadow-2xl sm:rounded-[22px]">
        <div className="mb-3 flex items-center justify-between gap-2">
          <h2 className="truncate text-[16px] font-bold text-[var(--dp-text-primary)]">Update progress</h2>
          <button type="button" aria-label="Close" onClick={onClose} className="rounded-lg p-1.5 text-[var(--dp-text-secondary)] hover:bg-[var(--dp-hover-bg)]"><X size={18} /></button>
        </div>
        <p className="mb-3 text-[13px] text-[var(--dp-text-secondary)]">{goalName(goal, cards)}: target {formatValue(goal, goal.target)}</p>
        <label className="mb-1.5 block text-[12px] font-semibold text-[var(--dp-text-label)]">Done so far</label>
        <input ref={inputRef} type="number" inputMode="decimal" min="0" step="any" value={value} onChange={(e) => setValue(e.target.value)} className="w-full rounded-xl border border-[color:var(--dp-border)] bg-[var(--dp-bg)] px-3 py-2.5 text-[16px] sm:text-sm text-[var(--dp-text-primary)] focus:outline-none focus:border-[color:var(--dp-accent)]" />
        {error && <p role="alert" className="mt-2 text-[13px] text-[var(--dp-red-text)]">{error}</p>}
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" onClick={onClose} className="page-btn rounded-xl border border-[color:var(--dp-border)] px-4 py-2 text-[13px] font-semibold text-[var(--dp-text-primary)]">Cancel</button>
          <button type="submit" disabled={saving} className="page-btn rounded-xl page-btn-primary px-4 py-2 text-[13px] font-bold  disabled:opacity-60">{saving ? 'Saving…' : 'Save'}</button>
        </div>
      </form>
    </div>
  );
}

export default function Goals() {
  const goalsQuery = useGoals();
  const { data: goals = [], isLoading } = goalsQuery;
  const { data: cards = [] } = usePaymentMethods();
  const mutations = useGoalsMutations();
  const [filter, setFilter] = useState('all');
  const [builder, setBuilder] = useState(null); // null | { goal } (goal null = new)
  const [updating, setUpdating] = useState(null);

  const active = goals.filter((g) => g.active !== false);
  const paused = goals.filter((g) => g.active === false);
  // Only the filters that have goals in them, so none comes up empty.
  const filters = FILTERS.filter(([id]) => id === 'all' || goals.some((g) => typeOf(g.metric).group === id));
  const inFilter = (g) => filter === 'all' || typeOf(g.metric).group === filter;
  const shownActive = active.filter(inFilter);
  const shownPaused = paused.filter(inFilter);

  const count = (statuses) => active.filter((g) => statuses.includes(g.progress?.status)).length;
  const summary = goals.length
    ? [`${active.length} ${active.length === 1 ? 'goal' : 'goals'}`, `${count(['done'])} done`, `${count(['ahead', 'on'])} on track`, `${count(['behind', 'risk'])} need attention`].join(' · ')
    : 'Set targets for profit, sales, card bonuses and more';

  if (isLoading) return <PageLoader />;
  if (goalsQuery.isLoadingError) return <LoadError title="Goals" what="your goals" onRetry={() => goalsQuery.refetch()} />;

  const grid = (list, offset = 0) => (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
      {groupGoals(list).map(({ key, goals: group }, i) => (group.length > 1
        ? <GoalGroupCard key={key} goals={group} delay={(offset + i) * 0.07} onEdit={(g) => setBuilder({ goal: g })} />
        : <GoalCard key={key} goal={group[0]} cards={cards} delay={(offset + i) * 0.07}
          onEdit={(g) => setBuilder({ goal: g })} onUpdateProgress={setUpdating} />
      ))}
    </div>
  );

  return (
    <div className="h-full overflow-auto theme-scrollbar px-4 py-6 sm:px-6 w-full max-w-[1400px] mx-auto space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-[22px] font-bold tracking-[-0.3px] text-[var(--dp-text-primary)]">Goals</h1>
          <p className="mt-1 text-[13px] text-[var(--dp-text-secondary)]">{summary}</p>
        </div>
        <button type="button" onClick={() => setBuilder({ goal: null })} className="page-btn inline-flex items-center gap-2 rounded-xl page-btn-primary px-4 py-2.5 text-[14px] font-bold  hover:opacity-90">
          <Plus size={16} aria-hidden="true" /> New goal
        </button>
      </div>

      {goals.length > 0 && filters.length > 2 && (
        <div role="group" aria-label="Show" className="flex flex-wrap gap-2">
          {filters.map(([id, label]) => (
            <button key={id} type="button" aria-pressed={filter === id} onClick={() => setFilter(id)}
              className={`rounded-full border px-3 py-1.5 text-[13px] font-semibold transition-colors ${filter === id ? 'border-[color:var(--dp-text-label)] bg-[var(--dp-card-bg)] text-[var(--dp-text-primary)]' : 'border-[color:var(--dp-border)] text-[var(--dp-text-secondary)] hover:text-[var(--dp-text-primary)]'}`}>
              {label}
            </button>
          ))}
        </div>
      )}

      {goals.length === 0 ? (
        <div className="flex flex-col items-center rounded-[24px] bg-[var(--dp-card-bg)] px-6 py-12 text-center dp-elevated">
          <span className="grid h-12 w-12 place-items-center rounded-2xl bg-[var(--dp-accent-bg)] text-[var(--dp-accent-text)]"><Target size={22} aria-hidden="true" /></span>
          <h2 className="mt-4 text-[16px] font-bold text-[var(--dp-text-primary)]">No goals yet</h2>
          <p className="mt-1 max-w-sm text-[13px] text-[var(--dp-text-secondary)]">Track a card's welcome bonus, a monthly profit target, old stock to clear, and more. Progress fills in from your records.</p>
          <button type="button" onClick={() => setBuilder({ goal: null })} className="page-btn mt-5 inline-flex items-center gap-2 rounded-xl page-btn-primary px-4 py-2.5 text-[14px] font-bold ">
            <Plus size={16} aria-hidden="true" /> New goal
          </button>
        </div>
      ) : (
        <>
          {shownActive.length > 0 ? grid(shownActive) : <p className="text-[13px] text-[var(--dp-text-secondary)]">No active goals here.</p>}
          {shownPaused.length > 0 && (
            <section aria-labelledby="paused-goals" className="space-y-3">
              <h2 id="paused-goals" className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[var(--dp-text-label)]">Paused</h2>
              {grid(shownPaused, shownActive.length)}
            </section>
          )}
        </>
      )}

      {builder && <GoalBuilder goal={builder.goal} mutations={mutations} onClose={() => setBuilder(null)} />}
      {updating && <UpdateProgress goal={updating} cards={cards} mutations={mutations} onClose={() => setUpdating(null)} />}
    </div>
  );
}
