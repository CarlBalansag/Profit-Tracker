// The Feed tab: everything the people you follow share with you, newest
// first, grouped by day, with filters and Show more.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import '@testing-library/jest-dom/vitest';

const apiFetch = vi.fn();
vi.mock('../../hooks/useApi', () => ({ apiFetch: (...args) => apiFetch(...args) }));

const { default: FriendsFeed } = await import('./FriendsFeed');

// A local calendar day n days back, as the API sends it (YYYY-MM-DD).
const day = (n) => {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const MAYA = { handle: 'maya', display_name: 'Maya Chen' };
const DEV = { handle: 'dev', display_name: 'Dev Patel' };
const buy = (id, date, extra = {}) => ({ id, kind: 'buy', product_name: `Buy ${id}`, quantity: 2, unit_price: 450, total: 900, where: 'Walmart', date, logged_at: null, person: MAYA, ...extra });
const sale = (id, date, extra = {}) => ({ id, kind: 'sale', product_name: `Sale ${id}`, quantity: 1, unit_price: 350, total: 350, where: 'eBay', date, profit: 50, person: DEV, ...extra });
const PEOPLE = [
  { handle: 'maya', display_name: 'Maya Chen', shares: { buys: true, sales: true, profit: true } },
  { handle: 'dev', display_name: 'Dev Patel', shares: { buys: true, sales: true, profit: false } },
  { handle: 'alex', display_name: 'Alex Kim', paused: true, shares: { buys: false, sales: false, profit: false } },
];
const EMPTY = { items: [], next_cursor: null };

// Every Friends read sends the viewer's day (?today=); the replies here don't depend on it.
const bare = (path) => path.replace(/([?&])today=\d{4}-\d{2}-\d{2}(&|$)/, (m, pre, post) => (post ? pre : ''));
let pages;
const reply = (body, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
const feedCalls = () => apiFetch.mock.calls.map(([path]) => bare(path)).filter((path) => path.startsWith('/api/friends/feed'));

beforeEach(() => {
  pages = {};
  apiFetch.mockReset();
  apiFetch.mockImplementation((path) => reply(pages[bare(path)] || EMPTY));
});
afterEach(cleanup);

const mount = ({ people = PEOPLE, wide = true } = {}) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter><FriendsFeed people={people} wide={wide} /></MemoryRouter>
  </QueryClientProvider>,
);

describe('FriendsFeed', () => {
  it('groups items under day headings, newest first', async () => {
    pages['/api/friends/feed?type=all'] = { items: [buy('b1', day(0)), sale('s1', day(1)), buy('b2', day(3))], next_cursor: null };
    mount();
    await screen.findByText('Buy b1');
    const days = screen.getAllByTestId('feed-day').map((el) => el.textContent);
    expect(days.slice(0, 2)).toEqual(['Today', 'Yesterday']);
    expect(days[2]).toMatch(/^[A-Z][a-z]{2}, [A-Z][a-z]{2} \d{1,2}$/);
    expect(days).toHaveLength(3);
  });

  it('wide: one table row per item with the friend, and Not shared for hidden profit', async () => {
    pages['/api/friends/feed?type=all'] = { items: [buy('b1', day(0)), sale('s1', day(0), { profit: null })], next_cursor: null };
    mount();
    const table = await screen.findByRole('table');
    const headers = within(table.querySelector('thead')).getAllByRole('columnheader').map((th) => th.textContent);
    expect(headers).toEqual(['Friend', 'Type', 'Product', 'Where', 'Qty', 'Unit price', 'Amount', 'Profit']);
    const saleRow = screen.getByText('Sale s1').closest('tr');
    expect(within(saleRow).getByText('Not shared')).toBeInTheDocument();
    expect(within(saleRow).getAllByText('$350')).toHaveLength(2);
    const buyRow = screen.getByText('Buy b1').closest('tr');
    expect(within(buyRow).getByRole('link', { name: 'Maya Chen' })).toHaveAttribute('href', '/friends/maya');
  });

  it('wide: Qty, Unit price and Amount have their own columns', async () => {
    pages['/api/friends/feed?type=all'] = { items: [buy('b1', day(0), { quantity: 3, unit_price: 25, total: 75 })], next_cursor: null };
    mount();
    const row = (await screen.findByText('Buy b1')).closest('tr');
    const cells = within(row).getAllByRole('cell').map((td) => td.textContent);
    expect(cells.slice(4, 8)).toEqual(['3', '$25', '$75', '—']);
  });

  it('phone: one card per item', async () => {
    pages['/api/friends/feed?type=all'] = { items: [buy('b1', day(0)), sale('s1', day(0)), buy('b2', day(1))], next_cursor: null };
    mount({ wide: false });
    await screen.findByText('Buy b1');
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.getAllByRole('article')).toHaveLength(3);
    expect(within(screen.getByText('Sale s1').closest('article')).getByText('+$50')).toBeInTheDocument();
  });

  it('Buys and a friend change what is asked for', async () => {
    mount();
    await waitFor(() => expect(feedCalls()).toContain('/api/friends/feed?type=all'));
    // The viewer's own day goes with every read: the feed covers their last 30 days.
    const sent = apiFetch.mock.calls.map(([path]) => path).find((path) => path.startsWith('/api/friends/feed'));
    expect(sent).toBe(`/api/friends/feed?type=all&today=${day(0)}`);
    // Everyone you follow is in the picker, by name, even someone who has paused.
    expect(within(screen.getByLabelText('Friend')).getAllByRole('option').map((o) => o.textContent)).toEqual(['Everyone', 'Alex Kim', 'Dev Patel', 'Maya Chen']);
    fireEvent.click(screen.getByRole('button', { name: 'Buys' }));
    await waitFor(() => expect(feedCalls()).toContain('/api/friends/feed?type=buys'));
    fireEvent.change(screen.getByLabelText('Friend'), { target: { value: 'maya' } });
    await waitFor(() => expect(feedCalls()).toContain('/api/friends/feed?type=buys&handle=maya'));
  });

  it('search waits, and needs two letters', async () => {
    mount();
    await waitFor(() => expect(feedCalls()).toContain('/api/friends/feed?type=all'));
    const box = screen.getByRole('searchbox', { name: 'Search product or store' });
    fireEvent.change(box, { target: { value: 'p' } });
    await new Promise((resolve) => { setTimeout(resolve, 450); });
    expect(feedCalls().some((path) => path.includes('q='))).toBe(false);
    fireEvent.change(box, { target: { value: 'ps' } });
    expect(feedCalls().some((path) => path.includes('q='))).toBe(false);
    await waitFor(() => expect(feedCalls()).toContain('/api/friends/feed?type=all&q=ps'));
  });

  it('Show more asks for the next page', async () => {
    pages['/api/friends/feed?type=all'] = { items: [buy('b1', day(0))], next_cursor: 'c1' };
    pages['/api/friends/feed?type=all&cursor=c1'] = { items: [buy('b2', day(1))], next_cursor: null };
    mount();
    await screen.findByText('Buy b1');
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    expect(await screen.findByText('Buy b2')).toBeInTheDocument();
    expect(screen.getByText('Buy b1')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
  });

  it('Clear filters resets the filters when nothing matches', async () => {
    pages['/api/friends/feed?type=all'] = { items: [buy('b1', day(0))], next_cursor: null };
    mount();
    await screen.findByText('Buy b1');
    fireEvent.click(screen.getByRole('button', { name: 'Sales' }));
    expect(await screen.findByText('Nothing matches these filters')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(await screen.findByText('Buy b1')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('says when nothing was shared in the last 30 days', async () => {
    mount();
    expect(await screen.findByText('Nothing shared in the last 30 days.')).toBeInTheDocument();
  });

  it('says when nobody shares buys or sales, without asking the server', async () => {
    mount({ people: PEOPLE.map((p) => ({ ...p, shares: { buys: false, sales: false, profit: false } })) });
    expect(await screen.findByText('Nobody you follow is sharing buys or sales with you right now.')).toBeInTheDocument();
    expect(feedCalls()).toEqual([]);
  });
});
