import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { mountAt, reply, sentBody } from '../../test/friendsTestKit';

const apiFetch = vi.fn();
vi.mock('../../hooks/useApi', () => ({ apiFetch: (...args) => apiFetch(...args) }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const { default: AddFriendDialog } = await import('./AddFriendDialog');

const ME = { handle: 'carl', display_name: 'Carl B', settings: { default_buys: true, default_sales: true, default_profit: false, buy_delay_minutes: 0, paused: false }, followers: [], removed: [], following_count: 0 };
let handlers;
beforeEach(() => {
  handlers = {
    'GET /api/friends/me': () => reply(ME),
    'GET /api/friends': () => reply({ set_up: true, people: [], totals: {} }),
    'GET /api/friends/lookup?handle=mayaflips': () => reply({ handle: 'mayaflips', display_name: 'Maya Chen', following: false }),
    'GET /api/friends/lookup?handle=nobody': () => reply({ error: 'No one has that username.' }, 404),
    'POST /api/friends/follow': () => reply({ handle: 'mayaflips', display_name: 'Maya Chen' }, 201),
    'POST /api/friends/invites': () => reply({ path: '/friends/join/abc123', expires_at: '2026-12-29T00:00:00.000Z' }, 201),
  };
  apiFetch.mockReset();
  apiFetch.mockImplementation((path, options = {}) => {
    const handler = handlers[`${options.method || 'GET'} ${path}`];
    return handler ? handler(options) : reply({ error: 'not mocked' }, 500);
  });
});
afterEach(cleanup);

const mount = (onClose = vi.fn()) => mountAt(<AddFriendDialog open onClose={onClose} />);

describe('AddFriendDialog', () => {
  const lookups = () => apiFetch.mock.calls.filter(([p]) => p.startsWith('/api/friends/lookup'));

  it('looks no one up while typing, then finds the exact username on Find and follows', async () => {
    mount();
    fireEvent.change(screen.getByLabelText('Their username'), { target: { value: '@MayaFlips' } });
    await new Promise((r) => setTimeout(r, 400));
    expect(lookups()).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Find' }));
    expect(await screen.findByText('Maya Chen')).toBeInTheDocument();
    expect(lookups()).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Follow' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Following' })).toBeDisabled());
    expect(sentBody(apiFetch, 'POST', '/api/friends/follow')).toEqual({ handle: 'mayaflips' });
  });

  it('Enter finds them too', async () => {
    mount();
    const input = screen.getByLabelText('Their username');
    fireEvent.change(input, { target: { value: 'mayaflips' } });
    fireEvent.submit(input);
    expect(await screen.findByText('Maya Chen')).toBeInTheDocument();
  });

  it('Find needs 3 characters', () => {
    mount();
    fireEvent.change(screen.getByLabelText('Their username'), { target: { value: 'ma' } });
    expect(screen.getByRole('button', { name: 'Find' })).toBeDisabled();
    fireEvent.submit(screen.getByLabelText('Their username'));
    expect(lookups()).toHaveLength(0);
  });

  it('says when no one has that username', async () => {
    mount();
    fireEvent.change(screen.getByLabelText('Their username'), { target: { value: 'nobody' } });
    fireEvent.click(screen.getByRole('button', { name: 'Find' }));
    expect(await screen.findByText('No one has that username.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /invite link instead/ })).toBeInTheDocument();
  });

  it('changing the username hides the last result', async () => {
    mount();
    const input = screen.getByLabelText('Their username');
    fireEvent.change(input, { target: { value: 'mayaflips' } });
    fireEvent.click(screen.getByRole('button', { name: 'Find' }));
    expect(await screen.findByText('Maya Chen')).toBeInTheDocument();
    fireEvent.change(input, { target: { value: 'mayaflip' } });
    expect(screen.queryByText('Maya Chen')).toBeNull();
  });

  it('invite link copies the full URL', async () => {
    const writeText = vi.fn().mockResolvedValue();
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Invite link' }));
    fireEvent.click(screen.getByRole('button', { name: 'Make an invite link' }));
    const url = `${window.location.origin}/friends/join/abc123`;
    expect(await screen.findByDisplayValue(url)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    expect(writeText).toHaveBeenCalledWith(url);
  });

  it("doesn't make a link until asked, so an old one keeps working", async () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Invite link' }));
    await screen.findByRole('button', { name: 'Make an invite link' });
    expect(apiFetch.mock.calls.some(([p, o]) => p === '/api/friends/invites' && o?.method === 'POST')).toBe(false);
  });

  it('shows what a follower would see by default', async () => {
    mount();
    expect(await screen.findByText(/If they follow you back, they'll see: Buys, sales/)).toBeInTheDocument();
  });

  it('Escape closes it', () => {
    const onClose = vi.fn();
    mount(onClose);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });
});
