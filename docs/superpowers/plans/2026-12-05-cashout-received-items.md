# LA / Points4Days Received Items Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Each LA / Points4Days visit (scheduled or Sync now) also reads the Receiving Analytics table, saves every row, matches rows to sales by tracking number with 5 checks, moves certain sales to Waiting for Payment, and turns everything else into To-Dos.

**Architecture:** A pure matcher (`receivedMatch.js`) scores received rows against candidate sales. A sync module (`receivedSync.js`) upserts rows into a new `CashoutReceivedItem` table after each successful deals read (same signed-in session), runs the matcher, and applies the existing `receipt_received` transition with Activity + Undo. To-Do runs the same matcher read-only; Statuses reads a small summary endpoint.

**Tech Stack:** Node/Express + Prisma (Postgres), vitest + `qa/harness.cjs` in-memory Prisma for API tests; React + vitest/RTL for the app.

**Spec:** `docs/superpowers/specs/2026-12-05-cashout-received-items-design.md`

**Branch / worktree:** `feat-cashout-received` in `Projects\pt-cashout-received`, built on `feat-cashout-group-rows` (4589611). Both merge into readymain together.

## Global Constraints

- P4D `syncIntervalMs` = 3 hours; LA stays 24 hours. No new sign-ins: the received read reuses the session the deals read just used (`withSession`, `SESSION_TTL_MS` 6 h).
- Read only from the table the site marks read only (`readReceivedItems` already checks this).
- Never write a sale's price, fees or profit. Commission is stored on the row only.
- A sale moves only on 5 of 5 checks, only once, only from `SYSTEM_ACTION_FROM.sale.receipt_received` statuses (OUTBOUND, DELIVERED_TO_PROVIDER, SCANNED_IN), and only when everything in it is received.
- Item names are never compared.
- Price check: row unit price (`parsefileUnitPrice`: ext total / qty, else price + commission = site's TOTAL PRICE) equals the sale line's `unit_price` within $0.01; skipped when the line has no price (null or 0).
- A received-read failure never fails or delays the deals result; a deals failure skips the received read.
- Repo is public: no other apps' or the owner's names in code/commits. Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Phone-first UI (AGENTS.md "Mobile and responsive checks"); phone check runs at push time, not per task.
- While building, run only the touched test files; full API + app suites once at the end.

## Review Focus

1. A tracking number shared by a multi-item sale *and* a separate sale: rows must fit per row (by price), not all-or-nothing per box. (Task 3 tests "box split across two sales".)
2. A row that is re-read with a changed qty, price or void after it already moved a sale: becomes `mismatch` with a To-Do; the sale is not moved back. (Task 4 "voided after it moved".)
3. Two connections (LA and P4D) both receiving rows with the same `line_id`: unique per connection, never collide. (Task 2 / Task 4 "same line id on two connections".)
4. Tracking numbers with different case or spaces on the sale vs the site: compared upper-cased and trimmed. (Task 3 "tracking compared without case or spaces".)
5. First ever read of an account with months of history: nothing moves, no To-Dos. (Task 4 "baseline read".)

---

### Task 1: Points4Days back to every 3 hours

**Files:**
- Modify: `profit-tracker-api/services/cashouts/p4d.js` (`syncIntervalMs`, its comment)
- Modify: `profit-tracker-api/services/cashouts/service.js`, `syncScheduler.js` (comments naming the intervals)
- Modify: `profit-tracker-api/routes/mcp.js` (every "up to a day for LA and Points4Days" → "up to 3 hours for Points4Days and a day for LA")
- Modify: `shared/aiGuide.mjs` (freshness line in `AI_GUIDE_BODY`, same wording)
- Test: `profit-tracker-api/test/cashoutDailySync.test.mjs`, `test/mcpCashoutTools.test.mjs`

- [ ] **Step 1:** In `cashoutDailySync.test.mjs` split the shared LA/P4D interval loop: LA keeps the 23.9 h / 24.1 h cases; add `it('checks Points4Days every 3 hours')` with `fetchedAt = now - 2.9 h` → no new `fetchDeals` call, `now - 3.1 h` → one call. Update the `mcpCashoutTools` text expectation to the new wording.
- [ ] **Step 2:** Run `npx vitest run test/cashoutDailySync.test.mjs test/mcpCashoutTools.test.mjs` (in `profit-tracker-api`). Expected: the new P4D case and the text check FAIL.
- [ ] **Step 3:** Set `syncIntervalMs: 3 * 60 * 60 * 1000` in `p4d.js` (comment: Points4Days OK'd reading every 3 hours; manual cooldown stays 1 h). Update the comments and texts listed above.
- [ ] **Step 4:** Rerun Step 2's command. Expected: PASS. Also `npx vitest run test/aiGuide.test.mjs` PASS.
- [ ] **Step 5:** Commit `fix(cashouts): check Points4Days every 3 hours again`.

### Task 2: Storage

**Files:**
- Modify: `profit-tracker-api/prisma/schema.prisma`
- Create: `profit-tracker-api/prisma/migrations/20261205000000_cashout_received_items/migration.sql`
- Modify: `qa/harness.cjs` (add `cashoutReceivedItem:[]` to the db, its `connection` relation like `cashoutCommitment`'s, and defaults on create: `sale_id:null, match_state:'unmatched', problem:null, score:null, baseline:false, first_seen_at:new Date(), updated_at:new Date()`)

**Interfaces — Produces:**
- `CashoutConnection` + `received_checked_at DateTime?`, `received_last_error String?`, relation `received_items CashoutReceivedItem[]`.
- `CashoutReceivedItem { id uuid, user_id, connection_id (onDelete Cascade), provider String, line_id String, receipt_id String?, created_on DateTime? (the site's created date), item String?, qty Int, unit_price Decimal(19,2)?, commission Decimal(19,2)?, status String?, verified Boolean @default(false), void Boolean @default(false), paid Boolean @default(false), tracking_numbers String[] @default([]), sale_id String? (onDelete SetNull), match_state String @default("unmatched"), problem String?, score Int?, baseline Boolean @default(false), first_seen_at DateTime @default(now()), updated_at DateTime @updatedAt; @@unique([connection_id, line_id]); @@index([user_id, match_state]); @@index([sale_id]) }`. `Sales` gets the back-relation `received_items CashoutReceivedItem[]`.

- [ ] **Step 1:** Edit the schema; write the migration SQL by hand in the repo's style (`CREATE TABLE`, the unique index, the two indexes, FKs, two `ALTER TABLE "CashoutConnection" ADD COLUMN`).
- [ ] **Step 2:** Run `npx prisma validate` and `npx prisma generate`. Expected: both succeed.
- [ ] **Step 3:** Run `npx vitest run test/cashoutPresetPostgres.test.mjs` (applies every migration to a real Postgres). Expected: PASS.
- [ ] **Step 4:** Commit `feat(cashouts): table for received items`.

### Task 3: Row mapping and the matcher (pure)

**Files:**
- Modify: `profit-tracker-api/services/cashouts/importSold.js` (export `trackingList`, `parsefileUnitPrice`, `parsefileDate`, `num`)
- Create: `profit-tracker-api/services/cashouts/receivedMatch.js`
- Test: `profit-tracker-api/test/cashoutReceivedMatch.test.mjs`

**Interfaces — Produces:**
- `toReceivedRow(raw) -> { line_id, receipt_id, created_on: 'YYYY-MM-DD'|null, item, qty, unit_price, commission, status, verified, void, paid, tracking_numbers }` or `null` when `f_id` is missing. From `f_id, f_receipt, f_created, f_item, f_qty, f_ext_total, f_price, f_commission, f_status, f_verified, f_void, f_paid, f_tracking`.
- `buildUnits(sales) -> Unit[]`: `Unit = { key, saleIds, lines: [{ saleId, quantity, price|null, purchaseDate:'YYYY-MM-DD', status, paid }] }`. Sales sharing `sale_group_id` form one unit; others are one each. `quantity` = `quantity - refunded_qty`.
- `matchRows(rows, units) -> { rows: [{ line_id, state, score, checks:{tracking,oneSale,quantity,price,date}, unitKey|null, saleId|null, problem|null }], units: [{ key, received, quantity, complete, allCertain }] }`. `rows` are saved rows for ONE tracking group (same connection, sharing a tracking number), voided rows excluded by the caller.
- `trackingKey(value)` = trimmed, upper-cased, inner spaces removed.

Algorithm `matchRows` decides (the rest follows from the tests):
1. No units → every row `unmatched`, score 0, problem "No sale has this tracking number."
2. Per row: units with a line whose price fits (or has no price) = row's options. 0 options → `mismatch`, price check false, problem "Scanned at $X; your sale says $Y." 2+ options → `ambiguous`, problem "Two sales with this tracking number match; pick one."
3. Rows with one option are assigned to it; per unit and per price, the sum of assigned qty must be ≤ the summed line qty, else every row in that bucket fails the quantity check (`mismatch`, "Received N, your sale has M.").
4. Date check: row `created_on` ≥ the earliest `purchaseDate` of the fitting lines; missing date fails.
5. `score` = number of passed checks of 5; `state` = `matched` only at 5. `saleId` = the fitting line with room left (first by sale id).
6. Unit `complete` = received qty per price equals line qty per price for every line; `allCertain` = every row assigned to it is `matched`.

- [ ] **Step 1: Write the failing tests** (`describe('matchRows')`), each building rows/units inline:
  - `it('matches one row to one sale on 5 of 5')` → state `matched`, score 5, unit complete.
  - `it('fits a two-colour box to one multi-item sale by price and quantity')`: 2 rows at 42.50 qty 1, one unit with two lines at 42.50 qty 1 → both matched, unit complete.
  - `it('box split across two sales: each row goes to the sale with its price')`: rows 270.00 and 98.00, two units at those prices → both matched, each unit complete.
  - `it('two separate sales with the same tracking and price are ambiguous')` → both rows `ambiguous`, score 4.
  - `it('wrong price is a mismatch that says both prices')` → `mismatch`, `checks.price` false, problem contains `$262.00` and `$270.00`.
  - `it('more received than sold fails quantity')`; `it('less received waits: matched, unit not complete')` (received 1 of 2).
  - `it('received before the purchase date fails the date check')`.
  - `it('no candidate sale is unmatched')`.
  - `it('a sale with no price yet skips the price check')`.
  - `it('tracking compared without case or spaces')` for `trackingKey`.
  - `describe('toReceivedRow')`: maps the cashoutImportPostgres fixture row (`f_created: 'Mon Oct 12 2026 12:51:21 -0700'` → `'2026-10-12'`, tracking upper-cased array, `void: false`, `verified: true`); `f_void: 1` → `void: true`; missing `f_id` → `null`.
- [ ] **Step 2:** `npx vitest run test/cashoutReceivedMatch.test.mjs`. Expected: FAIL (module not found).
- [ ] **Step 3:** Implement `receivedMatch.js` (exports `toReceivedRow, buildUnits, matchRows, trackingKey`) and the `importSold.js` exports.
- [ ] **Step 4:** Rerun Step 2. Expected: PASS. Also `npx vitest run test/cashoutImport*.test.mjs` PASS.
- [ ] **Step 5:** Commit `feat(cashouts): match received items to sales by tracking`.

### Task 4: Save, match and move

**Files:**
- Create: `profit-tracker-api/services/cashouts/receivedSync.js`
- Modify: `profit-tracker-api/services/activityLog.js` (`SOURCES` gains `'cashout'`)
- Test: `profit-tracker-api/test/cashoutReceivedSync.test.mjs`

**Interfaces:**
- Consumes: Task 3 exports; `statusTransitions.applyTransition`, `activityLog.logStatus` (as `email/automations.js` `applyCashoutReceipt` does).
- Produces:
  - `saveReceivedRows(userId, connection, rawRows) -> { saved, baseline }`: maps with `toReceivedRow`, drops nulls, upserts on `(connection_id, line_id)`. `baseline` = `connection.received_checked_at == null`; new rows get `baseline` then. Sets `received_checked_at = now`, `received_last_error = null`.
  - `loadCandidateUnits(userId, trackingKeys) -> Map<trackingKey, Unit[]>`: the user's sales (inventory.user_id) whose `tracking_number`, `extra_tracking_numbers` or `inventory.tracking_number` match, plus the other lines of their sale groups.
  - `applyReceivedMatches(userId, connectionId) -> { moved, matched, flagged }`: groups the connection's non-void rows by tracking key, runs `matchRows`, writes `match_state/score/problem/sale_id` on each row; a voided row that has a `sale_id` becomes `mismatch` "Voided by <cashout name>." For each unit with `complete && allCertain`, no baseline rows, and every line's status in the receipt_received list: one `$transaction` per sale line, re-read inside, `applyTransition(tx,'sale',fresh,'receipt_received',{ received_at: <latest created_on>, user_id })` then `logStatus(..., { source: 'cashout', extra: { received_line_ids, provider } })`.

- [ ] **Step 1: Write the failing tests** (harness, EB-style seed of a P4D connection + cashout group + sales):
  - `it('saves rows, links a certain match and moves the sale to Waiting for Payment with an Activity entry')` → sale `workflow_status` `WAITING_FOR_PAYMENT`, `delivered_at` set, one `activityLog` row with `source: 'cashout'`, `undo` of it restores OUTBOUND (`POST /api/activity/:id/undo`).
  - `it('re-reading the same rows updates them and moves nothing twice')` → still one activity row.
  - `it('baseline read: links matches but moves nothing')` (first read) → status unchanged, row `baseline: true`.
  - `it('only links a sale already Waiting for Payment or Paid')`.
  - `it('moves a multi-item sale only when every line is in')` (1 of 2 → no move; then 2 of 2 → both lines move).
  - `it('voided after it moved: mismatch, sale not moved back')`.
  - `it('never writes price, fees or profit')`: snapshot sale `unit_price`, fees before/after.
  - `it('same line id on two connections stays two rows')`.
  - `it("ignores another user's sale with the same tracking")`.
- [ ] **Step 2:** `npx vitest run test/cashoutReceivedSync.test.mjs`. Expected: FAIL.
- [ ] **Step 3:** Implement; add `'cashout'` to `SOURCES`.
- [ ] **Step 4:** Rerun. Expected: PASS. Also `npx vitest run test/activity*.test.mjs` PASS.
- [ ] **Step 5:** Commit `feat(cashouts): save received items and move certain sales`.

### Task 5: Read on every LA / P4D visit

**Files:**
- Modify: `profit-tracker-api/services/cashouts/service.js` (`fetchConnectionDeals`, export `receivedReads`)
- Test: `profit-tracker-api/test/cashoutReceivedVisit.test.mjs`

**Interfaces — Produces:** after the successful deals branch of `fetchConnectionDeals` (after the connection update), when `typeof adapter.fetchReceivedItems === 'function'`: start `readReceived(userId, conn, adapter, rawKey)` without awaiting it, store the promise in `receivedReads: Map<connectionId, Promise>` (deleted when settled). `readReceived` = `adapter.fetchReceivedItems(rawKey)` → `saveReceivedRows` → `applyReceivedMatches`; any error → `received_last_error = err.message` on the connection and a `console.warn`, never thrown. A read already running for the connection is not started twice.

- [ ] **Step 1: Write the failing tests** (spy `p4dAdapter.fetchDeals` / `fetchReceivedItems`, await `receivedReads.get(id)`):
  - `it('a Points4Days deals check also reads received items')` → `fetchReceivedItems` called once, rows saved.
  - `it('Sync now reads both')` via `POST /api/cashouts/connections/:id/sync`.
  - `it('a received-items failure keeps the deals and records the error')` → deals returned, `received_last_error` set, `last_error` null.
  - `it('a deals failure skips the received read')`.
  - `it('a cached (not due) deals answer reads nothing')`.
  - `it('EB never reads received items')`.
- [ ] **Step 2:** `npx vitest run test/cashoutReceivedVisit.test.mjs`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Rerun, plus `npx vitest run test/cashoutDailySync.test.mjs test/cashoutsP4d.test.mjs test/cashoutsLa.test.mjs test/cashoutSyncLockPostgres.test.mjs`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(cashouts): read received items on each LA and Points4Days check`.

### Task 6: To-Dos

**Files:**
- Modify: `profit-tracker-api/services/todos.js` (`loadTodoData` loads non-baseline, non-void rows not `matched` plus their candidate units via `loadCandidateUnits`; new `receivedItems(rows, unitsByKey, today)` in `buildTodos`)
- Test: `profit-tracker-api/test/todos.test.mjs` (new `describe('received items')`)

**Interfaces — Produces:** To-Do items, one per receipt id (rows without one grouped per tracking), re-scored live with `matchRows`; groups that now score 5/5 produce nothing.
- Price failed → `type: 'cashout_wrong_price'`, title "Wrong price scanned", detail "<Cashout> scanned the <item> at $262.00, your sale says $270.00. Check with them." link to the sale.
- Otherwise → `type: 'cashout_received_check'`, title "Check a received item", detail "<Cashout> received <item> · <N> of 5 checks · <problem>", link to the sale when one is linked, else `{ kind: 'page', to: '/add-sale' }` (Record Sale).
- Both `group: 'cashout'`, `urgency: 'soon'`, key `received:<connectionId>:<receipt or tracking>`, Snooze/Dismiss as usual. Not added to `URGENT_TYPES`.

- [ ] **Step 1: Write the failing tests:** `it('lists a wrong-price scan with both prices')`, `it('lists an unmatched receipt once, not per row')`, `it('clears once the sale is fixed, before any new read')` (edit the sale's price → item gone), `it('baseline rows make no To-Dos')`, `it('matched rows make no To-Dos')`.
- [ ] **Step 2:** `npx vitest run test/todos.test.mjs`. Expected: new cases FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Rerun plus `npx vitest run test/mcpTodos.test.mjs test/push.test.mjs`. Expected: PASS (push has 2 known pre-existing failures on readymain; same 2 only).
- [ ] **Step 5:** Commit `feat(todos): received items that need a look`.

### Task 7: Summary endpoint and Statuses

**Files:**
- Modify: `profit-tracker-api/routes/cashouts.js` (`GET /api/cashouts/received`)
- Modify: `profit-tracker-app/src/hooks/useApi.js` (`useCashoutReceived`)
- Modify: `profit-tracker-app/src/pages/Statuses.jsx` (header lines; `RecordCard` / `GroupedRecordCard` line)
- Modify: `profit-tracker-app/src/components/Activity/ActivityFeed.jsx` (`source === 'cashout'` tag "Cash-out check", like the assistant tag)
- Test: `profit-tracker-api/test/cashoutReceivedVisit.test.mjs` (route cases), `profit-tracker-app/src/pages/Statuses.test.jsx`, `ActivityFeed` test if one exists

**Interfaces — Produces:** `GET /api/cashouts/received` → `{ connections: [{ id, name, provider, checked_at, error }], sales: { [saleId]: { provider_name, received_on, received_qty, quantity } } }` for the signed-in user's LA/P4D connections and their linked rows (non-void).

- [ ] **Step 1: Write the failing tests:** API `it('summarises checks and received quantities per sale, only for the signed-in user')`; app `it('shows when each cash-out was last checked and any error')`, `it('shows "Received by Points4Days · Dec 2 · 2 of 2" on a linked sale card')`, `it('shows nothing when no cash-out is connected')`.
- [ ] **Step 2:** API: `npx vitest run test/cashoutReceivedVisit.test.mjs`; app (in `profit-tracker-app`): `npx vitest run src/pages/Statuses.test.jsx`. Expected: FAIL.
- [ ] **Step 3:** Implement. Header: one short line per connection ("Points4Days received items: checked 2:05 PM", error in rose text below), wrapping on phones. Card line: muted text, truncates, under the existing tracking row. Theme tokens only.
- [ ] **Step 4:** Rerun both. Expected: PASS. `npx eslint` on the changed app files: clean.
- [ ] **Step 5:** Commit `feat(statuses): show what LA and Points4Days received`.

### Task 8: AI guide body and full suites

**Files:**
- Modify: `shared/aiGuide.mjs` (`AI_GUIDE_BODY`: get_todos can return `cashout_wrong_price` and `cashout_received_check` — what they mean, that the AI shouldn't change sale prices to make them go away, tell the user instead; P4D/LA check timing already done in Task 1). The `AI_GUIDE_UPDATES` entry is added at push time with the What's New version.
- Modify: `TASKS.md` (row for `feat-cashout-received`, status `Ready for batch push`)

- [ ] **Step 1:** Edit the guide body; run `npx vitest run test/aiGuide.test.mjs test/mcpAiGuide.test.mjs`. Expected: PASS.
- [ ] **Step 2:** Full API suite (`npx vitest run` in `profit-tracker-api`) and app suite (`npm test` in `profit-tracker-app`). Expected: PASS except the 3 known pre-existing failures (push ×2, trackingRoutes ×1); Postgres files that fail in the full run are rerun alone and must pass.
- [ ] **Step 3:** Commit `docs(ai-guide): received-item To-Dos`.
- [ ] **Step 4:** Final whole-branch review by a fresh reviewer (money/status change), then report. Not merged into readymain and not pushed without the user's yes.
