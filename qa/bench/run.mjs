// Speed benchmark: the same measurements before and after a change.
//
//   node qa/bench/run.mjs --label before                 startup, API routes, test databases, app build
//   node qa/bench/run.mjs --label before --only api      one or more parts: startup,api,testdb,tests,build
//   node qa/bench/run.mjs --label before --flame         also save CPU profiles (open in Chrome DevTools > Performance)
//   node qa/bench/run.mjs --compare before after         before, after and how many times faster
//
// "tests" (the whole API test suite) takes minutes, so it only runs when named.
// Parts run one at a time on purpose: side by side they'd slow each other down.
// The API part uses its own throwaway copy of the QA copy on a free port, with
// every outside-service key empty. Results hold times and sizes, never records.
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import zlib from 'node:zlib'
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { apiDir, appDir, requireApi, dataDir, cleanDir, copyExists, DB_NAME, DB_PASSWORD, SECRET_ENV_KEYS } from '../realcopy/common.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const resultsDir = path.join(here, 'results')
const hooks = path.join(here, 'apiHooks.cjs')
const args = process.argv.slice(2)
const option = (name) => { const i = args.indexOf(`--${name}`); return i < 0 ? null : args[i + 1] }
const flame = args.includes('--flame')

const sorted = (list) => [...list].sort((a, b) => a - b)
const at = (list, q) => sorted(list)[Math.min(list.length - 1, Math.floor(q * list.length))]
const median = (list) => at(list, 0.5)
const round = (n, digits = 1) => Number(n.toFixed(digits))
const freePort = () => new Promise((resolve, reject) => {
  const probe = net.createServer().once('error', reject)
  probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)) })
})
const load = (label) => {
  const file = path.join(resultsDir, `${label}.json`)
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {}
}

// Only what the API needs, like qa/realcopy/serve.mjs: no real key can get in.
function apiEnv(url, port, extra = {}) {
  const keep = ['PATH', 'Path', 'SYSTEMROOT', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE']
  return {
    ...Object.fromEntries(keep.filter((k) => process.env[k]).map((k) => [k, process.env[k]])),
    ...Object.fromEntries(SECRET_ENV_KEYS.map((k) => [k, ''])),
    DATABASE_URL: url, DIRECT_URL: url, NODE_ENV: 'development', PORT: String(port),
    FRONTEND_URL: 'http://localhost:5180', SESSION_SECRET: 'speed-benchmark-only-0123456789abcdef',
    CARD_CATALOG_SYNC: 'off', API_RATE_LIMIT: '1000000', ...extra,
  }
}
const emptyDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pt-bench-'))
const profileArgs = (name) => (flame ? ['--cpu-prof', `--cpu-prof-dir=${resultsDir}`, `--cpu-prof-name=${name}.cpuprofile`] : [])

// The same records and numbers give the same mark, whatever order the database
// returned equal rows in; a "just now" time in the answer doesn't count.
function fingerprint(body) {
  const plain = (value) => {
    if (Array.isArray(value)) return value.map(plain).map((v) => JSON.stringify(v)).sort()
    if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map((k) => [k, plain(value[k])]))
    if (typeof value === 'string' && /^\d{4}-\d\d-\d\dT/.test(value) && Math.abs(Date.now() - Date.parse(value)) < 600000) return 'just now'
    return value
  }
  return createHash('sha256').update(JSON.stringify(plain(JSON.parse(Buffer.from(body).toString('utf8'))))).digest('hex').slice(0, 16)
}

// ─── API startup ──────────────────────────────────────────────────────────────
function startup(label) {
  const cwd = emptyDir()
  const env = apiEnv('postgresql://x:x@127.0.0.1:1/x', 0, { BENCH_STARTUP: '1' })
  const once = (extra = []) => {
    const out = execFileSync(process.execPath, [...extra, '-r', hooks, path.join(apiDir, 'index.js')], { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
    return JSON.parse(out.match(/^BENCH (.*)$/m)[1])
  }
  once() // the first start also warms the file cache
  const runs = Array.from({ length: 9 }, () => once())
  if (flame) once(profileArgs(`${label}-startup`))
  fs.rmSync(cwd, { recursive: true, force: true })
  return {
    'ready to answer (ms)': round(median(runs.map((r) => r.ms)), 0),
    'CPU used (ms)': round(median(runs.map((r) => r.cpuMs)), 0),
    'files loaded': runs[0].files,
    'memory (MB)': round(median(runs.map((r) => r.rssMb)), 0),
  }
}

// ─── API routes on a copy of the QA copy ──────────────────────────────────────
const today = new Date().toISOString().slice(0, 10)
const month = today.slice(0, 7)
const dash = (range) => `/api/analytics/dashboard?mode=All&date=${encodeURIComponent(range)}`
const ROUTES = {
  'Dashboard 7 days': dash('7 Days'),
  'Dashboard 30 days': dash('30 Days'),
  'Dashboard all time': dash('All Time'),
  'Cash Flow': `/api/analytics/cashflow?today=${today}`,
  Goals: '/api/goals',
  'To-Do list': `/api/todos?today=${today}`,
  Inventory: '/api/inventory',
  Sales: '/api/sales',
  'Calendar auto events': `/api/calendar-events/auto?month=${month}`,
  'Cash-out deals': '/api/cashouts/deals',
  'Credit cards': `/api/creditcard/dashboard?today=${today}&month=${month}`,
  'Expenses from sales': '/api/expenses/derived',
}
// What hovering "Goals" asks for, read from the app so it follows the code.
function goalsHoverRoutes() {
  const source = fs.readFileSync(path.join(appDir, 'src', 'data', 'pagePrefetch.js'), 'utf8')
  const block = source.slice(source.indexOf("'/goals'"), source.indexOf("'/calendar'"))
  return ['/api/goals', ...[...block.matchAll(/dashboardQuery\('All', '([^']+)'\)/g)].map((m) => dash(m[1]))]
}

async function api(label) {
  if (!copyExists()) throw new Error('No QA copy. Make one first: node qa/realcopy/make-copy.mjs')
  // Real data stays in the private QA folder, and this copy is removed at the
  // end. A run stopped with Ctrl+C can't do that, so the next one does.
  for (const name of fs.readdirSync(dataDir)) {
    const pid = Number(/^bench-(\d+)$/.exec(name)?.[1])
    if (!pid) continue
    try { process.kill(pid, 0) } catch { fs.rmSync(path.join(dataDir, name), { recursive: true, force: true }) }
  }
  const dir = path.join(dataDir, `bench-${process.pid}`)
  fs.cpSync(cleanDir, dir, { recursive: true })
  const EmbeddedPostgres = requireApi('embedded-postgres').default ?? requireApi('embedded-postgres')
  const dbPort = await freePort()
  const url = `postgresql://postgres:${DB_PASSWORD}@127.0.0.1:${dbPort}/${DB_NAME}`
  const pg = new EmbeddedPostgres({ databaseDir: dir, port: dbPort, user: 'postgres', password: DB_PASSWORD, persistent: true, onLog: () => {}, onError: () => {} })
  const cwd = emptyDir()
  let child = null
  try {
    await pg.start()
    execFileSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], { cwd: apiDir, env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url }, stdio: 'pipe' })
    const { Client } = requireApi('pg')
    const db = new Client({ connectionString: url })
    await db.connect()
    const { rows: [owner] } = await db.query('SELECT u.id FROM "User" u LEFT JOIN "Inventory" i ON i.user_id = u.id GROUP BY u.id ORDER BY count(i.id) DESC LIMIT 1')
    await db.query('ANALYZE')
    await db.end()

    const begin = async (extra, nodeArgs = []) => {
      const port = await freePort()
      const base = `http://127.0.0.1:${port}`
      child = spawn(process.execPath, [...nodeArgs, '-r', hooks, path.join(apiDir, 'index.js')], { cwd, env: apiEnv(url, port, { CASHOUT_BETA_USER_IDS: owner.id, ...extra }), stdio: ['ignore', 'ignore', 'ignore', 'ipc'] })
      for (let i = 0; ; i += 1) {
        if (await fetch(`${base}/health`).then((r) => r.ok, () => false)) break
        if (i > 200) throw new Error('The API did not start')
        await new Promise((r) => setTimeout(r, 100))
      }
      const login = await fetch(`${base}/auth/dev-login`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:5180', 'X-Requested-With': 'XMLHttpRequest' }, body: JSON.stringify({ userId: owner.id }) })
      if (!login.ok) throw new Error(`Dev sign-in answered ${login.status}`)
      const Cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')
      const get = async (route) => {
        const started = performance.now()
        const res = await fetch(base + route, { headers: { Cookie } })
        const body = await res.arrayBuffer()
        if (!res.ok) throw new Error(`${route.split('?')[0]} answered ${res.status}`)
        return { ms: performance.now() - started, kb: body.byteLength / 1024, mark: fingerprint(body) }
      }
      const usage = () => new Promise((resolve) => { child.once('message', resolve); child.send('usage') })
      const dealsDue = () => new Promise((resolve) => { child.once('message', resolve); child.send('deals-due') })
      return { get, usage, dealsDue }
    }
    const end = () => new Promise((resolve) => { child.once('exit', () => { child = null; resolve() }); child.send('stop') })

    const out = {}
    const hover = goalsHoverRoutes()
    let server = await begin({})
    for (const [name, route] of Object.entries(ROUTES)) {
      for (let i = 0; i < 5; i += 1) await server.get(route)
      const cpu = (await server.usage()).cpuMs
      const runs = []
      for (let i = 0; i < 25; i += 1) runs.push(await server.get(route))
      out[name] = {
        'median (ms)': round(median(runs.map((r) => r.ms))),
        'slowest 5% (ms)': round(at(runs.map((r) => r.ms), 0.95)),
        'API CPU (ms)': round(((await server.usage()).cpuMs - cpu) / runs.length),
        'reply (KB)': round(runs[0].kb, 0),
        // A fingerprint of the answer, so a speed-up that changes it shows.
        reply: new Set(runs.map((r) => r.mark)).size === 1 ? runs[0].mark : 'changes every time',
      }
    }
    const hoverRuns = []
    const hoverCpu = (await server.usage()).cpuMs
    for (let i = 0; i < 15; i += 1) {
      const started = performance.now()
      const replies = await Promise.all(hover.map(server.get))
      hoverRuns.push({ ms: performance.now() - started, kb: replies.reduce((sum, r) => sum + r.kb, 0) })
    }
    out['Hovering the Goals link'] = {
      'median (ms)': round(median(hoverRuns.map((r) => r.ms))),
      'slowest 5% (ms)': round(at(hoverRuns.map((r) => r.ms), 0.95)),
      'API CPU (ms)': round(((await server.usage()).cpuMs - hoverCpu) / hoverRuns.length),
      'reply (KB)': round(hoverRuns[0].kb, 0),
      requests: hover.length,
    }
    await end()

    // Counting queries slows the API a little, so it's a separate run.
    server = await begin({ BENCH_COUNT_QUERIES: '1' })
    for (const [name, route] of Object.entries(ROUTES)) {
      await server.get(route)
      const before = (await server.usage()).queries
      await server.get(route)
      out[name].queries = (await server.usage()).queries - before
    }
    await end()

    // The deal lists are due for a check: the slow case of the Cashout page.
    const due = 'Cash-out deals, lists due'
    const askDue = async () => { await server.dealsDue(); return server.get(ROUTES['Cash-out deals']) }
    server = await begin({ BENCH_DEALS_DUE: '1' })
    for (let i = 0; i < 4; i += 1) await askDue()
    const dueCpu = (await server.usage()).cpuMs
    const dueRuns = []
    for (let i = 0; i < 15; i += 1) dueRuns.push(await askDue())
    out[due] = {
      'median (ms)': round(median(dueRuns.map((r) => r.ms))),
      'slowest 5% (ms)': round(at(dueRuns.map((r) => r.ms), 0.95)),
      'API CPU (ms)': round(((await server.usage()).cpuMs - dueCpu) / dueRuns.length),
      'reply (KB)': round(dueRuns[0].kb, 0),
      reply: new Set(dueRuns.map((r) => r.mark)).size === 1 ? dueRuns[0].mark : 'changes every time',
    }
    await end()
    server = await begin({ BENCH_DEALS_DUE: '1', BENCH_COUNT_QUERIES: '1' })
    for (let i = 0; i < 2; i += 1) await askDue()
    const dueQueries = (await server.usage()).queries
    await askDue()
    out[due].queries = (await server.usage()).queries - dueQueries
    await end()

    if (flame) {
      for (const name of ['Dashboard all time', 'To-Do list', 'Calendar auto events', 'Cash-out deals']) {
        server = await begin({}, profileArgs(`${label}-${name.toLowerCase().replaceAll(' ', '-')}`))
        for (let i = 0; i < 40; i += 1) await server.get(ROUTES[name])
        await end()
      }
    }
    return out
  } finally {
    child?.kill()
    await pg.stop().catch(() => {})
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    fs.rmSync(cwd, { recursive: true, force: true })
  }
}

// ─── Test databases ───────────────────────────────────────────────────────────
// Bytes and files written on this drive since the PC started (Windows only).
function diskWrites() {
  if (process.platform !== 'win32') return null
  const drive = path.parse(os.tmpdir()).root.slice(0, 2)
  const out = execFileSync('powershell', ['-NoProfile', '-Command', `$d = Get-CimInstance Win32_PerfRawData_PerfDisk_LogicalDisk | Where-Object Name -eq '${drive}'; "$($d.DiskWriteBytesPersec) $($d.DiskWritesPersec)"`], { encoding: 'utf8' }).trim().split(' ').map(Number)
  return out.length === 2 && out.every(Number.isFinite) ? { bytes: out[0], writes: out[1] } : null
}
// Postgres processes whose parent is gone: nothing will ever stop them.
function orphans() {
  if (process.platform !== 'win32') return []
  const out = execFileSync('powershell', ['-NoProfile', '-Command', "$a = Get-CimInstance Win32_Process; $ids = @($a.ProcessId); $a | Where-Object { $_.Name -eq 'postgres.exe' -and $_.ParentProcessId -notin $ids } | ForEach-Object { $_.ProcessId }"], { encoding: 'utf8' })
  return out.split(/\s+/).filter(Boolean)
}

function vitest(files) {
  const file = path.join(os.tmpdir(), `pt-bench-tests-${process.pid}.json`)
  const disk = diskWrites()
  const left = new Set(orphans())
  const started = performance.now()
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', `--reporter=${path.join(here, 'setupReporter.mjs')}`, ...files], { cwd: apiDir, env: { ...process.env, BENCH_TESTS_OUT: file }, stdio: 'ignore' })
    child.once('error', reject)
    child.once('exit', () => {
      const seconds = (performance.now() - started) / 1000
      if (!fs.existsSync(file)) { reject(new Error('The tests wrote no result')); return }
      const rows = JSON.parse(fs.readFileSync(file, 'utf8'))
      fs.rmSync(file)
      const diskAfter = diskWrites()
      const db = rows.filter((r) => r.postgres)
      const sum = (list, key) => list.reduce((total, r) => total + r[key], 0)
      resolve({
        'whole run (s)': round(seconds),
        'database setup, one file (ms)': round(median(db.map((r) => r.setupMs)), 0),
        'database setup, all files added up (s)': round(sum(db, 'setupMs') / 1000),
        'disk written (MB)': disk && diskAfter ? round((diskAfter.bytes - disk.bytes) / 1048576, 0) : null,
        'leaked Postgres processes': orphans().filter((pid) => !left.has(pid)).length,
        files: rows.length,
        'tests passed': sum(rows, 'passed'),
        'tests not passed': sum(rows, 'tests') - sum(rows, 'passed'),
        slowestFiles: [...rows].sort((x, y) => y.totalMs - x.totalMs).slice(0, 8).map((r) => `${r.file}: ${round(r.totalMs / 1000)} s, ${round(r.setupMs / 1000)} s of it setup`),
        failedFiles: rows.filter((r) => r.failed).map((r) => `${r.file}: ${r.error ?? 'a test failed'}`),
      })
    })
  })
}
// A steady sample of small database files: enough to see setup, done in under a minute.
const SAMPLE = ['cardBillsPostgres', 'clientRequestPostgres', 'cashoutPresetPostgres', 'catalogAutoUpdatePostgres', 'emailPrefillPostgres',
  'emailRecentOrdersPostgres', 'emailStoreAccountPostgres', 'amazonOrderRulePostgres', 'activityUndoPostgres', 'cashoutSyncLockPostgres']
const testdb = () => vitest(SAMPLE.map((name) => `test/${name}.test.mjs`))
const tests = () => vitest([])

// ─── App build ────────────────────────────────────────────────────────────────
function build() {
  const out = emptyDir()
  const started = performance.now()
  execFileSync(process.execPath, ['node_modules/vite/bin/vite.js', 'build', '--outDir', out, '--emptyOutDir'], { cwd: appDir, stdio: 'ignore' })
  const seconds = (performance.now() - started) / 1000
  const assets = path.join(out, 'assets')
  const first = [...fs.readFileSync(path.join(out, 'index.html'), 'utf8').matchAll(/(?:src|href)="\/(assets\/[^"]+\.(?:js|css))"/g)].map((m) => m[1])
  const offline = [...fs.readFileSync(path.join(out, 'sw.js'), 'utf8').matchAll(/url:"([^"]+)"/g)].map((m) => m[1])
  const kb = (names, dir, size) => round(names.reduce((sum, f) => sum + size(path.join(dir, f)), 0) / 1024, 0)
  const result = {
    'build (s)': round(seconds),
    'first load, compressed (KB)': kb(first, out, (f) => zlib.gzipSync(fs.readFileSync(f)).length),
    'all files (KB)': kb(fs.readdirSync(assets), assets, (f) => fs.statSync(f).size),
    'files saved for offline': offline.length,
  }
  fs.rmSync(out, { recursive: true, force: true })
  return result
}

// ─── Before / after table ─────────────────────────────────────────────────────
function compare(a, b) {
  const [before, after] = [load(a), load(b)]
  const rows = []
  const walk = (x, y, trail) => {
    for (const key of Object.keys(x ?? {})) {
      if (typeof x[key] === 'number' && typeof y?.[key] === 'number') rows.push([[...trail, key].join(' > '), x[key], y[key]])
      else if (x[key] && typeof x[key] === 'object' && !Array.isArray(x[key])) walk(x[key], y?.[key], [...trail, key])
    }
  }
  walk(before.parts, after.parts, [])
  const routes = Object.keys(before.parts?.api ?? {}).filter((name) => before.parts.api[name].reply && after.parts?.api?.[name]?.reply)
  const different = routes.filter((name) => before.parts.api[name].reply !== after.parts.api[name].reply)
  console.log(`| Measured | ${a} | ${b} | change |\n|---|---|---|---|`)
  for (const [name, x, y] of rows) {
    const plain = /tests|^files|requests|queries|leaked/.test(name.split(' > ').at(-1))
    const change = x === y ? 'same' : plain || !x || !y ? `${x} → ${y}` : x > y ? `${round(x / y)}x less` : `${round(y / x)}x more`
    console.log(`| ${name} | ${x} | ${y} | ${change} |`)
  }
  if (routes.length) console.log(different.length ? `\nDifferent answers: ${different.join(', ')}` : `\nAll ${routes.length} API answers are identical.`)
}

if (args.includes('--compare')) {
  const i = args.indexOf('--compare')
  compare(args[i + 1], args[i + 2])
} else {
  const label = option('label')
  if (!label || !/^[\w.-]+$/.test(label)) { console.error('Give the run a name: --label before'); process.exit(1) }
  const parts = { startup, api, testdb, tests, build }
  const chosen = (option('only') ?? 'startup,api,testdb,build').split(',')
  const unknown = chosen.filter((p) => !parts[p])
  if (unknown.length) { console.error(`Unknown part: ${unknown.join(', ')}. Parts: ${Object.keys(parts).join(', ')}`); process.exit(1) }
  fs.mkdirSync(resultsDir, { recursive: true })
  for (const name of chosen) {
    const started = performance.now()
    const result = await parts[name](label)
    // Saved after each part, so a stopped run keeps what it measured.
    const saved = load(label)
    fs.writeFileSync(path.join(resultsDir, `${label}.json`), JSON.stringify({
      ...saved, commit: execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: here, encoding: 'utf8' }).trim(),
      node: process.version, parts: { ...saved.parts, [name]: result },
    }, null, 2))
    console.log(`\n${name} (${round((performance.now() - started) / 1000)} s)`)
    console.log(JSON.stringify(result, null, 1))
  }
  process.exit(0)
}
