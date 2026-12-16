// Automation review across every automatic source: To check count, Done
// (confirm), Revert, the last-run line, and the source filter on Activity.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';

const require = createRequire(import.meta.url);
const harness = require('../../qa/harness.cjs');
const { applyTransition } = require('../services/statusTransitions');
const { logStatus } = require('../services/activityLog');
const { ids } = harness;

let server;
let baseUrl;
beforeAll(async () => {
  server = harness.app().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => server.close());

const TRACKING = '1Z999AA10123456784';
const sale = () => harness.db.sales[0];
const log = () => harness.db.activityLog;

beforeEach(() => {
  harness.reset();
  Object.assign(sale(), {
    workflow_status: 'OUTBOUND', workflow_type: 'STANDARD_MARKETPLACE', status: 'OUTBOUND',
    tracking_number: TRACKING, workflow_status_changed_at: null,
    delivery_reverted_at: null, delivery_reverted_tracking: null,
  });
});

const call = async (method, path, body) => {
  const response = await fetch(`${baseUrl}${path}`, {
    method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, body: await response.json() };
};

// An automatic entry written by hand (what the sync jobs leave behind).
const seed = (source, extra = {}) => {
  const row = {
    id: randomUUID(), user_id: ids.user, kind: 'change', record_type: 'purchase', record_id: randomUUID(),
    detail: { action: 'edit', product_name: 'Thing' }, source, reverts_id: null, undone_at: null, undone_by: null,
    created_at: new Date(), review_state: null, reviewed_at: null, review_via: null, ...extra,
  };
  log().push(row);
  return row;
};

const move = (action, source = 'carrier') => harness.prisma.$transaction(async (tx) => {
  const before = await tx.sales.findUnique({ where: { id: sale().id }, include: { inventory: true } });
  const result = await applyTransition(tx, 'sale', before, action, { user_id: harness.ids.user });
  return logStatus(tx, harness.ids.user, 'sale', before, result, { source });
});

describe('To check and Done', () => {
  it('to_confirm counts open entries from every automatic source, not web or assistant', async () => {
    for (const source of ['email', 'cashout', 'carrier', 'recurring', 'catalog']) seed(source);
    seed('web');
    seed('assistant');
    seed('carrier', { undone_at: new Date() });
    seed('cashout', { review_state: 'confirmed', reviewed_at: new Date() });
    seed('email', { user_id: randomUUID() });
    const res = await call('GET', '/api/automation/review');
    expect(res.status).toBe(200);
    expect(res.body.to_confirm).toBe(5);
    expect(res.body.last_runs).toEqual({ email: null, cashout: null, carrier: null });
  });

  it('confirm moves carrier and cashout entries to Done', async () => {
    const a = seed('carrier');
    const b = seed('cashout');
    const web = seed('web');
    const res = await call('POST', '/api/automation/confirm', { ids: [a.id, b.id, web.id] });
    expect(res.body).toEqual({ confirmed: 2 });
    expect(a).toMatchObject({ review_state: 'confirmed', review_via: 'all' });
    expect(b.review_state).toBe('confirmed');
    expect(web.review_state).toBeNull();
    expect((await call('GET', '/api/automation/review')).body.to_confirm).toBe(0);
    // One id is its own check mark; confirming twice changes nothing.
    const c = seed('recurring');
    expect((await call('POST', '/api/automation/confirm', { ids: [c.id] })).body).toEqual({ confirmed: 1 });
    expect(c.review_via).toBe('one');
    expect((await call('POST', '/api/automation/confirm', { ids: [c.id] })).body).toEqual({ confirmed: 0 });
    expect((await call('POST', '/api/automation/confirm', { ids: [] })).status).toBe(400);
  });

  it('old cash-out entries show in To check and one confirm with all ids clears them', async () => {
    const old = [1, 2, 3].map((n) => seed('cashout', { created_at: new Date(Date.now() - (60 + n) * 86400000) }));
    expect((await call('GET', '/api/automation/review')).body.to_confirm).toBe(3);
    const open = await call('GET', '/api/activity?source=auto&review=open');
    expect(open.body.entries.map((e) => e.id).sort()).toEqual(old.map((e) => e.id).sort());
    expect((await call('POST', '/api/automation/confirm', { ids: old.map((e) => e.id) })).body).toEqual({ confirmed: 3 });
    expect((await call('GET', '/api/automation/review')).body.to_confirm).toBe(0);
    expect((await call('GET', '/api/activity?source=auto&review=open')).body.entries).toEqual([]);
  });
});

describe('Revert', () => {
  it('revert of a carrier delivered entry puts the sale back to OUTBOUND, sets the mark and marks the entry rejected', async () => {
    const entry = await move('mark_delivered');
    expect(sale().workflow_status).not.toBe('OUTBOUND');
    const res = await call('POST', `/api/automation/${entry.id}/revert`);
    expect(res.status).toBe(200);
    expect(res.body.undone.id).toBe(entry.id);
    expect(res.body.entry).toMatchObject({ source: 'web' });
    expect(sale().workflow_status).toBe('OUTBOUND');
    expect(sale().delivery_reverted_tracking).toBe(TRACKING);
    expect(sale().delivery_reverted_at).toBeInstanceOf(Date);
    const stored = log().find((e) => e.id === entry.id);
    expect(stored.review_state).toBe('rejected');
    expect(stored.reviewed_at).toBeInstanceOf(Date);
    expect((await call('GET', '/api/automation/review')).body.to_confirm).toBe(0);
    // Already undone: refused.
    expect((await call('POST', `/api/automation/${entry.id}/revert`)).status).toBe(409);
  });

  it('Activity undo of a carrier entry does the same as revert', async () => {
    const entry = await move('mark_delivered');
    const res = await call('POST', `/api/activity/${entry.id}/undo`);
    expect(res.status).toBe(200);
    expect(sale().workflow_status).toBe('OUTBOUND');
    expect(sale().delivery_reverted_tracking).toBe(TRACKING);
    expect(log().find((e) => e.id === entry.id)).toMatchObject({ review_state: 'rejected' });
  });

  it('Activity undo of a web entry leaves review_state alone', async () => {
    const entry = await move('mark_delivered', 'web');
    expect((await call('POST', `/api/activity/${entry.id}/undo`)).status).toBe(200);
    expect(log().find((e) => e.id === entry.id).review_state ?? null).toBeNull();
  });

  it('revert of a carrier problem entry is refused with 409, but it can be confirmed', async () => {
    const problem = seed('carrier', { kind: 'event', record_type: 'tracking', detail: { action: 'carrier_problem' } });
    const res = await call('POST', `/api/automation/${problem.id}/revert`);
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/only reports a problem/);
    expect(problem.review_state).toBeNull();
    expect((await call('POST', '/api/automation/confirm', { ids: [problem.id] })).body).toEqual({ confirmed: 1 });
  });

  it('a refused revert of a carrier delivery (the sale moved since) leaves it in To check', async () => {
    const entry = await move('mark_delivered');
    const before = (await call('GET', '/api/automation/review')).body.to_confirm;
    expect(before).toBe(1);
    const changed = Object.keys(entry.detail.fields)[0];
    sale()[changed] = 'changed since';
    const res = await call('POST', `/api/automation/${entry.id}/revert`);
    expect(res.status).toBe(409);
    const stored = log().find((e) => e.id === entry.id);
    expect(stored.review_state ?? null).toBeNull();
    expect(stored.undone_at ?? null).toBeNull();
    expect((await call('GET', '/api/automation/review')).body.to_confirm).toBe(1);
  });

  it('revert of someone else\'s or a web entry is a 404', async () => {
    const theirs = seed('carrier', { user_id: randomUUID() });
    const web = seed('web');
    expect((await call('POST', `/api/automation/${theirs.id}/revert`)).status).toBe(404);
    expect((await call('POST', `/api/automation/${web.id}/revert`)).status).toBe(404);
    expect((await call('POST', `/api/automation/${randomUUID()}/revert`)).status).toBe(404);
  });
});

describe('Activity source filter', () => {
  it('GET /api/activity?source=auto lists only automatic sources; source=carrier only carrier', async () => {
    for (const source of ['email', 'cashout', 'carrier', 'recurring', 'catalog', 'web', 'assistant']) seed(source);
    const auto = await call('GET', '/api/activity?source=auto');
    expect(auto.status).toBe(200);
    expect(auto.body.entries.map((e) => e.source).sort()).toEqual(['carrier', 'cashout', 'catalog', 'email', 'recurring']);
    const carrier = await call('GET', '/api/activity?source=carrier');
    expect(carrier.body.entries.map((e) => e.source)).toEqual(['carrier']);
    expect((await call('GET', '/api/activity?source=bogus')).status).toBe(400);
  });
});

describe('last runs', () => {
  it('reports the newest email sync, cash-out sync and carrier check', async () => {
    const a = new Date('2026-12-14T10:00:00Z');
    const b = new Date('2026-12-15T10:00:00Z');
    harness.db.emailAccount.push({ id: randomUUID(), user_id: ids.user, status: 'active', last_synced_at: a }, { id: randomUUID(), user_id: ids.user, status: 'active', last_synced_at: b },
      // A disconnected inbox with a newer sync does not count.
      { id: randomUUID(), user_id: ids.user, status: 'disconnected', last_synced_at: new Date('2026-12-16T09:00:00Z') });
    harness.db.cashoutConnection.push({ id: randomUUID(), user_id: ids.user, last_synced_at: a });
    harness.db.notificationSent.push(
      { id: randomUUID(), user_id: ids.user, key: 'tracking-run:2026-12-14', kind: 'event', sent_at: a },
      { id: randomUUID(), user_id: ids.user, key: 'tracking-run:2026-12-15', kind: 'event', sent_at: b },
    );
    const { last_runs } = (await call('GET', '/api/automation/review')).body;
    expect(last_runs).toEqual({ email: b.toISOString(), cashout: a.toISOString(), carrier: b.toISOString() });
  });
});
