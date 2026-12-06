import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from './useApi';
import { mergeStatusesSettings } from '../data/statusesSettings';

// Saved per user in the API (like Dashboard settings), with a copy in this
// browser so the page draws with the right switches before the API answers.
const STORAGE_KEY = 'statuses_settings';
const PATH = '/api/preferences/statuses-settings';

function readLocal() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return mergeStatusesSettings(raw ? JSON.parse(raw) : null);
  } catch {
    return mergeStatusesSettings(null);
  }
}

export function useStatusesSettings() {
  const [settings, setSettings] = useState(readLocal);

  useEffect(() => {
    let cancelled = false;
    apiFetch(PATH, { credentials: 'include' })
      .then((res) => (res.ok ? res.json() : null))
      .then((payload) => {
        if (cancelled || !payload?.settings) return;
        const merged = mergeStatusesSettings(payload.settings);
        setSettings(merged);
        localStorage.setItem(STORAGE_KEY, JSON.stringify(merged));
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  const saveSettings = useCallback((next) => {
    const merged = mergeStatusesSettings(next);
    setSettings(merged);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(merged));
    apiFetch(PATH, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ settings: merged }),
    }).catch(() => {});
  }, []);

  return { settings, saveSettings };
}
