// Money flows: buy, sell (one item and several as one sale), get paid and
// refund, then check every total moves by exactly the right amount and the
// pages that show the same money agree with each other.
//
// Runs on the QA fixture (npm run e2e) and on the QA copy of the real database
// (npm run e2e:real); it measures changes, so existing data doesn't matter.
// It adds records: on the QA copy, `node qa/realcopy/serve.mjs --reset` undoes them.
// Actions go through the same API calls the app's forms use.
import { test, expect } from '@playwright/test'
import { REALCOPY_APP, REALCOPY_API } from './config.js'

// One size is enough: this checks numbers, not layout.
// (Playwright requires the first argument to be a destructuring pattern.)
// eslint-disable-next-line no-empty-pattern
test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== 'laptop-1280', 'money flows run once, at laptop size')
})
test.describe.configure({ mode: 'serial' })

const today = new Date().toISOString().slice(0, 10) // the API counts days in UTC
const tag = `QA flow ${Date.now().toString(36)}`
const money = (n) => Number(Number(n).toFixed(2))

let api // { call, snapshot }
let card, vendor, marketplace
let itemA, itemB, singleSale

async function makeApi(playwright, baseURL) {
  const realCopy = baseURL === REALCOPY_APP
  const ctx = await playwright.request.newContext({
    baseURL: realCopy ? REALCOPY_API : baseURL,
    storageState: realCopy ? './test-results/realcopy-session.json' : undefined,
    // The API's CSRF check: the app's origin plus its request header.
    extraHTTPHeaders: { Origin: realCopy ? REALCOPY_APP : baseURL, 'X-Requested-With': 'XMLHttpRequest' },
  })
  const call = async (method, path, data) => {
    const res = await ctx.fetch(path, { method, data })
    const text = await res.text()
    if (!res.ok()) throw new Error(`${method} ${path} -> ${res.status()} ${text.slice(0, 300)}`)
    return text ? JSON.parse(text) : null
  }
  // The totals the Dashboard and Cash Flow pages show.
  // Unpaid sales: Cash Flow may split them into "owed" (delivered, waiting for
  // the payout) and "on the way" (not delivered yet). Older versions have no
  // split (everything unpaid is "owed"), so the checks use the two together.
  const snapshot = async () => {
    const d = (await call('GET', '/api/analytics/dashboard?date=All%20Time')).stats
    const c = await call('GET', '/api/analytics/cashflow')
    return {
      totalCost: d.totalCost, soldCost: d.soldCost, revenue: d.totalRevenue, profit: d.profit,
      stockValue: d.inventoryValue, stockQty: d.inventoryQty, unitsSold: d.unitsSold,
      owedAll: Number(c.summary.owedTotal) + Number(c.summary.onTheWay ?? 0),
      owedAllCount: Number(c.summary.owedCount) + Number(c.summary.onTheWayCount ?? 0),
      inStock: c.summary.inStock, putIn: c.map.putIn, unpaid: c.map.unpaid, paidBack: c.map.paidBack,
    }
  }
  return { ctx, call, snapshot }
}

function delta(before, after) {
  return Object.fromEntries(Object.keys(before).map((k) => [k, money(after[k] - before[k])]))
}

// What each change should do to every total (anything not listed: no change).
function expectChange(before, after, expected) {
  const got = delta(before, after)
  const want = Object.fromEntries(Object.keys(got).map((k) => [k, money(expected[k] ?? 0)]))
  expect(got).toEqual(want)
}

// The same money shown on different pages must match.
function expectPagesAgree(s) {
  expect(money(s.stockValue), 'Dashboard stock value = Cash Flow "in stock"').toBe(money(s.inStock))
  expect(money(s.owedAll), 'Cash Flow owed (+ on the way) = money map "unpaid"').toBe(money(s.unpaid))
  expect(money(s.totalCost), 'Dashboard total cost = money map "put in"').toBe(money(s.putIn))
}

test.beforeAll(async ({ playwright }, testInfo) => {
  if (testInfo.project.name !== 'laptop-1280') return
  api = await makeApi(playwright, testInfo.project.use.baseURL)
  const platforms = await api.call('GET', '/api/platforms')
  vendor = platforms.find((p) => p.type === 'Vendor')
  marketplace = platforms.find((p) => p.type === 'Marketplace')
  card = (await api.call('GET', '/api/payment-methods'))[0]
  expect(vendor && marketplace && card, 'needs a store, a marketplace and a card').toBeTruthy()
})
test.afterAll(async () => { await api?.ctx.dispose() })

// Profit counts the card's cashback on what the sold units cost.
const cashbackOn = (cost) => (cost * Number(card.default_cashback_rate || 0)) / 100

test('totals agree across pages before anything changes', async () => {
  expectPagesAgree(await api.snapshot())
})

test('buying 3 at $40 adds $120 of stock and no profit', async () => {
  const before = await api.snapshot()
  itemA = await api.call('POST', '/api/inventory', {
    product_name: `${tag} A`, vendor_id: vendor.id, payment_method_id: card.id,
    purchase_date: today, unit_purchase_cost: 40, qty_purchased: 3,
  })
  const after = await api.snapshot()
  expectChange(before, after, { totalCost: 120, stockValue: 120, stockQty: 3, inStock: 120, putIn: 120 })
  expectPagesAgree(after)
})

test('selling 1 at $70 with a $7 fee moves $63 to unpaid and $40 out of stock', async () => {
  const before = await api.snapshot()
  singleSale = await api.call('POST', '/api/sales', {
    inventory_id: itemA.id, platform_id: marketplace.id, quantity: 1, unit_price: 70, commission_fee: 7, sale_date: today,
  })
  const after = await api.snapshot()
  expectChange(before, after, {
    revenue: 63, soldCost: 40, profit: 63 - 40 + cashbackOn(40), unitsSold: 1,
    stockValue: -40, stockQty: -1, inStock: -40, owedAll: 63, owedAllCount: 1, unpaid: 63,
  })
  expectPagesAgree(after)
})

test('a sale of two items counts as one unpaid sale with both amounts', async () => {
  itemB = await api.call('POST', '/api/inventory', {
    product_name: `${tag} B`, vendor_id: vendor.id, payment_method_id: card.id,
    purchase_date: today, unit_purchase_cost: 25, qty_purchased: 1,
  })
  const before = await api.snapshot()
  await api.call('POST', '/api/sales/batch', { items: [
    { inventory_id: itemA.id, platform_id: marketplace.id, quantity: 1, unit_price: 60, sale_date: today },
    { inventory_id: itemB.id, platform_id: marketplace.id, quantity: 1, unit_price: 50, sale_date: today },
  ] })
  const after = await api.snapshot()
  expectChange(before, after, {
    revenue: 110, soldCost: 65, profit: 110 - 65 + cashbackOn(65), unitsSold: 2,
    stockValue: -65, stockQty: -2, inStock: -65, owedAll: 110, owedAllCount: 1, unpaid: 110,
  })
  expectPagesAgree(after)
})

test('getting paid $63 moves it from unpaid to "paid back" and leaves profit alone', async () => {
  const saleId = singleSale.id ?? singleSale.sale?.id
  await api.call('POST', `/api/sales/${saleId}/actions/add_outbound_tracking`, { tracking_number: `QA${Date.now()}` })
  const before = await api.snapshot()
  await api.call('POST', `/api/sales/${saleId}/actions/mark_paid`, { paid_at: today, paid_amount: 63 })
  const after = await api.snapshot()
  expectChange(before, after, { owedAll: -63, owedAllCount: -1, unpaid: -63, paidBack: 63 })
  expectPagesAgree(after)
})

// Refunded the same day the payout was recorded: the payout amount already had
// it taken out, so "paid back" doesn't drop a second time (cashFlow.js).
test('a $20 refund to the buyer on the payout day takes $20 off revenue and profit, not paid back again', async () => {
  const saleId = singleSale.id ?? singleSale.sale?.id
  const before = await api.snapshot()
  await api.call('POST', '/api/refunds', { sale_id: saleId, amount: 20, quantity: 0, date: today, note: 'QA flow refund' })
  const after = await api.snapshot()
  expectChange(before, after, { revenue: -20, profit: -20 })
  expectPagesAgree(after)
})

test('Cash Flow and Inventory pages show the new numbers', async ({ page }) => {
  const s = await api.snapshot()
  const usd = (n) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(n)

  await page.goto('/cashflow')
  await expect(page.locator('#main-content'), 'Cash Flow shows the unpaid total').toContainText(usd(s.unpaid))

  await page.goto('/inventory')
  await expect(page.locator('#main-content'), 'the bought item is listed').toContainText(`${tag} A`)
})
