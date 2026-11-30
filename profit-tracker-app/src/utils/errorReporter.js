// Errors the app hits in the browser: page crashes, uncaught errors, and saves
// that never got an answer from the server. Each is sent to the API
// (/api/error-reports/client), which saves it and tells the owner on Discord.
// The last few are also kept here so "Report an issue" can include them.
//
// This file never throws and never reports its own failures. A report the
// server couldn't take (offline, server down) waits in localStorage and is
// sent once the app reaches the server again.
import { CURRENT_VERSION } from '../data/changelog';

const API = import.meta.env.VITE_API_URL || '';
const REPORT_PATH = '/api/error-reports';
const QUEUE_KEY = 'pt-error-queue';
const QUEUE_MAX = 10;
const QUEUE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const REPEAT_MS = 5 * 60 * 1000;
const KEEP_RECENT = 5;

const recent = [];
const lastSent = new Map();
// Tests never send anything; they can still read recentErrors().
const sending = import.meta.env.MODE !== 'test';

// Noise that isn't a bug in the app.
const IGNORED = [
  /ResizeObserver loop/i,
  /^Script error\.?$/i,
  /Failed to fetch dynamically imported module/i,
  /Importing a module script failed/i,
  /AbortError|The user aborted a request|signal is aborted/i,
];

const currentPage = () => (typeof window === 'undefined' ? null : window.location.pathname);

// The last page visited other than "Report an issue" itself.
let lastPage = null;
export function notePage(path) {
  if (typeof path === 'string' && path !== '/report-issue') lastPage = path;
}
export function previousPage() {
  return lastPage;
}

export function recentErrors() {
  return recent.map((e) => ({ ...e }));
}

function remember(kind, message) {
  const at = new Date().toTimeString().slice(0, 5);
  recent.unshift({ kind, message: String(message).slice(0, 300), at });
  recent.length = Math.min(recent.length, KEEP_RECENT);
}

function readQueue() {
  try {
    const list = JSON.parse(localStorage.getItem(QUEUE_KEY) || '[]');
    return Array.isArray(list) ? list.filter((r) => Date.now() - (r.queued_at || 0) < QUEUE_MAX_AGE_MS) : [];
  } catch {
    return [];
  }
}
function writeQueue(list) {
  try {
    if (list.length) localStorage.setItem(QUEUE_KEY, JSON.stringify(list.slice(-QUEUE_MAX)));
    else localStorage.removeItem(QUEUE_KEY);
  } catch { /* storage full or blocked: drop it */ }
}

// Plain fetch, not apiFetch: a failed report must not be reported again.
async function post(body) {
  const response = await fetch(`${API}${REPORT_PATH}/client`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
    body: JSON.stringify(body),
  });
  return response.status;
}

async function send(body) {
  try {
    const status = await post(body);
    // Signed out or the server is down: keep it for later.
    if (status === 401 || status >= 500) writeQueue([...readQueue(), { ...body, queued_at: Date.now() }]);
    else flushQueuedErrors();
  } catch {
    writeQueue([...readQueue(), { ...body, queued_at: Date.now() }]);
  }
}

let flushing = false;
export async function flushQueuedErrors() {
  if (!sending || flushing) return;
  const queued = readQueue();
  if (!queued.length) return;
  flushing = true;
  writeQueue([]);
  const left = [];
  for (const { queued_at, ...body } of queued) {
    try {
      const status = await post(body);
      if (status === 401 || status >= 500) left.push({ ...body, queued_at });
    } catch {
      left.push({ ...body, queued_at });
    }
  }
  writeQueue([...left, ...readQueue()]);
  flushing = false;
}

// kind: 'crash' | 'unhandled' | 'network' | 'save-failed'
export function reportClientError({ kind, message, stack, status, method, path } = {}) {
  try {
    const text = String(message || '').trim() || 'Unknown error';
    if (IGNORED.some((re) => re.test(text))) return;
    if (path && path.startsWith(REPORT_PATH)) return;
    remember(kind, status ? `${status} ${method || ''} ${path || ''}: ${text}`.replace(/\s+/g, ' ') : text);
    if (!sending) return;
    const key = `${kind}|${text}|${path || ''}`;
    const last = lastSent.get(key);
    if (last && Date.now() - last < REPEAT_MS) return;
    lastSent.set(key, Date.now());
    if (lastSent.size > 200) lastSent.clear();
    send({
      kind,
      message: text.slice(0, 2000),
      stack: stack ? String(stack).slice(0, 8000) : null,
      page: currentPage(),
      app_version: CURRENT_VERSION,
      status: Number.isInteger(status) ? status : null,
      method: method || null,
      path: path ? path.split('?')[0].slice(0, 500) : null,
    });
  } catch { /* never let reporting break the app */ }
}

let installed = false;
export function installErrorReporting() {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  window.addEventListener('error', (event) => {
    // Errors from browser extensions aren't ours.
    if (event.filename && !event.filename.startsWith(window.location.origin)) return;
    const error = event.error;
    reportClientError({ kind: 'unhandled', message: error?.message ? `${error.name || 'Error'}: ${error.message}` : event.message, stack: error?.stack });
  });
  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason;
    const message = reason instanceof Error ? `${reason.name}: ${reason.message}` : typeof reason === 'string' ? reason : 'Unhandled promise rejection';
    reportClientError({ kind: 'unhandled', message, stack: reason?.stack });
  });
  window.addEventListener('online', () => { flushQueuedErrors(); });
  flushQueuedErrors();
}

// For tests.
export function _resetErrorReporter() {
  recent.length = 0;
  lastSent.clear();
}
