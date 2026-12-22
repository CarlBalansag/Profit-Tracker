# Transactions search: find a record by any detail

Small change. Approved 2026-12-21.

## Why

The search box on Transactions only matched product, store and place sold. The
owner wants to find a record from whatever detail is at hand: type "best buy"
and see everything Best Buy appears in, or paste a tracking number off a box
and land on the record it belongs to.

## Goals

- One box searches every detail a row carries, including hidden columns.
- Tracking and order numbers match however they're typed (spaces, dashes, case).
- Searching a purchase's tracking number shows the purchase **and its sales**
  (owner's pick). Sale rows already carry their purchase's tracking number,
  order # and store, so this falls out of searching what each row carries.
- When a row matched on something not visible on it, say what matched.

## Non-goals

- Note threads (the note button's `TransactionNote`s): not loaded on this page;
  would need an API change.
- Search on other pages; date search (the date filter covers it).
- Fuzzy / typo-tolerant matching.

## Anti-goals

- Near-miss hits on tracking or order numbers.
- Typing that lags on a large inventory.
- Short numbers like "12" matching every amount on the page.

## Approaches considered

1. **Client-side helper (picked).** All the data is already in the browser;
   a small util builds a per-row index once per data load and the page filters
   with it. No API work, fast typing, unit-testable.
2. Server-side search endpoint: API work and a round trip per keystroke for
   data the page already has.
3. Fuzzy library (e.g. Fuse.js): new dependency, and fuzzy hits are wrong for
   tracking and order numbers.

## Design

- `profit-tracker-app/src/utils/transactionSearch.js`
  - Index per row (built when rows are built, not per keystroke).
  - Every row: product, store, store account, order #, purchase tracking,
    card, category, notes, status label.
  - Sale rows also: place sold, buyer, sale tracking numbers (incl. extras),
    payout account.
  - Amounts (cost, sale, profit, fees, cashback, unit cost, unit price, tax,
    shipping): only for a word containing `.` or `$`, exact to the cent.
  - Matching: split on whitespace; every word must match some field. Case and
    accents ignored. Tracking and order fields also compared with spaces and
    dashes removed, and the whole query (spaces/dashes removed) may match one
    of them, so a tracking number pasted with spaces still hits.
  - Returns what matched so the page can explain it.
- `Transactions.jsx`
  - Filter uses the helper instead of the three-field check.
  - "Matched: <field> <value>" line under the product name, in the table and
    the phone cards, when no matched field is visible on that row (hidden
    column, or a field with no column such as a sale row's purchase tracking).
    Desktop counts `visibleCols`; phone also counts `CARD_BUILT_IN`.
  - Placeholder: "Search store, product, tracking #, order #…"
- Tests: unit tests for the helper; a page test for the box.

## Left to the builder

Exact field labels in the hint, hint styling (theme tokens, truncates on one
line), and how many matched fields the hint lists.
