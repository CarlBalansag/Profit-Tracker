// Shared settings for the local copy of the real database ("QA copy").
// The copy lives OUTSIDE every git checkout (default: ../pt-qa-data next to
// this checkout) so real data can never be committed. Nothing here holds a key.
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import fs from 'node:fs'
import net from 'node:net'

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
export const apiDir = path.join(repoRoot, 'profit-tracker-api')
export const appDir = path.join(repoRoot, 'profit-tracker-app')
export const requireApi = createRequire(path.join(apiDir, 'package.json'))

export const dataDir = path.resolve(process.env.QA_COPY_DIR || path.join(repoRoot, '..', 'pt-qa-data'))
export const pgDir = path.join(dataDir, 'pgdata')          // the copy agents use
export const cleanDir = path.join(dataDir, 'pgdata-clean')  // untouched snapshot for --reset
export const emptyCwd = path.join(dataDir, 'run')          // no .env here: the API can't load real keys

export const DB_PORT = Number(process.env.QA_COPY_DB_PORT) || 5545
export const API_PORT = Number(process.env.QA_COPY_API_PORT) || 3100
export const APP_PORT = Number(process.env.QA_COPY_APP_PORT) || 5180
export const DB_NAME = 'qacopy'
export const DB_PASSWORD = 'qa-copy-only'
export const localUrl = `postgresql://postgres:${DB_PASSWORD}@127.0.0.1:${DB_PORT}/${DB_NAME}`

export function newPostgres() {
  const EmbeddedPostgres = requireApi('embedded-postgres').default ?? requireApi('embedded-postgres')
  return new EmbeddedPostgres({
    databaseDir: pgDir,
    port: DB_PORT,
    user: 'postgres',
    password: DB_PASSWORD,
    persistent: true,
    // UTF-8 like the live database; Windows would otherwise pick WIN1252.
    initdbFlags: ['--encoding=UTF8', '--locale=C'],
    onLog: () => {},
    onError: (e) => { const s = String(e ?? ''); if (/FATAL|PANIC/.test(s)) console.error('[postgres]', s.trim()) },
  })
}

export function portInUse(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: '127.0.0.1' })
    socket.once('connect', () => { socket.destroy(); resolve(true) })
    socket.once('error', () => resolve(false))
  })
}

export function copyExists() {
  return fs.existsSync(path.join(cleanDir, 'PG_VERSION'))
}

/** Every key the API can use to reach a real service. All are forced empty. */
export const SECRET_ENV_KEYS = [
  'CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET', 'CLOUDINARY_URL',
  'CASHOUT_KEY_ENCRYPTION_KEY', 'CASHOUT_SYNC_SECRET', 'EB_API_KEY_DEV',
  'EMAIL_TOKEN_KEY', 'EMAIL_SYNC_SECRET',
  'VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY', 'VAPID_SUBJECT', 'NOTIFICATIONS_CRON_SECRET',
  'DISCORD_BOT_TOKEN', 'DISCORD_DEAL_CHANNELS', 'DISCORD_CLIENT_ID', 'DISCORD_CLIENT_SECRET',
  'DISCORD_CALLBACK_URL', 'DISCORD_PUBLIC_KEY', 'DISCORD_OWNER_IDS', 'DISCORD_ERROR_CHANNEL',
  'FEDEX_CLIENT_ID', 'FEDEX_CLIENT_SECRET', 'UPS_CLIENT_ID', 'UPS_CLIENT_SECRET',
  'USPS_CLIENT_ID', 'USPS_CLIENT_SECRET',
  'FIREBASE_SERVICE_ACCOUNT_JSON', 'FIREBASE_PROJECT_ID', 'FIREBASE_AUTH_ENABLED', 'FIREBASE_SIGNUP_ENABLED',
  'SENTRY_DSN', 'ADMIN_EMAILS', 'DIRECT_URL',
]
