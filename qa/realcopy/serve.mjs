// Runs this checkout's API + app on the QA copy of the real database.
//
//   node qa/realcopy/serve.mjs            start (DB on 5545, API on 3100, app on 5180)
//   node qa/realcopy/serve.mjs --reset    first put the copy back to its clean snapshot
//
// Safe by design:
// - the database is the local copy; the live database URL is never loaded;
// - the API runs in an empty folder (so it can't read a .env) with every key
//   for Cloudinary, cash-out sites, email, push, Discord and carriers set empty;
// - this checkout's newer migrations are applied to the copy, like a real push.
// Sign in with the snippet it prints (dev sign-in; the API wants the app's
// Origin and X-Requested-With), or let `npm run e2e:real` do it. Stop with Ctrl+C.
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawn, execFileSync } from 'node:child_process'
import {
  apiDir, appDir, requireApi, pgDir, cleanDir, emptyCwd, localUrl,
  DB_PORT, API_PORT, APP_PORT, SECRET_ENV_KEYS, newPostgres, portInUse, copyExists, clearOrphanedPostgres,
} from './common.mjs'

if (!copyExists()) {
  console.error('No QA copy yet. Make one first: node qa/realcopy/make-copy.mjs --source-env <api .env>')
  process.exit(1)
}
for (const port of [API_PORT, APP_PORT]) {
  if (await portInUse(port)) { console.error(`Port ${port} is busy. Is the QA copy already running?`); process.exit(1) }
}

if (await clearOrphanedPostgres()) console.log('Cleared a leftover copy database from a run that was stopped hard.')
const dbRunning = await portInUse(DB_PORT)
if (process.argv.includes('--reset')) {
  if (dbRunning) { console.error(`Stop the running QA copy (port ${DB_PORT}) before --reset.`); process.exit(1) }
  fs.rmSync(pgDir, { recursive: true, force: true })
  console.log('Copy reset to the clean snapshot.')
}
if (!fs.existsSync(path.join(pgDir, 'PG_VERSION'))) fs.cpSync(cleanDir, pgDir, { recursive: true })
fs.mkdirSync(emptyCwd, { recursive: true })

const pg = dbRunning ? null : newPostgres()
if (pg) await pg.start()
console.log(`Database: QA copy on 127.0.0.1:${DB_PORT}${pg ? '' : ' (already running)'}`)

// Apply this checkout's migrations (a branch ahead of main gets its new ones).
const migrate = execFileSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], {
  cwd: apiDir, env: { ...process.env, DATABASE_URL: localUrl, DIRECT_URL: localUrl }, encoding: 'utf8',
})
const applied = migrate.match(/The following migration\(s\) have been applied:[\s\S]*/)
console.log(applied ? applied[0].trim() : 'Migrations: up to date')

// The person with the most purchases is the one to sign in as.
const { Client } = requireApi('pg')
const db = new Client({ connectionString: localUrl })
await db.connect()
const { rows: [owner] } = await db.query(
  `SELECT u.id FROM "User" u LEFT JOIN "Inventory" i ON i.user_id = u.id GROUP BY u.id ORDER BY count(i.id) DESC LIMIT 1`,
)
await db.end()

// Only what the API needs; every outside-service key forced empty so a .env
// anywhere can't fill it in (dotenv never overrides a variable that is set).
const keep = ['PATH', 'Path', 'PATHEXT', 'SYSTEMROOT', 'SystemRoot', 'WINDIR', 'COMSPEC', 'TEMP', 'TMP',
  'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'HOMEDRIVE', 'HOMEPATH']
const baseEnv = Object.fromEntries(keep.filter((k) => process.env[k] !== undefined).map((k) => [k, process.env[k]]))
const apiEnv = {
  ...baseEnv,
  ...Object.fromEntries(SECRET_ENV_KEYS.map((k) => [k, ''])),
  DATABASE_URL: localUrl,
  DIRECT_URL: localUrl,
  NODE_ENV: 'development',
  PORT: String(API_PORT),
  FRONTEND_URL: `http://localhost:${APP_PORT}`,
  SESSION_SECRET: crypto.randomBytes(24).toString('hex'),
  CARD_CATALOG_SYNC: 'off',
  // The page checks load every page at six sizes in a few minutes, far past the
  // live per-person limit (1,500 requests); this copy is local and private.
  API_RATE_LIMIT: '1000000',
  CASHOUT_BETA_USER_IDS: owner?.id ?? '',
}

const children = []
const run = (name, args, opts) => {
  const child = spawn(process.execPath, args, { ...opts, stdio: ['ignore', 'pipe', 'pipe'] })
  const tag = (line) => line && console.log(`[${name}] ${line}`)
  child.stdout.on('data', (d) => String(d).split(/\r?\n/).forEach(tag))
  child.stderr.on('data', (d) => String(d).split(/\r?\n/).forEach(tag))
  child.on('exit', (code) => { console.log(`[${name}] stopped (${code})`); shutdown(code ?? 1) })
  children.push(child)
}

run('api', [path.join(apiDir, 'index.js')], { cwd: emptyCwd, env: apiEnv })
run('app', [path.join(appDir, 'node_modules', 'vite', 'bin', 'vite.js'), '--port', String(APP_PORT), '--strictPort'], {
  cwd: appDir,
  env: {
    ...process.env,
    VITE_API_URL: `http://localhost:${API_PORT}`,
    VITE_API_DIRECT_URL: `http://localhost:${API_PORT}`,
    VITE_SENTRY_DSN: '',
  },
})

console.log(`\nQA copy running:  app http://localhost:${APP_PORT}   api http://localhost:${API_PORT}`)
console.log(`Sign in (from the app's page, so the Origin matches):`)
console.log(`  fetch('http://localhost:${API_PORT}/auth/dev-login', { method: 'POST', credentials: 'include',`)
console.log(`    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },`)
console.log(`    body: JSON.stringify({ userId: '${owner?.id}' }) })`)

let stopping = false
async function shutdown(code = 0) {
  if (stopping) return
  stopping = true
  for (const child of children) child.kill()
  if (pg) await pg.stop().catch(() => {})
  process.exit(code)
}
process.on('SIGINT', () => shutdown(0))
process.on('SIGTERM', () => shutdown(0))
