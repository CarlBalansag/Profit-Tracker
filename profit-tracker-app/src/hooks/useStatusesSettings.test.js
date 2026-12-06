import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_STATUSES_CARDS, mergeStatusesSettings } from '../data/statusesSettings';

const apiFetch = vi.fn();
vi.mock('./useApi', () => ({ apiFetch: (...args) => apiFetch(...args) }));

const { useStatusesSettings } = await import('./useStatusesSettings');

const json = (body, ok = true) => Promise.resolve({ ok, json: () => Promise.resolve(body) });

beforeEach(() => { localStorage.clear(); apiFetch.mockReset(); });
afterEach(() => localStorage.clear());

describe('mergeStatusesSettings', () => {
  it('fills defaults and drops unknown keys and non-booleans', () => {
    expect(mergeStatusesSettings(null).cards).toEqual(DEFAULT_STATUSES_CARDS);
    const merged = mergeStatusesSettings({ cards: { money: true, tracking: 'no', bogus: true } }).cards;
    expect(merged.money).toBe(true);
    expect(merged.tracking).toBe(true);
    expect(merged).not.toHaveProperty('bogus');
  });
});

describe('useStatusesSettings', () => {
  it('starts from the browser copy, then takes the saved settings from the API', async () => {
    localStorage.setItem('statuses_settings', JSON.stringify({ cards: { compact: true } }));
    apiFetch.mockReturnValueOnce(json({ settings: { cards: { money: true } } }));
    const { result } = renderHook(() => useStatusesSettings());
    expect(result.current.settings.cards.compact).toBe(true);
    await waitFor(() => expect(result.current.settings.cards.money).toBe(true));
    expect(result.current.settings.cards.compact).toBe(false);
    expect(JSON.parse(localStorage.getItem('statuses_settings')).cards.money).toBe(true);
  });

  it('keeps the browser copy when the API has nothing or fails', async () => {
    localStorage.setItem('statuses_settings', JSON.stringify({ cards: { date: true } }));
    apiFetch.mockReturnValueOnce(json(null, false));
    const { result } = renderHook(() => useStatusesSettings());
    await waitFor(() => expect(apiFetch).toHaveBeenCalled());
    expect(result.current.settings.cards.date).toBe(true);
  });

  it('saves to the browser and the API', async () => {
    apiFetch.mockReturnValue(json({ settings: null }));
    const { result } = renderHook(() => useStatusesSettings());
    act(() => result.current.saveSettings({ cards: { tracking: false } }));
    expect(result.current.settings.cards.tracking).toBe(false);
    expect(JSON.parse(localStorage.getItem('statuses_settings')).cards.tracking).toBe(false);
    const put = apiFetch.mock.calls.find(([, opts]) => opts?.method === 'PUT');
    expect(put[0]).toBe('/api/preferences/statuses-settings');
    expect(JSON.parse(put[1].body).settings.cards).toEqual({ ...DEFAULT_STATUSES_CARDS, tracking: false });
  });
});
