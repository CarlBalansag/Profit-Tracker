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
let peek;
beforeEach(() => {
  localStorage.clear();
  me = {
    handle: 'carl', display_name: 'Carl B', followers: [], removed: [], following_count: 0,
    settings: { default_buys: true, default_sales: true, default_profit: false, paused: false, buy_delay_minutes: 0 },
  };
  accept = () => reply({ handle: 'mayaflips', display_name: 'Maya Chen' });
  peek = () => reply({ handle: 'mayaflips', display_name: 'Maya Chen', removed_by_you: false });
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
    if (method === 'POST' && path === '/api/friends/invites/peek') return peek();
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
const peekCalls = () => apiFetch.mock.calls.filter(([p]) => p === '/api/friends/invites/peek');

describe('FriendJoin', () => {
  it('asks before following, naming the sender and what they will see', async () => {
    mount('/friends/join/abc');
    expect(await screen.findByText('Maya Chen invited you')).toBeInTheDocument();
    expect(screen.getByText(/Maya will see: Buys, sales\./)).toBeInTheDocument();
    expect(JSON.parse(peekCalls()[0][1].body)).toEqual({ token: 'abc' });
    expect(acceptCalls()).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Follow each other' }));
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/friends/mayaflips'));
    expect(acceptCalls()).toHaveLength(1);
    expect(JSON.parse(acceptCalls()[0][1].body)).toEqual({ token: 'abc' });
  });

  it('Not now leaves without following', async () => {
    mount('/friends/join/abc');
    fireEvent.click(await screen.findByRole('link', { name: 'Not now' }));
    expect(screen.getByTestId('where')).toHaveTextContent(/^\/friends$/);
    expect(acceptCalls()).toHaveLength(0);
  });

  it('asks for a username first, naming the sender, then still asks', async () => {
    me = { ...me, handle: null, display_name: null };
    mount('/friends/join/abc');
    expect(await screen.findByText(/Pick your username to connect with Maya Chen/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Carl' } });
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'carl' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Follow each other' }));
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/friends/mayaflips'));
    expect(acceptCalls()).toHaveLength(1);
  });

  it('shows a used or expired link', async () => {
    peek = () => reply({ error: 'This link has been used or has expired.' }, 410);
    mount('/friends/join/old');
    expect(await screen.findByText('This link has been used or has expired.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Friends/ })).toHaveAttribute('href', '/friends');
    expect(acceptCalls()).toHaveLength(0);
  });

  it('a link from someone you removed points to Sharing instead', async () => {
    peek = () => reply({ handle: 'mayaflips', display_name: 'Maya Chen', removed_by_you: true });
    mount('/friends/join/abc');
    expect(await screen.findByText(/You removed Maya Chen/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to Sharing' })).toHaveAttribute('href', '/friends?sharing=1');
    expect(screen.queryByRole('button', { name: 'Follow each other' })).toBeNull();
  });

  it('a refused accept shows the reason', async () => {
    accept = () => reply({ error: 'You removed Maya Chen. Allow them again under Sharing first.' }, 409);
    mount('/friends/join/abc');
    fireEvent.click(await screen.findByRole('button', { name: 'Follow each other' }));
    expect(await screen.findByText('You removed Maya Chen. Allow them again under Sharing first.')).toBeInTheDocument();
  });

  it('says so when your sharing is paused', async () => {
    me = { ...me, settings: { ...me.settings, paused: true } };
    mount('/friends/join/abc');
    expect(await screen.findByText(/Your sharing is paused, so Maya won't see anything new from you/)).toBeInTheDocument();
  });

  it('the pending link opens the invite once after sign-in, and still asks', async () => {
    localStorage.setItem('pt_friend_invite_path', '/friends/join/abc');
    mount('/', <Pending />);
    expect(await screen.findByRole('button', { name: 'Follow each other' })).toBeInTheDocument();
    expect(acceptCalls()).toHaveLength(0);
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
