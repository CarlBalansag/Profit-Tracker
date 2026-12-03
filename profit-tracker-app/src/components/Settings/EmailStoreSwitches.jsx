import React from 'react';
import { useEmailAutomation, useEmailOrderMutations, useEmailRules } from '../../hooks/useApi';

const PANEL = 'rounded-xl border border-gray-800 bg-[#12121A] p-5 sm:p-6 space-y-3';

/**
 * Which stores ProfitTracker reads in your email. Only Amazon can be turned
 * on for now, and it starts off; the other stores are listed as coming later
 * and are never searched or read. Emails and orders already found stay put.
 */
export default function EmailStoreSwitches() {
  const { data: rules } = useEmailRules();
  const { data: automation } = useEmailAutomation();
  const { automation: save } = useEmailOrderMutations();
  const stores = rules?.stores || [];
  if (!stores.length || !automation) return null;
  const on = automation.enabledStores || [];
  const ready = stores.filter((s) => s.ready);
  const later = stores.filter((s) => !s.ready);
  const toggle = (key, checked) => save.mutate({ enabledStores: checked ? [...new Set([...on, key])] : on.filter((k) => k !== key) });

  return (
    <section aria-labelledby="email-store-switches" className={PANEL}>
      <div>
        <h2 id="email-store-switches" className="text-sm font-bold text-white">Stores to read</h2>
        <p className="mt-1 max-w-prose text-xs text-gray-500">Turn a store on to have its order emails read. What was already found stays.</p>
      </div>
      <div className="grid grid-cols-1 gap-x-4 min-[420px]:grid-cols-2 lg:grid-cols-3">
        {ready.map((s) => (
          <label key={s.key} className="flex min-h-[44px] items-center gap-3 text-sm text-gray-200">
            <input type="checkbox" checked={on.includes(s.key)} onChange={(e) => toggle(s.key, e.target.checked)} className="h-5 w-5 shrink-0 accent-[var(--accent)]" />
            <span className="min-w-0 truncate">{s.label}</span>
          </label>
        ))}
      </div>
      {later.length > 0 && (
        <p className="max-w-prose text-xs text-gray-500">
          Coming later: {later.map((s) => s.label).join(', ')}. Their emails aren’t read yet.
        </p>
      )}
    </section>
  );
}
