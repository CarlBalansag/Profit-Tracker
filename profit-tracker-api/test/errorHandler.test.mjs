import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createErrorHandler, publicErrorMessage } = require('../middleware/errorHandler.js');

const fail = (status, message) => Object.assign(new Error(message), { status });

describe('central error handler', () => {
  it('shows a deliberate 400 message in production', () => {
    const err = fail(400, 'Quantity purchased cannot be lower than units sold or returned to the store');
    expect(publicErrorMessage(err, true)).toBe(err.message);
  });

  it('shows 404 and 409 messages in production', () => {
    expect(publicErrorMessage(fail(404, 'Sale not found in this transaction'), true)).toBe('Sale not found in this transaction');
    expect(publicErrorMessage(fail(409, 'Inventory changed while saving. Reload and retry.'), true)).toBe('Inventory changed while saving. Reload and retry.');
  });

  it('hides unexpected errors in production', () => {
    expect(publicErrorMessage(new Error('prisma: connection string leaked'), true)).toBe('Internal Server Error');
    expect(publicErrorMessage(fail(500, 'boom'), true)).toBe('Internal Server Error');
  });

  it('shows raw messages outside production', () => {
    expect(publicErrorMessage(new Error('boom'), false)).toBe('boom');
  });

  it('sends the status and message through the response', () => {
    const sent = {};
    const res = { status(code) { sent.status = code; return this; }, json(body) { sent.body = body; } };
    const captured = [];
    const handler = createErrorHandler({ isProd: true, monitoring: { captureException: e => captured.push(e) } });
    const origError = console.error;
    console.error = () => {};
    try {
      handler(fail(400, 'Nope'), { method: 'PUT', path: '/x' }, res, () => {});
    } finally {
      console.error = origError;
    }
    expect(sent).toEqual({ status: 400, body: { error: 'Nope' } });
    expect(captured).toHaveLength(1);
  });
});

describe('error reporting', () => {
  // A stand-in for the Sentry package, so nothing is ever sent anywhere.
  it('loads and starts Sentry only when a DSN is set', () => {
    const sentryPath = require.resolve('@sentry/node');
    const monitoringPath = require.resolve('../monitoring.js');
    const before = { dsn: process.env.SENTRY_DSN, sentry: require.cache[sentryPath] };
    const calls = [];
    const fake = {
      init: (options) => calls.push(['init', options.dsn]),
      withScope: (fn) => fn({ setContext: () => {} }),
      captureException: (error) => calls.push(['capture', error.message]),
    };
    const load = () => { delete require.cache[monitoringPath]; return require('../monitoring.js'); };
    require.cache[sentryPath] = { id: sentryPath, filename: sentryPath, loaded: true, exports: fake };
    try {
      delete process.env.SENTRY_DSN;
      load().captureException(new Error('off'));
      expect(calls).toEqual([]);
      process.env.SENTRY_DSN = 'https://qa@example.invalid/1';
      load().captureException(new Error('on'), { request: { path: '/x' } });
      expect(calls).toEqual([['init', 'https://qa@example.invalid/1'], ['capture', 'on']]);
    } finally {
      if (before.dsn === undefined) delete process.env.SENTRY_DSN; else process.env.SENTRY_DSN = before.dsn;
      if (before.sentry) require.cache[sentryPath] = before.sentry; else delete require.cache[sentryPath];
      delete require.cache[monitoringPath];
    }
  });
});
