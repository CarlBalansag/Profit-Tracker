import { expect, it } from 'vitest';
import { CHANGELOG } from './changelog';
import { CURRENT_VERSION } from './version';

it("is the newest What's New version", () => {
  expect(CURRENT_VERSION).toBe(CHANGELOG[0].version);
});
