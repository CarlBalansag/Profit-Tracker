// The Friends page: setup card, tiles, and the people you follow as a table
// on wide screens and cards on phones.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import '@testing-library/jest-dom/vitest';

const apiFetch = vi.fn();
let wide = true;
vi.mock('../hooks/useApi', () => ({ apiFetch: (...args) => apiFetch(...args) }));
vi.mock('../hooks/useMatchMedia', () => ({ useMatchMedia: () => wide }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const { default: Friends } = await import('./Friends');

const ME_DONE = { handle: 'carl', display_name: 'Carl', settings: { default_buys: true, default_sales: true, default_profit: false, buy_delay_minutes: 0, paused: false }, followers: [], removed: [], following_count: 2 };
const MAYA = {
  user_id: 'u-maya', handle: 'mayaflips', display_name: 'Maya Chen', follows_you: true, paused: false,
  shares: { buys: true, sales: true, profit: true },
  month: { buys: 38, sales: 44, profit: 3412, roi: 21 }, week: { units_bought: 11, units_sold: 9 },
  last_active_at: new Date().toISOString(),
};
const JORDAN = {
  user_id: 'u-jordan', handle: 'jordanr', display_name: 'Jordan Reyes', follows_you: false, paused: false,
  shares: { buys: true, sales: false, profit: false },
  month: { buys: 22, sales: null, profit: null, roi: null }, week: { units_bought: 5, units_sold: null },
  last_active_at: null,
};
const LIST = { set_up: true, people: [JORDAN, MAYA], totals: { following: 2, followers: 1, units_bought_week: 16, units_sold_week: 9, profit_month: 3412, sharing_profit: 1 } };

// Every Friends read sends the viewer's day (?today=); the replies here don't depend on it.
const bare = (path) => path.replace(/([?&])today=\d{4}-\d{2}-\d{2}(&|$)/, (m, pre, post) => (post ? pre : ''));
let routes;
const reply = (body, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });

beforeEach(() => {
  wide = true;
  routes = { 'GET /api/friends/me': ME_DONE, 'GET /api/friends': LIST };
  apiFetch.mockReset();
  apiFetch.mockImplementation((path, options = {}) => {
    const key = `${options.method || 'GET'} ${bare(path)}`;
    return key in routes ? reply(routes[key]) : reply({ error: 'not mocked' }, 404);
  });
});
afterEach(cleanup);

// Shows the address's ?query so tests can check what the page put there.
function Where() {
  return <output data-testid="where">{useLocation().search}</output>;
}
const where = () => new URLSearchParams(screen.getByTestId('where').textContent);

const mount = (path = '/friends') => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter initialEntries={[path]}><Friends /><Where /></MemoryRouter>
  </QueryClientProvider>,
);

describe('Friends page', () => {
  it("offline before anything loaded says so instead of crashing", async () => {
    onlineManager.setOnline(false);
    try {
      mount('/friends');
      expect(await screen.findByText("You're offline. This will load when you're back online.")).toBeInTheDocument();
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it('shows the setup card until a username is picked', async () => {
    routes['GET /api/friends/me'] = { ...ME_DONE, handle: null, display_name: null };
    routes['GET /api/friends'] = { ...LIST, set_up: false, people: [] };
    routes['PUT /api/friends/me'] = ME_DONE;
    mount();
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Carl' } });
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'carl' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/friends/me', expect.objectContaining({ method: 'PUT' })));
    const [, options] = apiFetch.mock.calls.find(([path, o]) => path === '/api/friends/me' && o?.method === 'PUT');
    expect(JSON.parse(options.body)).toEqual({ display_name: 'Carl', handle: 'carl', default_buys: true, default_sales: true, default_profit: false, buy_delay_minutes: 0 });
  });

  it('Profit is disabled until Sales is on', async () => {
    routes['GET /api/friends/me'] = { ...ME_DONE, handle: null, display_name: null };
    mount();
    const sales = await screen.findByRole('checkbox', { name: /Sales/ });
    const profit = screen.getByRole('checkbox', { name: /Profit/ });
    expect(profit).not.toBeDisabled();
    fireEvent.click(sales);
    expect(profit).toBeDisabled();
    expect(profit).not.toBeChecked();
  });

  it('lists people with locked cells', async () => {
    mount();
    expect(await screen.findByText('Maya Chen')).toBeInTheDocument();
    expect(screen.getByText('@mayaflips')).toBeInTheDocument();
    expect(screen.getAllByText('+$3,412').length).toBeGreaterThan(0);
    const row = screen.getByRole('row', { name: /Jordan Reyes/ });
    const cells = within(row).getAllByRole('cell');
    expect(cells[4]).toHaveTextContent('Not shared');
    expect(cells[3]).toHaveTextContent('Not shared');
    expect(cells[2]).toHaveTextContent('22');
    expect(screen.getByRole('link', { name: 'Maya Chen' })).toHaveAttribute('href', '/friends/mayaflips');
  });

  it('shows one card per person on a phone', async () => {
    wide = false;
    mount();
    await screen.findByText('Maya Chen');
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.getAllByRole('article')).toHaveLength(2);
  });

  it('says when you follow nobody', async () => {
    routes['GET /api/friends'] = { ...LIST, people: [], totals: { ...LIST.totals, following: 0 } };
    mount();
    expect(await screen.findByText("You're not following anyone yet")).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /Add friend/ }).length).toBeGreaterThan(0);
  });

  it('Add friend opens the dialog', async () => {
    mount();
    await screen.findByText('Maya Chen');
    fireEvent.click(screen.getByRole('button', { name: /Add friend/ }));
    expect(screen.getByRole('dialog', { name: 'Add friend' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('?sharing=1 opens Sharing, at the asked-for follower', async () => {
    routes['GET /api/friends/me'] = { ...ME_DONE, followers: [{ user_id: 'u-maya', handle: 'mayaflips', display_name: 'Maya Chen', shares: { buys: true, sales: true, profit: false }, followed_at: '2026-12-01T00:00:00.000Z' }] };
    mount('/friends?sharing=1&follower=u-maya');
    expect(await screen.findByRole('dialog', { name: 'Sharing' })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'See what Maya sees' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('opens on People, and Feed and Board keep ?tab in the address', async () => {
    routes['GET /api/friends/feed?type=all'] = { items: [], next_cursor: null };
    routes['GET /api/friends/board?period=month'] = { period: 'month', rows: [], not_ranked: [] };
    mount();
    await screen.findByText('Maya Chen');
    const tabs = within(screen.getByRole('tablist', { name: 'Friends views' })).getAllByRole('tab');
    expect(tabs.map((tab) => [tab.textContent, tab.getAttribute('aria-selected')])).toEqual([['People', 'true'], ['Feed', 'false'], ['Board', 'false']]);

    fireEvent.click(screen.getByRole('tab', { name: 'Feed' }));
    expect(await screen.findByRole('searchbox', { name: 'Search product or store' })).toBeInTheDocument();
    // The People list (a link per person) is gone; Maya stays in the friend picker.
    expect(screen.queryByRole('link', { name: 'Maya Chen' })).toBeNull();
    expect(where().get('tab')).toBe('feed');
    expect(screen.getByRole('tab', { name: 'Feed' })).toHaveAttribute('aria-selected', 'true');

    fireEvent.click(screen.getByRole('tab', { name: 'People' }));
    expect(await screen.findByRole('link', { name: 'Maya Chen' })).toBeInTheDocument();
    expect(where().get('tab')).toBeNull();
    cleanup();

    mount('/friends?tab=board');
    expect(await screen.findByText('Nobody you follow shares profit with you yet.')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Board' })).toHaveAttribute('aria-selected', 'true');
    cleanup();

    mount('/friends?tab=nonsense');
    expect(await screen.findByText('Maya Chen')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'People' })).toHaveAttribute('aria-selected', 'true');
  });

  it('closing Sharing keeps the tab', async () => {
    routes['GET /api/friends/feed?type=all'] = { items: [], next_cursor: null };
    mount('/friends?tab=feed&sharing=1&follower=u-maya');
    expect(await screen.findByRole('dialog', { name: 'Sharing' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(where().get('tab')).toBe('feed');
    expect(where().get('sharing')).toBeNull();
    expect(where().get('follower')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /Sharing/ }));
    expect(await screen.findByRole('dialog', { name: 'Sharing' })).toBeInTheDocument();
    expect(where().get('tab')).toBe('feed');
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(where().get('tab')).toBe('feed');
    expect(screen.getByRole('tab', { name: 'Feed' })).toHaveAttribute('aria-selected', 'true');
  });

  it('following nobody shows the add card and no tabs', async () => {
    routes['GET /api/friends'] = { ...LIST, people: [], totals: { ...LIST.totals, following: 0 } };
    mount('/friends?tab=feed');
    expect(await screen.findByText("You're not following anyone yet")).toBeInTheDocument();
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.queryByRole('searchbox')).toBeNull();
  });

  it('the Sharing button opens Sharing', async () => {
    mount();
    await screen.findByText('Maya Chen');
    fireEvent.click(screen.getByRole('button', { name: /Sharing/ }));
    expect(await screen.findByRole('dialog', { name: 'Sharing' })).toBeInTheDocument();
  });
});
