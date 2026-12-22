import { useState } from 'react';
import { AtSign } from 'lucide-react';
import { useFriendsActions } from '../../hooks/useFriends';
import { DELAY_OPTIONS } from './friendsFormat';

const INPUT = 'w-full min-w-0 rounded-lg border border-[color:var(--dp-border)] bg-[var(--dp-card-bg)] px-3 py-2 text-base sm:text-sm text-[var(--dp-text-primary)] placeholder:text-[var(--dp-text-label)]';
const LABEL = 'block text-xs font-semibold text-[var(--dp-field-label)]';

// First visit to Friends: pick the name and username followers will see,
// and what new followers get by default.
export default function FriendSetupCard({ intro, onSaved }) {
  const { saveMe } = useFriendsActions();
  const [name, setName] = useState('');
  const [handle, setHandle] = useState('');
  const [buys, setBuys] = useState(true);
  const [sales, setSales] = useState(true);
  const [profit, setProfit] = useState(false);
  const [delay, setDelay] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const save = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const me = await saveMe({
        display_name: name, handle, default_buys: buys, default_sales: sales, default_profit: sales && profit, buy_delay_minutes: delay,
      });
      onSaved?.(me);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const check = (label, checked, onChange, disabled = false) => (
    <label className={`inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-[color:var(--dp-border)] px-3 text-sm ${disabled ? 'opacity-50' : 'cursor-pointer'} text-[var(--dp-text-primary)]`}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} className="h-4 w-4 accent-[var(--dp-accent-solid)]" />
      {label}
    </label>
  );

  return (
    <form onSubmit={save} className="card max-w-xl space-y-5 p-4 sm:p-5">
      <div>
        <h2 className="text-base font-semibold text-[var(--dp-text-primary)]">Set up Friends</h2>
        <p className="mt-1 text-sm text-[var(--dp-text-secondary)]">{intro || 'Pick the name and username people use to follow you. Followers never see your email.'}</p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <label htmlFor="friend-name" className={LABEL}>Name</label>
          <input id="friend-name" className={INPUT} value={name} maxLength={40} autoComplete="name" onChange={(e) => setName(e.target.value)} placeholder="Carl B." />
        </div>
        <div className="space-y-1.5">
          <label htmlFor="friend-handle" className={LABEL}>Username</label>
          <div className="flex items-center rounded-lg border border-[color:var(--dp-border)] bg-[var(--dp-card-bg)] pl-3 focus-within:border-[color:var(--dp-border-hover)]">
            <AtSign className="h-4 w-4 shrink-0 text-[var(--dp-text-label)]" aria-hidden="true" />
            <input id="friend-handle" className={`${INPUT} border-0 bg-transparent pl-1.5 focus:outline-none`} value={handle} maxLength={20} autoCapitalize="none" autoCorrect="off" spellCheck={false} onChange={(e) => setHandle(e.target.value)} placeholder="carlflips" />
          </div>
          <p className="text-[11px] text-[var(--dp-text-label)]">3 to 20 letters, numbers, dots or underscores.</p>
        </div>
      </div>
      <fieldset className="space-y-2">
        <legend className={LABEL}>What new followers see</legend>
        <div className="flex flex-wrap gap-2">
          {check('Buys', buys, setBuys)}
          {check('Sales', sales, (on) => { setSales(on); if (!on) setProfit(false); })}
          {check('Profit', sales && profit, setProfit, !sales)}
        </div>
        <p className="text-[11px] text-[var(--dp-text-label)]">You can change this for each follower later. Profit needs Sales.</p>
      </fieldset>
      <fieldset className="space-y-2">
        <legend className={LABEL}>Followers see your buys</legend>
        <div className="flex flex-wrap gap-2">
          {DELAY_OPTIONS.map(([value, label]) => (
            <label key={value} className={`inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-lg border px-3 text-sm ${delay === value ? 'border-[color:var(--dp-accent-solid)] bg-[var(--dp-accent-bg)] text-[var(--dp-accent-text)]' : 'border-[color:var(--dp-border)] text-[var(--dp-text-primary)]'}`}>
              <input type="radio" name="friend-delay" className="sr-only" checked={delay === value} onChange={() => setDelay(value)} />
              {label}
            </label>
          ))}
        </div>
      </fieldset>
      {error && <p role="alert" className="text-sm text-[var(--dp-red-text)]">{error}</p>}
      <div className="flex justify-end">
        <button type="submit" disabled={busy || !name.trim() || !handle.trim()} className="page-btn page-btn-primary">{busy ? 'Saving…' : 'Save'}</button>
      </div>
    </form>
  );
}
