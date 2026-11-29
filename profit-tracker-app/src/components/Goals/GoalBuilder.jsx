import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, X } from 'lucide-react';
import { useModalKeyboard } from '../../hooks/useModalKeyboard';
import { usePaymentMethods } from '../../hooks/useApi';
import { localToday } from '../../utils/returnWindow';
import { formatWholeDollars } from '../../utils/money';
import { GOAL_TYPES, typeOf, goalName, formatValue, shortDate } from './goalMeta';

const REPEAT_OPTIONS = [['week', 'Every week'], ['month', 'Every month'], ['quarter', 'Every quarter'], ['year', 'Every year']];
const CARD_WINDOWS = [['3', '3 months'], ['6', '6 months'], ['12', '12 months'], ['custom', 'Pick a date']];

// The day before `months` months after `key` (YYYY-MM-DD): a card opened
// Oct 1 with 3 months to spend has until Dec 31.
function bonusDeadline(key, months) {
  const [y, m, d] = key.split('-').map(Number);
  const end = new Date(Date.UTC(y, m - 1 + months, d));
  end.setUTCDate(end.getUTCDate() - 1);
  return end.toISOString().slice(0, 10);
}
function nextTaxDeadline(today) {
  const y = Number(today.slice(0, 4));
  const dates = [`${y}-04-15`, `${y}-06-15`, `${y}-09-15`, `${y + 1}-01-15`];
  return dates.find((d) => d > today) || `${y + 1}-04-15`;
}

// A blank form for a goal type, with sensible defaults.
function blankForm(metric) {
  const today = localToday();
  const form = {
    metric, name: '', target: '', when: 'repeat', repeat: 'month', start_date: today, end_date: '',
    payment_method_id: '', include_expenses: false, reward: '', reward_value: '', stock_days: '60', manual_progress: '', months: '3',
  };
  if (metric === 'cardSpend') Object.assign(form, { when: 'dates', end_date: bonusDeadline(today, 3) });
  if (metric === 'oldStock') Object.assign(form, { when: 'dates', end_date: bonusDeadline(today, 1) });
  if (metric === 'taxSetAside') Object.assign(form, { when: 'dates', end_date: nextTaxDeadline(today) });
  if (metric === 'roi') form.repeat = 'quarter';
  return form;
}
const formOf = (goal) => ({
  ...blankForm(goal.metric),
  name: goal.name || '',
  target: goal.target ?? '',
  when: goal.repeat ? 'repeat' : 'dates',
  repeat: goal.repeat || 'month',
  start_date: goal.start_date || localToday(),
  end_date: goal.end_date || '',
  payment_method_id: goal.payment_method_id || '',
  include_expenses: Boolean(goal.include_expenses),
  reward: goal.reward || '',
  reward_value: goal.reward_value ?? '',
  stock_days: String(goal.stock_days || 60),
  manual_progress: goal.manual_progress ?? '',
  months: 'custom',
});

// What the API is sent for a form.
function payloadOf(form) {
  const base = {
    metric: form.metric,
    name: form.name.trim() || null,
    target: form.target === '' ? null : form.target,
    repeat: form.when === 'repeat' ? form.repeat : null,
    start_date: form.when === 'dates' ? form.start_date : null,
    end_date: form.when === 'dates' ? form.end_date : null,
    reward: form.reward.trim() || null,
    reward_value: form.reward_value === '' ? null : form.reward_value,
  };
  if (form.metric === 'cardSpend') Object.assign(base, { payment_method_id: form.payment_method_id || null, include_expenses: form.include_expenses });
  if (form.metric === 'oldStock') base.stock_days = form.stock_days || 60;
  if (form.metric === 'custom') base.manual_progress = form.manual_progress === '' ? 0 : form.manual_progress;
  return base;
}

const field = 'w-full rounded-xl border border-[color:var(--dp-border)] bg-[var(--dp-bg)] px-3 py-2.5 text-[16px] sm:text-sm text-[var(--dp-text-primary)] focus:outline-none focus:border-[color:var(--dp-accent)]';
const labelCls = 'mb-1.5 block text-[12px] font-semibold text-[var(--dp-text-label)]';

function Seg({ options, value, onChange, label }) {
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-1 rounded-xl bg-[var(--dp-bg)] p-1">
      {options.map(([v, text]) => (
        <button
          key={v} type="button" role="radio" aria-checked={value === v} onClick={() => onChange(v)}
          className={`min-h-[36px] flex-1 rounded-lg px-3 text-[13px] font-semibold transition-colors ${value === v ? 'bg-[var(--dp-card-bg)] text-[var(--dp-text-primary)] dp-elevated' : 'text-[var(--dp-text-secondary)] hover:text-[var(--dp-text-primary)]'}`}
        >{text}</button>
      ))}
    </div>
  );
}

/**
 * New goal / edit goal. New: pick what to work toward, then a short form.
 * Edit: straight to the form, with Pause and Delete. While the form is filled
 * in, the server previews the goal (deadline, what's done already, what each
 * day needs) without saving anything.
 */
export default function GoalBuilder({ goal, mutations, onClose }) {
  const editing = Boolean(goal);
  const [form, setForm] = useState(() => (goal ? formOf(goal) : null));
  const [error, setError] = useState('');
  const [preview, setPreview] = useState(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const { data: cards = [] } = usePaymentMethods();
  const saving = mutations.create.isPending || mutations.update.isPending || mutations.remove.isPending;
  const modalRef = useModalKeyboard(true, () => { if (!saving) onClose(); });
  // A card's "3 months" from the open date sets its deadline.
  const set = (patch) => setForm((f) => {
    const next = { ...f, ...patch };
    if (next.metric === 'cardSpend' && next.months !== 'custom' && next.start_date) {
      next.end_date = bonusDeadline(next.start_date, Number(next.months));
    }
    return next;
  });
  const type = form ? typeOf(form.metric) : null;

  // Preview, a moment after the last change (only once there is a target).
  const payload = useMemo(() => (form ? payloadOf(form) : null), [form]);
  const previewSeq = useRef(0);
  useEffect(() => {
    if (!payload || !payload.target) return undefined;
    const seq = ++previewSeq.current;
    const timer = setTimeout(() => {
      mutations.preview(editing ? { ...payload, id: goal.id } : payload)
        .then((result) => { if (seq === previewSeq.current) setPreview(result); })
        .catch(() => { if (seq === previewSeq.current) setPreview(null); });
    }, 350);
    return () => clearTimeout(timer);
  }, [payload]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = (e) => {
    e.preventDefault();
    setError('');
    const done = { onSuccess: onClose, onError: (err) => setError(err.message) };
    if (editing) mutations.update.mutate({ id: goal.id, ...payload }, done);
    else mutations.create.mutate({ ...payload, active: true }, done);
  };
  const togglePause = () => mutations.update.mutate({ id: goal.id, active: goal.active === false }, { onSuccess: onClose, onError: (err) => setError(err.message) });
  const remove = () => mutations.remove.mutate(goal.id, { onSuccess: onClose, onError: (err) => setError(err.message) });

  const unitHint = form?.metric === 'roi' ? '%' : ['unitsSold', 'oldStock'].includes(form?.metric) ? 'items' : form?.metric === 'custom' ? '' : '$';

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 backdrop-blur-sm sm:items-center sm:p-4" onMouseDown={(e) => { if (e.target === e.currentTarget && !saving) onClose(); }}>
      <div ref={modalRef} className="flex w-full max-w-[560px] flex-col rounded-t-[22px] border border-[color:var(--dp-border)] bg-[var(--dp-card-bg)] shadow-2xl sm:rounded-[22px]">
        <div className="flex items-center justify-between gap-2 border-b border-[color:var(--dp-border)] px-5 py-3">
          <div className="flex min-w-0 items-center gap-1">
            {!editing && form && (
              <button type="button" aria-label="Back to goal types" onClick={() => { setForm(null); setPreview(null); setError(''); }} className="rounded-lg p-1.5 text-[var(--dp-text-secondary)] hover:bg-[var(--dp-hover-bg)]">
                <ArrowLeft size={18} />
              </button>
            )}
            <h2 className="truncate text-[16px] font-bold text-[var(--dp-text-primary)]">
              {editing ? 'Edit goal' : form ? type.label : 'New goal'}
            </h2>
          </div>
          <button type="button" aria-label="Close" onClick={onClose} disabled={saving} className="rounded-lg p-1.5 text-[var(--dp-text-secondary)] hover:bg-[var(--dp-hover-bg)]">
            <X size={18} />
          </button>
        </div>

        {!form ? (
          <div className="px-5 py-4">
            <p className="mb-3 text-[13px] text-[var(--dp-text-secondary)]">What do you want to work toward?</p>
            <div className="grid grid-cols-1 gap-2 min-[400px]:grid-cols-2">
              {GOAL_TYPES.map((t) => {
                const Icon = t.icon;
                return (
                  <button key={t.metric} type="button" onClick={() => setForm(blankForm(t.metric))} className="flex min-h-[76px] items-start gap-3 rounded-[14px] border border-[color:var(--dp-border)] bg-[var(--dp-bg)] p-3 text-left hover:border-[color:var(--dp-accent)]">
                    <span className="grid h-8 w-8 shrink-0 place-items-center rounded-[10px] bg-[var(--dp-card-bg)] text-[var(--dp-accent-text)]"><Icon size={16} aria-hidden="true" /></span>
                    <span className="min-w-0">
                      <span className="block text-[14px] font-bold text-[var(--dp-text-primary)]">{t.label}</span>
                      <span className="mt-0.5 block text-[12px] leading-snug text-[var(--dp-text-secondary)]">{t.hint}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        ) : (
          <form onSubmit={save} className="flex min-h-0 flex-col">
            <div className="space-y-3 px-5 py-4">
              {form.metric === 'cardSpend' && (
                <div>
                  <label className={labelCls}>Card</label>
                  <select className={field} value={form.payment_method_id} onChange={(e) => set({ payment_method_id: e.target.value })} required>
                    <option value="">Pick a card…</option>
                    {cards.map((c) => <option key={c.id} value={c.id}>{c.name}{c.last4 ? ` ••${c.last4}` : ''}</option>)}
                  </select>
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div className="min-w-0">
                  <label className={labelCls}>{form.metric === 'cardSpend' ? 'Spend needed' : form.metric === 'roi' ? 'Keep ROI at least' : 'Target'}{unitHint ? ` (${unitHint})` : ''}</label>
                  <input className={field} type="number" inputMode="decimal" min="0" step="any" required value={form.target} onChange={(e) => set({ target: e.target.value })} placeholder={form.metric === 'roi' ? '15' : ['unitsSold', 'oldStock'].includes(form.metric) ? '20' : '2000'} />
                </div>
                {form.metric === 'cardSpend' ? (
                  <div className="min-w-0">
                    <label className={labelCls}>Bonus</label>
                    <input className={field} value={form.reward} maxLength={80} onChange={(e) => set({ reward: e.target.value })} placeholder="90,000 points" />
                  </div>
                ) : form.metric === 'oldStock' ? (
                  <div className="min-w-0">
                    <label className={labelCls}>Old means on hand (days)</label>
                    <input className={field} type="number" inputMode="numeric" min="1" max="3650" value={form.stock_days} onChange={(e) => set({ stock_days: e.target.value })} />
                  </div>
                ) : form.metric === 'custom' ? (
                  <div className="min-w-0">
                    <label className={labelCls}>Done so far</label>
                    <input className={field} type="number" inputMode="decimal" min="0" step="any" value={form.manual_progress} onChange={(e) => set({ manual_progress: e.target.value })} placeholder="0" />
                  </div>
                ) : null}
              </div>

              {form.metric === 'cardSpend' ? (
                <>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="min-w-0">
                      <label className={labelCls}>Card opened</label>
                      <input className={field} type="date" required value={form.start_date} onChange={(e) => set({ start_date: e.target.value })} />
                    </div>
                    <div className="min-w-0">
                      <label className={labelCls}>Time to spend</label>
                      <select className={field} value={form.months} onChange={(e) => set({ months: e.target.value })}>
                        {CARD_WINDOWS.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
                      </select>
                    </div>
                  </div>
                  {form.months === 'custom' && (
                    <div>
                      <label className={labelCls}>Spend by</label>
                      <input className={field} type="date" required value={form.end_date} min={form.start_date} onChange={(e) => set({ end_date: e.target.value })} />
                    </div>
                  )}
                  <div className="grid grid-cols-2 gap-3">
                    <div className="min-w-0">
                      <label className={labelCls}>Bonus worth ($)</label>
                      <input className={field} type="number" inputMode="decimal" min="0" step="any" value={form.reward_value} onChange={(e) => set({ reward_value: e.target.value })} placeholder="Optional" />
                    </div>
                    <div className="min-w-0">
                      <label className={labelCls}>What counts</label>
                      <select className={field} value={form.include_expenses ? 'all' : 'purchases'} onChange={(e) => set({ include_expenses: e.target.value === 'all' })}>
                        <option value="purchases">Purchases</option>
                        <option value="all">Purchases + expenses</option>
                      </select>
                    </div>
                  </div>
                </>
              ) : (
                <>
                  <div>
                    <span className={labelCls}>When</span>
                    <Seg label="When" options={[['repeat', 'Repeats'], ['dates', 'Set dates']]} value={form.when} onChange={(when) => set({ when, end_date: form.end_date || bonusDeadline(form.start_date, 1) })} />
                  </div>
                  {form.when === 'repeat' ? (
                    <div>
                      <label className={labelCls}>Starts over</label>
                      <select className={field} value={form.repeat} onChange={(e) => set({ repeat: e.target.value })}>
                        {REPEAT_OPTIONS.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
                      </select>
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 gap-3">
                      <div className="min-w-0">
                        <label className={labelCls}>From</label>
                        <input className={field} type="date" required value={form.start_date} onChange={(e) => set({ start_date: e.target.value })} />
                      </div>
                      <div className="min-w-0">
                        <label className={labelCls}>Until</label>
                        <input className={field} type="date" required value={form.end_date} min={form.start_date} onChange={(e) => set({ end_date: e.target.value })} />
                      </div>
                    </div>
                  )}
                </>
              )}

              <div>
                <label className={labelCls}>Name (optional)</label>
                <input className={field} value={form.name} maxLength={80} onChange={(e) => set({ name: e.target.value })} placeholder={goalName({ ...payloadOf(form), name: null, payment_method_name: cards.find((c) => c.id === form.payment_method_id)?.name }, cards)} />
              </div>

              {payload?.target && preview?.progress && preview.metric === form.metric && (
                <p className="rounded-[14px] bg-[var(--dp-accent-bg)] px-3 py-2.5 text-[13px] leading-relaxed text-[var(--dp-text-primary)]" aria-live="polite">
                  {previewText(preview)}
                </p>
              )}
              {error && <p role="alert" className="text-[13px] text-[var(--dp-red-text)]">{error}</p>}
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[color:var(--dp-border)] px-5 py-3">
              {editing && !confirmDelete && (
                <div className="mr-auto flex gap-2">
                  <button type="button" onClick={togglePause} disabled={saving} className="page-btn rounded-xl px-3 py-2 text-[13px] font-semibold text-[var(--dp-text-secondary)] hover:bg-[var(--dp-hover-bg)]">
                    {goal.active === false ? 'Resume' : 'Pause'}
                  </button>
                  <button type="button" onClick={() => setConfirmDelete(true)} disabled={saving} className="page-btn rounded-xl px-3 py-2 text-[13px] font-semibold text-[var(--dp-red-text)] hover:bg-[var(--dp-hover-bg)]">
                    Delete
                  </button>
                </div>
              )}
              {confirmDelete ? (
                <>
                  <span className="mr-auto text-[13px] text-[var(--dp-text-primary)]">Delete this goal?</span>
                  <button type="button" onClick={() => setConfirmDelete(false)} className="page-btn rounded-xl border border-[color:var(--dp-border)] px-4 py-2 text-[13px] font-semibold text-[var(--dp-text-primary)]">Keep</button>
                  <button type="button" onClick={remove} disabled={saving} className="page-btn rounded-xl bg-[var(--dp-red-text)] px-4 py-2 text-[13px] font-bold" style={{ color: '#fff' }}>Delete</button>
                </>
              ) : (
                <>
                  <button type="button" onClick={onClose} disabled={saving} className="page-btn rounded-xl border border-[color:var(--dp-border)] px-4 py-2 text-[13px] font-semibold text-[var(--dp-text-primary)]">Cancel</button>
                  <button type="submit" disabled={saving} className="page-btn rounded-xl page-btn-primary px-4 py-2 text-[13px] font-bold  disabled:opacity-60">
                    {saving ? 'Saving…' : editing ? 'Save' : 'Create goal'}
                  </button>
                </>
              )}
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

// "Deadline Jan 1. You've already spent $5,420 on this card, so you need
// $2,580 more: about $78 a day for 33 days."
function previewText(goal) {
  const p = goal.progress;
  const doneSoFar = formatValue(goal, p.current);
  const lead = goal.repeat ? `This ${goal.repeat} runs ${shortDate(p.from)} – ${shortDate(p.to)}.` : `Deadline ${shortDate(p.to)}.`;
  if (p.status === 'upcoming') return `${lead} It starts ${shortDate(p.from)}.`;
  if (goal.metric === 'roi') return `${lead} Your ROI so far is ${doneSoFar}.`;
  const where = goal.metric === 'cardSpend' ? `You've already spent ${doneSoFar} on this card` : `So far: ${doneSoFar}`;
  if (p.status === 'done') return `${lead} ${where}, so it's already reached.`;
  if (!p.days_left) return `${lead} ${where}.`;
  const perDay = p.unit === 'money' && p.per_day != null ? `: about ${formatWholeDollars(p.per_day)} a day` : '';
  return `${lead} ${where}, so you need ${formatValue(goal, p.remaining)} more${perDay} for ${p.days_left} ${p.days_left === 1 ? 'day' : 'days'}.`;
}
