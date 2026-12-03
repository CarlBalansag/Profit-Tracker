import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';

// Saves publish the calendar feed in the background (queueCalendarFeed), so a
// save's answer never waits on rebuilding and uploading it.
const require = createRequire(import.meta.url);
const servicePath = require.resolve('../services/calendarFeed');
const prismaPath = require.resolve('../prisma');
const cloudinaryPath = require.resolve('cloudinary');
const originalCloudName = process.env.CLOUDINARY_CLOUD_NAME;

function loadFeedService(upload) {
  const empty = () => vi.fn().mockResolvedValue([]);
  require.cache[prismaPath] = {
    exports: {
      user: { findUnique: vi.fn().mockResolvedValue({ calendar_token: 'private-token' }) },
      calendarEvent: { findMany: empty() },
      inventory: { findMany: empty() },
      sales: { findMany: empty() },
      reminder: { findMany: empty() },
    },
  };
  require.cache[cloudinaryPath] = { exports: { v2: { config: vi.fn(), uploader: { upload } } } };
  process.env.CLOUDINARY_CLOUD_NAME = 'qa-cloud';
  delete require.cache[servicePath];
  return require('../services/calendarFeed');
}

afterEach(() => {
  vi.useRealTimers();
  delete require.cache[servicePath];
  delete require.cache[prismaPath];
  delete require.cache[cloudinaryPath];
  process.env.CLOUDINARY_CLOUD_NAME = originalCloudName;
});

describe('queueCalendarFeed', () => {
  it('returns at once and publishes later, once for saves made close together', async () => {
    vi.useFakeTimers();
    const upload = vi.fn().mockResolvedValue({});
    const service = loadFeedService(upload);

    expect(service.queueCalendarFeed('user-1')).toBeUndefined();
    service.queueCalendarFeed('user-1');
    service.queueCalendarFeed('user-1');
    expect(upload).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(2000);
    expect(upload).toHaveBeenCalledOnce();
  });

  it('publishes again after a save made while a publish was running', async () => {
    vi.useFakeTimers();
    let finish;
    const upload = vi.fn()
      .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
      .mockResolvedValue({});
    const service = loadFeedService(upload);

    service.queueCalendarFeed('user-1');
    await vi.advanceTimersByTimeAsync(2000);
    expect(upload).toHaveBeenCalledTimes(1);

    service.queueCalendarFeed('user-1'); // while the first upload is still running
    finish({});
    await vi.advanceTimersByTimeAsync(2000);
    expect(upload).toHaveBeenCalledTimes(2);
  });

  it('keeps people apart, and a failed publish does not throw', async () => {
    vi.useFakeTimers();
    const upload = vi.fn().mockRejectedValue(new Error('upload down'));
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const service = loadFeedService(upload);

    service.queueCalendarFeed('user-1');
    service.queueCalendarFeed('user-2');
    await vi.advanceTimersByTimeAsync(2000);
    expect(upload).toHaveBeenCalledTimes(2);
    error.mockRestore();
  });
});
