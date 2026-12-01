// Shared helpers for the Playwright checks.

/** Phone-size projects (touch on, under the 1024px bottom-nav breakpoint). */
export const isPhone = (testInfo) => testInfo.project.name.startsWith('phone-')

/**
 * Opens a page on the fixture site and waits until it has settled:
 * the app shell is up, data requests are done and fonts are in.
 * Collects uncaught page errors so a test can assert there were none.
 */
export async function openPage(page, path) {
  const errors = []
  page.on('pageerror', (err) => errors.push(err.message))
  await page.goto(path)
  await page.locator('#main-content').waitFor()
  // With real data some pages keep polling and never go fully quiet, so wait
  // for a quiet network only up to a limit, then for any loading text to clear.
  await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => {})
  await page.getByText(/^Loading…?$/).first().waitFor({ state: 'hidden', timeout: 8_000 }).catch(() => {})
  await page.evaluate(() => document.fonts.ready)
  return { errors }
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
    for (const el of main ? main.querySelectorAll('*') : []) {
      if (el.closest('[role="dialog"]')) continue
      const style = getComputedStyle(el)
      if (!/(auto|scroll)/.test(style.overflowY)) continue
      // Only page-level scroll areas, not small lists or pickers.
      if (el.clientHeight < window.innerHeight * 0.4) continue
      if (el.scrollWidth > el.clientWidth + 1) {
        problems.push(`${name(el)} is ${el.scrollWidth}px wide in ${el.clientWidth}px`)
      }
    }
    return problems
  })
}
