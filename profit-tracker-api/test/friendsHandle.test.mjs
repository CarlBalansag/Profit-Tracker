// Friends usernames: what a handle may look like (services/friendsHandle.js).
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { normalizeHandle, handleProblem, HANDLE_MESSAGES, RESERVED_HANDLES } = require('../services/friendsHandle');

describe('normalizeHandle', () => {
  it('trims, drops one leading @ and lowercases', () => {
    expect(normalizeHandle('  @Maya.Flips ')).toBe('maya.flips');
    expect(normalizeHandle('@@maya')).toBe('@maya');
    expect(normalizeHandle(undefined)).toBe('');
  });
});

describe('handleProblem', () => {
  it('refuses the wrong length or characters', () => {
    for (const bad of ['ab', 'a'.repeat(21), 'may a', 'maya!', 'mayá', '']) expect(handleProblem(bad)).toBe(HANDLE_MESSAGES.shape);
  });

  it('refuses a dot at either end', () => {
    expect(handleProblem('.maya')).toBe(HANDLE_MESSAGES.dot);
    expect(handleProblem('maya.')).toBe(HANDLE_MESSAGES.dot);
  });

  it('says a reserved name is taken without saying it is reserved', () => {
    for (const r of ['admin', 'support', 'friends', 'join', 'preview', 'me', 'profittracker']) expect(handleProblem(r)).toBe(HANDLE_MESSAGES.taken);
    expect(RESERVED_HANDLES.has('admin')).toBe(true);
  });

  it('accepts letters, numbers, dots and underscores', () => {
    expect(handleProblem('maya_flips')).toBeNull();
    expect(handleProblem('maya.flips2')).toBeNull();
    expect(handleProblem('abc')).toBeNull();
    expect(handleProblem('a'.repeat(20))).toBeNull();
  });
});
