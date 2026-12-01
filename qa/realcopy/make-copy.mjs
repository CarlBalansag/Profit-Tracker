// Makes the QA copy: a local Postgres holding a copy of the real database,
// with every saved key, login and phone subscription removed.
//
//   node qa/realcopy/make-copy.mjs --source-env <path to an API .env> [--force]
//
// Run it from a checkout on `main`: the copy's tables are built from this
// checkout's migrations, which must match the live database exactly.
// The live database is only READ (one read-only transaction); nothing is written to it.
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import {
  apiDir, requireApi, dataDir, pgDir, cleanDir, emptyCwd, DB_NAME, DB_PORT, localUrl,
  newPostgres, portInUse,
} from './common.mjs'

const args = process.argv.slice(2)
const sourceEnvPath = args[args.indexOf('--source-env') + 1]
const force = args.includes('--force')
if (!args.includes('--source-env') || !sourceEnvPath) {
  console.error('Usage: node qa/realcopy/make-copy.mjs --source-env <path to profit-tracker-api/.env> [--force]')
  process.exit(1)
}

const dotenv = requireApi('dotenv')
const { Client } = requireApi('pg')
const sourceEnv = dotenv.parse(fs.readFileSync(path.resolve(sourceEnvPath)))
const sourceUrl = sourceEnv.DIRECT_URL || sourceEnv.DATABASE_URL
if (!sourceUrl) throw new Error('No DATABASE_URL in ' + sourceEnvPath)
const sourceHost = new URL(sourceUrl).hostname
if (['127.0.0.1', 'localhost'].includes(sourceHost)) throw new Error('The source is already a local database.')

if (fs.existsSync(cleanDir) && !force) {
  console.error(`A copy already exists in ${dataDir}. Use --force to replace it.`)
  process.exit(1)
}
if (await portInUse(DB_PORT)) {
  console.error(`Port ${DB_PORT} is busy. Stop the running QA copy first.`)
  process.exit(1)
}

const step = (msg) => console.log(`\n== ${msg}`)
const quote = (name) => `"${name.replaceAll('"', '""')}"`

// 1. Read-only connections to the live database. The copy itself is read
// later in one snapshot, opened only when copying starts (an idle cloud
// connection can be dropped while the local tables are being built).
const connectLive = async () => {
  const client = new Client({ connectionString: sourceUrl, ssl: { rejectUnauthorized: false } })
  client.on('error', (err) => console.error('[live]', err.message))
  await client.connect()
  return client
}
step(`Reading from ${sourceHost} (read-only)`)
let src = await connectLive()
await src.query('BEGIN READ ONLY')
const liveMigrations = (await src.query(
  'SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY 1',
)).rows.map((r) => r.migration_name)
await src.query('ROLLBACK')
await src.end()
const localMigrations = fs.readdirSync(path.join(apiDir, 'prisma', 'migrations'), { withFileTypes: true })
  .filter((d) => d.isDirectory()).map((d) => d.name).sort()
const missingHere = liveMigrations.filter((m) => !localMigrations.includes(m))
const notLive = localMigrations.filter((m) => !liveMigrations.includes(m))
// Live keeps a few rows for migrations that were later renamed; those are
// only reported. A checkout AHEAD of live would build tables the live data
// doesn't fit, so that stops the copy.
if (missingHere.length) console.warn(`  Live also lists ${missingHere.length} old migration name(s) not in this checkout: ${missingHere.join(', ')}`)
if (notLive.length) {
  console.error('This checkout has migrations the live database does not:', notLive.join(', '))
  console.error('Run this from a checkout on main (the same code the live site runs).')
  process.exit(1)
}
console.log(`All ${localMigrations.length} migrations in this checkout are applied live.`)

// 2. Fresh local Postgres with the same tables.
step(`Creating the local copy in ${dataDir}`)
for (const dir of [pgDir, cleanDir]) fs.rmSync(dir, { recursive: true, force: true })
fs.mkdirSync(emptyCwd, { recursive: true })
const pg = newPostgres()
await pg.initialise()
await pg.start()
try {
  await pg.createDatabase(DB_NAME)
  execFileSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], {
    cwd: apiDir,
    env: { ...process.env, DATABASE_URL: localUrl, DIRECT_URL: localUrl },
    stdio: 'pipe',
  })

  const dst = new Client({ connectionString: localUrl })
  dst.on('error', (err) => console.error('[copy]', err.message))
  await dst.connect()

  // 3. Copy every table (columns both sides have) from one read-only snapshot.
  // FK checks are off while loading.
  step('Copying tables')
  src = await connectLive()
  await src.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
  const tableQuery = `SELECT table_name FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name <> '_prisma_migrations' ORDER BY 1`
  const columnQuery = `SELECT column_name, data_type FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = $1 ORDER BY ordinal_position`
  const srcTables = (await src.query(tableQuery)).rows.map((r) => r.table_name)
  const dstTables = new Set((await dst.query(tableQuery)).rows.map((r) => r.table_name))
  await dst.query('BEGIN')
  await dst.query('SET LOCAL session_replication_role = replica')
  const counts = []
  for (const table of srcTables) {
    if (!dstTables.has(table)) { console.warn(`  skipped ${table} (not in local schema)`); continue }
    const srcCols = (await src.query(columnQuery, [table])).rows
    const dstCols = new Map((await dst.query(columnQuery, [table])).rows.map((c) => [c.column_name, c.data_type]))
    const cols = srcCols.filter((c) => dstCols.has(c.column_name)).map((c) => c.column_name)
    const jsonCols = new Set(cols.filter((c) => ['json', 'jsonb'].includes(dstCols.get(c))))
    const { rows } = await src.query(`SELECT ${cols.map(quote).join(', ')} FROM ${quote(table)}`)
    for (let i = 0; i < rows.length; i += 200) {
      const batch = rows.slice(i, i + 200)
      const values = []
      const tuples = batch.map((row) => `(${cols.map((c) => {
        const v = row[c]
        values.push(v !== null && jsonCols.has(c) ? JSON.stringify(v) : v)
        return `$${values.length}`
      }).join(', ')})`)
      await dst.query(`INSERT INTO ${quote(table)} (${cols.map(quote).join(', ')}) VALUES ${tuples.join(', ')}`, values)
    }
    counts.push([table, rows.length])
  }
  await dst.query('COMMIT')
  await src.query('ROLLBACK')
  await src.end()

  // 4. Remove everything that could reach a real account or person.
  // Normal FK rules apply here, so related rows follow the deletes.
  step('Removing saved keys, logins, sessions and phone subscriptions')
  const scrub = [
    ['phone push subscriptions', 'DELETE FROM "PushSubscription"'],
    ['AI assistant (MCP) keys', 'DELETE FROM "ApiKey"'],
    ['password logins', 'DELETE FROM "LocalCredential"'],
    ['sign-in sessions', 'DELETE FROM "FirebaseSession"'],
    ['sign-in links', 'DELETE FROM "AuthIntent"'],
    ['invites', 'DELETE FROM "Invite"'],
    ['browser sessions', 'DELETE FROM "user_sessions"'],
    ['sign-in rate limits', 'DELETE FROM "AuthAttemptBucket"'],
    ['cash-out API keys', `UPDATE "CashoutConnection" SET encrypted_key = 'qa-copy:removed', key_last4 = 'QA--'`],
    ['email passwords', 'UPDATE "EmailAccount" SET encrypted_secret = NULL'],
    ['calendar feed links', 'UPDATE "User" SET calendar_token = NULL'],
  ]
  for (const [label, sql] of scrub) {
    const { rowCount } = await dst.query(sql)
    console.log(`  ${label}: ${rowCount}`)
  }

  // 5. Check: every copied table has the same number of rows as live.
  step('Checking row counts')
  let mismatches = 0
  for (const [table, expected] of counts) {
    const scrubbed = scrub.some(([, sql]) => sql.startsWith('DELETE') && sql.includes(`"${table}"`))
    const { rows: [{ n }] } = await dst.query(`SELECT count(*)::int AS n FROM ${quote(table)}`)
    if (!scrubbed && n !== expected) { mismatches++; console.error(`  ${table}: live ${expected}, copy ${n}`) }
  }
  const total = counts.reduce((s, [, n]) => s + n, 0)
  console.log(mismatches ? `  ${mismatches} table(s) differ` : `  ${counts.length} tables, ${total} rows, all match`)
  await dst.end()
  if (mismatches) process.exitCode = 1
} finally {
  await pg.stop()
}

// 6. Keep an untouched snapshot so the copy can be reset in seconds.
step('Saving the clean snapshot')
fs.cpSync(pgDir, cleanDir, { recursive: true })
console.log(`Done. Start it with: node qa/realcopy/serve.mjs`)
