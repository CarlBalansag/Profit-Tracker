import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import net from 'node:net';
import { createTestDatabase } from './setup/testDatabase.mjs';

const require = createRequire(import.meta.url);

describe('withConnectTimeout', () => {
  const { withConnectTimeout } = require('../services/databaseConnection');

  it('adds the wait to a URL with or without other options', () => {
    expect(withConnectTimeout('postgresql://u:p@host/db')).toBe('postgresql://u:p@host/db?connect_timeout=15&pool_timeout=20');
    expect(withConnectTimeout('postgresql://u:p@host/db?sslmode=require'))
      .toBe('postgresql://u:p@host/db?sslmode=require&connect_timeout=15&pool_timeout=20');
  });

  it('keeps a wait already set in the URL', () => {
    expect(withConnectTimeout('postgresql://u:p@host/db?connect_timeout=30&pool_timeout=5'))
      .toBe('postgresql://u:p@host/db?connect_timeout=30&pool_timeout=5');
  });

  it('leaves a missing URL alone', () => {
    expect(withConnectTimeout(undefined)).toBeUndefined();
    expect(withConnectTimeout('')).toBe('');
  });
});

// Neon stops the database when it is idle, and the first connection then waits
// for it to start. This stands in for that: it answers only after WAKE_MS,
// longer than Prisma's own 5-second limit.
describe('the shared client with a database that is waking up', () => {
  const WAKE_MS = 6500;
  const before = process.env.DATABASE_URL;
  const sockets = new Set();
  let proxy, prisma;

  beforeAll(async () => {
    const url = new URL((await createTestDatabase()).url);
    const target = { host: url.hostname, port: Number(url.port) };
    const awakeAt = Date.now() + WAKE_MS;
    proxy = net.createServer({ pauseOnConnect: true }, (client) => {
      sockets.add(client);
      client.on('error', () => {});
      setTimeout(() => {
        const upstream = net.connect(target);
        sockets.add(upstream);
        upstream.on('error', () => client.destroy());
        client.on('close', () => upstream.destroy());
        client.pipe(upstream).pipe(client);
      }, Math.max(0, awakeAt - Date.now()));
    });
    await new Promise((resolve) => { proxy.listen(0, '127.0.0.1', resolve); });
    url.port = String(proxy.address().port);
    process.env.DATABASE_URL = url.href;
    prisma = require('../prisma');
  }, 60000);

  afterAll(async () => {
    await prisma?.$disconnect();
    sockets.forEach((socket) => socket.destroy());
    await new Promise((resolve) => { proxy ? proxy.close(resolve) : resolve(); });
    if (before === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = before;
  });

  it('waits for it and answers every request', async () => {
    const answers = await Promise.all(Array.from({ length: 4 }, () => prisma.apiKey.findUnique({ where: { key_hash: 'none' } })));
    expect(answers).toEqual([null, null, null, null]);
  }, 30000);
});
