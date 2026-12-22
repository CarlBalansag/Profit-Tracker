import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import '@testing-library/jest-dom/vitest';

const apiFetch = vi.fn();
vi.mock('../hooks/useApi', () => ({ apiFetch: (...args) => apiFetch(...args) }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const { default: FriendJoin } = await import('./FriendJoin');
const { usePendingFriendInvite } = await import('../hooks/usePendingFriendInvite');

const reply = (body, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
let me;
let accept;
beforeEach(() => {
  localStorage.clear();
  me = { handle: 'carl', display_name: 'Carl B', settings: {}, followers: [], removed: [], following_count: 0 };
  accept = () => reply({ handle: 'mayaflips', display_name: 'Maya Chen' });
  apiFetch.mockReset();
  apiFetch.mockImplementation((path, options = {}) => {
    const method = options.method || 'GET';
    if (method === 'GET' && path === '/api/friends/me') return reply(me);
    if (method === 'GET' && path === '/api/friends') return reply({ set_up: true, people: [], totals: {} });
    if (method === 'PUT' && path === '/api/friends/me') {
      const body = JSON.parse(options.body);
      me = { ...me, handle: body.handle, display_name: body.display_name };
      return reply(me);
    }
    if (method === 'POST' && path === '/api/friends/invites/accept') return accept();
    return reply({ error: 'not mocked' }, 500);
  });
});
afterEach(cleanup);

function Where() {
  const location = useLocation();
  return <p data-testid="where">{location.pathname}</p>;
}
function Pending() {
  usePendingFriendInvite();
  return <Where />;
}
const mount = (path, home = <Where />) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/friends/join/:token" element={<FriendJoin />} />
        <Route path="*" element={home} />
      </Routes>
    </MemoryRouter>
  </QueryClientProvider>,
);
const acceptCalls = () => apiFetch.mock.calls.filter(([p]) => p === '/api/friends/invites/accept');

describe('FriendJoin', () => {
  it("accepts and opens the inviter's page", async () => {
    mount('/friends/join/abc');
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/friends/mayaflips'));
    expect(acceptCalls()).toHaveLength(1);
    expect(JSON.parse(acceptCalls()[0][1].body)).toEqual({ token: 'abc' });
  });

  it('asks for a username first', async () => {
    me = { ...me, handle: null, display_name: null };
    mount('/friends/join/abc');
    expect(await screen.findByText(/Pick your username to follow the person who sent you this link/)).toBeInTheDocument();
    expect(acceptCalls()).toHaveLength(0);
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Carl' } });
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'carl' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/friends/mayaflips'));
    expect(acceptCalls()).toHaveLength(1);
  });

  it('shows a used or expired link', async () => {
    accept = () => reply({ error: 'This link has been used or has expired.' }, 410);
    mount('/friends/join/old');
    expect(await screen.findByText('This link has been used or has expired.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Friends/ })).toHaveAttribute('href', '/friends');
  });

  it('the pending link opens once after sign-in', async () => {
    localStorage.setItem('pt_friend_invite_path', '/friends/join/abc');
    mount('/', <Pending />);
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/friends/mayaflips'));
    expect(localStorage.getItem('pt_friend_invite_path')).toBeNull();
    cleanup();
    mount('/', <Pending />);
    expect(screen.getByTestId('where')).toHaveTextContent(/^\/$/);
  });

  it('ignores a stored path that is not an invite link', () => {
    localStorage.setItem('pt_friend_invite_path', '/settings');
    mount('/', <Pending />);
    expect(screen.getByTestId('where')).toHaveTextContent(/^\/$/);
    expect(localStorage.getItem('pt_friend_invite_path')).toBeNull();
  });
});
