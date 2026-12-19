import React from 'react';
import { usePaymentMethods } from '../../hooks/useApi';

// "Paid to" on a marketplace or cash-out: the debit card its payouts land on.
// A sale paid with no Paid to gets this card; past ones show on the To-Do.
export default function PaidToSelect({ value, onChange, accent = 'green' }) {
  const { data: methods = [], isLoading } = usePaymentMethods();
  const debits = methods.filter((m) => /debit/i.test(m.type || '')) // older cards: "Debit Card";
  const missing = value && !isLoading && !debits.some((m) => m.id === value);
  return (
    <div>
      <label htmlFor="paid-to-card" className="block text-xs text-gray-400 mb-1.5">Paid to</label>
      <select
        id="paid-to-card"
        value={value || ''}
        onChange={(e) => onChange(e.target.value || null)}
        disabled={isLoading || (!debits.length && !value)}
        className={`w-full min-h-[44px] bg-[#0d0d18] border border-white/10 rounded-lg px-3 py-2 text-base sm:text-sm text-white focus:outline-none ${accent === 'amber' ? 'focus:border-amber-500/50' : 'focus:border-green-500/50'}`}
      >
        <option value="">Not set</option>
        {debits.map((m) => <option key={m.id} value={m.id}>{m.name}{m.last4 ? ` ••${m.last4}` : ''}</option>)}
        {missing && <option value={value}>A card that is no longer a debit card</option>}
      </select>
      <p className="text-xs text-gray-500 mt-1">
        {debits.length || value
          ? 'The debit card payouts land on. A sale marked paid with no Paid to gets it, and past ones show on your To-Do to fill.'
          : 'Add a debit card in Payment Methods to pick where payouts land.'}
      </p>
    </div>
  );
}
