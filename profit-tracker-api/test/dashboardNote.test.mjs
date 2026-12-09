// Dashboard note: one per user, saved only over the version the user was
// editing (so two devices can't silently overwrite each other), validated,
// and never visible to another user.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const notes = new Map();
const copy = (row) => (row ? { ...row, updated_at: new Date(row.updated_at) } : null);
const fakePrisma = {
  dashboardNote: {
    findUnique: async ({ where }) => copy(notes.get(where.user_id)),
    create: async ({ data }) => {
      if (notes.has(data.user_id)) throw Object.assign(new Error('unique'), { code: 'P2002' });
      notes.set(data.user_id, { ...data });
      return copy(data);
    },
    updateMany: async ({ where, data }) => {
      const row = notes.get(where.user_id);
      if (!row || row.updated_at.getTime() !== where.updated_at.getTime()) return { count: 0 };
      notes.set(where.user_id, { ...row, ...data });
      return { count: 1 };
    },
    upsert: async ({ where, create, update }) => {
      const row = notes.get(where.user_id);
      const next = row ? { ...row, ...update } : { ...create };
      notes.set(where.user_id, next);
      return copy(next);
    },
  },
};

let server;
let baseUrl;
let currentUser = 'me';

beforeAll(async () => {
  const prismaPath = require.resolve('../prisma.js');
  require.cache[prismaPath] = { id: prismaPath, filename: prismaPath, loaded: true, exports: fakePrisma };
  const express = require('express');
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { if (currentUser) req.user = { id: currentUser }; next(); });
  app.use('/api/dashboard-note', require('../routes/dashboardNote'));
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterAll(() => { if (server) server.close(); });

beforeEach(() => {
  notes.clear();
  currentUser = 'me';
});

const call = async (method, body) => {
  const res = await fetch(`${baseUrl}/api/dashboard-note`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
};

describe('dashboard note', () => {
  it('starts empty, saves, and reads back with when it was saved', async () => {
    expect((await call('GET')).body).toEqual({ note: { body: '', updated_at: null } });

    const first = await call('PUT', { body: 'Call the store about the TV', base_updated_at: null });
    expect(first.status).toBe(200);
    expect(first.body.note.body).toBe('Call the store about the TV');
    expect(Date.parse(first.body.note.updated_at)).not.toBeNaN();

    const second = await call('PUT', { body: 'Call the store\nShip the PS5', base_updated_at: first.body.note.updated_at });
    expect(second.status).toBe(200);
    expect((await call('GET')).body.note.body).toBe('Call the store\nShip the PS5');
  });

  it('refuses a save typed on an older copy and returns the newer one', async () => {
    const saved = await call('PUT', { body: 'from the laptop', base_updated_at: null });
    const stale = new Date(Date.parse(saved.body.note.updated_at) - 60_000).toISOString();

    const conflict = await call('PUT', { body: 'from the phone', base_updated_at: stale });
    expect(conflict.status).toBe(409);
    expect(conflict.body.note.body).toBe('from the laptop');
    expect((await call('GET')).body.note.body).toBe('from the laptop');

    // A first save from a device that loaded the note before it existed.
    const lateFirst = await call('PUT', { body: 'phone first save', base_updated_at: null });
    expect(lateFirst.status).toBe(409);
    expect((await call('GET')).body.note.body).toBe('from the laptop');
  });

  it('keeps mine when the user says so', async () => {
    await call('PUT', { body: 'from the laptop', base_updated_at: null });
    const forced = await call('PUT', { body: 'from the phone', force: true });
    expect(forced.status).toBe(200);
    expect((await call('GET')).body.note.body).toBe('from the phone');
  });

  it('can be cleared', async () => {
    const saved = await call('PUT', { body: 'temp', base_updated_at: null });
    const cleared = await call('PUT', { body: '', base_updated_at: saved.body.note.updated_at });
    expect(cleared.status).toBe(200);
    expect((await call('GET')).body.note.body).toBe('');
  });

  it('keeps each user separate', async () => {
    await call('PUT', { body: 'mine', base_updated_at: null });
    currentUser = 'other';
    expect((await call('GET')).body.note).toEqual({ body: '', updated_at: null });
    expect((await call('PUT', { body: 'theirs', base_updated_at: null })).status).toBe(200);
    currentUser = 'me';
    expect((await call('GET')).body.note.body).toBe('mine');
  });

  it('rejects bad input and changes nothing', async () => {
    await call('PUT', { body: 'keep me', base_updated_at: null });
    const bad = [
      {},
      { body: 5 },
      { body: 'x', extra: true },
      { body: 'x', base_updated_at: 'not a date' },
      { body: 'x', force: 'yes' },
      { body: 'x'.repeat(20001) },
    ];
    for (const payload of bad) {
      expect((await call('PUT', payload)).status).toBe(400);
    }
    expect((await call('GET')).body.note.body).toBe('keep me');
  });

  it('needs a signed-in user', async () => {
    currentUser = null;
    expect((await call('GET')).status).toBe(401);
    expect((await call('PUT', { body: 'x' })).status).toBe(401);
  });
});
