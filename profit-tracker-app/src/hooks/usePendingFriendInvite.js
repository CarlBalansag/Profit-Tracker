import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';

// A friend invite link opened while signed out is kept here by
// ProtectedRoute, so it still opens after signing in.
export const FRIEND_INVITE_KEY = 'pt_friend_invite_path';
const INVITE_PATH = /^\/friends\/join\/[A-Za-z0-9_-]+$/;

export function rememberFriendInvite(pathname) {
  if (!INVITE_PATH.test(pathname)) return;
  try {
    localStorage.setItem(FRIEND_INVITE_KEY, pathname);
  } catch {
    // Storage blocked (private mode): the link just won't survive sign-in.
  }
}

// Once signed in: open a remembered invite link, once.
export function usePendingFriendInvite() {
  const navigate = useNavigate();
  useEffect(() => {
    let path = null;
    try {
      path = localStorage.getItem(FRIEND_INVITE_KEY);
      localStorage.removeItem(FRIEND_INVITE_KEY);
    } catch {
      return;
    }
    if (path && INVITE_PATH.test(path)) navigate(path, { replace: true });
  }, [navigate]);
}
