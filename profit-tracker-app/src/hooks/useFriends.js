import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo } from 'react';
import { apiFetch } from './useApi';
import { todayKey } from '../components/Friends/friendsFormat';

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

// Every Friends read covers the viewer's last 30 days, so each one sends the
// viewer's own day and keeps it in its key: after midnight the next read is a
// new one instead of yesterday's.
const withToday = (path, today) => `${path}${path.includes('?') ? '&' : '?'}today=${today}`;

export const friendsQuery = (today = todayKey()) => ({
  queryKey: ['friends', 'list', today],
  queryFn: () => call(withToday('/api/friends', today)),
  staleTime: STALE,
});
export const friendsMeQuery = () => ({ queryKey: ['friends', 'me'], queryFn: () => call('/api/friends/me'), staleTime: STALE });

export const useFriends = () => useQuery(friendsQuery());
export const useFriendsMe = () => useQuery(friendsMeQuery());

const pageParams = (type, cursor, today) => {
  const params = new URLSearchParams({ type, today });
  if (cursor) params.set('cursor', cursor);
  return params.toString();
};

// Only a dropped connection or a server error (500+) is worth asking again.
const retry = (count, error) => (!error?.status || error.status >= 500) && count < 2;
const nextCursor = (last) => last?.next_cursor || undefined;

const infinite = (queryKey, base, type, enabled, today) => ({
  queryKey,
  queryFn: ({ pageParam }) => call(`${base}?${pageParams(type, pageParam, today)}`),
  initialPageParam: null,
  getNextPageParam: nextCursor,
  staleTime: STALE,
  enabled,
  retry,
  // Switching Buys/Sales keeps the same person on screen while the other list
  // loads (isPlaceholderData); a different person never borrows this one's.
  placeholderData: (previous, previousQuery) => (previousQuery?.queryKey?.[2] === queryKey[2] ? previous : undefined),
});

export function useFriendPerson(handle, type = 'buys') {
  const today = todayKey();
  return useInfiniteQuery(
    infinite(['friends', 'person', handle, type, today], `/api/friends/people/${encodeURIComponent(handle || '')}`, type, Boolean(handle), today),
  );
}

export function useFriendPreview(followerId, type = 'buys') {
  const today = todayKey();
  return useInfiniteQuery(
    infinite(['friends', 'preview', followerId, type, today], `/api/friends/preview/${encodeURIComponent(followerId || '')}`, type, Boolean(followerId), today),
  );
}

// The friend page's charts and lists for the 30 days. Your own preview (what
// a follower sees of you) never compares with anyone's buys.
export function useFriendStats(handle) {
  const today = todayKey();
  return useQuery({
    queryKey: ['friends', 'stats', handle, today],
    queryFn: () => call(withToday(`/api/friends/people/${encodeURIComponent(handle || '')}/stats`, today)),
    enabled: Boolean(handle),
    staleTime: STALE,
    retry,
  });
}

export function useFriendPreviewStats(followerId) {
  const today = todayKey();
  return useQuery({
    queryKey: ['friends', 'preview-stats', followerId, today],
    queryFn: () => call(withToday(`/api/friends/preview/${encodeURIComponent(followerId || '')}/stats`, today)),
    enabled: Boolean(followerId),
    staleTime: STALE,
    retry,
  });
}

// Everything the people you follow share with you, newest first. Only the
// filters that are set go in the address. A changed filter keeps the old
// list on screen (isPlaceholderData) until the new one arrives.
const feedParams = ({ type, handle, q }, cursor, today) => {
  const params = new URLSearchParams({ type, today });
  if (handle) params.set('handle', handle);
  if (q) params.set('q', q);
  if (cursor) params.set('cursor', cursor);
  return params.toString();
};

export function useFriendsFeed({ type = 'all', handle = '', q = '' } = {}) {
  const today = todayKey();
  return useInfiniteQuery({
    queryKey: ['friends', 'feed', type, handle || '', q || '', today],
    queryFn: ({ pageParam }) => call(`/api/friends/feed?${feedParams({ type, handle, q }, pageParam, today)}`),
    initialPageParam: null,
    getNextPageParam: nextCursor,
    staleTime: STALE,
    retry,
    placeholderData: (previous) => previous,
  });
}

// You and the people who share with you over the last 7 and 30 days: the
// ranking for both, the profit lines and what friends are buying. The 7 | 30
// switch picks from one answer, so it never asks again.
export function useFriendsBoard() {
  const today = todayKey();
  return useQuery({
    queryKey: ['friends', 'board', today],
    queryFn: () => call(withToday('/api/friends/board', today)),
    staleTime: STALE,
    retry,
  });
}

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
