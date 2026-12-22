import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { mountAt, reply, sentBody } from '../../test/friendsTestKit';

const apiFetch = vi.fn();
vi.mock('../../hooks/useApi', () => ({ apiFetch: (...args) => apiFetch(...args) }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const { default: SharingDialog } = await import('./SharingDialog');

let me;
beforeEach(() => {
  me = {
    handle: 'carl', display_name: 'Carl B',
    settings: { default_buys: true, default_sales: true, default_profit: false, buy_delay_minutes: 0, paused: false },
    followers: [{ user_id: 'u-jordan', handle: 'jordanr', display_name: 'Jordan Reyes', shares: { buys: true, sales: true, profit: false }, followed_at: '2026-12-01T00:00:00.000Z' }],
    removed: [{ user_id: 'u-dev', handle: 'devp', display_name: 'Dev Patel' }],
    following_count: 1,
  };
  apiFetch.mockReset();
  apiFetch.mockImplementation((path, options = {}) => {
    const method = options.method || 'GET';
    const body = options.body ? JSON.parse(options.body) : null;
    if (method === 'GET' && path === '/api/friends/me') return reply(me);
    if (method === 'GET' && path === '/api/friends') return reply({ set_up: true, people: [], totals: {} });
    if (method === 'PUT' && path === '/api/friends/me') {
      const { handle, display_name, ...settings } = body;
      me = { ...me, ...(handle ? { handle } : {}), ...(display_name ? { display_name } : {}), settings: { ...me.settings, ...settings } };
      return reply(me);
    }
    if (method === 'PUT' && path === '/api/friends/followers/u-jordan') {
      me = { ...me, followers: [{ ...me.followers[0], shares: body }] };
      return reply({ shares: body });
    }
    if (method === 'POST' && path === '/api/friends/followers/u-jordan/remove') return reply(null, 204);
    if (method === 'DELETE' && path === '/api/friends/blocks/u-dev') return reply(null, 204);
    return reply({ error: 'not mocked' }, 500);
  });
});
afterEach(cleanup);

const mount = (props = {}) => mountAt(<SharingDialog open onClose={vi.fn()} {...props} />);

describe('SharingDialog', () => {
  it('saves one change at a time per follower, in the order made', async () => {
    const answer = apiFetch.getMockImplementation();
    const held = [];
    apiFetch.mockImplementation((path, options = {}) => (options.method === 'PUT' && path === '/api/friends/followers/u-jordan'
      ? new Promise((resolve) => held.push(() => resolve(answer(path, options))))
      : answer(path, options)));
    const puts = () => apiFetch.mock.calls.filter(([p, o]) => o?.method === 'PUT' && p === '/api/friends/followers/u-jordan');
    mount();
    const buys = await screen.findByLabelText('Jordan Reyes: Buys');
    fireEvent.click(buys);
    fireEvent.click(buys);
    expect(buys).toBeChecked();
    await waitFor(() => expect(puts()).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 30));
    expect(puts()).toHaveLength(1);
    expect(JSON.parse(puts()[0][1].body)).toMatchObject({ buys: false });
    held.shift()();
    await waitFor(() => expect(puts()).toHaveLength(2));
    expect(JSON.parse(puts()[1][1].body)).toMatchObject({ buys: true });
    held.shift()();
    await waitFor(() => expect(me.followers[0].shares.buys).toBe(true));
    expect(screen.getByLabelText('Jordan Reyes: Buys')).toBeChecked();
  });

  it('Profit is disabled until Sales is on', async () => {
    mount();
    fireEvent.click(await screen.findByRole('checkbox', { name: 'New followers: Sales' }));
    expect(screen.getByRole('checkbox', { name: 'New followers: Profit' })).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Jordan Reyes: Sales' }));
    expect(screen.getByRole('checkbox', { name: 'Jordan Reyes: Profit' })).toBeDisabled();
    await waitFor(() => expect(sentBody(apiFetch, 'PUT', '/api/friends/me')).toEqual({ default_buys: true, default_sales: false, default_profit: false }));
  });

  it('changing a follower saves at once', async () => {
    mount();
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Jordan Reyes: Sales' }));
    await waitFor(() => expect(sentBody(apiFetch, 'PUT', '/api/friends/followers/u-jordan')).toEqual({ buys: true, sales: false, profit: false }));
    expect(screen.getByRole('checkbox', { name: 'Jordan Reyes: Sales' })).not.toBeChecked();
  });

  it('Remove asks first', async () => {
    mount();
    fireEvent.click(await screen.findByRole('button', { name: /Jordan Reyes/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove Jordan' }));
    expect(screen.getByRole('heading', { name: 'Remove Jordan?' })).toBeInTheDocument();
    expect(screen.getByText("They won't see anything of yours and can't follow you again until you allow them.")).toBeInTheDocument();
    expect(apiFetch.mock.calls.some(([p]) => p.endsWith('/remove'))).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Remove Jordan' }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/friends/followers/u-jordan/remove', expect.objectContaining({ method: 'POST' })));
  });

  it('Escape on the Remove question goes back, not out', async () => {
    const onClose = vi.fn();
    mount({ onClose });
    fireEvent.click(await screen.findByRole('button', { name: /Jordan Reyes/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove Jordan' }));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('checkbox', { name: 'Jordan Reyes: Buys' })).toBeInTheDocument();
  });

  it('Allow again', async () => {
    mount();
    expect(await screen.findByText('Dev Patel')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Allow again/ }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/friends/blocks/u-dev', expect.objectContaining({ method: 'DELETE' })));
  });

  it('the delay and pause save', async () => {
    mount();
    fireEvent.change(await screen.findByLabelText('Followers see your buys'), { target: { value: '360' } });
    await waitFor(() => expect(sentBody(apiFetch, 'PUT', '/api/friends/me')).toEqual({ buy_delay_minutes: 360 }));
    fireEvent.click(screen.getByRole('switch', { name: /Pause sharing/ }));
    await waitFor(() => expect(sentBody(apiFetch, 'PUT', '/api/friends/me')).toEqual({ paused: true }));
  });

  it('See what X sees opens the preview', async () => {
    mount();
    fireEvent.click(await screen.findByRole('button', { name: /Jordan Reyes/ }));
    fireEvent.click(screen.getByRole('button', { name: 'See what Jordan sees' }));
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/friends/preview/u-jordan'));
  });

  it('opens with the asked-for follower expanded', async () => {
    mount({ focusFollowerId: 'u-jordan' });
    expect(await screen.findByRole('button', { name: 'See what Jordan sees' })).toBeInTheDocument();
  });

  it('changes your name and username', async () => {
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Change' }));
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'carlb' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sentBody(apiFetch, 'PUT', '/api/friends/me')).toEqual({ display_name: 'Carl B', handle: 'carlb' }));
  });
});
