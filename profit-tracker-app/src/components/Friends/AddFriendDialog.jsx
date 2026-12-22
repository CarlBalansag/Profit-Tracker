import { useRef, useState } from 'react';
import { AtSign, Copy, Link2, Share2 } from 'lucide-react';
import { toast } from 'sonner';
import { useFriendsActions, useFriendsMe } from '../../hooks/useFriends';
import FriendDialog from './FriendDialog';
import { sharesText } from './friendsFormat';

const normalize = (text) => String(text || '').trim().replace(/^@/, '').toLowerCase();
const SEG = 'inline-flex min-h-[36px] flex-1 items-center justify-center rounded-md px-3 text-sm font-semibold transition-colors';
const SEG_ON = 'bg-[var(--dp-accent-bg)] text-[var(--dp-accent-text)]';
const SEG_OFF = 'text-[var(--dp-text-secondary)] hover:text-[var(--dp-text-primary)]';
const NOTE = 'text-xs text-[var(--dp-text-label)]';

// Follow someone by their exact username, or make a one-time invite link.
export default function AddFriendDialog({ onClose }) {
  const { lookup, follow, makeInvite } = useFriendsActions();
  const me = useFriendsMe();
  const inputRef = useRef(null);
  const [tab, setTab] = useState('user');
  const [query, setQuery] = useState('');
  const [result, setResult] = useState(null);
  const [followed, setFollowed] = useState({});
  const [busy, setBusy] = useState(false);
  const [followError, setFollowError] = useState('');
  const [invite, setInvite] = useState(null);
  const [inviteBusy, setInviteBusy] = useState(false);
  const [inviteError, setInviteError] = useState('');

  const q = normalize(query);
  const [looking, setLooking] = useState(false);
  // Exact usernames only, looked up on Find (or Enter), never while typing:
  // each lookup counts against a small limit, and a lookup per pause would
  // turn the field into a prefix-by-prefix "does this name exist?" check.
  const find = async (event) => {
    event.preventDefault();
    if (q.length < 3 || looking) return;
    setLooking(true);
    try {
      setResult({ q, person: await lookup(q) });
    } catch (error) {
      setResult({ q, error: error.message });
    } finally {
      setLooking(false);
    }
  };
  const shown = result?.q === q ? result : null;

  const doFollow = async (handle) => {
    setBusy(true);
    setFollowError('');
    try {
      await follow(handle);
      setFollowed((prev) => ({ ...prev, [handle]: true }));
    } catch (error) {
      setFollowError(error.message);
    } finally {
      setBusy(false);
    }
  };

  const newLink = async () => {
    setInviteBusy(true);
    setInviteError('');
    try {
      const made = await makeInvite();
      setInvite(`${window.location.origin}${made.path}`);
    } catch (error) {
      setInviteError(error.message);
    } finally {
      setInviteBusy(false);
    }
  };
  const copy = () => {
    if (!navigator.clipboard?.writeText) {
      toast.error("Couldn't copy. Press and hold the link to copy it.");
      return;
    }
    navigator.clipboard.writeText(invite).then(
      () => toast.success('Link copied'),
      () => toast.error("Couldn't copy. Press and hold the link to copy it."),
    );
  };
  const share = () => navigator.share({ title: 'Follow me on Profit Tracker', url: invite }).catch(() => {});

  const settings = me.data?.settings;
  const defaults = settings && (settings.paused
    ? 'Sharing is paused, so followers see nothing new from you.'
    : `If they follow you back, they'll see: ${sharesText({ buys: settings.default_buys, sales: settings.default_sales, profit: settings.default_profit })}.`);

  let body;
  if (tab === 'user') {
    const person = shown?.person;
    const isFollowing = person && (person.following || followed[person.handle]);
    body = (
      <div className="space-y-3">
        <form onSubmit={find} className="space-y-1.5">
          <label htmlFor="friend-lookup" className="block text-xs font-semibold text-[var(--dp-field-label)]">Their username</label>
          <div className="flex gap-2">
            <div className="relative min-w-0 flex-1">
              <AtSign className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--dp-text-label)]" aria-hidden="true" />
              <input
                id="friend-lookup"
                ref={inputRef}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                autoComplete="off"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                enterKeyHint="search"
                maxLength={21}
                placeholder="username"
                className="w-full min-w-0 rounded-lg border border-[color:var(--dp-border)] bg-[var(--dp-card-bg)] py-2 pl-9 pr-3 text-base text-[var(--dp-text-primary)] placeholder:text-[var(--dp-text-label)] sm:text-sm"
              />
            </div>
            <button type="submit" disabled={q.length < 3 || looking} className="page-btn page-btn-secondary shrink-0">
              {looking ? 'Finding…' : 'Find'}
            </button>
          </div>
          <p className={NOTE}>Type their exact username, then Find. There&apos;s no browsing or searching by name.</p>
        </form>
        {shown?.error && (
          <p className="text-sm text-[var(--dp-text-secondary)]" aria-live="polite">
            {shown.error}{' '}
            <button type="button" onClick={() => setTab('link')} className="font-semibold text-[var(--dp-accent-text)] hover:underline">Send an invite link instead</button>
          </p>
        )}
        {person && (
          <div className="flex items-center gap-3 rounded-lg border border-[color:var(--dp-border)] px-3 py-2.5">
            <div className="min-w-0 flex-1">
              <p className="truncate font-semibold text-[var(--dp-text-primary)]">{person.display_name}</p>
              <p className="truncate text-xs text-[var(--dp-text-label)]">@{person.handle}</p>
            </div>
            <button type="button" disabled={busy || isFollowing} onClick={() => doFollow(person.handle)} className={`page-btn ${isFollowing ? 'page-btn-secondary' : 'page-btn-primary'}`}>
              {isFollowing ? 'Following' : 'Follow'}
            </button>
          </div>
        )}
        {followError && <p role="alert" className="text-sm text-[var(--dp-red-text)]">{followError}</p>}
      </div>
    );
  } else {
    body = (
      <div className="space-y-3">
        <p className="text-sm text-[var(--dp-text-secondary)]">For someone who already has a Profit Tracker account. Text it to them or post it in your group chat. When they open it, you follow each other.</p>
        {invite ? (
          <>
            <input readOnly value={invite} aria-label="Invite link" onFocus={(e) => e.target.select()} className="w-full min-w-0 rounded-lg border border-[color:var(--dp-border)] bg-[var(--dp-neutral-bg)] px-3 py-2 text-base text-[var(--dp-text-primary)] sm:text-sm" />
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={copy} className="page-btn page-btn-primary"><Copy className="h-4 w-4" aria-hidden="true" /> Copy</button>
              {typeof navigator.share === 'function' && (
                <button type="button" onClick={share} className="page-btn page-btn-secondary"><Share2 className="h-4 w-4" aria-hidden="true" /> Share</button>
              )}
              <button type="button" disabled={inviteBusy} onClick={newLink} className="page-btn page-btn-secondary">Make a new link</button>
            </div>
            <p className={NOTE}>Works for one person and runs out in 7 days. A new link stops the old one working.</p>
          </>
        ) : (
          <button type="button" disabled={inviteBusy} onClick={newLink} className="page-btn page-btn-primary">
            <Link2 className="h-4 w-4" aria-hidden="true" /> {inviteBusy ? 'Making…' : 'Make an invite link'}
          </button>
        )}
        {inviteError && <p role="alert" className="text-sm text-[var(--dp-red-text)]">{inviteError}</p>}
      </div>
    );
  }

  return (
    <FriendDialog
      title="Add friend"
      onClose={onClose}
      initialFocusRef={tab === 'user' ? inputRef : undefined}
      footer={<button type="button" onClick={onClose} className="page-btn page-btn-primary">Done</button>}
    >
      <div role="group" aria-label="How to add" className="flex gap-1 rounded-lg border border-[color:var(--dp-border)] p-1">
        <button type="button" aria-pressed={tab === 'user'} onClick={() => setTab('user')} className={`${SEG} ${tab === 'user' ? SEG_ON : SEG_OFF}`}>By username</button>
        <button type="button" aria-pressed={tab === 'link'} onClick={() => setTab('link')} className={`${SEG} ${tab === 'link' ? SEG_ON : SEG_OFF}`}>Invite link</button>
      </div>
      {body}
      {defaults && <p className={`${NOTE} border-t border-[color:var(--dp-border)] pt-3`}>{defaults} You can change it under Sharing.</p>}
    </FriendDialog>
  );
}
