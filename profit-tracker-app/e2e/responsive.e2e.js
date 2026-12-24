// Automated part of AGENTS.md "Mobile and responsive checks".
// Every page is opened at each size in playwright.config.js (375px and 320px
// phones in dark and light, 768px tablet, 1280px laptop). Each check fails if
// the page scrolls sideways or throws an error, and saves a screenshot to the
// HTML report so the layout can be looked at (npm run e2e:report).
//
// This does not replace looking at the screenshots, or opening the changed
// dialogs and menus: it catches the mechanical problems automatically.
import { test, expect } from '@playwright/test'
import { openPage, findSidewaysScroll, isPhone } from './helpers.js'
import { REALCOPY_APP } from './config.js'

// Keep in step with the routes in src/App.jsx.
const PAGES = [
  ['/', 'Dashboard'],
  ['/add-transaction', 'Add Transaction'],
  ['/add-sale', 'Record Sale'],
  ['/transactions', 'Transactions'],
  ['/inventory', 'Inventory'],
  ['/shipping', 'Shipping'],
  ['/statuses', 'Statuses'],
  ['/expenses', 'Expenses'],
  ['/schedule-c', 'Schedule C'],
  ['/receipts', 'Receipts'],
  ['/invoices', 'Invoices'],
  ['/analytics', 'Analytics'],
  ['/cashflow', 'Cash Flow'],
  ['/creditcard', 'Credit Cards'],
  ['/settings', 'Settings'],
  ['/activity', 'Activity'],
  ['/automation', 'Automation'],
  ['/todos', 'To-Do'],
  ['/tax-exempt', 'Tax Exempt'],
  ['/guide', 'Guide'],
  ['/report-issue', 'Report Issue'],
  ['/goals', 'Goals'],
  ['/calendar', 'Calendar'],
  ['/friends', 'Friends'],
  ['/friends?tab=feed', 'Friends'],
  ['/friends?tab=board', 'Friends'],
  ['/friends/maya', 'Maya Chen'],
  ['/cashout', 'Cashout'],
]

// E2E_PAGES (set by qa/changed-areas.mjs --e2e) limits the run to the pages a
// push changed, e.g. "/,/cashflow". Unset = every page.
const only = process.env.E2E_PAGES ? new Set(process.env.E2E_PAGES.split(',')) : null
const pagesToCheck = only ? PAGES.filter(([path]) => only.has(path)) : PAGES

for (const [path, title] of pagesToCheck) {
  test(`${title} (${path}) fits the screen`, async ({ page }, testInfo) => {
    test.skip(path === '/friends/maya' && testInfo.project.use.baseURL === REALCOPY_APP, 'Maya is only on the fixture site')
    const { errors, serverErrors, consoleErrors } = await openPage(page, path)

    await testInfo.attach('screen', {
      body: await page.screenshot(),
      contentType: 'image/png',
    })

    expect(await findSidewaysScroll(page), 'nothing should scroll sideways').toEqual([])
    expect(errors, 'no uncaught errors').toEqual([])
    expect(serverErrors, 'no API answers of 500 or more').toEqual([])
    expect(consoleErrors, 'no console errors').toEqual([])
  })
}

test('More menu opens inside the screen and closes again', async ({ page }, testInfo) => {
  test.skip(!isPhone(testInfo), 'phone sizes use the bottom bar; the sidebar is always shown from 1024px')
  await openPage(page, '/')

  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: /^More/ }).click()
  const close = page.getByRole('button', { name: 'Close menu' })
  // The drawer slides in, so wait until all of it is on screen (this also
  // fails if part of the menu never fits).
  const drawerEl = page.locator('aside', { has: close })
  await expect(drawerEl).toBeInViewport({ ratio: 1 })

  const viewport = page.viewportSize()
  const drawer = await drawerEl.boundingBox()
  expect(drawer.x, 'menu starts at the left edge').toBeGreaterThanOrEqual(0)
  expect(drawer.x + drawer.width, 'menu fits inside the screen').toBeLessThanOrEqual(viewport.width)
  const box = await close.boundingBox()
  expect(box.height, 'close button tall enough to tap').toBeGreaterThanOrEqual(44)
  await testInfo.attach('menu open', { body: await page.screenshot(), contentType: 'image/png' })

  // Closed, the drawer slides off the left edge (it stays in the page, inert).
  await close.click()
  await expect(close).not.toBeInViewport()
})
