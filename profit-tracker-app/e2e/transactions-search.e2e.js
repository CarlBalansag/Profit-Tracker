// The Transactions search box finds rows by any detail (tracking #, order #…),
// so it has to stay wide enough to read what's typed at every size. From 768px
// the filter dropdowns used to sit beside it and squeeze it to its icon.
import { test, expect } from '@playwright/test'
import { openPage } from './helpers.js'

test('Transactions search box is wide enough to read', async ({ page }) => {
  await openPage(page, '/transactions')
  const search = page.getByLabel('Search transactions')
  const { width } = await search.boundingBox()
  expect(width, 'search box width in px').toBeGreaterThanOrEqual(220)
})
