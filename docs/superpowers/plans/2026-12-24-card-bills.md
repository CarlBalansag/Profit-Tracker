# Card Bills Implementation Plan

**Goal:** Full card bill and payment tracking over MCP and on the Credit Card page.
**Architecture:** One read service and one write service, called by both the MCP tools and the web routes. The page renders what the API returns and does no money math.
**Tech stack:** Prisma/Postgres, Express, zod, React + TanStack Query, vitest.
**Spec:** docs/superpowers/specs/2026-12-24-card-bills-design.md
**Execution:** native, in branch `feat-card-bills`, then one fresh reviewer.

## Global constraints
- Decimal math only; existing tool inputs and answers keep working; read tools write nothing.
- No real balances, banks or card details in the repo (it is public).
- What's New and the guide's version note wait for the push.

## Review focus
- Undoing or removing a payment out of order leaves a bill marked paid.
- A hand-made paid mark is lost when a payment is undone.
- Closing or due day 29–31 in February, and in calendar events.
- The same `external_id` sent twice at once.
- One user reaching another user's card, bill or payment by id.

## Tasks
- [ ] **1. Schema and days.** `prisma/schema.prisma`, migration `20261224000000_card_bill_details`, `validation/schemas.js` (1–31), `CustomCardModal.jsx`, `calendarEvents.js`, `calendarFeed.js`. Test: day 31 saves; a February due date is the 28th.
- [ ] **2. Read side.** `cardBills.js`: `presentBill` fields above, `billTotals(rows)`, `loadBill(client, pm, dueDate)`, `listCardBills` returns `totals`.
- [ ] **3. Write side.** `cardBillWrites.js`: `recordCardPayment(prisma, ctx, input)`, `setCardBill(prisma, ctx, input)`, `removeCardPayment(prisma, ctx, id)` with `ctx = { userId, source, today }`; each returns `{ bill, activity_id, ... }`. Undo rules in `activityLog.js`.
- [ ] **4. MCP and guide.** `routes/mcp.js`, `shared/aiGuide.mjs` body. Test: the request's verification checklist.
- [ ] **5. Routes and To-Do.** `GET /creditcard/bills`, `POST /creditcard/payments`, `DELETE /creditcard/payments/:id`, `PUT /creditcard/bills`; To-Do detail shows what is left. Tests: ownership, web write visible over MCP and the reverse.
- [ ] **6. Page.** `BillsSummary.jsx`, `BillPanel.jsx`, `PaymentModal.jsx`, `StatementModal.jsx`, `useCardBills.js`; `cardWallet.js` uses the recorded bill. Tests for each state: unset, partial, paid, $0, credit, unconfigured.
- [ ] **7. Verify.** Real Postgres test of migration, concurrency and undo; full API and app suites once; fresh review.
