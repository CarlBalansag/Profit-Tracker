import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo } from 'react';
import { apiFetch } from './useApi';

// Friends (routes/friends.js on the API): the people you follow, what they
// share with you, and your own sharing settings.

const STALE = 60_000;

// GET or write; resolves to the JSON body, or throws an Error with the
// server's own message (e.g. "That username is taken.").
async function call(path, { method = 'GET', body } = {}) {
  const response = await apiFetch(path, {
    method,
    ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  const NOT_JSON = Symbol('not json');
  const data = response.status === 204 ? null : await response.json().catch(() => NOT_JSON);
  // An answer that isn't JSON (a proxy or error page) is a failure even when
  // it says 200: the screens expect the API's own shapes.
  if (!response.ok || data === NOT_JSON) {
    const error = new Error((data !== NOT_JSON && data?.error) || `Something went wrong (${response.status}). Please try again.`);
    error.status = response.status;
    throw error;
  }
  return data;
}

export const friendsQuery = () => ({ queryKey: ['friends'], queryFn: () => call('/api/friends'), staleTime: STALE });
export const friendsMeQuery = () => ({ queryKey: ['friends', 'me'], queryFn: () => call('/api/friends/me'), staleTime: STALE });

export const useFriends = () => useQuery(friendsQuery());
export const useFriendsMe = () => useQuery(friendsMeQuery());

const pageParams = (type, cursor) => {
  const params = new URLSearchParams({ type });
  if (cursor) params.set('cursor', cursor);
  return params.toString();
};

// Only a dropped connection or a server error (500+) is worth asking again.
const retry = (count, error) => (!error?.status || error.status >= 500) && count < 2;
const nextCursor = (last) => last?.next_cursor || undefined;

const infinite = (queryKey, base, type, enabled) => ({
  queryKey,
  queryFn: ({ pageParam }) => call(`${base}?${pageParams(type, pageParam)}`),
  initialPageParam: null,
  getNextPageParam: nextCursor,
  staleTime: STALE,
  enabled,
  retry,
  // Switching Buys/Sales keeps the same person on screen while the other list
  // loads (isPlaceholderData); a different person never borrows this one's.
  placeholderData: (previous, previousQuery) => (previousQuery?.queryKey?.[2] === queryKey[2] ? previous : undefined),
});

export const useFriendPerson = (handle, type = 'buys') => useInfiniteQuery(
  infinite(['friends', 'person', handle, type], `/api/friends/people/${encodeURIComponent(handle || '')}`, type, Boolean(handle)),
);

export const useFriendPreview = (followerId, type = 'buys') => useInfiniteQuery(
  infinite(['friends', 'preview', followerId, type], `/api/friends/preview/${encodeURIComponent(followerId || '')}`, type, Boolean(followerId)),
);

// Everything the people you follow share with you, newest first. Only the
// filters that are set go in the address. A changed filter keeps the old
// list on screen (isPlaceholderData) until the new one arrives.
const feedParams = ({ type, handle, q }, cursor) => {
  const params = new URLSearchParams({ type });
  if (handle) params.set('handle', handle);
  if (q) params.set('q', q);
  if (cursor) params.set('cursor', cursor);
  return params.toString();
};

export const useFriendsFeed = ({ type = 'all', handle = '', q = '' } = {}) => useInfiniteQuery({
  queryKey: ['friends', 'feed', type, handle || '', q || ''],
  queryFn: ({ pageParam }) => call(`/api/friends/feed?${feedParams({ type, handle, q }, pageParam)}`),
  initialPageParam: null,
  getNextPageParam: nextCursor,
  staleTime: STALE,
  retry,
  placeholderData: (previous) => previous,
});

// You and the people who share profit with you, ranked for the UTC week,
// month or year. A changed period keeps the old ranking up until it loads.
export const useFriendsBoard = (period = 'month') => useQuery({
  queryKey: ['friends', 'board', period],
  queryFn: () => call(`/api/friends/board?period=${encodeURIComponent(period)}`),
  staleTime: STALE,
  retry,
  placeholderData: (previous) => previous,
});

// Who sent an invite link, before anything is shared. Kept apart from the
// ['friends'] keys so accepting doesn't ask again about a link now used up.
export const useFriendInvite = (token) => useQuery({
  queryKey: ['friend-invite', token],
  queryFn: () => call('/api/friends/invites/peek', { method: 'POST', body: { token } }),
  enabled: Boolean(token),
  staleTime: Infinity,
  refetchOnWindowFocus: false,
  retry,
});

export function useFriendsActions() {
  const client = useQueryClient();
  return useMemo(() => {
    const write = async (path, options) => {
      const data = await call(path, options);
      await client.invalidateQueries({ queryKey: ['friends'] });
      return data;
    };
    return {
      saveMe: (body) => write('/api/friends/me', { method: 'PUT', body }),
      lookup: (handle) => call(`/api/friends/lookup?handle=${encodeURIComponent(handle)}`),
      follow: (handle) => write('/api/friends/follow', { method: 'POST', body: { handle } }),
      // Marks everything stale without refetching: the person page that asked
      // is about to leave, and refetching it now would only flash a 404.
      unfollow: async (handle) => {
        await call(`/api/friends/follow/${encodeURIComponent(handle)}`, { method: 'DELETE' });
        await client.invalidateQueries({ queryKey: ['friends'], refetchType: 'none' });
      },
      setFollowerShares: (id, shares) => write(`/api/friends/followers/${encodeURIComponent(id)}`, { method: 'PUT', body: shares }),
      removeFollower: (id) => write(`/api/friends/followers/${encodeURIComponent(id)}/remove`, { method: 'POST' }),
      allowAgain: (id) => write(`/api/friends/blocks/${encodeURIComponent(id)}`, { method: 'DELETE' }),
      makeInvite: () => call('/api/friends/invites', { method: 'POST', body: {} }),
      acceptInvite: (token) => write('/api/friends/invites/accept', { method: 'POST', body: { token } }),
    };
  }, [client]);
}
