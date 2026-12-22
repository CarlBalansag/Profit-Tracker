// Which friends routes count against the friends limit (30 per 15 minutes in
// production). The exact username is the only gate on a follow, so every way
// of asking "is this name taken?" must count. Database calls answer null.
process.env.FRIENDS_RATE_LIMIT = '2';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let server;
let baseUrl;

beforeAll(async () => {
  const model = new Proxy({}, { get: () => async () => null });
  const db = new Proxy({}, { get: (_target, name) => (name === '$transaction' ? async () => [] : model) });
  const prismaPath = require.resolve('../prisma.js');
  require.cache[prismaPath] = { id: prismaPath, filename: prismaPath, loaded: true, exports: db };
  const pushPath = require.resolve('../services/push.js');
  require.cache[pushPath] = { id: pushPath, filename: pushPath, loaded: true, exports: { sendToUser: async () => ({ sent: 0 }), pushConfig: () => ({ enabled: false }), setSender: () => {} } };

  const express = require('express');
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = { id: req.get('x-user') }; next(); });
  app.use('/api/friends', require('../routes/friends'));
  app.use((err, _req, res, _next) => res.status(500).json({ error: err.message }));
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
});

const send = async (user, method, path, body) => {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'x-user': user, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return response.status;
};
const threeTimes = async (user, method, path, body) => [
  await send(user, method, path, body),
  await send(user, method, path, body),
  await send(user, method, path, body),
];

describe('friends limit', () => {
  it('a username change counts against it', async () => {
    const statuses = await threeTimes('rename-user', 'PUT', '/api/friends/me', { handle: 'maya', display_name: 'Maya' });
    expect(statuses[2]).toBe(429);
  });

  it('other changes to your settings do not', async () => {
    const statuses = await threeTimes('settings-user', 'PUT', '/api/friends/me', { paused: true });
    expect(statuses).not.toContain(429);
  });

  it.each([
    ['lookup', 'GET', '/api/friends/lookup?handle=maya', undefined],
    ['follow', 'POST', '/api/friends/follow', { handle: 'maya' }],
    ['invite peek', 'POST', '/api/friends/invites/peek', { token: 'x'.repeat(32) }],
    ['invite accept', 'POST', '/api/friends/invites/accept', { token: 'x'.repeat(32) }],
  ])('%s counts against it', async (name, method, path, body) => {
    const statuses = await threeTimes(`${name}-user`, method, path, body);
    expect(statuses[2]).toBe(429);
  });
});
