import { beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const harness = require('../../qa/harness.cjs');

describe('received items storage (test harness)', () => {
  beforeEach(() => harness.reset());

  it('upserts one row per connection and line, with the column defaults', async () => {
    const userId = harness.ids.user;
    harness.db.cashoutConnection.push({ id: 'conn-1', user_id: userId, provider: 'points4days', status: 'active' });
    const where = { connection_id_line_id: { connection_id: 'conn-1', line_id: 'L1' } };
    const base = { user_id: userId, connection_id: 'conn-1', provider: 'points4days', line_id: 'L1', qty: 1 };

    await harness.prisma.cashoutReceivedItem.upsert({ where, create: { ...base, status: 'Pending' }, update: { status: 'Pending' } });
    await harness.prisma.cashoutReceivedItem.upsert({ where, create: { ...base, status: 'Paid' }, update: { status: 'Paid', paid: true } });

    expect(harness.db.cashoutReceivedItem).toHaveLength(1);
    const row = harness.db.cashoutReceivedItem[0];
    expect(row).toMatchObject({ status: 'Paid', paid: true, sale_id: null, match_state: 'unmatched', problem: null, score: null, baseline: false });
    expect(row.first_seen_at).toBeInstanceOf(Date);

    const found = await harness.prisma.cashoutReceivedItem.findMany({ where: { connection: { id: 'conn-1' } } });
    expect(found).toHaveLength(1);
  });
});
