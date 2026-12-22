# Transactions Search Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The Transactions search box finds rows by any detail they carry (store, tracking #, order #, buyer, notes, amounts…) and says what matched when it isn't visible.

**Architecture:** A pure helper builds a search index per row once per data load; the page filters with it and asks it for a "Matched: …" hint for the rows it renders. No API or database change.

**Tech Stack:** React 19 + Vite, Vitest + Testing Library (jsdom), Tailwind.

**Spec:** `docs/superpowers/specs/2026-12-21-transactions-search-design.md`

## Global Constraints

- Front end only: no API, schema or dependency changes.
- Case and accents never matter ("pokemon" finds "Pokémon").
- Tracking and order numbers also match with spaces and dashes removed.
- Amounts match only for a word containing `.` or `$`, exact to the cent.
- Searching a purchase's tracking number shows the purchase and its sales.
- Placeholder: `Search store, product, tracking #, order #…`; aria-label: `Search transactions`.
- Hint copy: `Matched: <label> <value>`, at most 2 fields joined with ` · `, values over 40 characters cut to 39 + `…`.
- Phone first (AGENTS.md "Mobile and responsive checks"): nothing sideways-scrolls at 320px.

## Review Focus

1. Blank or punctuation-only queries (`"   "`, `"-"`, `"$"`): blank shows every row; the others never throw.
2. Rows missing data (no store, tracking, notes, buyer, platform, category): index builds, row still found by product.
3. Regex-special characters (`c++`, `(white)`, `a*b`): matched literally, never throw.
4. A losing sale: `12.50` finds a profit of `-12.50`.
5. Search combined with the Sale/Buy toggle narrows further (and paging restarts at page 1, already handled by `filterKey`).

---

### Task 1: Search helper

**Files:**
- Create: `profit-tracker-app/src/utils/transactionSearch.js`
- Test: `profit-tracker-app/src/utils/transactionSearch.test.js`

**Interfaces:**
- Consumes: `purchaseRow`, `saleRow` rows (`src/utils/transactionRow.js`); `rowTrackingNumbers` (`src/utils/transactionColumns.js`); `anyStatusLabel` (`src/data/statusWorkflow.js`).
- Produces:
  ```js
  // SearchField: { label, column: string|null, value, text, compact: string|null, cents: number|null }
  // ParsedSearch: { words: [{ text, compact, cents: number|null }], compact }
  export function fold(text): string                           // lowercase, accents stripped
  export function buildSearchIndex(row): SearchField[]
  export function parseSearch(query): ParsedSearch | null       // null when blank
  export function matchRow(fields, parsed): SearchField[][] | null  // one group per word; null = no match
  export function matchHint(matched, isShown: (column) => boolean): string | null
  ```

Index fields, in this order (`label` / `column` / source). Text fields get `text = fold(value)`; ID fields also `compact`; amounts get `cents = Math.round(Math.abs(n) * 100)`, `text: ''`, `value: '$' + abs.toFixed(2)`. Skip empty values.

| label | column | source | kind |
|---|---|---|---|
| Product | product | `row.product` | text |
| Store | vendor | `row.vendor` | text |
| Place sold | platform | `row.platform` | text |
| Buyer | buyer | `row.buyer` | text |
| Store account | account | `row.account` | text |
| Order # | orderNumber | `row.orderNumber` | ID |
| Tracking | tracking | each of `rowTrackingNumbers(row)` | ID |
| Purchase tracking | null | sale rows only: `row.tracking_number` | ID |
| Payment | payment | `row.payment` | text |
| Category | category | `row.category` | text |
| Status | status | `anyStatusLabel(row.displayStatus \|\| row.status)` | text |
| Payout account | payoutAccount | `row.payoutAccount` | text |
| Notes | notes | `row.notes` | text |
| Unit cost / Cost / Unit price / Sale / Fees / Cashback / Profit / Tax / Shipping | unitCost / cost / retail / sale / commission / cashback / profit / tax / shipping | `rawCost`, `cost`, `rawSale`, `sale`, `fees`, `cashback`, `profit`, `tax`, `shipping` (skip null and 0) | amount |

- [ ] **Step 1: Write the failing tests** in `transactionSearch.test.js`. Build rows with the real `purchaseRow(inv)` / `saleRow(inv, sale)` from a fixture purchase: product `Pokémon 151 Booster Bundle`, vendor `{ name: 'Best Buy' }`, tracking `1Z999AA10123456784`, order `BBY01-806512345`, notes `Gift for Sam`, unit cost `49.99`, qty 1; one sale with platform `{ name: 'eBay' }`, buyer `{ name: 'Jordan Lee' }`, tracking `TBA0001`, `extra_tracking_numbers: ['TBA0002']`, unit price `37.49` (a loss). A helper `hits(row, q) = matchRow(buildSearchIndex(row), parseSearch(q))`.
  - `matches the store on the purchase and its sale`: `hits(buy,'best buy')` and `hits(sale,'best buy')` truthy.
  - `every word must match somewhere, accents ignored`: `'best buy pokemon'` truthy; `'best buy zelda'` null.
  - `tracking matches however it is typed`: on both rows `'1Z 999 AA1 0123 4567 84'`, `'1z999-aa1'` truthy.
  - `a sale's own tracking finds only the sale`: `'tba0001'` and `'TBA0002'` truthy on sale, null on buy.
  - `order #, buyer, notes, payment, status`: `'bby01806512345'`, `'jordan'`, `'gift for sam'` truthy on the rows that carry them.
  - `amounts match exactly with . or $`: `'49.99'`, `'$49.99'` truthy on buy; `'49'` null on buy; `'1,299.99'` truthy on a row with unit cost 1299.99; profit `-12.50` found by `'12.50'` (Review Focus 4).
  - `blank and odd queries`: `parseSearch('   ')` null; `'-'`, `'$'`, `'c++'`, `'(white)'`, `'a*b'` don't throw (Review Focus 1, 3).
  - `rows with missing data`: a purchase with no vendor, tracking, notes, category, account → `hits(row, product)` truthy, no throw (Review Focus 2).
  - `matchHint`: `'best buy'` with `isShown = c => c === 'vendor'` → null; `'1z999'` on buy with nothing shown → `'Tracking 1Z999AA10123456784'`; same on sale with `tracking` shown → `'Purchase tracking 1Z999AA10123456784'`; `'jordan tba0001'` with nothing shown → `'Buyer Jordan Lee · Tracking TBA0001'`; a 60-char note → value cut to 39 chars + `…`.

- [ ] **Step 2: Run to verify they fail**

  Run (in `profit-tracker-app`): `npx vitest run --environment jsdom src/utils/transactionSearch.test.js`
  Expected: FAIL, cannot resolve `./transactionSearch`.

- [ ] **Step 3: Implement `transactionSearch.js`**

  `fold`: `String(text ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()`. Compact = folded text with `/[\s-]/g` removed.
  `parseSearch`: split trimmed query on `/\s+/`; a word's `cents` is set only when it contains `.` or `$` and, with `$` and `,` removed, matches `/^-?\d+(\.\d{1,2})?$/`.
  `matchRow`, in this order:
  ```
  groups = for each word: fields where (word.text && f.text.includes(word.text))
                                    || (f.compact && word.compact && f.compact.includes(word.compact))
                                    || (word.cents !== null && f.cents === word.cents)
  if every group is non-empty → return groups
  ids = fields where f.compact && parsed.compact && f.compact.includes(parsed.compact)
  return ids.length ? [ids] : null
  ```
  `matchHint`: skip groups with any field whose `column` passes `isShown`; take each remaining group's first field, dedupe by `label + value`, keep 2, format `label value` (value cut to 39 + `…` past 40), join ` · `; null when none.

- [ ] **Step 4: Run to verify they pass** (same command). Expected: all PASS.

- [ ] **Step 5: Lint and commit**

  Run: `npx eslint src/utils/transactionSearch.js src/utils/transactionSearch.test.js` → no errors.
  ```bash
  git add profit-tracker-app/src/utils/transactionSearch.js profit-tracker-app/src/utils/transactionSearch.test.js
  git commit -m "feat(transactions): search helper that matches every row detail"
  ```

### Task 2: Wire the search into Transactions

**Files:**
- Modify: `profit-tracker-app/src/pages/Transactions.jsx` (filter ~L756, search input ~L1060, phone card ~L1246, table product cell ~L1490)
- Test: `profit-tracker-app/src/pages/transactionsSearch.test.jsx`

**Interfaces:**
- Consumes: Task 1's `buildSearchIndex`, `parseSearch`, `matchRow`, `matchHint`; existing `visibleCols`, `isPhone`, `CARD_BUILT_IN`.
- Produces: nothing new for other tasks.

- [ ] **Step 1: Write the failing page test.** Copy the mocks and `rowsOfType` helper from `transactionsStatusFilter.test.jsx`. Fixture: the Task 1 purchase + sale (`p1`), and `p2` `Fire TV Stick` from vendor `Target`, tracking `9400111899223856928499`, no sales. Type with `fireEvent.change(screen.getByLabelText('Search transactions'), { target: { value } })`.
  - `a purchase tracking number shows that purchase and its sales`: `'1Z 999 AA1 0123 4567 84'` → `rowsOfType('BUY')` 1, `rowsOfType('SALE')` 1, `queryByText('Fire TV Stick')` null.
  - `says which hidden field matched`: same query → `getByText('Matched: Tracking 1Z999AA10123456784')` and `getByText('Matched: Purchase tracking 1Z999AA10123456784')`.
  - `a sale's own tracking finds just the sale`: `'tba0001'` → SALE 1, BUY 0, `getByText('Matched: Tracking TBA0001')`.
  - `a visible match needs no hint`: `'best buy'` → BUY 1, SALE 1, `queryByText(/^Matched:/)` null.
  - `search and the Sale/Buy toggle combine` (Review Focus 5): tracking query, then click the `Sale` toggle button → SALE 1, BUY 0.

- [ ] **Step 2: Run to verify it fails**

  Run: `npx vitest run --environment jsdom src/pages/transactionsSearch.test.jsx`
  Expected: FAIL, no element labelled `Search transactions`.

- [ ] **Step 3: Implement in `Transactions.jsx`**
  - After the `rows` memo: `searchIndex = useMemo(() => new Map(rows.map(r => [r.id, buildSearchIndex(r)])), [rows])` and `parsedSearch = useMemo(() => parseSearch(search), [search])`.
  - Filter: replace the three-field check with `if (parsedSearch && !matchRow(searchIndex.get(row.id) || [], parsedSearch)) return false;`; in the memo deps swap `search` for `searchIndex, parsedSearch`. Leave `filterKey` as is (it keeps `search`).
  - `searchHint(row)`: null without `parsedSearch`; else `matchHint(matchRow(...), col => Boolean(visibleCols[col]) || (isPhone && CARD_BUILT_IN.includes(col)))` (guard a null match).
  - Table product cell, after the name `div`, before the receipt tag: `<p className="mt-0.5 text-[11px] text-gray-500 truncate" title={hint}>Matched: {hint}</p>` when there is a hint.
  - Phone card, right after the top-row `div`: `<p className="text-xs text-gray-500 [overflow-wrap:anywhere]">Matched: {hint}</p>` when there is a hint.
  - Input: `aria-label="Search transactions"`, `placeholder="Search store, product, tracking #, order #…"`.

- [ ] **Step 4: Run the page test and the other Transactions tests**

  Run: `npx vitest run --environment jsdom src/pages/transactionsSearch.test.jsx src/pages/transactions src/utils/transactionSearch.test.js`
  Expected: all PASS.

- [ ] **Step 5: Lint and commit**

  Run: `npx eslint src/pages/Transactions.jsx src/pages/transactionsSearch.test.jsx` → no errors.
  ```bash
  git add profit-tracker-app/src/pages/Transactions.jsx profit-tracker-app/src/pages/transactionsSearch.test.jsx
  git commit -m "feat(transactions): search every detail and show what matched"
  ```

### Task 3: Finished-feature checks

- [ ] **Step 1: Full app suite.** Run `npm test` in `profit-tracker-app`. Expected: all pass (report any failure that predates this branch separately, don't fix it here).
- [ ] **Step 2: Browser check on the QA fixture site** (`node ../qa/harness.cjs` from `profit-tracker-app`, `QA_PORT=4190`; in-memory data, never a real database). On Transactions, search the fixture's tracking `9400111899223856928499` typed with spaces; confirm the row shows with `Matched: Tracking …`. Check at 375px and 320px (dark and light) and 1280px: no sideways scroll, the hint wraps or truncates inside the card/cell. Take a phone screenshot.
- [ ] **Step 3: Report** what ran, widths/themes checked, anything not checked. Leave the branch unmerged; `TASKS.md` row stays until the merge.
