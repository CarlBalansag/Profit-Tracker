import { useEffect, useState } from 'react';
import { apiFetch } from './useApi';

// Same test as the server's nameMatches('amazon', name) === true (services/email/match.js).
export const isAmazonStore = (name) => String(name || '').toLowerCase().replace(/[^a-z0-9' ]/g, ' ').replace(/\s+/g, ' ').trim().includes('amazon');

// True when a new Amazon purchase needs its order number: the user has at least
// one connected email and hasn't switched Amazon off in the email settings (the
// server enforces the same rule). Looked up only once the store is Amazon, so
// other purchases cost no extra requests.
export function useAmazonOrderRule(isAmazon) {
  const [required, setRequired] = useState(null);
  useEffect(() => {
    if (!isAmazon || required !== null) return undefined;
    let cancelled = false;
    (async () => {
      try {
        const [accounts, settings] = await Promise.all([
          apiFetch('/api/email/accounts').then((r) => (r.ok ? r.json() : [])),
          apiFetch('/api/email/automation').then((r) => (r.ok ? r.json() : {})),
        ]);
        // Same as the server: active or error accounts count, disconnected ones don't.
        const connected = Array.isArray(accounts) && accounts.some((a) => a.status === 'active' || a.status === 'error');
        // Amazon starts off: only once it's turned on in Settings > Email.
        const on = Array.isArray(settings?.enabledStores) && settings.enabledStores.includes('amazon');
        if (!cancelled) setRequired(connected && on);
      } catch {
        if (!cancelled) setRequired(false);
      }
    })();
    return () => { cancelled = true; };
  }, [isAmazon, required]);
  return Boolean(isAmazon && required);
}
