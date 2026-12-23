import { useState } from 'react';
import { MotionConfig } from 'motion/react';
import { useSearchParams } from 'react-router-dom';
import { DollarSign, ShoppingBag, SlidersHorizontal, Tag, UserPlus, Users } from 'lucide-react';
import StatCard from '../components/UI/StatCard';
import CountUp from '../components/UI/CountUp';
import { Rise, RiseItem } from '../components/Analytics/Motion';
import FriendSetupCard from '../components/Friends/FriendSetupCard';
import FriendsList from '../components/Friends/FriendsList';
import FriendsFeed from '../components/Friends/FriendsFeed';
import FriendsBoard from '../components/Friends/FriendsBoard';
import { SlideTabs } from '../components/UI/FormBits';
import AddFriendDialog from '../components/Friends/AddFriendDialog';
import SharingDialog from '../components/Friends/SharingDialog';
import { signedMoney } from '../components/Friends/friendsFormat';
import { useFriends, useFriendsMe } from '../hooks/useFriends';
import { useMatchMedia } from '../hooks/useMatchMedia';

const PANEL = 'rounded-xl border border-[color:var(--dp-border)] bg-[var(--dp-card-bg)]';
const TABS = [{ id: 'people', label: 'People' }, { id: 'feed', label: 'Feed' }, { id: 'board', label: 'Board' }];

// Friends: the people you follow and what they shared with you over the
// last 30 days.
const Friends = () => {
  const wide = useMatchMedia('(min-width: 768px)');
  const me = useFriendsMe();
  const list = useFriends();
  const needsSetup = me.data && !me.data.handle;
  const people = list.data?.people || [];
  const totals = list.data?.totals;
  const [adding, setAdding] = useState(false);
  // Sharing lives in the address (?sharing=1&follower=<id>) so a push about a
  // new follower and the person page can open it at that follower.
  const [params, setParams] = useSearchParams();
  // The open tab is in the address too (?tab=feed|board); anything else is People.
  const sharingOpen = params.get('sharing') === '1' && Boolean(me.data?.handle);
  const tab = TABS.some((t) => t.id === params.get('tab')) ? params.get('tab') : 'people';
  const changeParams = (change, options) => setParams((current) => {
    const next = new URLSearchParams(current);
    change(next);
    return next;
  }, options);
  const openSharing = () => changeParams((next) => next.set('sharing', '1'));
  const closeSharing = () => changeParams((next) => { next.delete('sharing'); next.delete('follower'); }, { replace: true });
  const openTab = (id) => changeParams((next) => (id === 'people' ? next.delete('tab') : next.set('tab', id)), { replace: true });

  const addFriend = (label = 'Add friend', primary = true) => (
    <button type="button" onClick={() => setAdding(true)} className={`page-btn ${primary ? 'page-btn-primary' : 'page-btn-secondary'}`}>
      <UserPlus className="h-4 w-4" aria-hidden="true" /> {label}
    </button>
  );

  // A request waiting for a connection isn't "loading" to react-query, so wait
  // on the data itself.
  const waiting = !me.data || !list.data;
  const offline = me.fetchStatus === 'paused' || list.fetchStatus === 'paused';
  let body;
  if (me.isError || list.isError) {
    body = <div className={`${PANEL} p-8 text-center text-sm text-[var(--dp-red-text)]`}>Friends couldn&apos;t load. Check your connection and try again.</div>;
  } else if (waiting) {
    body = <div className={`${PANEL} p-8 text-center text-xs text-[var(--dp-text-secondary)]`}>{offline ? "You're offline. This will load when you're back online." : 'Loading friends…'}</div>;
  } else if (needsSetup) {
    body = <FriendSetupCard />;
  } else {
    body = (
      <>
        <section aria-label="Last 30 days" className="grid grid-cols-2 gap-3 text-center lg:grid-cols-4">
          <StatCard label="Following" value={<CountUp value={totals.following} />} sub={`${totals.followers} follow you`} icon={Users} iconColor="var(--dp-text-secondary)" compact />
          <StatCard label="Bought · 30 days" value={<CountUp value={totals.units_bought} />} sub="units, from people who share buys" icon={ShoppingBag} iconColor="var(--dp-red-text)" compact />
          <StatCard label="Sold · 30 days" value={<CountUp value={totals.units_sold} />} sub="units, from people who share sales" icon={Tag} iconColor="var(--dp-green-text)" compact />
          <StatCard label="Their profit · 30 days" value={<CountUp value={signedMoney(totals.profit)} />} sub={`${totals.sharing_profit} of ${totals.following} share profit`} icon={DollarSign} tone={Number(totals.profit) < 0 ? 'red' : 'green'} compact />
        </section>
        {people.length ? (
          <>
            <div className="friends-tabs">
              <SlideTabs tabs={TABS} value={tab} onChange={openTab} label="Friends views" />
            </div>
            <Rise key={tab}>
              <RiseItem>
                {tab === 'people' && <FriendsList people={people} wide={wide} />}
                {tab === 'feed' && <FriendsFeed people={people} wide={wide} />}
                {tab === 'board' && <FriendsBoard wide={wide} />}
              </RiseItem>
            </Rise>
          </>
        ) : (
          <div className={`${PANEL} p-10 text-center`}>
            <Users className="mx-auto mb-3 h-10 w-10 text-[var(--dp-text-label)]" aria-hidden="true" />
            <p className="text-sm font-semibold text-[var(--dp-text-primary)]">You&apos;re not following anyone yet</p>
            <p className="mx-auto mt-1 max-w-sm text-xs text-[var(--dp-text-secondary)]">Add someone by their exact username, or send them an invite link.</p>
            <div className="mt-4 flex justify-center">{addFriend()}</div>
          </div>
        )}
      </>
    );
  }

  return (
    <div className="h-full overflow-auto">
      <div className="mx-auto w-full max-w-6xl space-y-5 px-4 py-6 pb-10 sm:px-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-2xl font-bold tracking-tight text-[var(--dp-text-primary)]">Friends</h1>
            <p className="mt-1 text-sm text-[var(--dp-text-secondary)]">What the people you follow are buying and selling</p>
          </div>
          {!needsSetup && (
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" onClick={openSharing} className="page-btn page-btn-secondary">
                <SlidersHorizontal className="h-4 w-4" aria-hidden="true" /> Sharing
              </button>
              {addFriend('Add friend')}
            </div>
          )}
        </div>
        <MotionConfig reducedMotion="user">{body}</MotionConfig>
      </div>
      {adding && <AddFriendDialog open onClose={() => setAdding(false)} />}
      {sharingOpen && <SharingDialog open onClose={closeSharing} focusFollowerId={params.get('follower')} />}
    </div>
  );
};

export default Friends;
