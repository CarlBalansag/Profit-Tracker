// Checks the Discord error-alert settings by posting one test message to the
// errors channel. Reads DISCORD_BOT_TOKEN, DISCORD_ERROR_CHANNEL,
// DISCORD_PUBLIC_KEY and DISCORD_OWNER_IDS from the environment or .env.
// Needs no database. Never prints the token.
//
//   node scripts/testDiscordAlert.js
require('dotenv').config();
const { config, alertText, postToDiscord } = require('../services/errorReports');

async function main() {
  const { token, channel } = config();
  const publicKey = String(process.env.DISCORD_PUBLIC_KEY || '').trim();
  const owners = String(process.env.DISCORD_OWNER_IDS || '').split(',').map((s) => s.trim()).filter(Boolean);

  const checks = [
    ['DISCORD_BOT_TOKEN', token ? 'set' : 'MISSING'],
    ['DISCORD_ERROR_CHANNEL', channel ? `set (${channel})` : 'MISSING or not a channel ID'],
    ['DISCORD_PUBLIC_KEY', /^[0-9a-f]{64}$/i.test(publicKey) ? 'set' : publicKey ? 'WRONG FORMAT (should be 64 hex characters)' : 'MISSING (only /recap needs it)'],
    ['DISCORD_OWNER_IDS', owners.length && owners.every((id) => /^\d{5,30}$/.test(id)) ? `set (${owners.join(', ')})` : 'MISSING or not user IDs (only /recap needs it)'],
  ];
  for (const [name, state] of checks) console.log(`${name.padEnd(22)} ${state}`);
  if (!token || !channel) {
    console.log('\nAdd the missing values to profit-tracker-api/.env and run this again.');
    process.exit(1);
  }

  const content = alertText({
    source: 'server',
    kind: 'TEST from scripts/testDiscordAlert.js',
    message: 'This is a test alert. If you can read this, error alerts are set up.',
    page: null,
    app_version: null,
    user_id: null,
  });
  try {
    await postToDiscord(content);
    console.log('\nPosted a test message to the errors channel. Check Discord.');
  } catch (err) {
    console.log(`\nDiscord refused the message: ${err.message}`);
    process.exit(1);
  }
}

main();
