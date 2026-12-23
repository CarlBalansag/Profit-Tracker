// A followed person's page, and the preview of what one of your followers sees.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import '@testing-library/jest-dom/vitest';

const apiFetch = vi.fn();
let wide = true;
vi.mock('../hooks/useApi', () => ({ apiFetch: (...args) => apiFetch(...args) }));
vi.mock('../hooks/useMatchMedia', () => ({ useMatchMedia: () => wide }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const { default: FriendPerson } = await import('./FriendPerson');

const keyOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const DAYS = Array.from({ length: 30 }, (_, i) => {
  const d = new Date();
  d.setDate(d.getDate() - 29 + i);
  return keyOf(d);
});
const ALL = { buys: true, sales: true, profit: true };
const MAYA = {
  user_id: 'u-maya', handle: 'mayaflips', display_name: 'Maya Chen', follows_you: false, paused: false,
  shares: { buys: true, sales: false, profit: false }, since: '2026-11-01T12:00:00.000Z', color: 2,
  last_active_at: null,
};
// GET .../stats as the server answers it for these shares: whatever isn't
// shared is null.
const statsWith = (shares, extra = {}) => ({
  window: { from: DAYS[0], to: DAYS[29] },
  shares,
  stats: {
    units_bought: shares.buys ? 4 : null, spent: shares.buys ? 1800 : null,
    units_sold: shares.sales ? 1 : null, sales: shares.sales ? 560 : null,
    profit: shares.profit ? 110 : null, roi: shares.profit ? 24.4 : null,
  },
  daily: shares.buys || shares.sales ? DAYS.map((date, i) => ({
    date,
    spent: shares.buys ? (i === 29 ? 1800 : 0) : null,
    sales: shares.sales ? (i === 28 ? 560 : 0) : null,
    profit: shares.profit ? (i === 28 ? 110 : 0) : null,
  })) : null,
  stores: shares.buys ? [{ name: 'Walmart', value: 1800 }] : null,
  marketplaces: shares.sales ? [{ name: 'eBay', value: 560 }] : null,
  top_products: shares.buys || shares.sales ? {
    sort: shares.profit ? 'profit' : 'units',
    rows: [{ product_name: 'PS5 Pro', units_bought: shares.buys ? 4 : null, avg_paid: shares.buys ? 450 : null, units_sold: shares.sales ? 1 : null, avg_sold: shares.sales ? 560 : null, profit: shares.profit ? 110 : null }],
  } : null,
  best_flips: shares.profit ? [{ product_name: 'PS5 Pro', quantity: 1, unit_price: 560, where: 'eBay', date: DAYS[28], roi: 24.4, profit: 110 }] : null,
  both_bought: shares.buys ? [{ product_name: 'PS5 Pro', you_paid: 470, they_paid: 450 }] : null,
  ...extra,
});
const BUY = { id: 'b1', kind: 'buy', product_name: 'PS5 Pro', quantity: 2, unit_price: 450, total: 900, where: 'Walmart', date: '2026-12-20', logged_at: '2026-12-20T15:00:00.000Z' };
const BUY2 = { ...BUY, id: 'b2', product_name: 'Switch OLED' };
const ME = { handle: 'carl', display_name: 'Carl B', settings: {}, followers: [{ user_id: 'u-jordan', handle: 'jordanr', display_name: 'Jordan Reyes', shares: { buys: true, sales: true, profit: false }, followed_at: '2026-12-01T00:00:00.000Z' }], removed: [], following_count: 1 };

// Every Friends read sends the viewer's day (?today=); the replies here don't depend on it.
const bare = (path) => path.replace(/([?&])today=\d{4}-\d{2}-\d{2}(&|$)/, (m, pre, post) => (post ? pre : ''));
let routes;
const reply = (body, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
beforeEach(() => {
  wide = true;
  routes = {
    '/api/friends/people/mayaflips?type=buys': { person: MAYA, items: [BUY], next_cursor: null },
    '/api/friends/people/mayaflips/stats': statsWith(MAYA.shares),
    '/api/friends/preview/u-jordan/stats': statsWith({ buys: true, sales: true, profit: false }, { both_bought: null }),
    '/api/friends/me': ME,
  };
  apiFetch.mockReset();
  apiFetch.mockImplementation((path) => (bare(path) in routes ? reply(routes[bare(path)]) : reply({ error: 'No one has that username.' }, 404)));
});
afterEach(cleanup);

function Where() {
  const location = useLocation();
  return <p data-testid="where">{location.pathname}{location.search}</p>;
}
const mount = (path) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/friends/preview/:followerId" element={<FriendPerson />} />
        <Route path="/friends/:handle" element={<FriendPerson />} />
        <Route path="/friends" element={<Where />} />
      </Routes>
    </MemoryRouter>
  </QueryClientProvider>,
);

describe('FriendPerson', () => {
  it("offline before anything loaded says so instead of crashing", async () => {
    onlineManager.setOnline(false);
    try {
      mount('/friends/mayaflips');
      expect(await screen.findByText("You're offline. This will load when you're back online.")).toBeInTheDocument();
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it('shows tiles and the buys list', async () => {
    mount('/friends/mayaflips');
    expect(await screen.findByRole('heading', { name: 'Maya Chen' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Friends/ })).toHaveAttribute('href', '/friends');
    expect(await screen.findAllByTestId('friend-tile')).toHaveLength(4);
    const list = screen.getByRole('region', { name: 'Every buy and sale' });
    expect(within(list).getByText('PS5 Pro')).toBeInTheDocument();
    expect(within(list).getByText('$900')).toBeInTheDocument();
  });

  it('header says since when, when active, and last 30 days', async () => {
    routes['/api/friends/people/mayaflips?type=buys'] = { person: { ...MAYA, last_active_at: new Date().toISOString() }, items: [BUY], next_cursor: null };
    mount('/friends/mayaflips');
    expect(await screen.findByText('@mayaflips · friends since Nov 1, 2026 · active today · last 30 days')).toBeInTheDocument();
    cleanup();
    routes['/api/friends/people/mayaflips?type=buys'] = { person: MAYA, items: [BUY], next_cursor: null };
    mount('/friends/mayaflips');
    expect(await screen.findByText('@mayaflips · friends since Nov 1, 2026 · not active in the last 30 days')).toBeInTheDocument();
  });

  it('tiles and sections from the stats', async () => {
    routes['/api/friends/people/mayaflips?type=buys'] = { person: { ...MAYA, shares: ALL }, items: [BUY], next_cursor: null };
    routes['/api/friends/people/mayaflips/stats'] = statsWith(ALL);
    mount('/friends/mayaflips');
    const tiles = await screen.findAllByTestId('friend-tile');
    expect(tiles.map((tile) => tile.querySelector('span').textContent)).toEqual(['Spent', 'Sales', 'Profit', 'ROI']);
    expect(within(tiles[0]).getByText('$1,800')).toBeInTheDocument();
    expect(within(tiles[0]).getByText('4 units bought')).toBeInTheDocument();
    expect(within(tiles[1]).getByText('$560')).toBeInTheDocument();
    expect(within(tiles[2]).getByText('+$110')).toBeInTheDocument();
    expect(within(tiles[3]).getByText('24.4%')).toBeInTheDocument();
    for (const name of ['Profit over the last 30 days', 'Spent and sales by week', 'Where they buy', 'Where they sell', 'Top products', 'Best flips', 'You both bought', 'Every buy and sale']) {
      expect(screen.getByRole('heading', { name })).toBeInTheDocument();
    }
    expect(screen.getByText(/Best day: .+, \+\$110\./)).toBeInTheDocument();
    expect(screen.getByText('Sorted by profit')).toBeInTheDocument();
    expect(screen.getByText('Maya paid $20 less each')).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Where they buy' })).toHaveTextContent('Walmart');
  });

  it('two flips of the same product, day and price both show without a key clash', async () => {
    const flip = { product_name: 'PS5 Pro', quantity: 1, unit_price: 560, where: 'eBay', date: DAYS[28], roi: 24.4, profit: 110 };
    routes['/api/friends/people/mayaflips?type=buys'] = { person: { ...MAYA, shares: ALL }, items: [BUY], next_cursor: null };
    routes['/api/friends/people/mayaflips/stats'] = statsWith(ALL, { best_flips: [{ ...flip, id: 's1' }, { ...flip, id: 's2' }] });
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      mount('/friends/mayaflips');
      const flips = await screen.findByRole('region', { name: 'Best flips' });
      expect(within(flips).getAllByText('+$110 profit')).toHaveLength(2);
      expect(errors.mock.calls.flat().join(' ')).not.toMatch(/same key/);
    } finally {
      errors.mockRestore();
    }
  });

  it('a section without its share says so', async () => {
    mount('/friends/mayaflips');
    expect(await screen.findAllByText("Maya doesn't share profit with you.")).toHaveLength(2);
    expect(screen.getByText("Maya doesn't share sales with you.")).toBeInTheDocument();
    const tiles = screen.getAllByTestId('friend-tile');
    expect(within(tiles[1]).getByText('Not shared')).toBeInTheDocument();
    expect(screen.getByText('Sorted by units bought')).toBeInTheDocument();
  });

  it('the preview has no You both bought and speaks as you', async () => {
    routes['/api/friends/preview/u-jordan?type=buys'] = { person: { ...MAYA, user_id: 'u-carl', handle: 'carl', display_name: 'Carl B', shares: { buys: true, sales: true, profit: false } }, items: [BUY], next_cursor: null };
    mount('/friends/preview/u-jordan');
    expect(await screen.findAllByText("You don't share profit with Jordan.")).toHaveLength(2);
    expect(screen.getByRole('heading', { name: 'Where they sell' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'You both bought' })).toBeNull();
  });

  it("locks Sales when it isn't shared", async () => {
    mount('/friends/mayaflips');
    expect(await screen.findByRole('button', { name: /Sales/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Buys/ })).not.toBeDisabled();
  });

  it('shows the paused state', async () => {
    routes['/api/friends/people/mayaflips?type=buys'] = { person: { ...MAYA, paused: true, shares: { buys: false, sales: false, profit: false } }, items: [], next_cursor: null };
    mount('/friends/mayaflips');
    expect(await screen.findByText('Maya Chen has paused sharing.')).toBeInTheDocument();
    expect(screen.queryAllByTestId('friend-tile')).toHaveLength(0);
  });

  it('shows when they share nothing with you', async () => {
    routes['/api/friends/people/mayaflips?type=buys'] = { person: { ...MAYA, shares: { buys: false, sales: false, profit: false } }, items: [], next_cursor: null };
    mount('/friends/mayaflips');
    expect(await screen.findByText("Maya isn't sharing anything with you. Only Maya can change that.")).toBeInTheDocument();
  });

  it('Show more loads the next page', async () => {
    routes['/api/friends/people/mayaflips?type=buys'] = { person: MAYA, items: [BUY], next_cursor: 'c2' };
    routes['/api/friends/people/mayaflips?type=buys&cursor=c2'] = { person: MAYA, items: [BUY2], next_cursor: null };
    mount('/friends/mayaflips');
    fireEvent.click(await screen.findByRole('button', { name: 'Show more' }));
    expect(await screen.findByText('Switch OLED')).toBeInTheDocument();
    expect(apiFetch.mock.calls.map(([path]) => bare(path))).toContain('/api/friends/people/mayaflips?type=buys&cursor=c2');
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
  });

  it('the What you share button only when they follow you', async () => {
    mount('/friends/mayaflips');
    await screen.findByRole('heading', { name: 'Maya Chen' });
    expect(screen.queryByRole('link', { name: 'What Maya sees of you' })).toBeNull();
    cleanup();
    routes['/api/friends/people/mayaflips?type=buys'] = { person: { ...MAYA, follows_you: true }, items: [BUY], next_cursor: null };
    mount('/friends/mayaflips');
    expect(await screen.findByRole('link', { name: 'What Maya sees of you' })).toHaveAttribute('href', '/friends?sharing=1&follower=u-maya');
  });

  it('preview shows the banner and Done goes back to Sharing', async () => {
    routes['/api/friends/preview/u-jordan?type=buys'] = { person: { ...MAYA, user_id: 'u-carl', handle: 'carl', display_name: 'Carl B' }, items: [BUY], next_cursor: null };
    mount('/friends/preview/u-jordan');
    expect(await screen.findByText('Preview: this is what Jordan sees of you')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Carl B' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Unfollow' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/friends?sharing=1'));
  });

  it('Unfollow asks first, then stops following and goes back to Friends', async () => {
    routes['/api/friends/follow/mayaflips'] = null;
    mount('/friends/mayaflips');
    fireEvent.click(await screen.findByRole('button', { name: 'Unfollow' }));
    expect(screen.getByText(/Stop following Maya\? You'll stop seeing what Maya shares\./)).toBeInTheDocument();
    const deletes = () => apiFetch.mock.calls.filter(([, options]) => options?.method === 'DELETE');
    expect(deletes()).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Unfollow Maya' }));
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent(/^\/friends$/));
    expect(deletes().map(([path]) => path)).toEqual(['/api/friends/follow/mayaflips']);
  });

  it('Cancel keeps following', async () => {
    mount('/friends/mayaflips');
    fireEvent.click(await screen.findByRole('button', { name: 'Unfollow' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByText(/Stop following Maya/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Unfollow' })).toBeInTheDocument();
    expect(apiFetch.mock.calls.some(([, options]) => options?.method === 'DELETE')).toBe(false);
  });

  it('a failed unfollow says so and stays', async () => {
    mount('/friends/mayaflips');
    fireEvent.click(await screen.findByRole('button', { name: 'Unfollow' }));
    fireEvent.click(screen.getByRole('button', { name: 'Unfollow Maya' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('No one has that username.');
    expect(screen.getByRole('heading', { name: 'Maya Chen' })).toBeInTheDocument();
  });

  it('opens on Sales when they share sales but not buys', async () => {
    const salesOnly = { ...MAYA, shares: { buys: false, sales: true, profit: true } };
    routes['/api/friends/people/mayaflips/stats'] = statsWith(salesOnly.shares);
    const SALE = { id: 's1', kind: 'sale', product_name: 'Pokemon ETB', quantity: 3, unit_price: 70, total: 210, where: 'eBay', date: '2026-12-19', profit: 45 };
    routes['/api/friends/people/mayaflips?type=buys'] = { person: salesOnly, items: [], next_cursor: null };
    routes['/api/friends/people/mayaflips?type=sales'] = { person: salesOnly, items: [SALE], next_cursor: null };
    mount('/friends/mayaflips');
    expect(await screen.findByText('Pokemon ETB')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Sales/ })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: /Buys/ })).toBeDisabled();
    expect(within(screen.getByRole('region', { name: 'Every buy and sale' })).getByText('+$45')).toBeInTheDocument();
  });

  it("an OK answer that isn't JSON shows an error instead of crashing", async () => {
    apiFetch.mockImplementation(() => Promise.resolve({ ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected token <'); } }));
    mount('/friends/mayaflips');
    expect(await screen.findByText(/Something went wrong/)).toBeInTheDocument();
  });

  it('a username nobody has', async () => {
    mount('/friends/nobody');
    expect(await screen.findByText('No one has that username.')).toBeInTheDocument();
  });

  it('shows one card per item on a phone', async () => {
    wide = false;
    mount('/friends/mayaflips');
    const list = await screen.findByRole('region', { name: 'Every buy and sale' });
    await within(list).findByText('PS5 Pro');
    expect(within(list).queryByRole('table')).toBeNull();
    expect(within(list).getAllByRole('article')).toHaveLength(1);
    // Top products is cards on a phone too.
    expect(within(screen.getByRole('region', { name: 'Top products' })).queryByRole('table')).toBeNull();
  });
});
