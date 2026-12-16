import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ActivityFeed from './ActivityFeed';

const mocks = vi.hoisted(() => ({ entries: [] }));
vi.mock('../../hooks/useApi', () => ({
  useActivity: () => ({ data: { pages: [{ entries: mocks.entries }] }, isLoading: false, isError: false, refetch: vi.fn(), hasNextPage: false }),
}));
afterEach(cleanup);

const entry = (source) => ({
  id: source, kind: 'status', record_type: 'purchase', source, undo_state: 'available', created_at: new Date().toISOString(),
  detail: { action: 'mark_delivered', from: 'INBOUND', to: 'ON_HAND', product_name: 'Drill' },
});

describe('ActivityFeed source badges', () => {
  it.each([['carrier', 'Carrier'], ['recurring', 'Recurring'], ['catalog', 'Card list'], ['email', 'From email'], ['cashout', 'Cash-out check']])('%s shows %s', (source, label) => {
    mocks.entries = [entry(source)];
    render(<ActivityFeed group="all" emptyText="none" onUndo={() => {}} pendingId={null} />);
    expect(screen.getByText(label)).toBeInTheDocument();
  });

  it('a manual entry has no badge', () => {
    mocks.entries = [entry('web')];
    render(<ActivityFeed group="all" emptyText="none" onUndo={() => {}} pendingId={null} />);
    expect(screen.queryByText(/Carrier|Recurring|Card list|From email/)).not.toBeInTheDocument();
  });
});
