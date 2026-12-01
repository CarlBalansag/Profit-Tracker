// Shared helpers for the Playwright checks.

/** Phone-size projects (touch on, under the 1024px bottom-nav breakpoint). */
export const isPhone = (testInfo) => testInfo.project.name.startsWith('phone-')

/**
 * Opens a page on the fixture site and waits until it has settled:
 * the app shell is up, data requests are done and fonts are in.
 * Collects what went wrong while it loaded so a test can assert there was nothing:
 * - errors: uncaught page errors (crashes);
 * - serverErrors: API answers of 500 or more (a section can look empty but fine);
 * - consoleErrors: console.error messages, minus known harmless noise.
 */
export async function openPage(page, path) {
  const { errors, serverErrors, consoleErrors } = watchPage(page)
  await page.goto(path)
  await page.locator('#main-content').waitFor()
  // With real data some pages keep polling and never go fully quiet, so wait
  // for a quiet network only up to a limit, then for any loading text to clear.
  await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => {})
  await page.getByText(/^Loading…?$/).first().waitFor({ state: 'hidden', timeout: 8_000 }).catch(() => {})
  await page.evaluate(() => document.fonts.ready)
  return { errors, serverErrors, consoleErrors }
}

// Console messages that aren't problems in the app (dev-server chatter).
const HARMLESS_CONSOLE = [
  /Download the React DevTools/,
  /\[vite\]/,
]

/** Starts recording crashes, server errors and console errors on a page. */
export function watchPage(page) {
  const errors = []
  const serverErrors = []
  const consoleErrors = []
  page.on('pageerror', (err) => errors.push(err.message))
  page.on('response', (res) => {
    if (res.status() >= 500) {
      const url = new URL(res.url())
      serverErrors.push(`${res.status()} ${res.request().method()} ${url.pathname}`)
    }
  })
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return
    const text = msg.text()
    if (HARMLESS_CONSOLE.some((re) => re.test(text))) return
    consoleErrors.push(text.slice(0, 300))
  })
  return { errors, serverErrors, consoleErrors }
}

/**
 * AGENTS.md: "the page's scroll container's scrollWidth must equal its
 * clientWidth". Each page has its own scroll container inside #main-content,
 * so check the document plus every large scrolling area outside dialogs.
 * Returns a list of problems (empty when the page fits).
 */
export function findSidewaysScroll(page) {
  return page.evaluate(() => {
    const problems = []
    const name = (el) => {
      const id = el.id ? `#${el.id}` : ''
      const cls = typeof el.className === 'string' && el.className.trim()
        ? `.${el.className.trim().split(/\s+/).slice(0, 3).join('.')}`
        : ''
      return `<${el.tagName.toLowerCase()}${id}${cls}>`
    }
    const doc = document.scrollingElement
    if (doc.scrollWidth > doc.clientWidth + 1) {
      problems.push(`page is ${doc.scrollWidth}px wide in a ${doc.clientWidth}px screen`)
    }
    const main = document.querySelector('#main-content')
    const scrolls = (el) => /(auto|scroll)/.test(getComputedStyle(el).overflowY)
    for (const el of main ? main.querySelectorAll('*') : []) {
      if (el.closest('[role="dialog"]')) continue
      if (!scrolls(el)) continue
      // Only the page's own scroll area: the outermost one in the main column.
      // Scroll areas inside it (desktop tables, pickers) may scroll sideways
      // on purpose.
      let outer = true
      for (let p = el.parentElement; p && p !== main; p = p.parentElement) {
        if (scrolls(p)) { outer = false; break }
      }
      if (!outer || el.clientHeight < window.innerHeight * 0.4) continue
      if (el.scrollWidth > el.clientWidth + 1) {
        problems.push(`${name(el)} is ${el.scrollWidth}px wide in ${el.clientWidth}px`)
      }
    }
    return problems
  })
}
