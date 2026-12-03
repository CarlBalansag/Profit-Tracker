import React, { useState } from 'react';
import { X } from 'lucide-react';
import { useCashoutConnections } from '../../hooks/useApi';

const INPUT = 'w-full rounded-lg border border-[color:var(--dp-border)] bg-[var(--dp-card-bg)] px-3 py-2 text-base sm:text-sm text-[var(--dp-text-primary)] placeholder-gray-600 focus:outline-none focus:border-[var(--accent)]';
const STATES = 'AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY'.split(' ');

// Its aria-label leaves it out of the shared 44px rule for text buttons, so it
// sets its own touch height (important: an unlayered phone rule caps it at 32px).
const BTN = 'page-btn page-btn-secondary shrink-0 pointer-coarse:!min-h-[44px]';
const CHIP = 'inline-flex min-h-[36px] max-w-full items-center gap-1 overflow-hidden rounded-full border border-white/10 py-1 pl-3 pr-1 text-sm text-gray-200';

const wordsOf = (text) => text.split(',').map((w) => w.trim()).filter(Boolean);

/**
 * How store orders with no matching purchase are sorted (api
 * services/email/sorting.js): ship-to names and words that always mean personal; the home state is for cash-out deliveries. Saved through the automation setting.
 */
export default function OrderSorting({ automation, save }) {
  const [words, setWords] = useState((automation?.personalWords || []).join(', '));
  const saveWords = () => {
    const next = wordsOf(words);
    if (next.join('|') !== (automation?.personalWords || []).join('|')) save.mutate({ personalWords: next });
  };
  const { data: connections = [] } = useCashoutConnections();
  const cashoutNames = automation?.cashoutNames || [];
  const personalNames = automation?.personalNames || [];
  const [cashName, setCashName] = useState('');
  const [cashId, setCashId] = useState('');
  const [personal, setPersonal] = useState('');
  const labelOf = (id) => { const c = connections.find((x) => x.id === id); return c ? c.displayName || c.provider : 'Removed cash-out'; };
  const addCashout = () => {
    const name = cashName.trim();
    if (!name || !cashId) return;
    save.mutate({ cashoutNames: [...cashoutNames.filter((e) => e.name.toLowerCase() !== name.toLowerCase()), { name, connectionId: cashId }] });
    setCashName('');
  };
  const addPersonal = () => {
    const name = personal.trim();
    if (!name || personalNames.some((n) => n.toLowerCase() === name.toLowerCase())) return;
    save.mutate({ personalNames: [...personalNames, name] });
    setPersonal('');
  };
  return (
    <div className="mt-3 space-y-4 border-t border-white/[0.06] pt-3">
      <div>
        <p className="text-sm font-medium text-gray-200">Orders that match no purchase</p>
        <p className="mt-0.5 max-w-prose text-xs text-gray-500">
          Likely resale ones go to your To-Do to add. Personal ones are set aside under Not business, where you can bring them back.
        </p>
      </div>
      <div>
        <label htmlFor="sort-home-state" className="block text-sm text-gray-200">Your home state</label>
        <p className="text-xs text-gray-500">Used for cash-out sales: an order delivered to a state other than this one counts as delivered straight to the cash-out. One delivered here counts as delivered to you.</p>
        <select id="sort-home-state" value={automation?.homeState || ''} onChange={(e) => save.mutate({ homeState: e.target.value || null })} className={`${INPUT} mt-1.5 max-w-[12rem]`}>
          <option value="">Not set</option>
          {STATES.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
      </div>
      <div>
        <label htmlFor="sort-tracking-todos" className="block text-sm text-gray-200">Ask for tracking numbers on</label>
        <p className="text-xs text-gray-500">When Amazon says an order shipped without a tracking number, your To-Do asks for it.</p>
        <select id="sort-tracking-todos" value={automation?.trackingTodos === 'all' ? 'all' : 'cashout'} onChange={(e) => save.mutate({ trackingTodos: e.target.value })} className={`${INPUT} mt-1.5 max-w-[16rem]`}>
          <option value="cashout">Cash-out orders only</option>
          <option value="all">All Amazon orders</option>
        </select>
      </div>
      <div>
        <label htmlFor="sort-personal-words" className="block text-sm text-gray-200">Always personal</label>
        <p className="text-xs text-gray-500">Words in an item or Amazon category, separated by commas.</p>
        <input
          id="sort-personal-words"
          type="text"
          value={words}
          onChange={(e) => setWords(e.target.value)}
          onBlur={saveWords}
          onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
          placeholder="Purina, Pet Supplies, Skin Care"
          className={`${INPUT} mt-1.5 max-w-md`}
        />
      </div>
      <div>
        <p className="text-sm text-gray-200">Ship-to names for cash-outs</p>
        <p className="text-xs text-gray-500">When an Amazon order ships to this name, it&apos;s for that cash-out (e.g. CSG → EB).</p>
        {cashoutNames.length > 0 && (
          <ul className="mt-1.5 flex flex-wrap gap-2">
            {cashoutNames.map((e) => (
              <li key={e.name} className={CHIP}>
                <span className="min-w-0 max-w-[16rem] line-clamp-2">{e.name} <span className="text-gray-500">→ {labelOf(e.connectionId)}</span></span>
                <button type="button" aria-label={`Remove ${e.name}`} onClick={() => save.mutate({ cashoutNames: cashoutNames.filter((x) => x.name !== e.name) })} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-gray-400 [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-11 hover:bg-white/[0.06]"><X size={14} aria-hidden="true" /></button>
              </li>
            ))}
          </ul>
        )}
        {connections.length === 0
          ? <p className="mt-1.5 text-xs text-gray-500">Connect a cash-out first, then add names for it.</p>
          : (
            <div className="mt-1.5 flex flex-wrap items-center gap-2">
              <input aria-label="Ship-to name for a cash-out" type="text" value={cashName} maxLength={60} onChange={(e) => setCashName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') addCashout(); }} placeholder="Name, like CSG" className={`${INPUT} min-w-0 flex-1 basis-full min-[480px]:basis-40 sm:max-w-[14rem]`} />
              <select aria-label="Cash-out" value={cashId} onChange={(e) => setCashId(e.target.value)} className={`${INPUT} min-w-0 flex-1 basis-32 sm:max-w-[12rem]`}>
                <option value="">Pick a cash-out</option>
                {connections.map((c) => <option key={c.id} value={c.id}>{c.displayName || c.provider}</option>)}
              </select>
              <button type="button" onClick={addCashout} aria-label="Add cash-out name" className={BTN}>Add</button>
            </div>
          )}
      </div>
      <div>
        <p className="text-sm text-gray-200">Ship-to names that are personal</p>
        <p className="text-xs text-gray-500">Amazon orders shipped to these names are set aside as personal.</p>
        {personalNames.length > 0 && (
          <ul className="mt-1.5 flex flex-wrap gap-2">
            {personalNames.map((n) => (
              <li key={n} className={CHIP}>
                <span className="min-w-0 max-w-[16rem] line-clamp-2">{n}</span>
                <button type="button" aria-label={`Remove ${n}`} onClick={() => save.mutate({ personalNames: personalNames.filter((x) => x !== n) })} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-gray-400 [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-11 hover:bg-white/[0.06]"><X size={14} aria-hidden="true" /></button>
              </li>
            ))}
          </ul>
        )}
        <div className="mt-1.5 flex flex-wrap items-center gap-2">
          <input aria-label="Personal ship-to name" type="text" value={personal} maxLength={60} onChange={(e) => setPersonal(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') addPersonal(); }} placeholder="Name, like Nick" className={`${INPUT} min-w-0 flex-1 basis-40 sm:max-w-[14rem]`} />
          <button type="button" onClick={addPersonal} aria-label="Add personal name" className={BTN}>Add</button>
        </div>
      </div>
    </div>
  );
}
