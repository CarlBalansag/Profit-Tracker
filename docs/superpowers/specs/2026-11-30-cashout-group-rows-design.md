# Cashout deal card: group rows, fill ring, store pills, 30-minute sync

Date: 2026-11-30. Status: ready for approval.

## Why

RefundHunter (deals.resellflo.com) shows, for each product, one row per
buying group with how long that group keeps taking units and how full its
commitment cap is. The user wants that on Profit Tracker's Cashout cards so
they can see at a glance which group to sell to, whether it's still taking
units, and how fast it's filling. Research: `notes/resellflo-deals-analysis.md`
and the REA capture of their page code (badge = time left until the offer's
`expiresAt`, hours under 24 h; ring = capacity % taken, 100 when full).

## What exists today

Build from `readymain` (the batch branch): the "Other cards" line in the
mockup only exists there.

- `groupDealsByProduct` (`profit-tracker-app/src/utils/cashoutDeals.js`)
  already merges single-item deals from different connections that share a
  UPC into one entry with `offers`, highest payout first. The merged entry's
  payout, profit and best card come from `offers[0]`.
- The card (`DealCard` in `src/pages/Cashout.jsx`, used below 1280px) ends
  with `StoreLinks` (round 40px logos) and `CardOffers` (bordered
  `CashoutName` button, payout when several, `DealExpiry` "Dec 19 · 19 days
  left", `OpenOnCashout` icon, one `LogPurchaseButton`). From 1280px the
  same data is a table row using `CashoutOffers` / `OfferEnds`.
- `DealSummary` shows a `DealHistoryButton`.
- `LogPurchaseModal` takes the product and lets the user pick an offer
  (`offerIndex`, starts at 0).
- Adapters: EB sends `expiresAt`, per-item `remainingPercentage` and
  `vendorLimit`. P4D and LA (`parsefile.js` `parseDealRow`) send neither an
  end date nor capacity, and `p4d.js` / `la.js` drop deals that are full,
  expired, locked out or disabled before they reach the page.
- Sync: EB is cached 60 s (`CACHE_TTL_MS`) and synced by a 1-minute cron;
  P4D and LA have `syncIntervalMs` = 24 h.

## Goals

1. One row per group on each card, under the stats, in place of the current
   `CardOffers` lines: days-left badge, fill ring, group name as plain text,
   payout coloured green or red against retail. Tapping the row opens the
   group's deal page (version B in the mockups; no separate link icon).
2. Fill ring: share of the group's cap already taken. Hover (mouse) or tap
   (touch) shows "N% taken" (or "Full" / "Locked · …" / "No cap"),
   "X of Y units · Z left" when known, and "Up to N per person" when known.
3. Payout, profit and best card use the highest payout among groups still
   taking units (not full, not past end date, not locked). Groups no longer
   taking units stay on the card, greyed, below the open ones. A card with no
   open group shows as closed and Log Purchase doesn't preselect a group.
4. Store links become small pills (logo + store name + ↗), always at the
   bottom of the card, wrapping, with Log Purchase on the same line at the
   right.
5. Log Purchase opens with the best open group selected.
6. EB syncs every 30 minutes; P4D and LA every 3 hours.

## Non-goals

- No retail price-drop tag. No History button on the card (the snapshot
  history keeps being recorded; `DealHistoryButton` is removed from the
  card only). No price chart.
- No groups the user isn't a member of; no RefundHunter data.
- No change to how items are matched (UPC, single-item deals, one deal per
  connection per entry) or to MCP tools.
- No Best Buy / Amazon stock checks.

## Anti-goals

- A full or locked group must never be counted as the best payout or
  preselected in Log Purchase.
- No duplicate DOM layouts hidden with CSS (AGENTS.md: one layout per
  breakpoint via `useMatchMedia`).
- Nothing that only works on hover.

## Approaches considered

1. **Keep merging on the page (picked).** Extend the existing
   `groupDealsByProduct` to rank open offers first; add the new fields in the
   adapters; redesign the card footer. Smallest change, no API shape change.
2. Merge on the server (API returns products with offers). Would let alerts
   and MCP see merged products, but changes the API that Log Purchase, alerts
   and the AI tools use. Not needed now.
3. A saved product table keyed by UPC. Only useful for groups the user isn't
   in. Dropped.

The user handed the how to me; approach 1 is my call.

## Design

### Data (API)

Each deal gains, per deal (not per item):

- `expiresAt`: already set for EB; P4D/LA read it from the deals table row.
- `capacity`: `{ pct, committed, total, full, locked, userLimit }`, each
  nullable. EB: `pct` = 100 − the deal's item `remainingPercentage`
  (single-item deals; for several items, the lowest remaining), `userLimit`
  = `vendorLimit`; `committed`/`total` null. P4D/LA: from the table row.
- `available`: false when full, past end, or locked.

P4D/LA stop dropping full/locked deals (still drop disabled, inactive and
expired ones) so they can show greyed. Full and locked are already parsed
(`t_f_full`, `t_f_order_locked`).

Columns found by a signed-in read of P4D (91 rows) and LA (33 rows) on
2026-11-30; both sites have the same columns:

| Need | Column | Example | Notes |
|---|---|---|---|
| End date | item `f_expires` | `12/18/2026` | MM/DD/YYYY; deal-level `t_f_end_date` is null. Treat as end of that day, US Eastern (RefundHunter shows 04:59:59Z). Deal end = latest active item's. |
| Total cap | item `f_limit_total` | `3000`, `200` | Per item; deal-level `t_f_order_limit_total` is null. |
| Per person | item `f_limit_user`, else `t_f_order_limit_user` | null in samples | |
| Full | `t_f_full` (already parsed), `t_f_order_full` | `false` / null | |
| Units committed | **not in this table** | | See "P4D/LA capacity" below. |

**P4D/LA capacity (found 2026-11-30 in the signed-in P4D page):** the Deals
page shows "DEAL CAPACITY: 15.6%" only after the user presses COMMIT on a
deal. That press sends `POST …/_table/it@deals-card-sale/cmd/CommitDeal/
checkLoading/true/manualSave/0` for **one item**, and the page keeps the
reply in `dealCommit[f_id]`: `{ total: 3000, count: 468, capacity: 15.6,
locked, user, current: 0, … }` (`count` = units committed by everyone,
`current` = the user's own commitment, which stayed 0: nothing was
committed). So capacity costs one request per item, on a table that is not
read only and a command named CommitDeal. Doing that for ~90 P4D + ~30 LA
items every sync breaks `parsefile.js`'s read-only rule and is the kind of
traffic P4D's banner warns about ("Do not use bots or auto page refreshers
excessively. Your IP/Account could eventually get banned.").

**Decision (user, 2026-11-30): P4D/LA don't fetch units committed.** Their
rows show the ring only when full (100%); otherwise the ring is empty and
its popover reads "3,000 units wanted" (plus "Up to N per person" when
`f_limit_user` is set). EB gets the real fill from `remainingPercentage`.

Snapshots, alerts and commitments keep working on single deals.

**Server checks (my call):** adapters keep `status: 'active'` and add
`available`. Every place that decides a deal is live (`commits.js`
`requireLiveItem`, `pendingCommit.js`, `dealAlerts.js` `isLive`) also
requires `available !== false`, so commit, commit-later, send-tracking, MCP
Log Purchase and new-deal alerts all refuse a full or locked group. This is
an MCP behaviour change and gets an AI guide note.

**Stale cache on writes (my call):** write paths keep reading the cached
deal. Only EB takes commits from here and EB's API rejects a full or closed
deal itself, so a 30-minute-old cache can't commit to a full deal; the
provider's error is shown as today.

### Sync

- EB: `syncIntervalMs` = 30 min. Its 60 s page-open refresh also goes to
  30 min (EB gets `syncIntervalMs` and cached deals like the others).
- P4D and LA: `syncIntervalMs` = 3 h (was 24 h). They asked the user to slow
  down before 1.56, and P4D shows a "do not use bots or auto page
  refreshers excessively" banner; the user chose 3 h knowing that. Their
  1 h Sync now cooldown stays.
- Sync now still forces a refresh (existing manual cooldowns).
- Side effect the user accepted: new-EB-deal phone alerts can lag up to 30
  min; P4D/LA alerts up to 3 h.
- If a group warns or blocks, raise that adapter's interval.
- **Cron (my call):** the 1-minute cron stays; it skips connections not yet
  due via `skipFor` (`syncIntervalMs` − `DUE_EARLY_MS`). Check that
  `DUE_EARLY_MS` (5 min) still makes sense for EB's 30-minute interval
  (lower it to ~1 min). EB's Sync now cooldown stays 60 s.

### Grouping

`groupDealsByProduct`: sort open offers by payout, then closed ones by
payout. The entry is the best open offer (or the best closed one if none is
open, with a `closed` flag). Profit/best card follow from that as today.

### Card (below 1280px)

```
[img] Name (2-line clamp)
      UPC 195950823578
      Commitment note
PAYOUT   RETAIL   EST. PROFIT
BEST CARD …
OTHER CARDS …
──────────────────────────────
[19d] ◔ Points4Days      $601.00 ›   ← tappable row, open group
[ 3d] ◕ ElectronicsBuyer $590.00 ›
[   ] ● MaxOut (full)    $605.00     ← greyed, still tappable
──────────────────────────────
[Target ↗][Amazon ↗][Best Buy ↗]  [Log Purchase]
```

- Badge: time left, `Nh` under 24 h else `Nd`; amber when ≤ 3 days (same
  rule as today's urgent). Empty badge slot when no end date.
- Ring: 18px SVG; hidden when `capacity.pct` is null and not full. It is its
  own button (aria-label "46% taken") so tapping it shows the popover
  instead of opening the link; popover stays on screen (flip like
  `MoreActionsMenu`). Row tap target ≥ 44px on touch.
- Payout colour: green when ≥ retail, red when below; muted when closed.
- Name: plain text, no border.
- Store pill: 28px tall (44px hit area on touch), white pill with store
  logo and name, ↗ icon; falls back to the initial like today. Exact pill
  colours are the builder's call; they must read in dark and light themes.

### Table (1280px and up)

Same rules in the existing table: the Cashout column uses the new row
(badge, ring, name, payout) instead of `CashoutName` + `OfferEnds`; store
column uses the pills. Kept as a table.

### Log Purchase

`offerIndex` starts at the best open offer (index 0 after the new sort);
when the card is closed it starts with no group chosen and asks the user to
pick.

**Picking a closed group by hand (my call):** allowed, since the user may
already have bought the item. The picker marks it "Not taking units" and the
purchase is saved without committing (commit switches off, same as LA/P4D
today).

### Products where every group is closed (my call)

Treated like expired deals: hidden unless "Show expired" is on, sorted after
open ones, and not counted in the page's deal count.

## QA (per AGENTS.md)

- Unit: `groupDealsByProduct` ordering with open/closed mixes; capacity text
  builder; time-left label (hours, days, none, past).
- Adapter tests with fixture rows (full, locked, with/without capacity).
- Sync interval tests for all three adapters; Sync now still forces.
- Browser: 375 / 320 / 768 / 1280, dark and light; open the ring popover on
  touch, tap a row, open Log Purchase from a multi-group card.

## Left to the builder

- Pill visuals and the exact ring stroke colours (theme tokens).
- Whether the capacity/time-left helpers live in `cashoutDeals.js` or a new
  util.
- AI guide: `list_cashout_deals` output gains `capacity`/`available`; add a
  short guide note in the push that ships it.
