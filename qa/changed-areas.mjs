// Works out which parts of the app a push changes, so the release check only
// tests those areas (AGENTS.md "Release check").
//
//   node qa/changed-areas.mjs                 what changed between main and HEAD
//   node qa/changed-areas.mjs --base main --head readymain
//   node qa/changed-areas.mjs --json          machine-readable result
//   node qa/changed-areas.mjs --e2e real      run the Playwright page checks for
//   node qa/changed-areas.mjs --e2e fixture   just the changed pages (all pages
//                                             when shared code changed)
//
// Safe by default: a file it doesn't recognise, or shared code every page
// uses (layout, styles, hooks, the API's core, the database schema), means
// "check everything".
import { execFileSync, spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const opt = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback)
const base = opt('--base', 'main')
const head = opt('--head', 'HEAD')

const APP = 'profit-tracker-app/src/'
const API = 'profit-tracker-api/'

// Each area: the pages to check, whether it handles money/stock (which makes
// the full check the recommendation), and the files that belong to it.
const AREAS = [
  { name: 'Dashboard', pages: ['/'], money: false, files: [
    /^profit-tracker-app\/src\/pages\/Dashboard\.jsx$/, /^profit-tracker-app\/src\/components\/(Dashboard\/|DashboardSettingsModal)/] },
  { name: 'Purchases & inventory', pages: ['/add-transaction', '/transactions', '/inventory'], money: true, files: [
    /^profit-tracker-app\/src\/pages\/(AddTransaction|Transactions|Inventory)\.jsx$/,
    /^profit-tracker-app\/src\/components\/(TransactionDetailModal|RefundsPanel|TransactionNotesPanel|ProductNoteButton|ReturnWindowBadge)/,
    /^profit-tracker-api\/routes\/(inventory|refunds|transactionNotes|productNotes|ebayPrice)\.js$/,
    /^profit-tracker-api\/services\/(transactionEdit|refunds|purchaseRefs|transactionNotes|statusTransitions|storeOrders)/] },
  { name: 'Sales, statuses & shipping', pages: ['/add-sale', '/transactions', '/statuses', '/shipping'], money: true, files: [
    /^profit-tracker-app\/src\/pages\/(AddSale|Statuses|Shipping)\.jsx$/, /^profit-tracker-app\/src\/components\/Sales\//,
    /^profit-tracker-api\/routes\/(sales|buyers|platforms|accounts)\.js$/,
    /^profit-tracker-api\/services\/(markSalesPaid|payoutStatus|storeAccounts|workflowPipeline|tracking|carriers|platformMerge)/] },
  { name: 'Cash Flow', pages: ['/cashflow'], money: true, files: [
    /^profit-tracker-app\/src\/pages\/CashFlow\.jsx$/, /^profit-tracker-app\/src\/components\/CashFlow\//, /^profit-tracker-api\/services\/cashFlow/] },
  { name: 'Analytics', pages: ['/analytics'], money: true, files: [
    /^profit-tracker-app\/src\/pages\/Analytics\.jsx$/, /^profit-tracker-app\/src\/components\/Analytics\//, /^profit-tracker-api\/routes\/analytics\.js$/] },
  { name: 'Credit cards', pages: ['/creditcard'], money: true, files: [
    /^profit-tracker-app\/src\/pages\/CreditCard\.(jsx|css)$/, /^profit-tracker-app\/src\/components\/CreditCard\//,
    /^profit-tracker-api\/routes\/(creditcard|paymentMethods|cardCatalog)\.js$/,
    /^profit-tracker-api\/services\/(card[A-Z]|cardCatalog|linkedCards|catalogCardFields)/] },
  { name: 'Expenses & receipts', pages: ['/expenses', '/receipts'], money: true, files: [
    /^profit-tracker-app\/src\/pages\/(Expenses|Receipts)\.jsx$/, /^profit-tracker-app\/src\/components\/Expenses\//,
    /^profit-tracker-api\/routes\/(expenses|recurringExpenses|receipts)\.js$/,
    /^profit-tracker-api\/services\/(derivedExpenses|expense[A-Z]|privateReceipts)/] },
  { name: 'Taxes (Schedule C, tax exempt)', pages: ['/schedule-c', '/tax-exempt'], money: true, files: [
    /^profit-tracker-app\/src\/pages\/(ScheduleC\.(jsx|css)|TaxExempt\.jsx)$/, /^profit-tracker-app\/src\/components\/ScheduleC\//,
    /^profit-tracker-api\/routes\/(scheduleC|tax)\.js$/, /^profit-tracker-api\/services\/(scheduleC|tax[A-Z]|bookkeeping)/] },
  { name: 'Invoices', pages: ['/invoices'], money: true, files: [
    /^profit-tracker-app\/src\/pages\/Invoices\.jsx$/, /^profit-tracker-api\/routes\/invoices\.js$/, /^profit-tracker-api\/services\/invoices/] },
  { name: 'Cashout', pages: ['/cashout'], money: true, files: [
    /^profit-tracker-app\/src\/pages\/Cashout\.jsx$/, /^profit-tracker-app\/src\/components\/(Cashout\/|PendingCashoutCommit)/,
    /^profit-tracker-api\/routes\/cashouts\.js$/, /^profit-tracker-api\/services\/cashouts\//] },
  { name: 'Email automation & activity', pages: ['/automation', '/activity'], money: true, files: [
    /^profit-tracker-app\/src\/pages\/(Automation|Activity)\.jsx$/, /^profit-tracker-app\/src\/components\/(Automation|Activity)\//,
    /^profit-tracker-api\/routes\/(email|activity)\.js$/, /^profit-tracker-api\/services\/(email\/|activityLog|changeLog)/] },
  { name: 'AI assistant (MCP)', pages: [], money: true, files: [
    /^profit-tracker-api\/routes\/mcp\.js$/, /^shared\/aiGuide\.mjs$/] },
  { name: 'Goals', pages: ['/goals'], money: false, files: [
    /^profit-tracker-app\/src\/pages\/Goals\.jsx$/, /^profit-tracker-app\/src\/components\/Goals\//,
    /^profit-tracker-api\/routes\/goals\.js$/, /^profit-tracker-api\/services\/goalProgress/] },
  { name: 'To-Do & reminders', pages: ['/todos', '/'], money: false, files: [
    /^profit-tracker-app\/src\/pages\/Todos\.jsx$/, /^profit-tracker-app\/src\/components\/(Todos|Reminders)\//,
    /^profit-tracker-api\/routes\/(todos|reminders|push)\.js$/,
    /^profit-tracker-api\/services\/(todos|reminders|notificationRun|push|taxDeadlines)/] },
  { name: 'Calendar', pages: ['/calendar'], money: false, files: [
    /^profit-tracker-app\/src\/pages\/Calendar\.jsx$/, /^profit-tracker-app\/src\/components\/Calendar\//,
    /^profit-tracker-api\/routes\/calendarEvents\.js$/, /^profit-tracker-api\/services\/calendarFeed/] },
  { name: 'Settings', pages: ['/settings'], money: false, files: [
    /^profit-tracker-app\/src\/pages\/Settings\.jsx$/, /^profit-tracker-app\/src\/components\/Settings\//,
    /^profit-tracker-api\/routes\/(apiKeys|preferences|dataReset|invites|errorReports|discordInteractions)\.js$/,
    /^profit-tracker-api\/services\/(apiKeys|dataReset|errorReports)/] },
  { name: 'Guide & report issue', pages: ['/guide', '/report-issue'], money: false, files: [
    /^profit-tracker-app\/src\/pages\/(Guide|ReportIssue)\.jsx$/] },
]

// Pages that show money totals: any money change re-checks these too.
const TOTALS_PAGES = ['/', '/cashflow', '/analytics']

// Code every page depends on: a change here means check everything.
const SHARED = [
  [/^profit-tracker-app\/src\/(App\.(jsx|css)|main\.jsx|index\.css|monitoring\.js)$/, 'app shell or global styles'],
  [/^profit-tracker-app\/src\/(context|services|config|styles|assets)\//, 'shared app code (context, config, styles)'],
  [/^profit-tracker-app\/src\/components\/(Layout|layout|UI|Auth|Tutorial|Landing)\//, 'layout, shared UI or sign-in'],
  [/^profit-tracker-app\/src\/components\/(ErrorBoundary|PageLoader|VersionHistoryModal)/, 'shared app components'],
  [/^profit-tracker-app\/src\/pages\/(Login|Landing|lazyPages)/, 'sign-in or page loading'],
  [/^profit-tracker-app\/(package(-lock)?\.json|vite\.config\.js|index\.html|public\/|netlify\.toml)/, 'app build or packages'],
  [/^profit-tracker-api\/(index\.js|prisma\.js|monitoring\.js|package(-lock)?\.json|middleware\/|validation\/)/, 'API core, packages or validation'],
  [/^profit-tracker-api\/services\/(money|decimal[A-Z]|ownership|firebase|passwords|authDiagnostics)/, 'shared money math or sign-in'],
  [/^profit-tracker-app\/src\/(hooks\/(useApi|useMatchMedia|useModalKeyboard)|utils\/(money|formHelpers|undoToast))\.js$/, 'app helper used by most pages'],
  [/^profit-tracker-api\/routes\/firebaseAuth\.js$/, 'sign-in'],
  [/^shared\//, 'code shared by the app and API'],
]

// Not part of what users run: never triggers a check by itself.
const IGNORED = [
  /\.(test|spec)\.(m?js|jsx|cjs)$/, /\.e2e\.js$/, /(^|\/)test\//, /(^|\/)e2e\//, /^qa\//, /^notes\//, /^docs?\//,
  /\.md$/, /^TASKS\.md$/, /^\.gitignore$/, /^\.claude\//, /^\.impeccable\//,
  /^profit-tracker-app\/src\/data\/changelog\.js$/,
  /^profit-tracker-app\/(card-playground|goals-playground|calendar-gallery)\//,
  /^profit-tracker-app\/(eslint\.config\.js|playwright(\.realcopy)?\.config\.js)$/,
  /^profit-tracker-api\/(scripts\/|vitest\.config\.mjs|\.env\.example$)/,
  /^FuturePlans\.txt$/, /^PRODUCT\.md$/,
]

const git = (...a) => execFileSync('git', a, { cwd: repoRoot, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
const changed = git('diff', '--name-only', `${base}...${head}`).split(/\r?\n/).filter(Boolean)

// Helpers used by one or two areas (hooks/utils in the app, services in the
// API) count for the areas whose files import them. One used by this many
// areas or more is treated as shared code.
const SHARED_IF_AREAS = 5
const isTest = (f) => IGNORED.slice(0, 5).some((re) => re.test(f))
function importers(file) {
  const name = path.basename(file).replace(/\.(m?js|jsx|cjs)$/, '')
  const scope = file.startsWith(APP) ? ['profit-tracker-app/src'] : [`${API}routes`, `${API}services`, `${API}index.js`]
  let out = ''
  try {
    out = git('grep', '-l', '-E', `(from|require\\()\\s*['"][^'"]*/${name}(\\.m?js|\\.jsx)?['"]`, head, '--', ...scope)
  } catch { return [] } // git grep exits 1 when nothing matches
  return out.split(/\r?\n/).filter(Boolean).map((l) => l.slice(head.length + 1)).filter((f) => f !== file && !isTest(f))
}
const directArea = (file) => AREAS.filter((a) => a.files.some((re) => re.test(file)))
const directShared = (file) => SHARED.find(([re]) => re.test(file))
// Follow importers up to three steps until files land in areas (or shared code).
function areasThroughImporters(file) {
  const found = new Set()
  let viaShared = null
  let frontier = [file]
  const seen = new Set(frontier)
  for (let depth = 0; depth < 3 && frontier.length; depth++) {
    const next = []
    for (const f of frontier) {
      for (const imp of importers(f)) {
        if (seen.has(imp)) continue
        seen.add(imp)
        const hits = directArea(imp)
        if (hits.length) hits.forEach((a) => found.add(a))
        else if (/(components\/(Layout|layout|UI)\/|src\/App\.jsx|index\.js$)/.test(imp)) viaShared = imp
        else next.push(imp)
      }
    }
    frontier = next
  }
  return { areas: [...found], viaShared }
}
// package.json changes that only add tools (devDependencies, scripts) don't
// change what users run; a lockfile changes with them.
function onlyToolingChanged(pkgFile) {
  try {
    const before = JSON.parse(git('show', `${base}:${pkgFile}`))
    const after = JSON.parse(git('show', `${head}:${pkgFile}`))
    return JSON.stringify(before.dependencies ?? {}) === JSON.stringify(after.dependencies ?? {})
  } catch { return false }
}
// useApi.js holds every data hook and changes in most batches. Instead of
// "everything", find the hooks whose code changed and the files that use them.
// Returns null when that can't be worked out (then it counts as shared).
function areasForChangedHooks(file) {
  const diff = git('diff', '-U0', `${base}...${head}`, '--', file)
  const names = new Set()
  for (const line of diff.split(/\r?\n/)) {
    const m = line.match(/^(?:@@.*@@|[+-]).*export\s+(?:const|function)\s+(\w+)/)
    if (m) names.add(m[1])
  }
  // Changed lines inside a hook show its name only in the hunk header; check
  // that every hunk was attributed to a hook.
  const hunks = diff.split(/\r?\n/).filter((l) => l.startsWith('@@'))
  const attributed = hunks.filter((h) => /export\s+(?:const|function)\s+\w+/.test(h)).length
  const addedHooks = diff.split(/\r?\n/).filter((l) => /^\+.*export\s+(?:const|function)\s+\w+/.test(l)).length
  if (!names.size || attributed + addedHooks < hunks.length) return null
  const found = new Set()
  for (const name of names) {
    let out = ''
    try { out = git('grep', '-l', '-w', name, head, '--', 'profit-tracker-app/src') } catch { continue }
    for (const f of out.split(/\r?\n/).filter(Boolean).map((l) => l.slice(head.length + 1))) {
      if (f === file || isTest(f)) continue
      if (/components\/(Layout|layout|UI)\//.test(f)) return null
      directArea(f).forEach((a) => found.add(a))
    }
  }
  return { areas: [...found], hooks: [...names] }
}

const toolingOnly = new Set(['profit-tracker-app', 'profit-tracker-api']
  .filter((dir) => changed.includes(`${dir}/package.json`) && onlyToolingChanged(`${dir}/package.json`)))

const areas = new Map()
const shared = []
const unknown = []
const ignored = []
const migrations = []
const addArea = (area, file) => {
  if (!areas.has(area.name)) areas.set(area.name, { ...area, changedFiles: [] })
  areas.get(area.name).changedFiles.push(file)
}
for (const file of changed) {
  if (IGNORED.some((re) => re.test(file))) { ignored.push(file); continue }
  // Database changes: the release check rehearses them on the QA copy; the
  // pages to check come from the code that changed with them.
  if (/^profit-tracker-api\/prisma\/(migrations\/|schema\.prisma$)/.test(file)) { migrations.push(file); continue }
  if (/^profit-tracker-(app|api)\/package(-lock)?\.json$/.test(file) && toolingOnly.has(file.split('/')[0])) { ignored.push(file); continue }
  const hits = directArea(file)
  if (hits.length) { hits.forEach((a) => addArea(a, file)); continue }
  if (file === `${APP}hooks/useApi.js`) {
    const byHook = areasForChangedHooks(file)
    if (byHook && byHook.areas.length < SHARED_IF_AREAS) {
      byHook.areas.forEach((a) => addArea(a, `${file} (${byHook.hooks.join(', ')})`))
      if (!byHook.areas.length) ignored.push(file)
      continue
    }
    shared.push({ file, why: byHook ? `changed hooks used by ${byHook.areas.length} areas` : 'changes outside one data hook' })
    continue
  }
  const sharedHit = directShared(file)
  if (sharedHit) { shared.push({ file, why: sharedHit[1] }); continue }
  const helper = /^profit-tracker-app\/src\/(hooks|utils)\/|^profit-tracker-api\/services\//.test(file)
  if (helper || !sharedHit) {
    // Helpers (and files no rule names) count for the areas that import them.
    const traced = areasThroughImporters(file)
    if (traced.viaShared) { shared.push({ file, why: `used by shared code (${traced.viaShared})` }); continue }
    if (traced.areas.length >= SHARED_IF_AREAS) { shared.push({ file, why: `used by ${traced.areas.length} areas` }); continue }
    if (traced.areas.length) { traced.areas.forEach((a) => addArea(a, file)); continue }
    if (helper) { ignored.push(file); continue } // imported by nothing users run
  }
  if (sharedHit) { shared.push({ file, why: sharedHit[1] }); continue }
  unknown.push(file)
}

const everything = shared.length > 0 || unknown.length > 0
const touched = [...areas.values()]
const moneyAreas = touched.filter((a) => a.money).map((a) => a.name)
const migrationNames = [...new Set(migrations.map((f) => (f.endsWith('schema.prisma') ? 'schema.prisma' : f.split('/')[3])))]
const pages = everything
  ? 'all'
  : [...new Set([...touched.flatMap((a) => a.pages), ...(moneyAreas.length ? TOTALS_PAGES : [])])]

// Suggested level; the agent explains it to the person, who decides.
let recommendation = 'light'
if (everything || moneyAreas.length || migrationNames.length) recommendation = 'full'
else if (!touched.length) recommendation = 'skip'

const result = {
  base, head, changedFiles: changed.length, everything, recommendation,
  areas: touched.map((a) => ({ name: a.name, money: a.money, pages: a.pages, files: a.changedFiles })),
  moneyAreas, migrations: migrationNames, shared, unknown, ignoredFiles: ignored.length, pages,
}

if (args.includes('--json')) {
  console.log(JSON.stringify(result, null, 2))
} else {
  console.log(`Changes ${base}...${head}: ${changed.length} file(s)`)
  if (!changed.length) console.log('Nothing changed.')
  for (const a of result.areas) console.log(`  ${a.money ? '$' : ' '} ${a.name} (${a.files.length} file(s))`)
  if (migrationNames.length) console.log(`  Database changes: ${migrationNames.join(', ')}`)
  for (const s of shared.slice(0, 8)) console.log(`  ! shared: ${s.file} (${s.why})`)
  if (shared.length > 8) console.log(`  ! ...and ${shared.length - 8} more shared file(s)`)
  for (const f of unknown.slice(0, 8)) console.log(`  ? not mapped to an area: ${f}`)
  if (ignored.length) console.log(`  (${ignored.length} test/doc/tooling file(s) ignored)`)
  console.log(`Pages to check: ${pages === 'all' ? 'ALL (shared or unmapped code changed)' : pages.join(' ') || 'none'}`)
  console.log(`Suggested check: ${recommendation.toUpperCase()}`)
}

// Optional: run the Playwright page checks for just these pages.
const e2e = opt('--e2e', null)
if (e2e) {
  if (pages !== 'all' && !pages.length) { console.log('No pages to check.'); process.exit(0) }
  const appDir = path.join(repoRoot, 'profit-tracker-app')
  const cli = path.join(appDir, 'node_modules', '@playwright', 'test', 'cli.js')
  const config = e2e === 'real' ? 'playwright.realcopy.config.js' : 'playwright.config.js'
  const env = { ...process.env }
  if (pages === 'all') delete env.E2E_PAGES
  else env.E2E_PAGES = pages.join(',')
  const run = spawnSync(process.execPath, [cli, 'test', '--config', config], { cwd: appDir, env, stdio: 'inherit' })
  process.exit(run.status ?? 1)
}
