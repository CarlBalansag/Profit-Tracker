// Statuses page card settings: saved per user next to their other preferences,
// validated (known switches only, booleans only), and read back as saved.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const users = new Map();
const fakePrisma = {
  user: {
    findUnique: async ({ where }) => users.get(where.id) || null,
    update: async ({ where, data }) => {
      const next = { ...(users.get(where.id) || { id: where.id }), ...data };
      users.set(where.id, next);
      return next;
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
  app.use('/api/preferences', require('../routes/preferences'));
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterAll(() => { if (server) server.close(); });

beforeEach(() => {
  users.clear();
  users.set('me', { id: 'me', accounting_preferences: JSON.stringify({ taxMath: { rate: 1 }, dashboardSettings: { 'neon-dark': { version: 6 } } }) });
  users.set('other', { id: 'other', accounting_preferences: null });
  currentUser = 'me';
});

const call = async (method, path, body) => {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
};

describe('statuses settings', () => {
  it('starts empty, saves, and reads back without touching other preferences', async () => {
    expect((await call('GET', '/api/preferences/statuses-settings')).body).toEqual({ settings: null });

    const saved = await call('PUT', '/api/preferences/statuses-settings', { settings: { cards: { money: true, tracking: false } } });
    expect(saved.status).toBe(200);

    expect((await call('GET', '/api/preferences/statuses-settings')).body)
      .toEqual({ settings: { cards: { money: true, tracking: false } } });
    const stored = JSON.parse(users.get('me').accounting_preferences);
    expect(stored.taxMath).toEqual({ rate: 1 });
    expect(stored.dashboardSettings).toEqual({ 'neon-dark': { version: 6 } });
  });

  it('keeps each user separate', async () => {
    await call('PUT', '/api/preferences/statuses-settings', { settings: { cards: { compact: true } } });
    currentUser = 'other';
    expect((await call('GET', '/api/preferences/statuses-settings')).body).toEqual({ settings: null });
  });

  it('rejects unknown switches, non-boolean values and a missing cards object, saving nothing', async () => {
    for (const settings of [{ cards: { nope: true } }, { cards: { money: 'yes' } }, {}, { cards: {}, extra: 1 }]) {
      const res = await call('PUT', '/api/preferences/statuses-settings', { settings });
      expect(res.status).toBe(400);
    }
    expect(JSON.parse(users.get('me').accounting_preferences).statusesSettings).toBeUndefined();
  });

  it('needs a signed-in user', async () => {
    currentUser = null;
    expect((await call('GET', '/api/preferences/statuses-settings')).status).toBe(401);
    expect((await call('PUT', '/api/preferences/statuses-settings', { settings: { cards: {} } })).status).toBe(401);
  });
});
