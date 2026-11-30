// App errors and "Report an issue" messages: saved to the ErrorReport table and
// posted to a channel in the owner's Discord server by the deals bot. Discord's
// /recap command (routes/discordInteractions.js) lists them back as a file to
// paste into a coding assistant.
//
//   DISCORD_BOT_TOKEN       the bot's token (shared with the deal reader)
//   DISCORD_ERROR_CHANNEL   ID of the channel the alerts go to
//
// The same error is one row with a count (its fingerprint: where it happened
// plus its message with numbers and IDs taken out). Discord hears about it
// the first time, then at most once an hour while it keeps happening, so a
// broken page can't flood the channel. Only error text, the route or page, the
// app version and a short user ID are kept: never request bodies, and emails
// and long numbers in messages are blanked. Nothing here ever throws: a failure
// to report must not turn into another error.
const crypto = require('node:crypto');
const prisma = require('../prisma');

const API = 'https://discord.com/api/v10';
const RENOTIFY_MS = 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 10 * 1000;
const MAX_MESSAGE = 500;
const MAX_DETAIL = 3000;
const MAX_KIND = 120;
const MAX_PAGE = 200;
const DISCORD_LIMIT = 2000;

function config(env = process.env) {
  const token = String(env.DISCORD_BOT_TOKEN || '').trim();
  const channel = String(env.DISCORD_ERROR_CHANNEL || '').trim();
  return { token, channel: /^\d{5,30}$/.test(channel) ? channel : '' };
}

// Text that may end up in Discord: emails, card/account-like numbers and
// key-like strings are blanked, and Prisma's "invocation" messages (which
// print the query's data) are cut to their first and last lines.
function cleanText(value, max) {
  let text = String(value ?? '').replace(/\r/g, '');
  if (/Invalid `[^`]*` invocation/.test(text)) {
    const lines = text.split('\n').map((line) => line.trim()).filter(Boolean);
    const head = lines.find((line) => /Invalid `[^`]*` invocation/.test(line)) || lines[0];
    const tail = lines[lines.length - 1];
    text = head === tail ? head : `${head} … ${tail}`;
  }
  text = text
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email]')
    .replace(/\b(?:Bearer|Bot)\s+[A-Za-z0-9._~+/=-]{12,}/g, '[secret]')
    .replace(/\b(?:sk|pk|rk|key|tok|token)[-_][A-Za-z0-9_-]{16,}\b/gi, '[secret]')
    .replace(/\b\d(?:[ -]?\d){11,}\b/g, '[number]')
    .trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

// "/api/sales/3f2a…/actions/x?y=1" -> "/api/sales/:id/actions/x"
function routePattern(path) {
  return String(path || '')
    .split('?')[0]
    .replace(UUID, ':id')
    .replace(/\/\d+(?=\/|$)/g, '/:n')
    .slice(0, MAX_PAGE);
}

// Two errors are "the same" when they come from the same place with the same
// message once numbers and IDs are taken out.
function fingerprintOf(source, kind, message) {
  const normal = String(message || '').replace(UUID, 'id').replace(/\d+/g, '#').slice(0, 300);
  return crypto.createHash('sha1').update(`${source}\n${kind}\n${normal}`).digest('hex').slice(0, 32);
}

const shortUser = (id) => (id ? String(id).slice(0, 8) : null);

function stackLines(stack, max = 12) {
  if (!stack) return null;
  return String(stack).split('\n').slice(0, max).join('\n');
}

// --- Discord ---

const LABEL = { server: 'Server error', client: 'App error', report: 'Issue report' };

// One alert as a Discord message (plain text, no pings).
function alertText(row, { repeat = false, late = false } = {}) {
  const text = alertBody(row, { repeat });
  // Sent by the resend after Discord turned it away the first time.
  return late ? trimForDiscord(`${text}
⏱ First seen ${fmt(row.first_seen)}; sent late because Discord was busy.`) : text;
}

function alertBody(row, { repeat = false } = {}) {
  const fence = (text) => `\`\`\`\n${String(text).replace(/```/g, "'''")}\n\`\`\``;
  const facts = [
    row.page && `page ${row.page}`,
    row.app_version && `v${row.app_version}`,
    row.user_id && `user ${shortUser(row.user_id)}`,
  ].filter(Boolean).join(' · ');
  if (row.source === 'report') {
    const lines = [`📝 **Issue report**${facts ? ` · ${facts}` : ''}`, fence(row.message)];
    if (row.detail) lines.push(`Recent errors in that browser:\n${fence(row.detail)}`);
    return trimForDiscord(lines.join('\n'));
  }
  const head = repeat
    ? `🔁 **Still happening** · ${LABEL[row.source] || 'Error'} · ${row.kind} · ${row.count} times so far`
    : `🔴 **${LABEL[row.source] || 'Error'}** · ${row.kind}`;
  const lines = [head, fence(row.message)];
  if (facts) lines.push(facts);
  if (!repeat && row.detail) {
    // A stack trace starts with the message itself; don't show it twice.
    const stack = String(row.detail).split('\n');
    const body = stack[0].trim() === String(row.message).trim() ? stack.slice(1) : stack;
    if (body.some((line) => line.trim())) lines.push(fence(stackLines(body.join('\n'), 8)));
  }
  return trimForDiscord(lines.join('\n'));
}

function trimForDiscord(text) {
  if (text.length <= DISCORD_LIMIT) return text;
  const cut = text.slice(0, DISCORD_LIMIT - 8);
  // Close an open code block so the cut message still renders.
  return (cut.split('```').length % 2 === 0 ? `${cut}\n\`\`\`` : cut) + '\n…';
}

// --- Discord rate limits ---
// A 429 means "too many requests": Discord's JSON says how long to wait, and
// whether it is the bot's own limit or a global one. A 429 that isn't JSON is
// Discord's firewall blocking the server's address for a while (common on
// shared hosts like Render, where other apps share the address).
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function rateLimitInfo(response) {
  const text = await response.text().catch(() => '');
  let body = null;
  try { body = JSON.parse(text); } catch { body = null; }
  const header = Number(response.headers?.get?.('retry-after'));
  const seconds = Number(body?.retry_after ?? header);
  return {
    waitMs: Number.isFinite(seconds) && seconds >= 0 ? Math.ceil(seconds * 1000) : null,
    blocked: !body,
    global: Boolean(body?.global),
    scope: response.headers?.get?.('x-ratelimit-scope') || null,
  };
}

function rateLimitText(info) {
  const wait = info.waitMs == null ? '' : `, retry after ${Math.ceil(info.waitMs / 1000)}s`;
  if (info.blocked) return `Discord answered 429: its firewall is blocking this server's address for a while (shared host)${wait}`;
  if (info.global || info.scope === 'global') return `Discord answered 429: global rate limit${wait}`;
  if (info.scope === 'shared') return `Discord answered 429: the channel's shared rate limit${wait}`;
  return `Discord answered 429: the bot's rate limit${wait}`;
}

// fetch for Discord's API that waits and tries again on a 429, as long as the
// wait Discord asks for is at most maxWaitMs (so a person's request is never
// held long). Gives back the last answer that wasn't a 429; throws when it
// stays rate limited.
async function discordRequest(url, init, { fetchImpl = globalThis.fetch, maxWaitMs = 5000, attempts = 3, sleepImpl = sleep } = {}) {
  let info = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const response = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    if (response.status !== 429) return response;
    info = await rateLimitInfo(response);
    if (attempt === attempts || info.waitMs == null || info.waitMs > maxWaitMs) break;
    await sleepImpl(info.waitMs + 250);
  }
  throw Object.assign(new Error(rateLimitText(info)), { rateLimited: true });
}

async function postToDiscord(content, { env = process.env, fetchImpl = globalThis.fetch, maxWaitMs = 5000, sleepImpl } = {}) {
  const { token, channel } = config(env);
  if (!token || !channel || typeof fetchImpl !== 'function') return false;
  const response = await discordRequest(`${API}/channels/${channel}/messages`, {
    method: 'POST',
    headers: {
      Authorization: `Bot ${token}`,
      'Content-Type': 'application/json',
      'User-Agent': 'ProfitTracker (error alerts, 1.0)',
    },
    body: JSON.stringify({ content, allowed_mentions: { parse: [] } }),
  }, { fetchImpl, maxWaitMs, sleepImpl });
  if (!response.ok) {
    const reason = response.status === 401 ? 'the bot token was rejected'
      : response.status === 403 ? "the bot can't post in DISCORD_ERROR_CHANNEL (give it View Channel and Send Messages)"
        : response.status === 404 ? 'no such channel (check DISCORD_ERROR_CHANNEL)'
          : `Discord answered ${response.status}`;
    throw new Error(reason);
  }
  return true;
}

// --- Recording ---

// Saves one error (or report) and tells Discord when it's new, or still
// happening an hour after the last alert. Resolves to the saved row, or null.
async function record(input, { now = new Date(), env = process.env, fetchImpl = globalThis.fetch, sleepImpl } = {}) {
  try {
    const source = ['server', 'client', 'report'].includes(input?.source) ? input.source : 'client';
    const kind = cleanText(input.kind || source, MAX_KIND) || source;
    const message = cleanText(input.message, source === 'report' ? 2000 : MAX_MESSAGE) || '(no message)';
    const fields = {
      detail: input.detail ? cleanText(input.detail, MAX_DETAIL) : null,
      page: input.page ? routePattern(input.page) : null,
      app_version: input.appVersion ? String(input.appVersion).slice(0, 20) : null,
      user_id: input.userId ? String(input.userId).slice(0, 64) : null,
      user_agent: input.userAgent ? String(input.userAgent).slice(0, 300) : null,
    };
    // Each report is its own row; errors group by fingerprint.
    const fingerprint = source === 'report' ? `report:${crypto.randomUUID()}` : fingerprintOf(source, kind, message);

    let row = await prisma.errorReport.findUnique({ where: { fingerprint } });
    let isNew = false;
    if (!row) {
      try {
        row = await prisma.errorReport.create({
          data: { fingerprint, source, kind, message, ...fields, count: 1, first_seen: now, last_seen: now },
        });
        isNew = true;
      } catch (err) {
        // Another request saved the same error a moment ago.
        if (err?.code !== 'P2002') throw err;
        row = await prisma.errorReport.findUnique({ where: { fingerprint } });
      }
    }
    if (!isNew) {
      row = await prisma.errorReport.update({
        where: { fingerprint },
        data: {
          count: { increment: 1 },
          last_seen: now,
          // Keep the newest details; never blank one that was there.
          ...Object.fromEntries(Object.entries(fields).filter(([, v]) => v != null)),
        },
      });
    }

    const lastAlert = row.last_notified_at ? new Date(row.last_notified_at).getTime() : 0;
    const due = isNew || now.getTime() - lastAlert >= RENOTIFY_MS;
    if (due) {
      try {
        // Waits out a short 429; a longer one is left for resendUnsent.
        const sent = await postToDiscord(alertText(row, { repeat: !isNew }), { env, fetchImpl, sleepImpl });
        if (sent) {
          row = await prisma.errorReport.update({
            where: { fingerprint },
            data: { last_notified_at: now, notified_count: row.count },
          });
        }
      } catch (err) {
        console.error('[error-reports] Discord alert failed:', err.message);
      }
    }
    return row;
  } catch (err) {
    console.error('[error-reports] could not save an error report:', err?.message || err);
    return null;
  }
}

// Alerts Discord never took (a 429 or an outage when they happened): sent
// now, oldest first, from the 5-minute notification run. Only the last day's,
// and it stops at the first refusal so a rate limit isn't hammered. Each row is
// claimed before sending so two runs can't post it twice.
const RESEND_WITHIN_MS = 24 * 60 * 60 * 1000;
async function resendUnsent({ now = new Date(), env = process.env, fetchImpl = globalThis.fetch, limit = 10, sleepImpl } = {}) {
  const { token, channel } = config(env);
  if (!token || !channel) return { sent: 0, waiting: 0 };
  const rows = await prisma.errorReport.findMany({
    where: { last_notified_at: null, first_seen: { gte: new Date(now.getTime() - RESEND_WITHIN_MS) } },
    orderBy: { first_seen: 'asc' },
    take: limit,
  });
  let sent = 0;
  for (const row of rows) {
    const claim = await prisma.errorReport.updateMany({ where: { id: row.id, last_notified_at: null }, data: { last_notified_at: now } });
    if (claim.count !== 1) continue;
    try {
      await postToDiscord(alertText(row, { late: true }), { env, fetchImpl, sleepImpl });
      await prisma.errorReport.update({ where: { id: row.id }, data: { notified_count: row.count } });
      sent += 1;
    } catch (err) {
      await prisma.errorReport.updateMany({ where: { id: row.id, last_notified_at: now }, data: { last_notified_at: null } });
      console.error('[error-reports] resending an alert failed:', err.message);
      break;
    }
  }
  return { sent, waiting: rows.length - sent };
}

// From the central error handler: unexpected (5xx) failures only.
function recordServerError(err, req, options) {
  const status = err?.status || 500;
  if (status < 500) return Promise.resolve(null);
  const route = routePattern(`${req?.baseUrl || ''}${req?.path || req?.url || ''}`);
  return record({
    source: 'server',
    kind: `${status} ${req?.method || ''} ${route}`.replace(/\s+/g, ' ').trim(),
    message: `${err?.name || 'Error'}: ${err?.message || 'Unknown error'}`,
    detail: stackLines(err?.stack, 12),
    userId: req?.user?.id,
  }, options);
}

// --- /recap ---

const fmt = (date) => new Date(date).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';

// Everything seen in the last `days` days, as one text file plus a one-line
// summary for the Discord reply.
async function buildRecap(days, { now = new Date() } = {}) {
  const span = Math.min(90, Math.max(1, Math.round(Number(days) || 7)));
  const since = new Date(now.getTime() - span * 24 * 60 * 60 * 1000);
  const rows = await prisma.errorReport.findMany({
    where: { last_seen: { gte: since } },
    orderBy: { last_seen: 'desc' },
    take: 500,
  });
  const reports = rows.filter((r) => r.source === 'report');
  const errors = rows.filter((r) => r.source !== 'report').sort((a, b) => b.count - a.count);
  const events = errors.reduce((sum, r) => sum + r.count, 0);

  const summary = rows.length
    ? `Last ${span} day${span === 1 ? '' : 's'}: ${errors.length} distinct error${errors.length === 1 ? '' : 's'} (${events} times in all), ${reports.length} issue report${reports.length === 1 ? '' : 's'}. Full list attached.`
    : `Nothing in the last ${span} day${span === 1 ? '' : 's'}: no errors and no issue reports.`;

  const out = [
    `Profit Tracker: errors and issue reports, last ${span} days (${fmt(since)} to ${fmt(now)})`,
    `${errors.length} distinct errors seen ${events} times in all; ${reports.length} issue reports.`,
    'Counts are all-time totals for each error; the list holds errors seen at least once in this period.',
    '',
  ];
  if (errors.length) {
    out.push('# Errors (most frequent first)', '');
    errors.forEach((r, i) => {
      out.push(`## ${i + 1}. [${r.source}] ${r.kind}`);
      out.push(`Message: ${r.message}`);
      out.push(`Seen ${r.count} time${r.count === 1 ? '' : 's'}; first ${fmt(r.first_seen)}, last ${fmt(r.last_seen)}`);
      const facts = [r.page && `Page: ${r.page}`, r.app_version && `App version: ${r.app_version}`, r.user_id && `User: ${shortUser(r.user_id)}`].filter(Boolean);
      if (facts.length) out.push(facts.join(' | '));
      if (r.detail) out.push('Stack:', ...r.detail.split('\n').map((line) => `    ${line}`));
      out.push('');
    });
  }
  if (reports.length) {
    out.push('# Issue reports (newest first)', '');
    reports.forEach((r, i) => {
      out.push(`## Report ${i + 1}, ${fmt(r.first_seen)}`);
      const facts = [r.page && `Page: ${r.page}`, r.app_version && `App version: ${r.app_version}`, r.user_id && `User: ${shortUser(r.user_id)}`, r.user_agent && `Device: ${r.user_agent}`].filter(Boolean);
      if (facts.length) out.push(facts.join(' | '));
      out.push('What they wrote:', ...r.message.split('\n').map((line) => `    ${line}`));
      if (r.detail) out.push('Recent errors in that browser:', ...r.detail.split('\n').map((line) => `    ${line}`));
      out.push('');
    });
  }
  return { summary, text: out.join('\n'), days: span, count: rows.length };
}

module.exports = {
  config,
  cleanText,
  routePattern,
  fingerprintOf,
  alertText,
  postToDiscord,
  discordRequest,
  rateLimitText,
  resendUnsent,
  record,
  recordServerError,
  buildRecap,
  RENOTIFY_MS,
};
