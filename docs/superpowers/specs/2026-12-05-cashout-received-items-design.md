# LA / Points4Days received items, read on each deals check: design

Status: approved by the user 2026-12-05. Plan: `docs/superpowers/plans/2026-12-05-cashout-received-items.md`.

## Why

When LA or Points4Days scans in a package, the user today has to notice it on their site and move
the sale to Waiting for Payment by hand. The app already signs in to both sites to read deals, and
can already read their Receiving Analytics table (Settings > Data import > Pull from LA/P4D). Reading
that table on every deals visit keeps cash-out sales up to date with no extra sign-ins.

Points4Days confirmed (2026-12-03) that signing in every 3 hours to read is fine for a user who
fulfils their commitments. LA has not confirmed yet, so LA stays once a day.

## Goals

- Every time the app visits LA or P4D (scheduled check or **Sync now**), it reads the deals **and**
  the received items in the same signed-in session.
- P4D is checked every **3 hours** again; LA stays **once a day** until LA says more is fine.
- When a received item certainly belongs to one sale, move that sale to **Waiting for Payment** on
  its own, the same step email receipts already use, with Undo.
- Anything not certain becomes a **To-Do** for the user to sort out by hand.
- No new page: results on Statuses and To-Do.

## Non-goals

- Marking sales Paid. (The table has a paid flag; using it is a possible later step, not this one.)
- Commitments or units taken.
- EB (it has its own API and flow).
- The sites' official received-items API. It needs the calling IP on a firewall list that takes only
  single addresses, and Render's outbound addresses are shared ranges. Dropped for now; can be added
  later (home-server relay or a Render dedicated IP) without changing the rest of this design.

## Anti-goals (a failure even if it "works")

- More sign-ins than today's schedule plus the user's own Sync now presses.
- Changing money on its own: sale price, fees and profit are never written by this feature.
- Moving a sale when the match is a guess.
- A failed received-items read breaking the deals check (or the other way round).

## Approach (user picked B)

- A. Read the table each visit, act, throw it away. No new table, but unmatched rows have nowhere
  to live (To-Dos are worked out from records on each read).
- **B. Save every received row, then match from the saved rows.** One new table. To-Dos come from
  unmatched rows and clear themselves once the user logs or fixes the sale; re-matching is free.

Source of the rows: the user first looked at the official API (above), then chose reading the
Receiving Analytics table during the deals visit, since P4D OK'd the visits and it needs no setup.

## Design

### Timing

- `p4d.js`: `syncIntervalMs` back to 3 hours (the once-a-day change is on `feat-cashout-group-rows`,
  commit 4589611; change P4D back on that branch and build on top). `la.js` stays 24 hours.
- The saved sign-in lasts 6 hours (`SESSION_TTL_MS`), so a 3-hour check often reuses it.
- After a successful deals read in `fetchConnectionDeals` (scheduled, page load past due, or Sync
  now), if the adapter has `fetchReceivedItems`, read the received items with the same session.
  Best effort: its failure is recorded on the connection (`received_last_error`) and logged, never
  thrown into the deals result. A deals failure skips the received read for that visit.
- The read is read-only, from the table the site marks read only, as today's import does.

### Storage

`CashoutConnection` gains `received_checked_at` and `received_last_error`.

New `CashoutReceivedItem`: user, connection, provider, `line_id` (the site's row ID; unique per
connection), receipt ID, created date, item text, qty, unit price as the import computes it
(`parsefileUnitPrice`: price plus commission), commission, status, delivery, verified, void, paid,
tracking numbers (array, upper-cased), `sale_id` (nullable), `match_state` (`matched` | `unmatched`
| `ambiguous` | `mismatch`), `problem` (short text), `first_seen_at`, `updated_at`. Upsert by
(connection, line_id): rows change later (verified, voided), so each read updates them. Rows that
are no longer in the site's table are left as they are.

### Matching (after every read; To-Dos re-check live against current sales)

Received rows are matched in groups by tracking number (one box can hold several rows, e.g. two
colours of the same item on one receipt). Item names are **not** compared: the sites name products
differently from the stores.

Five checks, scored "N of 5". A sale moves only on **5 of 5**; anything less is a To-Do showing the
score and which checks failed (user's decision: all checks required, no weighted threshold).
1. **Tracking number identical**: candidate sales are the user's sales (any platform, not deleted)
   whose tracking number, box tracking numbers or inventory tracking number equals one of the rows'
   tracking numbers.
2. **Fits exactly one sale**: a multi-item sale (`sale_group_id`) counts as one sale, and its rows
   are fitted to its lines by price and quantity. When several separate sales share the tracking
   number, price and quantity must pick exactly one sale for each row; two sales with the same
   tracking, price and quantity can't be told apart -> `ambiguous`.
3. **Quantity**: received quantity is not more than the sale's. Less than the sale's is not a
   failure: the sale shows "1 of 2 received" and waits; it moves once everything is in.
4. **Price**: each row's unit price (price plus commission, the site's TOTAL PRICE) equals the sale
   line's price within a cent. A different price gets its own To-Do, worded as a wrong scan:
   "Points4Days scanned the Meta Quest 3S at $262.00, your sale says $270.00. Check with them."
   (Skipped when the sale has no price yet.)
5. **Date**: the row's created date is on or after the purchase date.

5 of 5 -> `matched`. If the sale is in Outbound / Delivered to Provider / Scanned In and everything
is received, apply the existing `receipt_received` transition (to Waiting for Payment), logged in
Activity with Undo, source "LA" / "Points4Days". Sales already Waiting for Payment or Paid are only
linked. No tracking or no candidate -> `unmatched`; failed price/quantity/date -> `mismatch` (sale
linked, not moved). A row that turns void after it matched -> `mismatch` ("voided by LA").

A sale is only moved once; later rows just link. Rows created before the
feature ships are saved and linked but never move a sale on the first read (no surprise mass moves
from old history); only rows first seen after that read can move one.

### Where it shows

- **Statuses:** at the top, one line per LA / P4D connection: "Points4Days received items: checked
  2:05 PM", plus any last error. Sale cards with linked rows show "Received by P4D · Dec 2 · 2 of 2"
  (received qty of the sale's qty).
- **To-Do:** one item per unmatched / ambiguous / mismatch receipt (grouped by receipt ID), with
  what's wrong and a link to the sale(s) or to Record Sale. Snooze/Dismiss work as for other To-Dos.
  Items go away once matching succeeds.
- **Settings > Data import:** "Pull from LA/P4D" stays as it is (it signs in on request).
- **AI tools:** `get_todos` will list the new To-Do items, and LA/P4D freshness text changes back to
  "every 3 hours" for P4D, so the AI guide gets a note at that push.

### Calls made while planning (marked as such)

- Matching is one pure function used twice: after each read (it writes links and moves sales) and
  inside the To-Do builder (read only), so a To-Do clears as soon as the user fixes the sale; the
  sale itself moves on the next read or Sync now.
- Rows first seen on a connection's very first read are "baseline": linked if they match, but they
  never move a sale and never make a To-Do (no flood of old history).
- Moves are logged in Activity with a new source `cashout` (Undo works like the email moves), shown
  with a small "Cash-out check" tag.
- The site's DELIVERY column isn't stored (nothing uses it).

## Left to the builder

Exact column types and indexes, copy wording, card layout (phone first, per AGENTS.md), how the
received read hooks in next to `fetchConnectionDeals` without slowing the deals reply, reuse of
`importSold.js` (`parseParsefileTableRows`, tracking lists) and `email/automations.js` (receipt
transition), and test layout.
