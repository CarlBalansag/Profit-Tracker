// The Board tab: you and the people who share profit with you, ranked by
// profit for the week, month or year.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import '@testing-library/jest-dom/vitest';

const apiFetch = vi.fn();
vi.mock('../../hooks/useApi', () => ({ apiFetch: (...args) => apiFetch(...args) }));

const { default: FriendsBoard } = await import('./FriendsBoard');

const row = (handle, display_name, profit, extra = {}) => ({ handle, display_name, you: false, profit, roi: 22.4, units_sold: 41, ...extra });
const person = (handle, display_name) => ({ handle, display_name });
const board = (rows, not_ranked = [], period = 'month') => ({ period, rows, not_ranked });

let replies;
const reply = (body) => Promise.resolve({ ok: true, status: 200, json: async () => body });
// Every Friends read sends the viewer's day (?today=); the replies here don't depend on it.
const bare = (path) => path.replace(/([?&])today=\d{4}-\d{2}-\d{2}(&|$)/, (m, pre, post) => (post ? pre : ''));
const boardCalls = () => apiFetch.mock.calls.map(([path]) => bare(path)).filter((path) => path.startsWith('/api/friends/board'));

beforeEach(() => {
  replies = {};
  apiFetch.mockReset();
  apiFetch.mockImplementation((path) => reply(replies[bare(path)] || board([])));
});
afterEach(cleanup);

const mount = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter><FriendsBoard /></MemoryRouter>
  </QueryClientProvider>,
);
const monthName = new Date().toLocaleString('en-US', { month: 'long', timeZone: 'UTC' });

describe('FriendsBoard', () => {
  it('ranks the rows, with You not linked', async () => {
    replies['/api/friends/board?period=month'] = board([
      row('maya', 'Maya Chen', 3412),
      row('jordan', 'Jordan Reyes', 2840, { you: true, roi: 18.1, units_sold: 33 }),
    ]);
    mount();
    const list = await screen.findByRole('list', { name: 'Profit ranking' });
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(within(items[0]).getByRole('link', { name: 'Maya Chen' })).toHaveAttribute('href', '/friends/maya');
    expect(within(items[0]).getByText('+$3,412')).toBeInTheDocument();
    expect(within(items[0]).getByText('22.4% ROI · 41 sold')).toBeInTheDocument();
    expect(within(items[1]).getByText('You')).toBeInTheDocument();
    expect(within(items[1]).queryByRole('link')).toBeNull();
    expect(within(items[1]).getByText('18.1% ROI · 33 sold')).toBeInTheDocument();
  });

  it('Week asks for period=week and the heading follows', async () => {
    replies['/api/friends/board?period=month'] = board([row('maya', 'Maya Chen', 10)]);
    replies['/api/friends/board?period=week'] = board([row('maya', 'Maya Chen', 5)], [], 'week');
    mount();
    expect(await screen.findByRole('heading', { name: `Profit in ${monthName}` })).toBeInTheDocument();
    expect(boardCalls()).toEqual(['/api/friends/board?period=month']);
    expect(screen.getByRole('button', { name: 'Month' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Week' }));
    expect(await screen.findByRole('heading', { name: 'Profit this week' })).toBeInTheDocument();
    await waitFor(() => expect(boardCalls()).toContain('/api/friends/board?period=week'));
    expect(await screen.findByText('+$5')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Year' }));
    expect(await screen.findByRole('heading', { name: `Profit in ${new Date().getUTCFullYear()}` })).toBeInTheDocument();
  });

  it('names who is not ranked', async () => {
    const rows = [row('maya', 'Maya Chen', 10)];
    replies['/api/friends/board?period=month'] = board(rows, [person('dev', 'Dev Patel')]);
    mount();
    expect(await screen.findByText("Dev doesn't share profit with you, so isn't ranked.")).toBeInTheDocument();
    cleanup();

    replies['/api/friends/board?period=month'] = board(rows, [person('jordan', 'Jordan Reyes'), person('dev', 'Dev Patel')]);
    mount();
    expect(await screen.findByText("Jordan and Dev don't share profit with you, so they aren't ranked.")).toBeInTheDocument();
    cleanup();

    replies['/api/friends/board?period=month'] = board(rows, [person('a', 'Alex Kim'), person('d', 'Dev Patel'), person('j', 'Jordan Reyes')]);
    mount();
    expect(await screen.findByText("Alex, Dev and Jordan don't share profit with you, so they aren't ranked.")).toBeInTheDocument();
    cleanup();

    replies['/api/friends/board?period=month'] = board(rows, ['a', 'b', 'c', 'd'].map((h) => person(h, `Name ${h}`)));
    mount();
    expect(await screen.findByText("4 people don't share profit with you, so they aren't ranked.")).toBeInTheDocument();
  });

  it('a loss shows in red with a minus', async () => {
    replies['/api/friends/board?period=month'] = board([row('jordan', 'Jordan Reyes', 0, { you: true, roi: 0, units_sold: 0 }), row('maya', 'Maya Chen', -20, { roi: -20, units_sold: 1 })]);
    mount();
    const loss = await screen.findByText('-$20');
    expect(loss.className).toContain('--dp-red-text');
    expect(screen.getByText('+$0').className).toContain('--dp-green-text');
  });

  it('says when nobody shares profit', async () => {
    replies['/api/friends/board?period=month'] = board([], [person('dev', 'Dev Patel')]);
    mount();
    expect(await screen.findByText('Nobody you follow shares profit with you yet.')).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Profit ranking' })).toBeNull();
    expect(screen.getByText("Dev doesn't share profit with you, so isn't ranked.")).toBeInTheDocument();
  });
});
