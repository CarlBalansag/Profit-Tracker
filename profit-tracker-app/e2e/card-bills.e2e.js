// Credit Card page bills in a real browser: set a statement, pay part of it,
// pay the rest, undo, with every dialog inside the screen. Each size makes its
// own made-up card (they share one fixture site) and removes it at the end.
import { test, expect } from '@playwright/test'
import { openPage, findSidewaysScroll } from './helpers.js'
import { REALCOPY_APP, REALCOPY_API } from './config.js'

// To test-results/card-bills-shots/ too when CARD_SHOTS is set.
async function shot(page, testInfo, name) {
  const body = await page.screenshot()
  await testInfo.attach(name, { body, contentType: 'image/png' })
  if (process.env.CARD_SHOTS) {
    const fs = await import('node:fs')
    fs.mkdirSync('test-results/card-bills-shots', { recursive: true })
    fs.writeFileSync(`test-results/card-bills-shots/${testInfo.project.name}-${name}.png`, body)
  }
}

// The dialog's title, close button and Save are all inside the screen.
async function dialogFits(page) {
  const dialog = page.getByRole('dialog').last()
  const { width, height } = page.viewportSize()
  for (const part of [dialog, dialog.getByRole('heading').first(), dialog.getByRole('button', { name: 'Close' }), dialog.locator('button[type="submit"]')]) {
    const box = await part.boundingBox()
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.y).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(width + 1)
    expect(box.y + box.height).toBeLessThanOrEqual(height + 1)
  }
  expect(await dialog.evaluate((el) => [...el.querySelectorAll('*')].filter((x) => x.scrollWidth > x.clientWidth + 1 && /(auto|scroll)/.test(getComputedStyle(x).overflowX)).length)).toBe(0)
}

test('a card bill from statement to paid, and undo', async ({ page, playwright, baseURL }, testInfo) => {
  // On the QA copy the API is on its own port and checks the app's origin.
  const realCopy = baseURL === REALCOPY_APP
  const request = await playwright.request.newContext({
    baseURL: realCopy ? REALCOPY_API : baseURL,
    storageState: realCopy ? './test-results/realcopy-session.json' : undefined,
    extraHTTPHeaders: { Origin: baseURL, 'X-Requested-With': 'XMLHttpRequest' },
  })
  const now = new Date()
  const soon = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 3)
  const name = `Card ${testInfo.project.name}`
  const made = await request.post('/api/payment-methods', { data: { name, type: 'Credit', last4: '1005', due_day: soon.getDate(), statement_close_day: 29, default_cashback_rate: 1 } })
  expect(made.ok()).toBe(true)
  const { id } = await made.json()
  try {
    const { errors, serverErrors } = await openPage(page, '/creditcard')
    await page.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Tiles' }).click()
    // With many cards the last ones are behind "Show more cards".
    const more = page.getByRole('button', { name: /^Show more cards/ })
    if (await more.count()) await more.click()
    await page.getByRole('button', { name: new RegExp(`View details.*${name}`) }).click()
    const sheet = page.getByRole('dialog', { name })
    const bills = page.getByRole('region', { name: `${name} bills` })
    await expect(bills.getByText('Statement not set')).toBeVisible()

    await bills.getByRole('button', { name: 'Set statement' }).click()
    await dialogFits(page)
    await shot(page, testInfo, '1-statement')
    // Escape closes the form only, not the card under it.
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog', { name: 'Statement' })).toBeHidden()
    await expect(sheet).toBeVisible()
    await bills.getByRole('button', { name: 'Set statement' }).click()
    await page.getByLabel('Statement balance').fill('8250.35')
    await page.getByLabel(/Minimum due/).fill('82.50')
    await page.getByRole('dialog', { name: 'Statement' }).getByRole('button', { name: 'Save' }).click()
    await expect(bills.getByText('$0.00 paid · $8,250.35 left of $8,250.35')).toBeVisible()

    await bills.getByRole('button', { name: 'Record payment' }).click()
    const pay = page.getByRole('dialog', { name: 'Record payment' })
    await pay.getByLabel('Amount', { exact: true }).fill('3000')
    await pay.getByLabel('What it covered').selectOption('reselling')
    await pay.getByLabel(/Paid from/).fill('Made-up Bank')
    await dialogFits(page)
    await shot(page, testInfo, '2-payment')
    await pay.getByRole('button', { name: 'Record payment' }).click()
    await expect(bills.getByText('$3,000.00 paid · $5,250.35 left of $8,250.35')).toBeVisible()
    await expect(bills.getByText('Partial', { exact: true })).toBeVisible()

    await bills.getByRole('button', { name: 'Record payment' }).click()
    await page.getByRole('button', { name: 'Remaining due $5,250.35' }).click()
    await pay.getByRole('button', { name: 'Record payment' }).click()
    await expect(bills.getByText('$8,250.35 paid in full')).toBeVisible()
    await page.getByRole('button', { name: 'Undo' }).first().click()
    await expect(bills.getByText('$3,000.00 paid · $5,250.35 left of $8,250.35')).toBeVisible()
    await bills.getByRole('button', { name: '1 payment' }).click()
    await expect(bills.getByText('from Made-up Bank')).toBeVisible()
    await bills.scrollIntoViewIfNeeded()
    await shot(page, testInfo, '3-partial')
    // Every charge and payment behind the numbers, by cycle.
    await sheet.getByRole('button', { name: 'Every charge behind these numbers' }).click()
    const cycle = sheet.locator('.cc-ledger-cycle', { hasText: 'Made-up Bank' })
    await expect(cycle.getByText('$3,000.00', { exact: true })).toBeVisible()
    await cycle.scrollIntoViewIfNeeded()
    await shot(page, testInfo, '3b-ledger')
    expect(await findSidewaysScroll(page)).toEqual([])
    await sheet.getByRole('button', { name: 'Close' }).first().click()
    await page.locator('.cc-bills').scrollIntoViewIfNeeded()
    await shot(page, testInfo, '4-page')
    expect(await findSidewaysScroll(page)).toEqual([])

    // Short screens: phone landscape, and with the keyboard open.
    for (const size of [{ width: 780, height: 360 }, { width: 360, height: 430 }]) {
      await page.setViewportSize(size)
      await page.getByRole('button', { name: new RegExp(`View details.*${name}`) }).click()
      await bills.getByRole('button', { name: 'Edit statement' }).click()
      await dialogFits(page)
      await page.keyboard.press('Escape')
      await sheet.getByRole('button', { name: 'Close' }).first().click()
    }
    expect(errors).toEqual([])
    expect(serverErrors).toEqual([])
  } finally {
    await request.delete(`/api/payment-methods/${id}`)
    await request.dispose()
  }
})
