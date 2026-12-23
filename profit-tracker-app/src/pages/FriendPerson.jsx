import { useState } from 'react';
import { MotionConfig } from 'motion/react';
import { ArrowLeft, Eye, Lock } from 'lucide-react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { toast } from 'sonner';
import StatCard from '../components/UI/StatCard';
import CountUp from '../components/UI/CountUp';
import { Rise, RiseItem } from '../components/Analytics/Motion';
import FriendInsights from '../components/Friends/FriendInsights';
import FriendItems from '../components/Friends/FriendItems';
import { activeLabel, firstName, friendColor, money, signedMoney } from '../components/Friends/friendsFormat';
import { useFriendPerson, useFriendPreview, useFriendPreviewStats, useFriendStats, useFriendsActions, useFriendsMe } from '../hooks/useFriends';
import { useMatchMedia } from '../hooks/useMatchMedia';

const PANEL = 'rounded-xl border border-[color:var(--dp-border)] bg-[var(--dp-card-bg)]';
const hidden = (value) => value === null || value === undefined;
const sinceText = (iso) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

// "@maya · friends since Nov 1, 2026 · active today · last 30 days".
function headerLine(person, preview) {
  const parts = [`@${person.handle}`];
  if (!preview && person.since) parts.push(`friends since ${sinceText(person.since)}`);
  if (!preview) {
    if (!person.last_active_at) return [...parts, 'not active in the last 30 days'].join(' · ');
    parts.push(`active ${activeLabel(person.last_active_at).toLowerCase()}`);
  }
  return [...parts, 'last 30 days'].join(' · ');
}

// Spent, Sales, Profit and ROI for the 30 days; a dash and "Not shared" for
// what isn't shared.
function Tiles({ stats }) {
  const tile = (label, value, text, sub, toneClass = 'text-[var(--dp-text-primary)]') => (
    <StatCard
      data-testid="friend-tile"
      label={label}
      value={hidden(value) ? <span className="text-[var(--dp-text-label)]">—</span> : <CountUp value={text} />}
      sub={hidden(value) ? 'Not shared' : sub}
      tone={hidden(value) ? '' : toneClass}
    />
  );
  return (
    <div className="grid grid-cols-2 gap-3 text-center lg:grid-cols-4">
      {tile('Spent', stats.spent, money(stats.spent), `${stats.units_bought} units bought`)}
      {tile('Sales', stats.sales, money(stats.sales), `${stats.units_sold} units sold`)}
      {tile('Profit', stats.profit, signedMoney(stats.profit), 'after fees', Number(stats.profit) < 0 ? 'text-[var(--dp-red-text)]' : 'text-[var(--dp-green-text)]')}
      {tile('ROI', stats.roi, `${stats.roi}%`, 'profit ÷ cost of what sold')}
    </div>
  );
}

// A person you follow (/friends/:handle), or the preview of what one of your
// followers sees of you (/friends/preview/:followerId). Both come from the
// same server view, so the preview can't differ from what they really get.
const FriendPerson = () => {
  const { handle, followerId } = useParams();
  const preview = Boolean(followerId);
  const navigate = useNavigate();
  const wide = useMatchMedia('(min-width: 768px)');
  const [chosen, setChosen] = useState(null);

  // Both hooks are always called; only the one with an id runs.
  const type = chosen || 'buys';
  const personQuery = useFriendPerson(preview ? null : handle, type);
  const previewQuery = useFriendPreview(preview ? followerId : null, type);
  const list = preview ? previewQuery : personQuery;
  const person = list.data?.pages?.[0]?.person;
  // Open on Sales when they share sales but not buys.
  if (!chosen && person && !person.shares.buys && person.shares.sales) setChosen('sales');
  const listLoading = list.isLoading || list.isPlaceholderData;

  const personStats = useFriendStats(preview ? null : handle);
  const previewStats = useFriendPreviewStats(preview ? followerId : null);
  const statsQuery = preview ? previewStats : personStats;
  const stats = statsQuery.data;

  const me = useFriendsMe();
  const { unfollow } = useFriendsActions();
  const [confirming, setConfirming] = useState(false);
  const [unfollowing, setUnfollowing] = useState(false);
  const [unfollowError, setUnfollowError] = useState('');
  const doUnfollow = async () => {
    setUnfollowing(true);
    setUnfollowError('');
    try {
      await unfollow(person.handle);
      toast.success(`You unfollowed ${person.display_name}`);
      navigate('/friends', { replace: true });
    } catch (err) {
      setUnfollowError(err.message);
      setUnfollowing(false);
    }
  };
  const follower = preview ? me.data?.followers?.find((f) => f.user_id === followerId) : null;

  const pages = list.data?.pages || [];
  const items = pages.flatMap((page) => page.items || []);

  let body;
  if (list.isError) {
    body = (
      <div className={`${PANEL} p-8 text-center`}>
        <p className="text-sm font-semibold text-[var(--dp-text-primary)]">{list.error?.message || "This page couldn't load."}</p>
        <Link to="/friends" className="mt-3 inline-block text-sm font-semibold text-[var(--dp-accent-text)] hover:underline">Back to Friends</Link>
      </div>
    );
  } else if (!person) {
    // A request waiting for a connection isn't "loading" to react-query.
    body = <div className={`${PANEL} p-8 text-center text-xs text-[var(--dp-text-secondary)]`}>{list.fetchStatus === 'paused' ? "You're offline. This will load when you're back online." : 'Loading…'}</div>;
  } else if (person.paused) {
    body = <div className={`${PANEL} p-8 text-center text-sm text-[var(--dp-text-secondary)]`}>{person.display_name} has paused sharing.</div>;
  } else if (!person.shares.buys && !person.shares.sales) {
    const name = firstName(person.display_name);
    body = (
      <div className={`${PANEL} p-8 text-center text-sm text-[var(--dp-text-secondary)]`}>
        <Lock className="mx-auto mb-2 h-5 w-5 text-[var(--dp-text-label)]" aria-hidden="true" />
        {name} isn&apos;t sharing anything with you. Only {name} can change that.
      </div>
    );
  } else {
    const tab = (key, label) => {
      const shared = person.shares[key];
      const active = type === key;
      return (
        <button
          type="button"
          disabled={!shared}
          aria-pressed={active}
          onClick={() => setChosen(key)}
          className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-md px-3 text-sm font-semibold transition-colors ${active ? 'bg-[var(--dp-accent-bg)] text-[var(--dp-accent-text)]' : 'text-[var(--dp-text-secondary)] hover:text-[var(--dp-text-primary)]'} disabled:cursor-not-allowed disabled:opacity-50`}
        >
          {!shared && <Lock className="h-3 w-3" aria-hidden="true" />}
          {label}
        </button>
      );
    };
    const name = firstName(person.display_name);
    const viewer = firstName(follower?.display_name) || 'this follower';
    let insights;
    if (statsQuery.isError) insights = <div className={`${PANEL} p-8 text-center text-sm text-[var(--dp-red-text)]`}>The charts couldn&apos;t load. Check your connection and try again.</div>;
    else if (!stats) insights = <div className={`${PANEL} p-8 text-center text-xs text-[var(--dp-text-secondary)]`}>Loading…</div>;
    else {
      insights = (
        <>
          <Tiles stats={stats.stats} />
          <FriendInsights stats={stats} name={name} preview={preview} viewer={viewer} wide={wide} color={friendColor(preview ? 7 : person.color)} />
        </>
      );
    }
    body = (
      <>
        {insights}
        <section className="space-y-3" aria-labelledby="friend-every-heading">
          <h2 id="friend-every-heading" className="pt-2 text-base font-bold text-[var(--dp-text-primary)]">Every buy and sale</h2>
          <div role="group" aria-label="Show" className="inline-flex gap-1 rounded-lg border border-[color:var(--dp-border)] bg-[var(--dp-card-bg)] p-1">
            {tab('buys', 'Buys')}
            {tab('sales', 'Sales')}
          </div>
          {listLoading ? (
            <div className={`${PANEL} p-8 text-center text-xs text-[var(--dp-text-secondary)]`}>Loading…</div>
          ) : (
            <Rise key={type}>
              <RiseItem>
                {items.length
                  ? <FriendItems items={items} kind={type} wide={wide} />
                  : <div className={`${PANEL} p-8 text-center text-sm text-[var(--dp-text-secondary)]`}>No {type} in the last 30 days.</div>}
              </RiseItem>
            </Rise>
          )}
          {!listLoading && list.hasNextPage && (
            <div className="flex justify-center">
              <button type="button" onClick={() => list.fetchNextPage()} disabled={list.isFetchingNextPage} className="page-btn page-btn-secondary">
                {list.isFetchingNextPage ? 'Loading…' : 'Show more'}
              </button>
            </div>
          )}
        </section>
      </>
    );
  }

  return (
    <div className="h-full overflow-auto">
      <div className="mx-auto w-full max-w-6xl space-y-5 px-4 py-6 pb-10 sm:px-6">
        {preview ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[color:var(--dp-accent-solid)] bg-[var(--dp-accent-bg)] px-4 py-3">
            <p className="flex min-w-0 items-center gap-2 text-sm font-semibold text-[var(--dp-accent-text)]">
              <Eye className="h-4 w-4 shrink-0" aria-hidden="true" />
              Preview: this is what {firstName(follower?.display_name) || 'this follower'} sees of you
            </p>
            <button type="button" onClick={() => navigate('/friends?sharing=1')} className="page-btn page-btn-primary">Done</button>
          </div>
        ) : (
          <Link to="/friends" className="inline-flex min-h-[44px] items-center gap-1.5 text-sm font-semibold text-[var(--dp-text-secondary)] hover:text-[var(--dp-text-primary)] sm:min-h-0">
            <ArrowLeft className="h-4 w-4" aria-hidden="true" /> Friends
          </Link>
        )}
        {person && (
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h1 className="break-words text-2xl font-bold tracking-tight text-[var(--dp-text-primary)]">{person.display_name}</h1>
              <p className="mt-1 text-sm text-[var(--dp-text-label)]">{headerLine(person, preview)}</p>
            </div>
            {!preview && (
              <div className="flex flex-wrap gap-2">
                {person.follows_you && (
                  <Link to={`/friends?sharing=1&follower=${encodeURIComponent(person.user_id)}`} className="page-btn page-btn-secondary">
                    What {firstName(person.display_name)} sees of you
                  </Link>
                )}
                {!confirming && (
                  <button type="button" onClick={() => setConfirming(true)} className="page-btn page-btn-secondary">Unfollow</button>
                )}
              </div>
            )}
          </div>
        )}
        {person && !preview && confirming && (
          <div className={`${PANEL} space-y-3 p-4`}>
            <p className="text-sm text-[var(--dp-text-primary)]">
              Stop following {firstName(person.display_name)}? You&apos;ll stop seeing what {firstName(person.display_name)} shares.
            </p>
            {unfollowError && <p role="alert" className="text-sm text-[var(--dp-red-text)]">{unfollowError}</p>}
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={doUnfollow} disabled={unfollowing} className="page-btn page-btn-primary">
                {unfollowing ? 'Unfollowing…' : `Unfollow ${firstName(person.display_name)}`}
              </button>
              <button type="button" onClick={() => { setConfirming(false); setUnfollowError(''); }} disabled={unfollowing} className="page-btn page-btn-secondary">Cancel</button>
            </div>
          </div>
        )}
        <MotionConfig reducedMotion="user">{body}</MotionConfig>
      </div>
    </div>
  );
};

export default FriendPerson;
