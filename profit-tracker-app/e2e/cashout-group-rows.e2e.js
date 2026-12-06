// Cashout deal cards with a row per buying group (time left, fill ring,
// payout) and store pills. The QA fixture site has no cashout connections, so
// the cashout API answers here are canned: one product on EB and Points4Days
// (Points4Days full), one EB-only product with a long name and many stores.
import { test, expect } from '@playwright/test'
import { openPage, findSidewaysScroll, isPhone } from './helpers.js'

const DAY = 24 * 60 * 60 * 1000
const inDays = (n) => new Date(Date.now() + n * DAY).toISOString()
const store = (name, host) => ({ name, url: `https://www.${host}/item` })

const eb = { id: 'conn-eb', provider: 'eb', displayName: 'ElectronicsBuyer', keyLast4: '1234', status: 'active', lastSyncedAt: new Date().toISOString() }
const p4d = { id: 'conn-p4d', provider: 'p4d', displayName: 'Points4Days', keyLast4: null, status: 'active', lastSyncedAt: new Date().toISOString() }

const ipad = (extra) => ({
  name: 'Apple 11-inch iPad Air (M4) Wi-Fi 128GB - Space Gray', retail: 599, status: 'active',
  items: [{ id: 'i1', name: 'iPad Air', upcs: ['195950823578'], purchaseLinks: [store('Amazon', 'amazon.com'), store('Best Buy', 'bestbuy.com'), store('Target', 'target.com')] }],
  ...extra,
})

const DEALS = {
  results: [
    {
      connection: eb, isStale: false, lastUpdated: new Date().toISOString(),
      deals: [
        ipad({ id: 'eb-1', payout: 601, dealUrl: 'https://electronicsbuyer.gg/app/deals', expiresAt: inDays(19), capacity: { pct: 45.6, committed: null, total: null, full: false, locked: false, userLimit: 52 }, available: true }),
        {
          id: 'eb-2', name: 'Sony PlayStation 5 Pro Console with an extra DualSense controller and a very long bundle name', payout: 640, retail: 699.99, status: 'active',
          dealUrl: 'https://electronicsbuyer.gg/app/deals', expiresAt: new Date(Date.now() + 5 * 60 * 60 * 1000).toISOString(),
          capacity: { pct: 88, committed: null, total: null, full: false, locked: false, userLimit: null }, available: true,
          items: [{ id: 'i2', name: 'PS5 Pro', upcs: ['711719024538'], purchaseLinks: [store('Amazon', 'amazon.com'), store('Best Buy', 'bestbuy.com'), store('Walmart', 'walmart.com'), store('Target', 'target.com'), store('GameStop', 'gamestop.com')] }],
        },
      ],
    },
    {
      connection: p4d, isStale: false, lastUpdated: new Date().toISOString(),
      deals: [ipad({ id: 'p4d-1', payout: 605, dealUrl: 'https://www.points4days.com/f/it@deals/x', expiresAt: inDays(14), capacity: { pct: 100, committed: null, total: 3000, full: true, locked: false, userLimit: null }, available: false })],
    },
  ],
}

// Screenshots also go to test-results/cashout-shots/ when CASHOUT_SHOTS is set,
// to look at after a run.
async function shot(page, testInfo, name, options = {}) {
  const body = await page.screenshot(options)
  await testInfo.attach(name, { body, contentType: 'image/png' })
  if (process.env.CASHOUT_SHOTS) {
    const fs = await import('node:fs')
    fs.mkdirSync('test-results/cashout-shots', { recursive: true })
    fs.writeFileSync(`test-results/cashout-shots/${testInfo.project.name}-${name}.png`, body)
  }
}

async function mockCashouts(page) {
  await page.route('**/api/cashouts/providers', (route) => route.fulfill({ json: [
    { id: 'eb', name: 'ElectronicsBuyer', credentialType: 'api_key', supportsCommits: true },
    { id: 'p4d', name: 'Points4Days', credentialType: 'login', supportsCommits: false },
  ] }))
  await page.route('**/api/cashouts/connections', (route) => route.fulfill({ json: [eb, p4d] }))
  await page.route('**/api/cashouts/deals*', (route) => route.fulfill({ json: DEALS }))
  await page.route('**/api/cashouts/commitments', (route) => route.fulfill({ json: [] }))
  await page.route('**/api/cashouts/deal-alerts', (route) => route.fulfill({ json: { deals: [] } }))
}

test('Cashout group rows fit, and the ring and rows work', async ({ page }, testInfo) => {
  await mockCashouts(page)
  const { errors } = await openPage(page, '/cashout')
  const phone = isPhone(testInfo)
  const wide = testInfo.project.name === 'laptop-1280'

  // Below 1280px the deals are cards; at 1280px a table.
  const scope = wide ? page.locator('tbody tr').first() : page.getByRole('article').filter({ hasText: 'iPad Air' })
  await expect(scope).toBeVisible()
  await expect(scope.getByRole('link', { name: 'Open on ElectronicsBuyer' })).toHaveAttribute('href', 'https://electronicsbuyer.gg/app/deals')
  await expect(scope.getByRole('link', { name: 'Open on Points4Days' })).toHaveAttribute('target', '_blank')
  await expect(scope.getByText('19d')).toBeVisible()

  await shot(page, testInfo, 'cards', { fullPage: true })
  expect(await findSidewaysScroll(page), 'nothing should scroll sideways').toEqual([])

  // Tapping the ring opens its details on screen and doesn't open a tab.
  const ring = scope.getByRole('button', { name: '45% taken' })
  if (phone) await ring.tap(); else await ring.click()
  const tip = page.getByRole('tooltip')
  await expect(tip).toContainText('Up to 52 per person')
  expect(page.context().pages()).toHaveLength(1)
  const box = await tip.boundingBox()
  const viewport = page.viewportSize()
  expect(box.x, 'popover starts on screen').toBeGreaterThanOrEqual(0)
  expect(box.x + box.width, 'popover ends on screen').toBeLessThanOrEqual(viewport.width)
  await shot(page, testInfo, 'ring')
  await page.keyboard.press('Escape')
  await expect(tip).toBeHidden()

  // Touch targets: group rows, ring and store pills reach 44px on phones.
  if (phone) {
    const rowLink = await scope.getByRole('link', { name: 'Open on ElectronicsBuyer' }).boundingBox()
    expect(rowLink.height).toBeGreaterThanOrEqual(44)
    // The shared touch rule in index.css adds an invisible 8px hit zone
    // around labelled icon buttons, so the ring's target is its box + 16px.
    const ringBox = await ring.boundingBox()
    const hitZone = await ring.evaluate((el) => getComputedStyle(el, '::after').inset)
    expect(hitZone).toBe('-8px')
    expect(ringBox.height + 16).toBeGreaterThanOrEqual(44)
    // Store pills get the same 8px above and below.
    const pill = scope.getByRole('link', { name: 'Buy at Amazon' })
    const pillBox = await pill.boundingBox()
    const pillZone = await pill.evaluate((el) => getComputedStyle(el, '::after').top)
    expect(pillBox.height - 2 * parseFloat(pillZone)).toBeGreaterThanOrEqual(44)
  }

  // Log Purchase starts on the open group and marks the full one.
  await scope.getByRole('button', { name: 'Log Purchase' }).click()
  const picker = page.getByLabel('Cashout', { exact: true })
  await expect(picker).toHaveValue('0')
  await expect(picker.locator('option').nth(1)).toHaveText(/Not taking units/)
  await shot(page, testInfo, 'log-purchase')

  expect(errors, 'no uncaught errors').toEqual([])
})
