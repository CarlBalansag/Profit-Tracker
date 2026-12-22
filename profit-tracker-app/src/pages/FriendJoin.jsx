import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { toast } from 'sonner';
import FriendSetupCard from '../components/Friends/FriendSetupCard';
import { firstName, sharesText } from '../components/Friends/friendsFormat';
import { useFriendInvite, useFriendsActions, useFriendsMe } from '../hooks/useFriends';

const PANEL = 'rounded-xl border border-[color:var(--dp-border)] bg-[var(--dp-card-bg)]';
const LINK = 'mt-3 inline-flex min-h-[44px] items-center text-sm font-semibold text-[var(--dp-accent-text)] hover:underline sm:min-h-0';

const Message = ({ text, children }) => (
  <div className={`${PANEL} p-8 text-center`}>
    <p className="text-sm font-semibold text-[var(--dp-text-primary)]">{text}</p>
    {children || <Link to="/friends" className={LINK}>Go to Friends</Link>}
  </div>
);

// /friends/join/:token — an invite link. It names who sent it and what they'd
// see, and nothing is shared until "Follow each other" (the link works once).
const FriendJoin = () => {
  const { token } = useParams();
  const navigate = useNavigate();
  const me = useFriendsMe();
  const invite = useFriendInvite(token);
  const { acceptInvite } = useFriendsActions();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const join = async () => {
    setBusy(true);
    try {
      const inviter = await acceptInvite(token);
      toast.success(`You and ${inviter.display_name} now follow each other`);
      navigate(`/friends/${encodeURIComponent(inviter.handle)}`, { replace: true });
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  const sender = invite.data;
  let body;
  if (error) {
    body = <Message text={error} />;
  } else if (invite.isError) {
    body = <Message text={invite.error.message} />;
  } else if (me.isError) {
    body = <div className={`${PANEL} p-8 text-center text-sm text-[var(--dp-red-text)]`}>This invite couldn&apos;t open. Check your connection and try again.</div>;
  } else if (!sender || !me.data) {
    body = <div className={`${PANEL} p-8 text-center text-xs text-[var(--dp-text-secondary)]`}>Opening your invite…</div>;
  } else if (sender.removed_by_you) {
    body = (
      <Message text={`You removed ${sender.display_name}. To connect, allow them again under Sharing first.`}>
        <Link to="/friends?sharing=1" className={LINK}>Go to Sharing</Link>
      </Message>
    );
  } else if (!me.data.handle) {
    body = <FriendSetupCard intro={`Pick your username to connect with ${sender.display_name}. Followers never see your email.`} />;
  } else {
    const first = firstName(sender.display_name);
    const settings = me.data.settings || {};
    const theyllSee = settings.paused
      ? `Your sharing is paused, so ${first} won't see anything new from you.`
      : `${first} will see: ${sharesText({ buys: settings.default_buys, sales: settings.default_sales, profit: settings.default_profit })}.`;
    body = (
      <div className={`${PANEL} p-5 sm:p-6`}>
        <h2 className="text-lg font-bold text-[var(--dp-text-primary)]">{sender.display_name} invited you</h2>
        <p className="text-xs text-[var(--dp-text-secondary)]">@{sender.handle}</p>
        <p className="mt-3 text-sm text-[var(--dp-text-secondary)]">
          You&apos;ll follow each other. {theyllSee} You can change it under Sharing.
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <button type="button" onClick={join} disabled={busy} className="page-btn page-btn-primary">
            {busy ? 'Following…' : 'Follow each other'}
          </button>
          <Link to="/friends" className="page-btn page-btn-secondary">Not now</Link>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full overflow-auto">
      <div className="mx-auto w-full max-w-6xl space-y-5 px-4 py-6 pb-10 sm:px-6">
        <h1 className="text-2xl font-bold tracking-tight text-[var(--dp-text-primary)]">Friends</h1>
        {body}
      </div>
    </div>
  );
};

export default FriendJoin;
