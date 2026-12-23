// The Board tab: you and the people who share profit with you, ranked for the
// last 7 or 30 days, a profit line per friend, and what friends are buying.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import '@testing-library/jest-dom/vitest';

const apiFetch = vi.fn();
vi.mock('../../hooks/useApi', () => ({ apiFetch: (...args) => apiFetch(...args) }));

const { default: FriendsBoard } = await import('./FriendsBoard');

const keyOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const DAYS = Array.from({ length: 30 }, (_, i) => {
  const d = new Date();
  d.setDate(d.getDate() - 29 + i);
  return keyOf(d);
});
const rank = (handle, display_name, profit, extra = {}) => ({ handle, display_name, you: false, profit, roi: 22.4, units_sold: 41, ...extra });
const YOU = (profit) => rank(null, 'Carl', profit, { you: true, roi: 18.1, units_sold: 33 });
const person = (handle, display_name) => ({ handle, display_name });
const side = (units, avg_each, mixed_prices = false) => ({ units, avg_each, total: units * avg_each, mixed_prices });
const daily = (value) => DAYS.map((_, i) => (i % 3 === 0 ? value : 0));
const LINES = [
  { handle: 'maya', display_name: 'Maya Chen', color: 2, daily: daily(100) },
  { handle: 'dev', display_name: 'Dev Patel', color: 1, daily: daily(40) },
];
const PS5 = {
  product_name: 'PS5 Pro', buyers: 2, units_bought: 6, avg_paid: 450, avg_sold: 520, spread: 70,
  people: [
    { handle: 'maya', display_name: 'Maya Chen', bought: side(4, 450, true), sold: side(2, 520), profit: 140 },
    { handle: 'dev', display_name: 'Dev Patel', bought: side(2, 450), sold: side(0, null), profit: null },
    { handle: 'sam', display_name: 'Sam Ortiz', bought: null, sold: side(1, 520), profit: null },
  ],
};
const board = (extra = {}) => ({
  window: { from: DAYS[0], to: DAYS[29] },
  ranking: { 7: [rank('maya', 'Maya Chen', 500), YOU(200)], 30: [rank('maya', 'Maya Chen', 3412), rank('dev', 'Dev Patel', 900), YOU(-20)] },
  not_ranked: [person('sam', 'Sam Ortiz')],
  trend: { days: DAYS, lines: LINES, left_out: [] },
  buying: { 7: [], 30: [PS5] },
  ...extra,
});

let reply;
// Every Friends read sends the viewer's day (?today=); the replies here don't depend on it.
const bare = (path) => path.replace(/([?&])today=\d{4}-\d{2}-\d{2}(&|$)/, (m, pre, post) => (post ? pre : ''));
const boardCalls = () => apiFetch.mock.calls.map(([path]) => bare(path)).filter((path) => path.startsWith('/api/friends/board'));

beforeEach(() => {
  reply = board();
  apiFetch.mockReset();
  apiFetch.mockImplementation(() => Promise.resolve({ ok: true, status: 200, json: async () => reply }));
});
afterEach(cleanup);

const mount = (wide = true) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter><FriendsBoard wide={wide} /></MemoryRouter>
  </QueryClientProvider>,
);
const ranking = () => screen.findByRole('list', { name: 'Profit ranking' });

describe('FriendsBoard', () => {
  it('ranks with bars, and 7 days switches without asking again', async () => {
    mount();
    expect(await screen.findByRole('heading', { name: 'Profit, last 30 days' })).toBeInTheDocument();
    let items = within(await ranking()).getAllByRole('listitem');
    expect(items).toHaveLength(3);
    expect(within(items[0]).getByRole('link', { name: 'Maya Chen' })).toHaveAttribute('href', '/friends/maya');
    expect(within(items[0]).getByText('+$3,412')).toBeInTheDocument();
    expect(within(items[2]).getByText('You')).toBeInTheDocument();
    expect(within(items[2]).queryByRole('link')).toBeNull();
    expect(screen.getByRole('button', { name: '30 days' })).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByRole('button', { name: '7 days' }));
    expect(screen.getByRole('heading', { name: 'Profit, last 7 days' })).toBeInTheDocument();
    items = within(await ranking()).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(within(items[0]).getByText('+$500')).toBeInTheDocument();
    expect(screen.getByText('No buys shared in the last 7 days.')).toBeInTheDocument();
    expect(boardCalls()).toEqual(['/api/friends/board']);
  });

  it('phone: ROI and units sold sit under the profit', async () => {
    mount(false);
    const items = within(await ranking()).getAllByRole('listitem');
    expect(within(items[0]).getByText('22.4% ROI · 41 sold')).toBeInTheDocument();
    expect(within(items[2]).getByText('18.1% ROI · 33 sold')).toBeInTheDocument();
  });

  it('trend chips hide and show a line', async () => {
    const { container } = mount();
    const chips = await screen.findByRole('group', { name: 'Lines shown' });
    expect(container.querySelectorAll('path[data-line]')).toHaveLength(2);
    fireEvent.click(within(chips).getByRole('button', { name: 'Maya' }));
    expect(within(chips).getByRole('button', { name: 'Maya' })).toHaveAttribute('aria-pressed', 'false');
    expect(container.querySelectorAll('path[data-line]')).toHaveLength(1);
    fireEvent.click(within(chips).getByRole('button', { name: 'Dev' }));
    expect(screen.getByText('Turn a line back on to see the chart.')).toBeInTheDocument();
    fireEvent.click(within(chips).getByRole('button', { name: 'Maya' }));
    expect(container.querySelectorAll('path[data-line]')).toHaveLength(1);
  });

  it('See the numbers lists the last 7 and 30 days and the best day', async () => {
    mount();
    const numbers = (await screen.findByText('See the numbers')).closest('details');
    const maya = within(numbers).getByRole('row', { name: /Maya Chen/ });
    // Every third day of 30 has 100: 10 days in all, 2 of them in the last 7.
    expect(maya).toHaveTextContent('+$200');
    expect(maya).toHaveTextContent('+$1,000');
    expect(maya).toHaveTextContent('+$100');
  });

  it('on a phone the numbers are a card per friend, not a table', async () => {
    mount(false);
    const numbers = (await screen.findByText('See the numbers')).closest('details');
    expect(within(numbers).queryByRole('table')).toBeNull();
    const cards = within(within(numbers).getByRole('list', { name: 'Profit numbers' })).getAllByRole('listitem');
    const maya = cards.find((card) => card.textContent.includes('Maya Chen'));
    expect(maya).toHaveTextContent('Last 7 days+$200');
    expect(maya).toHaveTextContent('Last 30 days+$1,000');
  });

  it('the line chips and See the numbers are big enough to tap on a touch screen', async () => {
    mount(false);
    const chips = within(await screen.findByRole('group', { name: 'Lines shown' })).getAllByRole('button');
    for (const chip of chips) expect(chip).toHaveClass('friends-tap');
    expect(screen.getByText('See the numbers')).toHaveClass('friends-tap');
  });

  it('names who is left out of the chart', async () => {
    reply = board({ trend: { days: DAYS, lines: LINES, left_out: [person('zoe', 'Zoe Park')] } });
    mount();
    expect(await screen.findByText('Not drawn: Zoe Park (only the top 8 are drawn).')).toBeInTheDocument();
  });

  it('opening a product shows each friend, with locks for what isn’t shared', async () => {
    mount();
    const open = await screen.findByRole('button', { name: /PS5 Pro/ });
    expect(open).toHaveTextContent('2 friends');
    expect(open).toHaveTextContent('Maya and Dev bought 6');
    expect(open).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(open);
    expect(open).toHaveAttribute('aria-expanded', 'true');
    const friends = await screen.findByRole('table', { name: 'Who bought PS5 Pro' });
    const maya = within(friends).getByRole('row', { name: /Maya Chen/ });
    expect(maya).toHaveTextContent('4 × $450 avg');
    expect(maya).toHaveTextContent('$1,800');
    expect(maya).toHaveTextContent('2 × $520');
    expect(maya).toHaveTextContent('+$140');
    const dev = within(friends).getByRole('row', { name: /Dev Patel/ });
    expect(dev).toHaveTextContent('Not sold yet');
    const sam = within(friends).getByRole('row', { name: /Sam Ortiz/ });
    const cells = within(sam).getAllByRole('cell');
    expect(cells[1]).toHaveTextContent('Buys not shared');
    expect(cells[5]).toHaveTextContent('Not shared');
    fireEvent.click(open);
    expect(open).toHaveAttribute('aria-expanded', 'false');
    await waitFor(() => expect(screen.queryByRole('table', { name: 'Who bought PS5 Pro' })).toBeNull());
  });

  it('phone: a product opens to a card per friend', async () => {
    mount(false);
    fireEvent.click(await screen.findByRole('button', { name: /PS5 Pro/ }));
    const list = await screen.findByRole('list', { name: 'Who bought PS5 Pro' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(3);
    expect(within(list).getByText('Buys not shared')).toBeInTheDocument();
  });

  it('without profit sharers the buying card still shows', async () => {
    reply = board({ ranking: { 7: [], 30: [] }, not_ranked: [person('dev', 'Dev Patel')], trend: { days: DAYS, lines: [], left_out: [] } });
    mount();
    expect(await screen.findAllByText('Nobody you follow shares profit with you yet.')).toHaveLength(2);
    expect(screen.queryByRole('list', { name: 'Profit ranking' })).toBeNull();
    expect(screen.getByText("Dev doesn't share profit with you, so isn't ranked.")).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /PS5 Pro/ })).toBeInTheDocument();
  });

  it('names who is not ranked', async () => {
    const check = async (notRanked, text) => {
      reply = board({ not_ranked: notRanked });
      mount();
      expect(await screen.findByText(text)).toBeInTheDocument();
      cleanup();
    };
    await check([person('dev', 'Dev Patel')], "Dev doesn't share profit with you, so isn't ranked.");
    await check([person('jordan', 'Jordan Reyes'), person('dev', 'Dev Patel')], "Jordan and Dev don't share profit with you, so they aren't ranked.");
    await check([person('a', 'Alex Kim'), person('d', 'Dev Patel'), person('j', 'Jordan Reyes')], "Alex, Dev and Jordan don't share profit with you, so they aren't ranked.");
    await check(['a', 'b', 'c', 'd'].map((h) => person(h, `Name ${h}`)), "4 people don't share profit with you, so they aren't ranked.");
  });

  it('a loss shows in red with a minus', async () => {
    mount();
    const items = within(await ranking()).getAllByRole('listitem');
    expect(within(items[2]).getByText('-$20').closest('b').className).toContain('--dp-red-text');
    expect(within(items[0]).getByText('+$3,412').closest('b').className).toContain('--dp-green-text');
  });
});
