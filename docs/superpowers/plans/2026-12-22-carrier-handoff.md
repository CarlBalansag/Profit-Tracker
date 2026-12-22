# Carrier handoff Implementation Plan

> **For agentic workers:** executed natively in one session (superpowers:executing-plans), then one fresh reviewer.

**Goal:** One box of a sale can carry two tracking numbers (FedEx, then USPS) and is tracked as one package.
**Architecture:** One new aligned array column on Sales. Pure rules in `services/saleTracking.js` (saving) and `services/tracking.js` (checking); one shared UI component per box.
**Tech Stack:** Express, Prisma/Postgres, React, Vitest.
**Spec:** docs/superpowers/specs/2026-12-22-carrier-handoff-design.md

## Global Constraints
- Column `handoff_tracking_numbers String[] @default([])`, box order, `""` = none, trailing blanks trimmed.
- Phone first: controls at least 44px on touch, long numbers wrap, one layout.
- No What's New or AI guide *version note* here; both are written at the push to `main`. The guide body is updated.

## Review Focus
- Editing boxes from a client that doesn't send handoffs: each stays with its own box.
- USPS refuses/fails/is rate limited: FedEx still moves the sale; the noon check doesn't stall.
- "Delivered to USPS" from FedEx: sale stays Outbound.
- The user moves a number from "Box 2" to the handoff field: it stops being a box.
- A sale of several items: every item gets the number, one Undo removes it from all.

### Task 1: Save it (API)
Files: schema.prisma, migration `20261222100000_sale_handoff_tracking`, services/saleTracking.js, validation/schemas.js, routes/sales.js, routes/inventory.js (select), services/transactionEdit.js. Test: test/saleHandoff.test.mjs.
Produces: `cleanTracking(value) -> string|null`, `cleanBoxes(main, extras, handoffs) -> { extra_tracking_numbers, handoff_tracking_numbers }`, `boxesPatch(existing, body) -> patch`.
- [ ] Failing tests for the Review Focus saving cases; implement; pass; commit.

### Task 2: Check it (API)
Files: services/carriers/fedex.js, services/tracking.js, services/trackingDaily.js. Test: test/saleHandoff.test.mjs, trackingDaily.test.mjs, tracking.test.mjs.
Produces: `boxDelivered(sale, index)`; `refreshSharedTracking` returns `handoff_info`.
- [ ] Failing tests (postal wording, either carrier delivers, restricted, pre-transit doesn't ask, rate limit); implement; pass; commit.

### Task 3: Show and enter it (app)
Files: utils/handoff.js, components/Sales/CarrierHandoff.jsx, ExtraBoxes.jsx, Shipping.jsx, AddSale.jsx, TransactionDetailModal.jsx, transactionRow.js, transactionColumns.js. Tests beside each.
- [ ] Failing tests; implement; pass; commit.

### Task 4: Matching and AI tools
Files: services/cashouts/receivedSync.js, services/trackingStatusChange.js, routes/mcp.js, shared/aiGuide.mjs.
- [ ] Failing tests; implement; pass; commit.

### Task 5: Full suites, fresh review, merge into local readymain
