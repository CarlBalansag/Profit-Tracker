// After a push to main: checks the LIVE site is healthy. Read-only: it only
// loads public pages and answers; it never signs in, types, clicks or saves.
//
//   node qa/live-check.mjs                  expect the newest What's New version
//   node qa/live-check.mjs --wait 15        keep checking up to 15 min while it deploys
//   node qa/live-check.mjs --expect-version 1.65
//
// Checks: the site loads and serves the expected version; the API's /health
// says ok and sign-in-protected answers are 401 (not a server error); the
// public pages (sign-in, welcome) load on a phone and a laptop with no crash,
// console error or server error.
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const opt = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback)
const SITE = opt('--site', 'https://profittracker.carltechs.com').replace(/\/$/, '')
const API = opt('--api', 'https://api.profittracker.carltechs.com').replace(/\/$/, '')
const waitMinutes = Number(opt('--wait', 0))

// The newest What's New entry in this checkout is what the live site should show.
const changelog = fs.readFileSync(path.join(repoRoot, 'profit-tracker-app/src/data/changelog.js'), 'utf8')
const expectedVersion = opt('--expect-version', changelog.match(/version:\s*'([^']+)'/)?.[1])

const results = []
const pass = (name, detail = '') => results.push({ ok: true, name, detail })
const fail = (name, detail = '') => results.push({ ok: false, name, detail })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function liveVersion() {
  const html = await (await fetch(`${SITE}/`, { cache: 'no-store' })).text()
  // The version tag the build adds (profit-tracker-app/vite.config.js).
  const tagged = html.match(/<meta name="app-version" content="([^"]+)"/)?.[1]
  if (tagged) return tagged
  // Releases up to 1.72 had no tag: read it from the main code file.
  const entry = html.match(/src="(\/assets\/index-[^"]+\.js)"/)?.[1]
  if (!entry) return null
  const js = await (await fetch(`${SITE}${entry}`)).text()
  // The What's New list (newest first): {version:"1.64",date:"2026-11-30",...}.
  // A plain version:"..." would also match libraries (React's own version).
  return js.match(/\{version:"([^"]+)",date:"\d{4}-\d{2}-\d{2}"/)?.[1] ?? null
}

// 1. The site is up and serving this release (waiting for the deploy if asked).
const deadline = Date.now() + waitMinutes * 60_000
let version = null
for (;;) {
  try { version = await liveVersion() } catch (err) { version = null; console.log(`  site not answering yet: ${err.message}`) }
  if (version === expectedVersion || Date.now() >= deadline) break
  console.log(`  live site shows ${version ?? 'nothing'}, waiting for ${expectedVersion}...`)
  await sleep(20_000)
}
if (version === expectedVersion) pass('Site serves the new version', version)
else fail('Site serves the new version', `live shows ${version ?? 'nothing'}, expected ${expectedVersion}`)

// 2. The API is up.
try {
  const res = await fetch(`${API}/health`)
  const body = await res.json().catch(() => ({}))
  if (res.ok && body.status === 'ok') pass('API /health', 'ok')
  else fail('API /health', `${res.status} ${JSON.stringify(body).slice(0, 120)}`)
} catch (err) { fail('API /health', err.message) }
try {
  const res = await fetch(`${API}/auth/me`)
  if (res.status === 401) pass('API sign-in check answers', '401 when signed out, as expected')
  else fail('API sign-in check answers', `got ${res.status}, expected 401`)
} catch (err) { fail('API sign-in check answers', err.message) }

// 3. Public pages load cleanly in a real browser (phone and laptop).
const requireApp = createRequire(path.join(repoRoot, 'profit-tracker-app/package.json'))
const { chromium, devices } = requireApp('@playwright/test')
const browser = await chromium.launch()
try {
  const sizes = [
    ['phone', { ...devices['Pixel 7'], viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true }],
    ['laptop', { viewport: { width: 1280, height: 800 } }],
  ]
  for (const [sizeName, contextOptions] of sizes) {
    const context = await browser.newContext(contextOptions)
    for (const pagePath of ['/login', '/welcome']) {
      const page = await context.newPage()
      const problems = []
      page.on('pageerror', (e) => problems.push(`crash: ${e.message}`))
      page.on('console', (m) => {
        if (m.type() !== 'error') return
        // Signed out, the app asks the API who is signed in and gets 401: expected.
        if (/status of 401/.test(m.text())) return
        problems.push(`console: ${m.text().slice(0, 160)}`)
      })
      page.on('response', (r) => { if (r.status() >= 500) problems.push(`${r.status()} ${new URL(r.url()).pathname}`) })
      try {
        const res = await page.goto(`${SITE}${pagePath}`, { waitUntil: 'load', timeout: 30_000 })
        await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => {})
        const wide = await page.evaluate(() => document.scrollingElement.scrollWidth > document.scrollingElement.clientWidth + 1)
        if (!res || res.status() >= 400) problems.push(`page answered ${res?.status()}`)
        if (wide) problems.push('page scrolls sideways')
      } catch (err) { problems.push(err.message.split('\n')[0]) }
      if (problems.length) fail(`${pagePath} on ${sizeName}`, problems.join('; '))
      else pass(`${pagePath} on ${sizeName}`, 'loads cleanly')
      await page.close()
    }
    await context.close()
  }
} finally {
  await browser.close()
}

console.log(`\nLive check of ${SITE} (expecting ${expectedVersion})`)
for (const r of results) console.log(`  ${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? ` - ${r.detail}` : ''}`)
const failed = results.filter((r) => !r.ok).length
console.log(failed ? `\n${failed} check(s) failed.` : '\nAll live checks passed.')
process.exit(failed ? 1 : 0)
