import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const harness = require('../../qa/harness.cjs');
let server; let baseUrl;
beforeAll(async () => { server = harness.app().listen(0, '127.0.0.1'); await new Promise((resolve) => server.once('listening', resolve)); baseUrl = `http://127.0.0.1:${server.address().port}`; });
beforeEach(() => harness.reset());
afterAll(() => server.close());

describe('recurring expense dates', () => {
  it('preserves generated history on template-delete failure and deletes both on successful retry', async () => {
    const created = await fetch(`${baseUrl}/api/recurring-expenses`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Delete fixture', amount: 1, frequency: 'monthly', start_date: '2026-01-31', end_date: '2026-04-30' }) });
    const record = await created.json();
    const remove = () => fetch(`${baseUrl}/api/recurring-expenses/${record.id}`, { method: 'DELETE' });
    harness.faults['recurringExpense.delete'] = true;
    expect((await remove()).status).toBe(500);
    expect(harness.db.recurringExpense).toHaveLength(1);
    expect(harness.db.expense.filter(e => e.recurring_expense_id === record.id)).toHaveLength(4);
    harness.faults['recurringExpense.delete'] = false;
    expect((await remove()).status).toBe(200);
    expect(harness.db.recurringExpense).toHaveLength(0);
    expect(harness.db.expense.filter(e => e.recurring_expense_id === record.id)).toHaveLength(0);
    expect((await remove()).status).toBe(404);
  });
  it('rejects a reversed create date range before writing a template', async () => {
    const response = await fetch(`${baseUrl}/api/recurring-expenses`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Invalid range', amount: 1, frequency: 'monthly', start_date: '2026-02-01', end_date: '2026-01-01' }) });
    expect(response.status).toBe(400);
    expect(harness.db.recurringExpense).toHaveLength(0);
  });
  it('rolls back template creation and generated entries if updating the marker fails, then retries cleanly', async () => {
    const body = { name: 'Atomic monthly', amount: '0.29', frequency: 'monthly', start_date: '2026-01-31', end_date: '2026-04-30' };
    const write = () => fetch(`${baseUrl}/api/recurring-expenses`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    harness.faults['recurringExpense.update'] = true;
    expect((await write()).status).toBe(500);
    expect(harness.db.recurringExpense).toHaveLength(0);
    expect(harness.db.expense.filter(e => e.recurring_expense_id)).toHaveLength(0);
    harness.faults['recurringExpense.update'] = false;
    expect((await write()).status).toBe(200);
    expect(harness.db.recurringExpense).toHaveLength(1);
    expect(harness.db.expense.filter(e => e.recurring_expense_id)).toHaveLength(4);
    await fetch(`${baseUrl}/api/recurring-expenses`);
    await fetch(`${baseUrl}/api/recurring-expenses`);
    expect(harness.db.expense.filter(e => e.recurring_expense_id)).toHaveLength(4);
  });
  it('rejects a partial end-date change before the saved start and preserves the record', async () => {
    const created = await fetch(`${baseUrl}/api/recurring-expenses`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Future monthly', amount: 1, frequency: 'monthly', start_date: '2090-01-31' }) });
    const record = await created.json();
    const original = structuredClone(harness.db.recurringExpense[0]);
    const response = await fetch(`${baseUrl}/api/recurring-expenses/${record.id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ end_date: '2089-01-01' }) });
    expect(response.status).toBe(400);
    expect(harness.db.recurringExpense[0]).toEqual(original);
  });
  it('clamps month-end recurrences to February instead of skipping it', async () => {
    const response = await fetch(`${baseUrl}/api/recurring-expenses`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Month end', amount: 1, frequency: 'monthly', start_date: '2026-01-31', end_date: '2026-04-30' }),
    });
    expect(response.status).toBe(200);
    const dates = harness.db.expense.filter((expense) => expense.recurring_expense_id).map((expense) => expense.date.toISOString().slice(0, 10));
    expect(dates).toEqual(['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30']);
  });
});

describe('recurring entries are logged as automatic', () => {
  const post = (body) => fetch(`${baseUrl}/api/recurring-expenses`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
  const list = () => fetch(`${baseUrl}/api/recurring-expenses`);
  const undo = (id) => fetch(`${baseUrl}/api/activity/${id}/undo`, { method: 'POST' });
  const auto = () => harness.db.activityLog.filter((a) => a.source === 'recurring');
  const generated = (id) => harness.db.expense.filter((e) => e.recurring_expense_id === id);
  // A record that has charged up to a month ago, so the next load is due one more.
  const makeDue = async () => {
    const rec = await post({ name: 'Made-up Storage', amount: 40, frequency: 'monthly', start_date: '2026-01-15', end_date: '2026-03-15' });
    const row = harness.db.recurringExpense.find((r) => r.id === rec.id);
    row.end_date = null;
    row.last_generated = new Date(generated(rec.id).map((e) => e.date).sort((a, b) => a - b)[1]);
    return rec;
  };

  it('loading recurring expenses logs each new entry as source recurring', async () => {
    const rec = await makeDue();
    const before = generated(rec.id).length;
    expect((await list()).status).toBe(200);
    const added = generated(rec.id).length - before;
    expect(added).toBeGreaterThan(0);
    const entries = auto();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ kind: 'change', record_type: 'expense', source: 'recurring' });
    expect(entries[0].detail.action).toBe('create');
    expect(entries[0].detail.reason).toMatchObject({ kind: 'recurring', recurring_id: rec.id, name: 'Made-up Storage', frequency: 'monthly' });
    expect(entries[0].detail.reason.dates).toHaveLength(added);
    expect(entries[0].detail.rows.length).toBe(added);
  });

  it('reverting a recurring entry deletes it and the next load does not add it again', async () => {
    const rec = await makeDue();
    const before = generated(rec.id).length;
    await list();
    expect(generated(rec.id).length).toBeGreaterThan(before);
    const entry = auto()[0];
    const res = await undo(entry.id);
    expect(res.status).toBe(200);
    expect(generated(rec.id)).toHaveLength(before);
    await list();
    expect(generated(rec.id)).toHaveLength(before);
    expect(auto()).toHaveLength(1);
  });

  it('writes no entry when nothing is due', async () => {
    await post({ name: 'Made-up Software', amount: 10, frequency: 'monthly', start_date: '2026-01-15', end_date: '2026-03-15' });
    const logged = harness.db.activityLog.length;
    await list();
    await list();
    expect(auto()).toHaveLength(0);
    expect(harness.db.activityLog).toHaveLength(logged);
  });
});

