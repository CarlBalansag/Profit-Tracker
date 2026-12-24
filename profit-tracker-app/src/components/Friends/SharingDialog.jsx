import { Fragment, useEffect, useRef, useState } from 'react';
import { AtSign, ChevronRight, Eye, Lock, UserMinus } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { useFriendsActions, useFriendsMe } from '../../hooks/useFriends';
import FriendDialog from './FriendDialog';
import { DELAY_OPTIONS, firstName } from './friendsFormat';

const KEYS = [['buys', 'Buys'], ['sales', 'Sales'], ['profit', 'Profit']];
const H3 = 'text-xs font-semibold uppercase tracking-wider text-[var(--dp-text-label)]';
const NOTE = 'text-xs text-[var(--dp-text-label)]';
const INPUT = 'w-full min-w-0 rounded-lg border border-[color:var(--dp-border)] bg-[var(--dp-card-bg)] px-3 py-2 text-base text-[var(--dp-text-primary)] sm:text-sm';
const withRule = (shares, key) => {
  const next = { ...shares, [key]: !shares[key] };
  if (!next.sales) next.profit = false;
  return next;
};

// Your side of Friends: your name, what each follower sees, the buy delay,
// pause, and the people you removed. Every change saves as it's made.
export default function SharingDialog({ onClose, focusFollowerId }) {
  const me = useFriendsMe();
  const actions = useFriendsActions();
  const navigate = useNavigate();
  const [draft, setDraft] = useState({});
  const [expanded, setExpanded] = useState(focusFollowerId || null);
  const [removing, setRemoving] = useState(null);
  const [removeBusy, setRemoveBusy] = useState(false);
  const [editing, setEditing] = useState(null);
  const [error, setError] = useState('');

  const data = me.data;
  const settings = data?.settings;

  useEffect(() => {
    if (focusFollowerId && data) document.getElementById(`follower-${focusFollowerId}`)?.scrollIntoView?.({ block: 'center' });
  }, [focusFollowerId, data]);

  // Shown at once; put back if the save fails. Saves for one setting go one
  // at a time in the order made, so two quick taps can't land reversed and
  // leave the server sharing more than the screen shows.
  const queues = useRef({});
  const save = (key, value, request) => {
    setError('');
    setDraft((prev) => ({ ...prev, [key]: value }));
    const run = (queues.current[key] || Promise.resolve()).then(request);
    queues.current[key] = run.catch(() => {});
    run.catch((err) => {
      setError(err.message);
      setDraft((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    });
  };

  const defaults = draft.defaults ?? (settings && { buys: settings.default_buys, sales: settings.default_sales, profit: settings.default_profit });
  const toggleDefault = (key) => {
    const next = withRule(defaults, key);
    save('defaults', next, () => actions.saveMe({ default_buys: next.buys, default_sales: next.sales, default_profit: next.profit }));
  };
  const toggleFollower = (follower, key) => {
    const next = withRule(draft[`f:${follower.user_id}`] ?? follower.shares, key);
    save(`f:${follower.user_id}`, next, () => actions.setFollowerShares(follower.user_id, next));
  };
  const delay = draft.delay ?? settings?.buy_delay_minutes ?? 0;
  const paused = draft.paused ?? settings?.paused ?? false;

  const saveName = async (event) => {
    event.preventDefault();
    setError('');
    try {
      await actions.saveMe({ display_name: editing.display_name, handle: editing.handle });
      setEditing(null);
    } catch (err) {
      setError(err.message);
    }
  };

  const confirmRemove = async () => {
    setRemoveBusy(true);
    try {
      await actions.removeFollower(removing.user_id);
      toast.success(`Removed ${firstName(removing.display_name)}`);
      setExpanded(null);
      setRemoving(null);
    } catch (err) {
      setError(err.message);
      setRemoving(null);
    } finally {
      setRemoveBusy(false);
    }
  };

  const checkbox = (label, checked, onChange, disabled = false) => (
    <td className="p-0 text-center">
      <label className={`inline-flex h-11 w-11 items-center justify-center ${disabled ? 'cursor-not-allowed opacity-40' : 'cursor-pointer'}`}>
        <input type="checkbox" aria-label={label} checked={checked} disabled={disabled} onChange={onChange} className="h-4 w-4 accent-[var(--dp-accent-solid)]" />
      </label>
    </td>
  );

  if (removing) {
    const name = firstName(removing.display_name);
    return (
      <FriendDialog
        title={`Remove ${name}?`}
        onClose={() => { if (!removeBusy) setRemoving(null); }}
        footer={(
          <>
            <button type="button" disabled={removeBusy} onClick={() => setRemoving(null)} className="page-btn page-btn-secondary">Go back</button>
            <button type="button" disabled={removeBusy} onClick={confirmRemove} className="page-btn bg-red-600 text-white hover:bg-red-500">{removeBusy ? 'Removing…' : `Remove ${name}`}</button>
          </>
        )}
      >
        <p className="text-sm text-[var(--dp-text-secondary)]">They won&apos;t see anything of yours and can&apos;t follow you again until you allow them.</p>
      </FriendDialog>
    );
  }

  let body;
  if (me.isLoading) {
    body = <p className={NOTE}>Loading…</p>;
  } else if (me.isError || !data) {
    body = <p className="text-sm text-[var(--dp-red-text)]">Sharing couldn&apos;t load. Check your connection and try again.</p>;
  } else {
    body = (
      <>
        <section className="space-y-2">
          <h3 className={H3}>You</h3>
          {editing ? (
            <form onSubmit={saveName} className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <label htmlFor="sharing-name" className="block text-xs font-semibold text-[var(--dp-field-label)]">Name</label>
                  <input id="sharing-name" className={INPUT} maxLength={40} value={editing.display_name} onChange={(e) => setEditing({ ...editing, display_name: e.target.value })} />
                </div>
                <div className="space-y-1">
                  <label htmlFor="sharing-handle" className="block text-xs font-semibold text-[var(--dp-field-label)]">Username</label>
                  <input id="sharing-handle" className={INPUT} maxLength={20} autoCapitalize="none" autoCorrect="off" spellCheck={false} value={editing.handle} onChange={(e) => setEditing({ ...editing, handle: e.target.value })} />
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <button type="submit" className="page-btn page-btn-primary">Save</button>
                <button type="button" onClick={() => setEditing(null)} className="page-btn page-btn-secondary">Cancel</button>
              </div>
            </form>
          ) : (
            <div className="flex items-center gap-3">
              <div className="min-w-0 flex-1">
                <p className="truncate font-semibold text-[var(--dp-text-primary)]">{data.display_name}</p>
                <p className="flex items-center gap-0.5 truncate text-xs text-[var(--dp-text-label)]"><AtSign className="h-3 w-3" aria-hidden="true" />{data.handle}</p>
              </div>
              <button type="button" onClick={() => setEditing({ display_name: data.display_name || '', handle: data.handle || '' })} className="page-btn page-btn-secondary">Change</button>
            </div>
          )}
          <p className={NOTE}>People follow you by your username. 3 to 20 letters, numbers, dots or underscores.</p>
        </section>

        <section className="space-y-2">
          <h3 className={H3}>What each follower sees</h3>
          <table className="w-full table-fixed border-collapse text-sm">
            <thead>
              <tr className="text-[10px] font-semibold uppercase tracking-normal text-[var(--dp-text-label)]">
                <th className="py-1 text-left font-semibold"><span className="sr-only">Who</span></th>
                {KEYS.map(([, label]) => <th key={label} className="w-14 py-1 font-semibold">{label}</th>)}
              </tr>
            </thead>
            <tbody className="divide-y divide-[color:var(--dp-border)]">
              <tr>
                <th scope="row" className="py-1.5 pr-2 text-left font-normal">
                  <span className="block font-semibold text-[var(--dp-text-primary)]">New followers</span>
                  <span className="block text-[11px] text-[var(--dp-text-label)]">What someone gets when they follow you</span>
                </th>
                {KEYS.map(([key, label]) => checkbox(`New followers: ${label}`, Boolean(defaults[key]), () => toggleDefault(key), key === 'profit' && !defaults.sales))}
              </tr>
              {data.followers.map((follower) => {
                const shares = draft[`f:${follower.user_id}`] ?? follower.shares;
                const open = expanded === follower.user_id;
                const name = firstName(follower.display_name);
                return (
                  <Fragment key={follower.user_id}>
                  <tr id={`follower-${follower.user_id}`}>
                    <th scope="row" className="py-1 pr-2 text-left font-normal">
                      <button type="button" aria-expanded={open} onClick={() => setExpanded(open ? null : follower.user_id)} className="flex min-h-[44px] w-full min-w-0 items-center gap-1.5 text-left">
                        <ChevronRight className={`h-4 w-4 shrink-0 text-[var(--dp-text-label)] transition-transform ${open ? 'rotate-90' : ''}`} aria-hidden="true" />
                        <span className="min-w-0">
                          <span className="block truncate font-semibold text-[var(--dp-text-primary)]">{follower.display_name}</span>
                          <span className="block truncate text-[11px] text-[var(--dp-text-label)]">@{follower.handle}</span>
                        </span>
                      </button>
                    </th>
                    {KEYS.map(([key, label]) => checkbox(`${follower.display_name}: ${label}`, Boolean(shares[key]), () => toggleFollower(follower, key), key === 'profit' && !shares.sales))}
                  </tr>
                  {open && (
                    <tr>
                      <td colSpan={4} className="pb-3 pl-6">
                        <div className="flex flex-wrap gap-2">
                          <button type="button" onClick={() => navigate(`/friends/preview/${encodeURIComponent(follower.user_id)}`)} className="page-btn page-btn-secondary">
                            <Eye className="h-4 w-4" aria-hidden="true" /> See what {name} sees
                          </button>
                          <button type="button" onClick={() => setRemoving(follower)} className="page-btn page-btn-secondary text-[var(--dp-red-text)]">
                            <UserMinus className="h-4 w-4" aria-hidden="true" /> Remove {name}
                          </button>
                        </div>
                      </td>
                    </tr>
                  )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
          {data.followers.length === 0 && <p className={NOTE}>No one follows you yet.</p>}
          <p className={NOTE}>Profit can only be shared when Sales is.</p>
        </section>

        <section className="space-y-3">
          <button type="button" role="switch" aria-checked={paused} onClick={() => save('paused', !paused, () => actions.saveMe({ paused: !paused }))} className="flex min-h-[44px] w-full items-center justify-between gap-3 text-left">
            <span className="min-w-0">
              <span className="block font-semibold text-[var(--dp-text-primary)]">Pause sharing</span>
              <span className="block text-xs text-[var(--dp-text-label)]">Followers see nothing from you while this is on.</span>
            </span>
            <span aria-hidden="true" className={`relative inline-flex h-6 w-11 shrink-0 rounded-full transition-colors ${paused ? 'bg-[var(--dp-accent-solid)]' : 'bg-[var(--dp-neutral-bg)] ring-1 ring-[color:var(--dp-border)]'}`}>
              <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform ${paused ? 'translate-x-5' : 'translate-x-0.5'}`} />
            </span>
          </button>
          <div className="space-y-1">
            <label htmlFor="sharing-delay" className={`block ${H3}`}>Followers see your buys</label>
            <select id="sharing-delay" value={delay} onChange={(e) => save('delay', Number(e.target.value), () => actions.saveMe({ buy_delay_minutes: Number(e.target.value) }))} className={INPUT}>
              {DELAY_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
            <p className={NOTE}>A delay stops someone racing you to the same restock.</p>
          </div>
        </section>

        {data.removed.length > 0 && (
          <section className="space-y-2">
            <h3 className={H3}>Removed</h3>
            <ul className="divide-y divide-[color:var(--dp-border)]">
              {data.removed.map((person) => (
                <li key={person.user_id} className="flex items-center gap-3 py-1.5">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-semibold text-[var(--dp-text-primary)]">{person.display_name}</p>
                    <p className="truncate text-[11px] text-[var(--dp-text-label)]">@{person.handle}</p>
                  </div>
                  <button type="button" onClick={() => actions.allowAgain(person.user_id).catch((err) => setError(err.message))} className="page-btn page-btn-secondary">Allow again</button>
                </li>
              ))}
            </ul>
            <p className={NOTE}>Allowing someone again lets them follow you. It doesn't add them back.</p>
          </section>
        )}

        <div className="rounded-lg border border-[color:var(--dp-border)] bg-[var(--dp-neutral-bg)] p-3">
          <p className="flex items-center gap-1.5 text-sm font-semibold text-[var(--dp-text-primary)]"><Lock className="h-3.5 w-3.5" aria-hidden="true" /> Never shared</p>
          <p className="mt-1 text-xs text-[var(--dp-text-secondary)]">Notes, receipts, order and tracking numbers, buyer names and addresses, and your cards, accounts and payouts.</p>
        </div>
      </>
    );
  }

  return (
    <FriendDialog title="Sharing" onClose={onClose} footer={<button type="button" onClick={onClose} className="page-btn page-btn-primary">Done</button>}>
      {error && <p role="alert" className="text-sm text-[var(--dp-red-text)]">{error}</p>}
      {body}
    </FriendDialog>
  );
}
