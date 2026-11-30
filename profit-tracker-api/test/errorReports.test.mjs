// App errors and "Report an issue" messages: saved, grouped, posted to Discord
// at most once an hour per error, and listed back by Discord's /recap.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import express from 'express';

const require = createRequire(import.meta.url);
const harness = require('../../qa/harness.cjs');
const reports = require('../services/errorReports.js');
const errorRoutes = require('../routes/errorReports.js');
const { createDiscordInteractions, verifySignature, registerCommands } = require('../routes/discordInteractions.js');
const { createErrorHandler } = require('../middleware/errorHandler.js');

const ENV = { DISCORD_BOT_TOKEN: 'test-only-token', DISCORD_ERROR_CHANNEL: '222222222222222222' };
const T0 = new Date('2026-11-30T10:00:00Z');
const later = (ms) => new Date(T0.getTime() + ms);

function fakeDiscord(status = 200) {
  const posts = [];
  const fetchImpl = vi.fn(async (url, options) => {
    posts.push({ url, body: options.body ? JSON.parse(options.body) : null, auth: options.headers?.Authorization });
    return { ok: status < 400, status, json: async () => ({}) };
  });
  return { fetchImpl, posts };
}

beforeEach(() => {
  harness.reset();
  errorRoutes._recent.clear();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('cleaning text before it is saved or sent', () => {
  it('blanks emails, card-like numbers and tokens', () => {
    const text = reports.cleanText('user a.b@example.com paid with 4111 1111 1111 1111 using Bearer abcdefghijklmnop123 and sk_live_abcdefghijklmnopqrstu', 500);
    expect(text).not.toMatch(/example\.com|4111|abcdefghijklmnop|sk_live/);
    expect(text).toContain('[email]');
    expect(text).toContain('[number]');
    expect(text).toContain('[secret]');
  });

  it("cuts Prisma's invocation message so the query's data is not kept", () => {
    const msg = '\nInvalid `prisma.sales.create()` invocation:\n\n{\n  data: {\n    sale_price: 412.55,\n    buyer: "Jane"\n  }\n}\n\nUnknown argument `buyer`.';
    const text = reports.cleanText(msg, 500);
    expect(text).toBe('Invalid `prisma.sales.create()` invocation: … Unknown argument `buyer`.');
  });

  it('turns IDs in a path into a pattern and drops the query', () => {
    expect(reports.routePattern('/api/sales/3f2a9c1e-1b2c-4d5e-8f90-123456789abc/actions/x?token=1')).toBe('/api/sales/:id/actions/x');
    expect(reports.routePattern('/api/goals/42')).toBe('/api/goals/:n');
  });

  it('caps long text', () => {
    expect(reports.cleanText('x'.repeat(900), 500)).toHaveLength(500);
  });
});

describe('recording an error', () => {
  it('saves a new error and posts it to the error channel without pings', async () => {
    const discord = fakeDiscord();
    const row = await reports.record({ source: 'server', kind: '500 POST /api/sales', message: 'TypeError: x is undefined', detail: 'TypeError\n  at a.js:1', userId: 'abcdef1234567890' }, { now: T0, env: ENV, fetchImpl: discord.fetchImpl });
    expect(row.count).toBe(1);
    expect(harness.db.errorReport).toHaveLength(1);
    expect(discord.posts).toHaveLength(1);
    expect(discord.posts[0].url).toBe('https://discord.com/api/v10/channels/222222222222222222/messages');
    expect(discord.posts[0].auth).toBe('Bot test-only-token');
    expect(discord.posts[0].body.allowed_mentions).toEqual({ parse: [] });
    expect(discord.posts[0].body.content).toContain('Server error');
    expect(discord.posts[0].body.content).toContain('user abcdef12');
    expect(discord.posts[0].body.content).not.toContain('abcdef1234567890');
    expect(harness.db.errorReport[0].last_notified_at).toEqual(T0);
  });

  it('groups the same error (different IDs) into one row and stays quiet within the hour', async () => {
    const discord = fakeDiscord();
    const opts = (now) => ({ now, env: ENV, fetchImpl: discord.fetchImpl });
    await reports.record({ source: 'server', kind: '500 GET /api/sales/:id', message: 'Sale 3f2a9c1e-1b2c-4d5e-8f90-123456789abc missing' }, opts(T0));
    await reports.record({ source: 'server', kind: '500 GET /api/sales/:id', message: 'Sale 9a2a9c1e-1b2c-4d5e-8f90-123456789abc missing' }, opts(later(60_000)));
    await reports.record({ source: 'server', kind: '500 GET /api/sales/:id', message: 'Sale 1b2a9c1e-1b2c-4d5e-8f90-123456789abc missing' }, opts(later(120_000)));
    expect(harness.db.errorReport).toHaveLength(1);
    expect(harness.db.errorReport[0].count).toBe(3);
    expect(discord.posts).toHaveLength(1);

    // An hour after the last alert, a repeat says it's still happening.
    await reports.record({ source: 'server', kind: '500 GET /api/sales/:id', message: 'Sale 2c2a9c1e-1b2c-4d5e-8f90-123456789abc missing' }, opts(later(reports.RENOTIFY_MS)));
    expect(discord.posts).toHaveLength(2);
    expect(discord.posts[1].body.content).toContain('Still happening');
    expect(discord.posts[1].body.content).toContain('4 times');
  });

  it('keeps different errors apart', async () => {
    await reports.record({ source: 'server', kind: '500 GET /a', message: 'A' }, { now: T0, env: {} });
    await reports.record({ source: 'server', kind: '500 GET /b', message: 'A' }, { now: T0, env: {} });
    await reports.record({ source: 'client', kind: '500 GET /a', message: 'A' }, { now: T0, env: {} });
    expect(harness.db.errorReport).toHaveLength(3);
  });

  it('still saves the error when Discord is not set up or fails, and tries again next time', async () => {
    const none = await reports.record({ source: 'server', kind: 'k', message: 'm' }, { now: T0, env: {} });
    expect(none.count).toBe(1);
    expect(none.last_notified_at ?? null).toBeNull();

    const down = fakeDiscord(403);
    const row = await reports.record({ source: 'server', kind: 'k', message: 'm' }, { now: later(1000), env: ENV, fetchImpl: down.fetchImpl });
    expect(down.posts).toHaveLength(1);
    expect(row.count).toBe(2);
    expect(row.last_notified_at ?? null).toBeNull();

    const up = fakeDiscord();
    await reports.record({ source: 'server', kind: 'k', message: 'm' }, { now: later(2000), env: ENV, fetchImpl: up.fetchImpl });
    expect(up.posts).toHaveLength(1);
  });

  it('never throws when the database fails', async () => {
    harness.faults['errorReport.findUnique'] = true;
    await expect(reports.record({ source: 'server', kind: 'k', message: 'm' }, { now: T0, env: {} })).resolves.toBeNull();
  });

  it('gives each issue report its own row', async () => {
    await reports.record({ source: 'report', message: 'Save button does nothing' }, { now: T0, env: {} });
    await reports.record({ source: 'report', message: 'Save button does nothing' }, { now: T0, env: {} });
    expect(harness.db.errorReport).toHaveLength(2);
  });
});

describe('the central error handler', () => {
  const res = () => ({ status() { return this; }, json() {} });
  it('reports 5xx failures and not 4xx ones', () => {
    const reportError = vi.fn();
    const handler = createErrorHandler({ isProd: true, reportError });
    handler(Object.assign(new Error('Nope'), { status: 400 }), { method: 'PUT', path: '/x' }, res(), () => {});
    handler(new Error('boom'), { method: 'PUT', path: '/x' }, res(), () => {});
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(reportError.mock.calls[0][0].message).toBe('boom');
  });

  it('records a server error with its route pattern', async () => {
    const err = new TypeError("Cannot read properties of undefined (reading 'id')");
    await reports.recordServerError(err, { method: 'POST', baseUrl: '/api/sales', path: '/3f2a9c1e-1b2c-4d5e-8f90-123456789abc', user: { id: 'u1' } }, { now: T0, env: {} });
    expect(harness.db.errorReport[0]).toMatchObject({ source: 'server', kind: '500 POST /api/sales/:id', user_id: 'u1' });
    expect(harness.db.errorReport[0].message).toMatch(/^TypeError: Cannot read/);
    expect(harness.db.errorReport[0].detail).toContain('TypeError');
  });
});

describe('/api/error-reports', () => {
  let server;
  let baseUrl;
  beforeAll(async () => {
    server = harness.app().listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });
  afterAll(() => server.close());
  const request = async (method, path, body, headers = {}) => {
    const response = await fetch(`${baseUrl}${path}`, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };

  it('saves an issue report with the recent errors and the signed-in user', async () => {
    const res = await request('POST', '/api/error-reports', {
      description: 'The Record Sale button spins forever',
      page: '/add-sale',
      app_version: '1.63',
      recent_errors: [{ kind: 'crash', message: 'TypeError: boom', at: '10:01' }],
    });
    expect(res.status).toBe(201);
    const row = harness.db.errorReport[0];
    expect(row).toMatchObject({ source: 'report', message: 'The Record Sale button spins forever', page: '/add-sale', app_version: '1.63', user_id: harness.ids.user });
    expect(row.detail).toBe('10:01 [crash] TypeError: boom');
  });

  it('refuses an empty report, and anyone signed out', async () => {
    expect((await request('POST', '/api/error-reports', { description: '   ' })).status).toBe(400);
    expect((await request('POST', '/api/error-reports', { description: 'x' }, { 'x-qa-unauthenticated': 'true' })).status).toBe(401);
    expect(harness.db.errorReport).toHaveLength(0);
  });

  it('caps issue reports per person', async () => {
    for (let i = 0; i < 10; i += 1) expect((await request('POST', '/api/error-reports', { description: `r${i}` })).status).toBe(201);
    const res = await request('POST', '/api/error-reports', { description: 'one more' });
    expect(res.status).toBe(429);
    expect(harness.db.errorReport).toHaveLength(10);
  });

  it('records browser errors, and skips a failed save the server already reported', async () => {
    expect((await request('POST', '/api/error-reports/client', { kind: 'crash', message: 'TypeError: x', stack: 'at Page', page: '/inventory' })).status).toBe(202);
    expect((await request('POST', '/api/error-reports/client', { kind: 'network', message: 'Failed to fetch', method: 'POST', path: '/api/sales', page: '/add-sale' })).status).toBe(202);
    expect((await request('POST', '/api/error-reports/client', { kind: 'save-failed', status: 500, message: 'Internal', method: 'POST', path: '/api/sales' })).status).toBe(202);
    expect(harness.db.errorReport.map((r) => r.kind)).toEqual(['crash', 'network POST /api/sales']);
    expect((await request('POST', '/api/error-reports/client', { kind: 'whatever', message: 'x' })).status).toBe(400);
  });

  it('stops saving automatic reports from a browser stuck in an error loop', async () => {
    for (let i = 0; i < 35; i += 1) await request('POST', '/api/error-reports/client', { kind: 'unhandled', message: 'loop' });
    expect(harness.db.errorReport).toHaveLength(1);
    expect(harness.db.errorReport[0].count).toBe(30);
  });
});

describe('Discord /recap', () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const publicHex = publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('hex');
  const OWNER = '333333333333333333';
  const env = { DISCORD_PUBLIC_KEY: publicHex, DISCORD_OWNER_IDS: OWNER, DISCORD_BOT_TOKEN: 'test-only-token' };

  let server;
  let baseUrl;
  let followUps;
  beforeAll(async () => {
    followUps = [];
    const fetchImpl = vi.fn(async (url, options) => {
      const form = options.body;
      const file = form.get('files[0]');
      followUps.push({ url, method: options.method, payload: JSON.parse(form.get('payload_json')), file: file ? { name: file.name, text: await file.text() } : null });
      return { ok: true, status: 200 };
    });
    const app = express();
    app.use('/discord/interactions', createDiscordInteractions({ env, fetchImpl, now: () => later(60_000) }));
    server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });
  afterAll(() => server.close());
  beforeEach(() => { followUps.length = 0; });

  const send = async (body, { sign = true, timestamp = String(Math.floor(Date.now() / 1000)) } = {}) => {
    const raw = JSON.stringify(body);
    const signature = crypto.sign(null, Buffer.from(timestamp + raw), privateKey).toString('hex');
    const response = await fetch(`${baseUrl}/discord/interactions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Signature-Ed25519': sign ? signature : '00'.repeat(64), 'X-Signature-Timestamp': timestamp },
      body: raw,
    });
    return { status: response.status, body: await response.json() };
  };
  const recap = (userId, days) => ({
    type: 2, application_id: '444', token: 'tok',
    member: { user: { id: userId } },
    data: { name: 'recap', options: days ? [{ name: 'days', value: days }] : [] },
  });
  const waitForFollowUp = async () => { for (let i = 0; i < 50 && !followUps.length; i += 1) await new Promise((r) => setTimeout(r, 10)); };

  it("answers Discord's ping and rejects a bad or stale signature", async () => {
    expect(await send({ type: 1 })).toEqual({ status: 200, body: { type: 1 } });
    expect((await send({ type: 1 }, { sign: false })).status).toBe(401);
    expect((await send({ type: 1 }, { timestamp: String(Math.floor(Date.now() / 1000) - 3600) })).status).toBe(401);
    expect(verifySignature(publicHex, 'zz', '1', Buffer.from(''))).toBe(false);
  });

  it('only lets the owner run it', async () => {
    const res = await send(recap('999999999999999999'));
    expect(res.body.type).toBe(4);
    expect(res.body.data.content).toMatch(/Only the Profit Tracker owner/);
    expect(res.body.data.flags).toBe(64);
  });

  it('sends the errors and reports from the chosen days as a text file', async () => {
    await reports.record({ source: 'server', kind: '500 POST /api/sales', message: 'TypeError: boom', detail: 'TypeError: boom\n    at x.js:1' }, { now: T0, env: {} });
    await reports.record({ source: 'server', kind: '500 POST /api/sales', message: 'TypeError: boom' }, { now: T0, env: {} });
    await reports.record({ source: 'report', message: 'Totals look wrong on Cash Flow', page: '/cashflow', appVersion: '1.63' }, { now: T0, env: {} });
    // Older than 7 days: left out.
    await reports.record({ source: 'client', kind: 'crash', message: 'old one' }, { now: new Date('2026-11-01T00:00:00Z'), env: {} });

    const res = await send(recap(OWNER));
    expect(res.body).toEqual({ type: 5, data: { flags: 64 } });
    await waitForFollowUp();
    expect(followUps).toHaveLength(1);
    const reply = followUps[0];
    expect(reply.url).toBe('https://discord.com/api/v10/webhooks/444/tok/messages/@original');
    expect(reply.method).toBe('PATCH');
    expect(reply.payload.content).toBe('Last 7 days: 1 distinct error (2 times in all), 1 issue report. Full list attached.');
    expect(reply.file.name).toBe('profit-tracker-recap-7d-2026-11-30.txt');
    expect(reply.file.text).toContain('[server] 500 POST /api/sales');
    expect(reply.file.text).toContain('Seen 2 times');
    expect(reply.file.text).toContain('Totals look wrong on Cash Flow');
    expect(reply.file.text).not.toContain('old one');
  });

  it('includes older items when asked for 30 days, and says so when there is nothing', async () => {
    await send(recap(OWNER, 30));
    await waitForFollowUp();
    expect(followUps[0].payload.content).toMatch(/^Nothing in the last 30 days/);
    expect(followUps[0].file).toBeNull();

    followUps.length = 0;
    await reports.record({ source: 'client', kind: 'crash', message: 'old one' }, { now: new Date('2026-11-10T00:00:00Z'), env: {} });
    await send(recap(OWNER, 30));
    await waitForFollowUp();
    expect(followUps[0].file.text).toContain('old one');
  });

  it('registers the command with the bot token', async () => {
    const calls = [];
    const fetchImpl = vi.fn(async (url, options = {}) => {
      calls.push({ url, method: options.method || 'GET', body: options.body });
      return { ok: true, status: 200, json: async () => ({ id: '555' }) };
    });
    expect(await registerCommands({ env, fetchImpl })).toBe(true);
    expect(calls[1].url).toBe('https://discord.com/api/v10/applications/555/commands');
    expect(calls[1].method).toBe('PUT');
    expect(JSON.parse(calls[1].body)[0].name).toBe('recap');
    expect(await registerCommands({ env: {}, fetchImpl })).toBe(false);
  });
});

// Discord's "too many requests" (429): wait and try again when the wait is
// short, say which kind it was, and resend what never went out.
describe('Discord rate limits', () => {
  const answer = (status, body, headers = {}) => ({
    ok: status < 400, status,
    json: async () => body,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
    headers: { get: (k) => headers[k.toLowerCase()] ?? null },
  });
  const sleepImpl = vi.fn(async () => {});

  it('waits the time Discord asks for and sends on the next try', async () => {
    const replies = [answer(429, { retry_after: 1.5, global: false }, { 'x-ratelimit-scope': 'user' }), answer(200, {})];
    const fetchImpl = vi.fn(async () => replies.shift());
    const row = await reports.record({ source: 'report', message: 'Totals look off' }, { now: T0, env: ENV, fetchImpl, sleepImpl });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(sleepImpl).toHaveBeenCalledWith(1750);
    expect(row.last_notified_at).toEqual(T0);
  });

  it("doesn't hold the request for a long wait: logs why and leaves it for the resend", async () => {
    const fetchImpl = vi.fn(async () => answer(429, { retry_after: 120, global: true }));
    const row = await reports.record({ source: 'report', message: 'Page broke' }, { now: T0, env: ENV, fetchImpl, sleepImpl });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(row.last_notified_at ?? null).toBeNull();
    expect(console.error).toHaveBeenCalledWith('[error-reports] Discord alert failed:', 'Discord answered 429: global rate limit, retry after 120s');
  });

  it("names a firewall block (a 429 that isn't Discord's JSON)", async () => {
    const fetchImpl = vi.fn(async () => answer(429, '<html>error code: 1015</html>'));
    await reports.record({ source: 'report', message: 'x' }, { now: T0, env: ENV, fetchImpl, sleepImpl });
    expect(console.error.mock.calls.at(-1)[1]).toMatch(/firewall is blocking this server's address/);
  });

  it('resends alerts that never went out, marked as late, once each', async () => {
    const busy = vi.fn(async () => answer(429, { retry_after: 300 }));
    await reports.record({ source: 'report', message: 'First' }, { now: T0, env: ENV, fetchImpl: busy, sleepImpl });
    await reports.record({ source: 'server', kind: '500 GET /api/x', message: 'Boom' }, { now: later(1000), env: ENV, fetchImpl: busy, sleepImpl });
    const { fetchImpl, posts } = fakeDiscord();
    const res = await reports.resendUnsent({ now: later(5 * 60 * 1000), env: ENV, fetchImpl, sleepImpl });
    expect(res).toEqual({ sent: 2, waiting: 0 });
    expect(posts.map((p) => p.body.content)).toEqual([expect.stringContaining('First'), expect.stringContaining('Boom')]);
    expect(posts[0].body.content).toMatch(/sent late because Discord was busy/);
    expect(harness.db.errorReport.every((r) => r.last_notified_at)).toBe(true);
    expect((await reports.resendUnsent({ now: later(10 * 60 * 1000), env: ENV, fetchImpl, sleepImpl })).sent).toBe(0);
  });

  it('stops at the first refusal and keeps the rest waiting; skips old ones and an unset bot', async () => {
    const busy = vi.fn(async () => answer(429, { retry_after: 300 }));
    await reports.record({ source: 'report', message: 'A' }, { now: T0, env: ENV, fetchImpl: busy, sleepImpl });
    await reports.record({ source: 'report', message: 'B' }, { now: T0, env: ENV, fetchImpl: busy, sleepImpl });
    busy.mockClear();
    expect(await reports.resendUnsent({ now: later(60000), env: ENV, fetchImpl: busy, sleepImpl })).toEqual({ sent: 0, waiting: 2 });
    expect(busy).toHaveBeenCalledTimes(1);
    expect(harness.db.errorReport.every((r) => !r.last_notified_at)).toBe(true);
    const { fetchImpl, posts } = fakeDiscord();
    expect((await reports.resendUnsent({ now: later(60000), env: {}, fetchImpl })).sent).toBe(0);
    expect((await reports.resendUnsent({ now: later(2 * 24 * 3600 * 1000), env: ENV, fetchImpl })).sent).toBe(0);
    expect(posts).toHaveLength(0);
  });

  it('registers /recap after waiting out a rate limit', async () => {
    const env = { DISCORD_BOT_TOKEN: 'test-only-token', DISCORD_PUBLIC_KEY: 'a'.repeat(64) };
    const replies = [answer(429, { retry_after: 2 }), answer(200, { id: '123456789' }), answer(200, [])];
    const fetchImpl = vi.fn(async () => replies.shift());
    expect(await registerCommands({ env, fetchImpl, sleepImpl })).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(fetchImpl.mock.calls[2][0]).toMatch(/applications\/123456789\/commands$/);
  });
});
