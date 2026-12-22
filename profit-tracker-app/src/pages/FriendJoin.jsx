import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { toast } from 'sonner';
import FriendSetupCard from '../components/Friends/FriendSetupCard';
import { useFriendsActions, useFriendsMe } from '../hooks/useFriends';

const PANEL = 'rounded-xl border border-[color:var(--dp-border)] bg-[var(--dp-card-bg)]';

// /friends/join/:token — an invite link. Once you have a username it's used
// (once), you and the sender follow each other, and their page opens.
const FriendJoin = () => {
  const { token } = useParams();
  const navigate = useNavigate();
  const me = useFriendsMe();
  const { acceptInvite } = useFriendsActions();
  const started = useRef(false);
  const [error, setError] = useState('');
  const ready = Boolean(me.data?.handle);

  useEffect(() => {
    if (!ready || started.current) return;
    started.current = true;
    acceptInvite(token).then(
      (inviter) => {
        toast.success(`You and ${inviter.display_name} now follow each other`);
        navigate(`/friends/${encodeURIComponent(inviter.handle)}`, { replace: true });
      },
      (err) => setError(err.message),
    );
  }, [ready, token, acceptInvite, navigate]);

  let body;
  if (error) {
    body = (
      <div className={`${PANEL} p-8 text-center`}>
        <p className="text-sm font-semibold text-[var(--dp-text-primary)]">{error}</p>
        <Link to="/friends" className="mt-3 inline-flex min-h-[44px] items-center text-sm font-semibold text-[var(--dp-accent-text)] hover:underline sm:min-h-0">Go to Friends</Link>
      </div>
    );
  } else if (me.isError) {
    body = <div className={`${PANEL} p-8 text-center text-sm text-[var(--dp-red-text)]`}>This invite couldn&apos;t open. Check your connection and try again.</div>;
  } else if (me.data && !me.data.handle) {
    body = <FriendSetupCard intro="Pick your username to follow the person who sent you this link. Followers never see your email." />;
  } else {
    body = <div className={`${PANEL} p-8 text-center text-xs text-[var(--dp-text-secondary)]`}>Opening your invite…</div>;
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
