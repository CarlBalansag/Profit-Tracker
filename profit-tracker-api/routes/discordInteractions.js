// Discord slash commands for the app's bot. Discord sends each command here
// (the app's "Interactions Endpoint URL" in Discord's developer portal), signed
// with the app's key, so this route has no session or CSRF check of its own:
// the signature is its whole auth story, plus an owner check on each command.
//
//   DISCORD_PUBLIC_KEY   the app's Public Key (General Information tab)
//   DISCORD_OWNER_IDS    comma-separated Discord user IDs allowed to run commands
//   DISCORD_BOT_TOKEN    used once at start-up to register the commands
//
// /recap [days]  every error and issue report from the last 7 (or 1-90) days,
//                as a text file only the person who asked can see.
const crypto = require('node:crypto');
const express = require('express');
const { buildRecap, discordRequest } = require('../services/errorReports');

const API = 'https://discord.com/api/v10';
const MAX_SKEW_S = 5 * 60;
const EPHEMERAL = 64;

const COMMANDS = [{
  name: 'recap',
  description: 'List Profit Tracker errors and issue reports',
  type: 1,
  // Hidden from everyone but server admins unless a server changes it.
  default_member_permissions: '0',
  options: [{
    type: 4,
    name: 'days',
    description: 'How many days back (default 7)',
    required: false,
    min_value: 1,
    max_value: 90,
  }],
}];

function config(env = process.env) {
  const publicKey = String(env.DISCORD_PUBLIC_KEY || '').trim().toLowerCase();
  const owners = String(env.DISCORD_OWNER_IDS || '').split(',').map((id) => id.trim()).filter((id) => /^\d{5,30}$/.test(id));
  return {
    publicKey: /^[0-9a-f]{64}$/.test(publicKey) ? publicKey : '',
    owners,
    token: String(env.DISCORD_BOT_TOKEN || '').trim(),
  };
}

// Ed25519 check of Discord's signature over timestamp + raw body.
const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
function verifySignature(publicKeyHex, signatureHex, timestamp, rawBody, nowS = Date.now() / 1000) {
  try {
    if (!publicKeyHex || !/^[0-9a-f]{128}$/i.test(signatureHex || '') || !/^\d{1,12}$/.test(timestamp || '')) return false;
    if (Math.abs(nowS - Number(timestamp)) > MAX_SKEW_S) return false;
    const key = crypto.createPublicKey({ key: Buffer.concat([SPKI_PREFIX, Buffer.from(publicKeyHex, 'hex')]), format: 'der', type: 'spki' });
    return crypto.verify(null, Buffer.concat([Buffer.from(timestamp), rawBody]), key, Buffer.from(signatureHex, 'hex'));
  } catch {
    return false;
  }
}

// Sends the recap as a follow-up to a deferred reply.
async function sendRecap(interaction, days, { fetchImpl = globalThis.fetch, now } = {}) {
  const url = `${API}/webhooks/${interaction.application_id}/${interaction.token}/messages/@original`;
  let payload;
  const form = new FormData();
  try {
    const recap = await buildRecap(days, { now });
    payload = { content: recap.summary, allowed_mentions: { parse: [] } };
    if (recap.count) {
      const stamp = (now || new Date()).toISOString().slice(0, 10);
      payload.attachments = [{ id: 0, filename: `profit-tracker-recap-${recap.days}d-${stamp}.txt` }];
      form.append('files[0]', new Blob([recap.text], { type: 'text/plain' }), payload.attachments[0].filename);
    }
  } catch (err) {
    console.error('[discord] /recap failed:', err.message);
    payload = { content: "Couldn't build the recap: the database didn't answer. Try again in a minute." };
  }
  form.append('payload_json', JSON.stringify(payload));
  // Waits out a short rate limit (the reply stays open for 15 minutes).
  const response = await discordRequest(url, { method: 'PATCH', body: form }, { fetchImpl, maxWaitMs: 20 * 1000 });
  if (!response.ok) console.error(`[discord] /recap reply failed: Discord answered ${response.status}`);
}

function createDiscordInteractions({ env = process.env, fetchImpl = globalThis.fetch, now } = {}) {
  const router = express.Router();
  router.post('/', express.raw({ type: '*/*', limit: '100kb' }), (req, res) => {
    const { publicKey, owners } = config(env);
    if (!publicKey) return res.status(503).json({ error: 'Discord commands are not set up' });
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from('');
    if (!verifySignature(publicKey, req.get('X-Signature-Ed25519'), req.get('X-Signature-Timestamp'), raw)) {
      return res.status(401).json({ error: 'Invalid request signature' });
    }
    let interaction;
    try { interaction = JSON.parse(raw.toString('utf8')); } catch { return res.status(400).json({ error: 'Bad JSON' }); }

    if (interaction.type === 1) return res.json({ type: 1 }); // PING
    if (interaction.type !== 2) return res.status(400).json({ error: 'Unsupported interaction' });

    const reply = (content) => res.json({ type: 4, data: { content, flags: EPHEMERAL, allowed_mentions: { parse: [] } } });
    const who = interaction.member?.user?.id || interaction.user?.id;
    if (!owners.length) return reply('Set DISCORD_OWNER_IDS on the server to your Discord user ID to use this command.');
    if (!owners.includes(String(who))) return reply('Only the Profit Tracker owner can run this.');

    if (interaction.data?.name === 'recap') {
      const days = interaction.data.options?.find((o) => o.name === 'days')?.value ?? 7;
      // Answer within Discord's 3 seconds, then send the list when it's ready.
      res.json({ type: 5, data: { flags: EPHEMERAL } });
      sendRecap(interaction, days, { fetchImpl, now: now?.() }).catch((err) => console.error('[discord] /recap reply failed:', err.message));
      return undefined;
    }
    return reply('Unknown command.');
  });
  return router;
}

// Registers the slash commands (replacing the app's global list). Run at
// start-up; safe to repeat.
async function registerCommands({ env = process.env, fetchImpl = globalThis.fetch, sleepImpl } = {}) {
  const { token, publicKey } = config(env);
  if (!token || !publicKey) return false;
  const headers = { Authorization: `Bot ${token}`, 'Content-Type': 'application/json', 'User-Agent': 'ProfitTracker (commands, 1.0)' };
  // Start-up isn't waiting on anyone, so a longer rate-limit wait is fine.
  const wait = { fetchImpl, maxWaitMs: 60 * 1000, sleepImpl };
  const appResponse = await discordRequest(`${API}/oauth2/applications/@me`, { headers }, wait);
  if (!appResponse.ok) throw new Error(`Discord answered ${appResponse.status} when looking up the app`);
  const { id } = await appResponse.json();
  const put = await discordRequest(`${API}/applications/${id}/commands`, {
    method: 'PUT', headers, body: JSON.stringify(COMMANDS),
  }, wait);
  if (!put.ok) throw new Error(`Discord answered ${put.status} when registering commands`);
  return true;
}

module.exports = { createDiscordInteractions, registerCommands, verifySignature, sendRecap, COMMANDS };
