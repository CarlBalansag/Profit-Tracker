# Cashout group rows Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Each Cashout card shows one tappable row per buying group (time left, commitment fill ring, payout), small store pills at the bottom, best payout taken only from groups still taking units, and new sync timing (EB 30 min, P4D/LA 3 h).

**Architecture:** Adapters add `expiresAt`, `capacity` and `available` to every deal and keep full/locked deals instead of dropping them. Server live-checks (commit, pending commit, alerts) refuse `available === false`. The page's existing `groupDealsByProduct` ranks open offers first and marks products with no open offer `closed`; the card footer is rebuilt from small components.

**Tech Stack:** Node/Express + Prisma API (vitest), React + Vite + Tailwind app (vitest + jsdom, Testing Library), Playwright for phone checks.

**Spec:** `docs/superpowers/specs/2026-11-30-cashout-group-rows-design.md`

## Global Constraints

- Work on branch `feat-cashout-group-rows`, cut from `readymain`, in worktree `C:/Users/Carl/Desktop/Projects/pt-group-rows`. Never push or merge to `main` (CLAUDE.md); the user batches pushes. Merge into `readymain` only when the user says so.
- Add a `TASKS.md` row on the branch (not pushed to main) before the first code edit.
- Sync: EB `syncIntervalMs` = 30 min; P4D and LA `syncIntervalMs` = 3 h; P4D/LA `manualSyncCooldownMs` stays 1 h; EB Sync now cooldown stays 60 s.
- P4D/LA never call the `CommitDeal` command or read any table not marked read only.
- No price-drop tag, no History button on the card, no chart icon.
- One layout per breakpoint via `useMatchMedia` (cards below 1280px, table from 1280px); no CSS-hidden duplicates.
- Touch targets ≥ 44px on `(pointer: coarse)`; nothing hover-only; colours from theme tokens; accent text uses `--dp-accent-text`.
- Copy (sentence case except the existing uppercase labels): ring popover lines "Full" / "N% taken" / "No cap", prefix "Locked · ", "X of Y units · Z left", "X units taken", "Y units wanted", "Up to N per person". Closed group label in Log Purchase: "Not taking units".
- AI guide: rewrite the affected parts of `AI_GUIDE_BODY` (`shared/aiGuide.mjs`) in this branch; the `AI_GUIDE_UPDATES` entry and What's New entry are added at push time, not here.

## Review Focus

1. **A deal with no UPC or with several items** — stays its own card; its single row still shows badge/ring/payout. Test in Task 6.
2. **Every group on a product closed** — card hidden unless "Show expired", no preselected group in Log Purchase, profit muted. Tests in Tasks 6, 8, 9.
3. **P4D end date across daylight saving** — `12/18/2026` → `2026-12-19T04:59:59.000Z`, `07/04/2026` → `2026-07-05T03:59:59.000Z`. Test in Task 2.
4. **Tapping the ring on a phone** — opens the popover and does not follow the row's link. Test in Task 7.
5. **EB item with `remaining_percentage` null** — ring hidden, not shown as 100% or 0%. Test in Task 3.

---

### Task 1: Branch, worktree and claim

**Files:**
- Modify: `TASKS.md`

- [ ] **Step 1:** `git worktree add -b feat-cashout-group-rows "C:/Users/Carl/Desktop/Projects/pt-group-rows" readymain`
- [ ] **Step 2:** Add a row to `TASKS.md`: branch `feat-cashout-group-rows`; task "Cashout card group rows, fill ring, store pills, sync timing"; files `profit-tracker-api/services/cashouts/{parsefile,p4d,la,eb,commits,pendingCommit,dealAlerts,service,syncScheduler}.js`, `shared/aiGuide.mjs`, `profit-tracker-app/src/utils/cashoutDeals.js`, `profit-tracker-app/src/pages/Cashout.jsx`, `profit-tracker-app/src/components/Cashout/GroupRow.jsx`; status In progress; 2026-11-30. Copy `docs/superpowers/specs/2026-11-30-cashout-group-rows-design.md` and this plan into the worktree.
- [ ] **Step 3:** Check no active row overlaps these files; stop and tell the user if one does.
- [ ] **Step 4:** `npm install` in `profit-tracker-api` and `profit-tracker-app`; run both `npm test` and record the baseline pass count.
- [ ] **Step 5: Commit** `chore(tasks): claim feat-cashout-group-rows` (with the spec and plan).

### Task 2: P4D/LA end date, capacity, keep full/locked deals

**Files:**
- Modify: `profit-tracker-api/services/cashouts/parsefile.js` (`parseDealRow`, exports)
- Modify: `profit-tracker-api/services/cashouts/p4d.js`, `la.js` (`toDeal`, `fetchDeals` filter)
- Test: `profit-tracker-api/test/cashoutsP4d.test.mjs`, `cashoutsLa.test.mjs`

**Interfaces:**
- Produces: `easternEndOfDay(text: string) -> string|null` exported from `parsefile.js` (accepts `MM/DD/YYYY`, returns ISO of 23:59:59 America/New_York that day, null on anything else).
- Produces: `parseDealRow` adds `open` (= enabled && active && not_expired), `full` (= `t_f_full` || `t_f_order_full`), keeps `locked`, `disabled`; `available` becomes `open && !full && !locked && !disabled`. Items add `expires` (raw `f_expires`), `limitTotal` (`f_limit_total` number|null), `limitUser` (`f_limit_user` number|null). Deal adds `limitUser` from `t_f_order_limit_user`.
- Produces (deal shape, all three adapters): `expiresAt: string|null`, `available: boolean`, `capacity: { pct: number|null, committed: number|null, total: number|null, full: boolean, locked: boolean, userLimit: number|null }`.

- [ ] **Step 1: Write failing tests** in `cashoutsP4d.test.mjs`:
  - `easternEndOfDay('12/18/2026') === '2026-12-19T04:59:59.000Z'`; `easternEndOfDay('07/04/2026') === '2026-07-05T03:59:59.000Z'`; `easternEndOfDay('2026-12-18')`, `null`, `''` → `null`.
  - A fixture row with one active item `{ f_expires: '12/18/2026', f_limit_total: 3000, f_limit_user: null }` and `t_f_order_limit_user: 5` maps to `expiresAt: '2026-12-19T04:59:59.000Z'`, `capacity: { pct: null, committed: null, total: 3000, full: false, locked: false, userLimit: 5 }`, `available: true`.
  - Two active items with expires `12/14/2026` and `12/20/2026` → deal `expiresAt` is the later one; `total` = sum when every active item has `f_limit_total`, else `null`.
  - A row with `t_f_full: true` is returned by `fetchDeals` with `available: false`, `capacity.full: true`, `capacity.pct: 100`.
  - A row with `t_f_order_locked: 1` is returned with `available: false`, `capacity.locked: true`.
  - Rows with `t_f_enabled: 0`, `t_f_active: 0`, `t_f_not_expired: false` or `t_f_order_disabled: 1` are still dropped.
  - Same full/locked/expiresAt cases in `cashoutsLa.test.mjs`.
- [ ] **Step 2:** Run `npx vitest run test/cashoutsP4d.test.mjs test/cashoutsLa.test.mjs` in `profit-tracker-api`; expect FAIL.
- [ ] **Step 3: Implement** `easternEndOfDay` with `Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', timeZoneName: 'shortOffset' })` to get that day's offset; extend `parseDealRow`; in `p4d.js`/`la.js` `toDeal` build `expiresAt`/`capacity`/`available` from it (userLimit = deal `limitUser` ?? smallest item `limitUser`), and change the `fetchDeals` filter to `deal.open && !deal.disabled`. Keep the existing "Commitments are locked" note.
- [ ] **Step 4:** Re-run; expect PASS.
- [ ] **Step 5: Commit** `feat(cashouts): P4D/LA end dates and capacity; keep full and locked deals`

### Task 3: EB capacity and availability

**Files:**
- Modify: `profit-tracker-api/services/cashouts/eb.js` (`fetchDeals` mapping)
- Test: `profit-tracker-api/test/cashouts.test.mjs`

**Interfaces:**
- Produces: same `capacity` / `available` shape as Task 2. EB: `pct` = 100 − lowest non-null item `remaining_percentage` (rounded to 1 decimal), `null` when all null; `full` = `pct >= 100`; `locked` false; `committed`/`total` null; `userLimit` = lowest non-null `vendor_limit`. `available` = `status === 'active'` && not past `expiresAt` && !full.

- [ ] **Step 1: Write failing tests:** item `remaining_percentage: 54.4` → `capacity.pct: 45.6`, `available: true`; `remaining_percentage: 0` → `pct: 100`, `full: true`, `available: false`; all null → `pct: null`, `full: false`, `available: true`; `vendor_limit: 52` → `userLimit: 52`; `status: 'closed'` → `available: false`.
- [ ] **Step 2:** Run `npx vitest run test/cashouts.test.mjs`; expect FAIL.
- [ ] **Step 3: Implement** in the `fetchDeals` map.
- [ ] **Step 4:** Re-run; expect PASS.
- [ ] **Step 5: Commit** `feat(cashouts): EB capacity and availability`

### Task 4: Server refuses unavailable deals

**Files:**
- Modify: `profit-tracker-api/services/cashouts/commits.js:168-182` (`requireLiveItem`), `pendingCommit.js:50-60`, `dealAlerts.js:78` (`isLive`)
- Modify: `shared/aiGuide.mjs` (`AI_GUIDE_BODY` cashout section)
- Test: `profit-tracker-api/test/cashoutCommits.test.mjs`, `cashoutPendingCommit.test.mjs`, `dealAlertsPostgres.test.mjs`, `aiGuide.test.mjs`

**Interfaces:**
- Consumes: `deal.available` from Tasks 2–3 (`false` only when known closed; `undefined` treated as available, for cached lists from before this change).

- [ ] **Step 1: Write failing tests:**
  - `requireLiveItem` on a deal with `available: false, capacity.full: true` throws 409 `'This deal is full. Nothing was sent.'`; with `capacity.locked: true` throws 409 `'Commitments are locked for this deal. Nothing was sent.'`.
  - pending commit check returns `{ available: false, reason: 'This deal is full.' }` for a full deal.
  - `isLive({ id: 1, payout: 10, status: 'active', available: false })` is false; with `available` missing it is true.
- [ ] **Step 2:** Run those three test files; expect FAIL.
- [ ] **Step 3: Implement** the three checks. Update `AI_GUIDE_BODY` where it describes cashout deals: deals now carry `expiresAt`, `available` and `capacity`; a deal with `available: false` can't be committed or logged with commit and never alerts; P4D/LA sync every 3 h, EB every 30 min.
- [ ] **Step 4:** Re-run plus `npx vitest run test/aiGuide.test.mjs test/mcpCashoutCommits.test.mjs`; expect PASS.
- [ ] **Step 5: Commit** `feat(cashouts): refuse full or locked deals in commits and alerts`

### Task 5: Sync timing

**Files:**
- Modify: `eb.js` (adapter `syncIntervalMs: 30 * 60 * 1000`), `p4d.js`, `la.js` (`syncIntervalMs: 3 * 60 * 60 * 1000`, comment updated), `syncScheduler.js` (`DUE_EARLY_MS` = 60 * 1000)
- Test: `profit-tracker-api/test/cashoutDailySync.test.mjs`

- [ ] **Step 1: Write failing tests:** EB connection synced 29 min ago is served from cache by `fetchConnectionDeals`; at 31 min it refetches; `forceRefresh` refetches at 2 min. P4D synced 2 h 58 min ago is skipped by the scheduler; at 2 h 59 min 30 s it is due. EB's `cached_deals` is saved on the connection after a sync (restart keeps the list). EB manual cooldown is still 60 s.
- [ ] **Step 2:** Run `npx vitest run test/cashoutDailySync.test.mjs test/cashoutSyncLockPostgres.test.mjs`; expect FAIL.
- [ ] **Step 3: Implement** the three constants (EB gains `syncIntervalMs` only; no `manualSyncCooldownMs`). Update the `service.js` and `syncScheduler.js` comments that say "once a day".
- [ ] **Step 4:** Re-run; expect PASS. Then full `npm test` in `profit-tracker-api`.
- [ ] **Step 5: Commit** `feat(cashouts): EB every 30 minutes, P4D and LA every 3 hours`

### Task 6: Page helpers

**Files:**
- Modify: `profit-tracker-app/src/utils/cashoutDeals.js`
- Test: `profit-tracker-app/src/utils/cashoutDeals.test.js`

**Interfaces:**
- Produces: `isOfferOpen(deal, now = Date.now()) -> boolean` (`available !== false` and not expired).
- Produces: `groupDealsByProduct(deals)` — offers sorted open-first then by payout; entry = best open offer, or best closed one with `closed: true`; `estimatedProfit` from that entry.
- Produces: `timeLeftLabel(expiresAt, now = Date.now()) -> { text: string, urgent: boolean } | null` — under 24 h `'${h}h'` (min 1), else `'${Math.round(days)}d'` (min 1); `urgent` when ≤ 3 days; null when missing or past.
- Produces: `capacityLines(capacity) -> string[]` (copy in Global Constraints; `[]` for null capacity).
- Produces: `capacityFill(capacity) -> number|null` (100 when full, else `pct`).

- [ ] **Step 1: Write failing tests:**
  - Group of EB `$590` open and P4D `$605` with `available: false` → `offers[0]` is EB, entry payout 590, `closed` falsy, P4D last.
  - Both closed → `closed: true`, entry is the higher payout.
  - A deal with no UPC and a two-item deal stay separate entries with `offers.length === 1`.
  - `timeLeftLabel` at now+5h → `{ text: '5h', urgent: true }`; now+19d → `{ text: '19d', urgent: false }`; past → null; null → null.
  - `capacityLines({ pct: 45.6, committed: 1824, total: 4000, full: false, locked: false, userLimit: 52 })` → `['45% taken', '1,824 of 4,000 units · 2,176 left', 'Up to 52 per person']`.
  - `capacityLines({ pct: null, committed: null, total: 3000, full: false, locked: false, userLimit: null })` → `['No cap', '3,000 units wanted']`.
  - full + locked → `['Full']` (locked prefix only when not full); locked not full pct 20 → `['Locked · 20% taken']`.
- [ ] **Step 2:** `npx vitest run --environment jsdom src/utils/cashoutDeals.test.js`; expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Re-run; expect PASS.
- [ ] **Step 5: Commit** `feat(cashout): open-first grouping, time-left and capacity helpers`

### Task 7: Card footer — group rows, ring, store pills

**Files:**
- Create: `profit-tracker-app/src/components/Cashout/GroupRow.jsx` (`GroupRow`, `CapacityRing`, `StorePill`)
- Create: `profit-tracker-app/src/components/Cashout/GroupRow.test.jsx`
- Modify: `profit-tracker-app/src/pages/Cashout.jsx` — `DealCard` footer, `CardOffers`, `StoreLinks`/`StoreLink`, table `CashoutOffers`/`OfferEnds` cells; remove `DealHistoryButton` from `DealSummary` (keep the component file)
- Test: `profit-tracker-app/src/pages/Cashout.test.jsx`

**Interfaces:**
- Consumes: Task 6 helpers.
- Produces: `<GroupRow offer retail />` — an `<a>` to `offer.dealUrl` (new tab) containing time-left badge, `<CapacityRing capacity />`, `offer.connectionName` as plain text, payout (`text-emerald-400` when ≥ retail, `text-rose-400` below, muted and `opacity-60` when `!isOfferOpen`), chevron. No link when `dealUrl` missing.
- Produces: `<CapacityRing capacity />` — 18px SVG button, `aria-label` = first `capacityLines` line; click/tap calls `preventDefault` + `stopPropagation` and toggles a popover listing `capacityLines`; hover also opens it on fine pointers; Escape / outside tap closes; popover flips to stay on screen like `MoreActionsMenu`; renders nothing when `capacityFill` is null and `capacityLines` is empty.
- Produces: `<StorePill link />` — 28px pill, logo (existing `storeLogoUrl`, initial fallback) + store name + `ArrowUpRight` icon, wraps.

- [ ] **Step 1: Write failing tests** (`GroupRow.test.jsx`): row link has `href` = dealUrl and `target="_blank"`; payout below retail has the rose class; clicking the ring shows "45% taken" and "Up to 52 per person" and the click event's `defaultPrevented` is true; ring absent for `{ pct: null, total: null, … }`; closed offer row has `opacity-60`. In `Cashout.test.jsx`: a merged card renders two group rows best-first, no "History" button, store pills render names "Target", "Amazon", and Log Purchase sits in the pill row.
- [ ] **Step 2:** Run `npx vitest run --environment jsdom src/components/Cashout/GroupRow.test.jsx src/pages/Cashout.test.jsx`; expect FAIL.
- [ ] **Step 3: Implement** per the spec's card sketch; table (≥1280px) uses `GroupRow` in the cashout column and `StorePill` in the store column.
- [ ] **Step 4:** Re-run, then full app `npm test` and `npm run lint`; expect PASS.
- [ ] **Step 5: Commit** `feat(cashout): group rows with fill ring and store pills on deal cards`

### Task 8: Log Purchase picks the best open group

**Files:**
- Modify: `profit-tracker-app/src/pages/Cashout.jsx` (`LogPurchaseModal` around `offerIndex` and the `lp-cashout` select)
- Test: `profit-tracker-app/src/pages/Cashout.test.jsx`

- [ ] **Step 1: Write failing tests:** opening Log Purchase on a card with an open EB offer and a full P4D offer preselects EB; the P4D option text ends with " — Not taking units"; picking it turns the commit switch off and saves record-only (no commit request sent); on a `closed` card the select starts on an empty "Choose a group" option and Save asks to pick one.
- [ ] **Step 2:** Run the file; expect FAIL.
- [ ] **Step 3: Implement** (initial `offerIndex` = 0 when the product isn't `closed`, else `-1`).
- [ ] **Step 4:** Re-run; expect PASS.
- [ ] **Step 5: Commit** `feat(cashout): Log Purchase starts on the best open group`

### Task 9: Closed products behave like expired

**Files:**
- Modify: `profit-tracker-app/src/pages/Cashout.jsx:199-297` (counts, filter, sort)
- Test: `profit-tracker-app/src/pages/Cashout.test.jsx`

- [ ] **Step 1: Write failing tests:** a product whose only offer is full is hidden with "Show expired" off and shown (dimmed) with it on; a product with one open and one full offer is shown with both rows; the deal count and expired count use products after grouping.
- [ ] **Step 2:** Run; expect FAIL.
- [ ] **Step 3: Implement:** group first (`groupDealsByProduct` on all deals), then filter out `closed` products unless `showExpired`; sort `closed` after open like expired today.
- [ ] **Step 4:** Re-run, full app `npm test`; expect PASS.
- [ ] **Step 5: Commit** `feat(cashout): hide products no group is taking`

### Task 10: Phone and desktop check

- [ ] **Step 1:** Start the app against a seeded local API (never the prod DB from `.env`; see the memory note on running the API locally). Open Cashout at 375px and 320px with touch emulation, dark and light; 768px and 1280px.
- [ ] **Step 2:** Check: no sideways scroll (`scrollWidth === clientWidth`); pills wrap; tapping the ring opens the popover without opening a tab, and it stays on screen at the right edge; row tap opens the group page; Log Purchase opens with the right group; 1280px table shows the new rows.
- [ ] **Step 3:** Take phone screenshots of a merged card, a closed card and the open ring; fix anything found, re-run tests.
- [ ] **Step 4: Commit** fixes `fix(cashout): phone layout for group rows`; report widths and themes checked to the user. Do not merge or push.
