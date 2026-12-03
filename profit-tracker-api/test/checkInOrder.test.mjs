import { describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
require.cache[require.resolve('../prisma')] = { exports: {} };
const { checkInOrder } = require('../services/ownership');

const later = (ms, value, fail) => new Promise((resolve, reject) => setTimeout(() => (fail ? reject(value) : resolve(value)), ms));

describe('checkInOrder', () => {
  it('runs the checks at the same time and returns their values in order', async () => {
    const started = vi.fn();
    const check = (ms, v) => { started(v); return later(ms, v); };
    const t = Date.now();
    await expect(checkInOrder([check(60, 'a'), check(60, 'b'), check(60, 'c')])).resolves.toEqual(['a', 'b', 'c']);
    expect(started).toHaveBeenCalledTimes(3);
    expect(Date.now() - t).toBeLessThan(150); // not 180 ms one after another
  });

  it('fails with the first check\'s error in the given order, not the fastest one', async () => {
    const first = new Error('Vendor not found');
    const second = new Error('Payment method not found');
    await expect(checkInOrder([later(40, first, true), later(1, second, true)])).rejects.toBe(first);
    await expect(checkInOrder([later(1, 'ok'), later(20, second, true)])).rejects.toBe(second);
  });
});
