# Active tasks

Shared ledger for agents/developers working on different branches at the same time. See `AGENTS.md`'s "Working with other agents in parallel" for the rules. Add a row before writing any code; remove it (or mark `Done`) in the same change that merges the branch.

| Branch | Task | Files / folders owned | Status | Started |
|---|---|---|---|---|
| feat-record-sale-redesign | Record Sale redesign: stacked item list on the left, the sale on the right (phone: list + sale bar); price each item; units from oldest batches first; one fee/label; several tracking numbers (boxes) per sale | profit-tracker-app/src/pages/AddSale.jsx + tests, src/components/Sales/SalePicker.jsx + test, src/utils/saleSplit.js, src/utils/saleProducts.js (new), src/index.css (sale rows), src/components/Sales/ExtraBoxes.jsx (new) + Statuses.jsx/Shipping.jsx (show/edit boxes); profit-tracker-api/prisma (Sales.extra_tracking_numbers/extra_tracking_info + migration), routes/sales.js, routes/inventory.js (select), services/tracking.js, validation/schemas.js, tests | Ready for batch push | 2026-11-30 |
| feat-eb-commit-toggles | Commitments: per-purchase "Commit to EB" / "Send tracking to EB" checkboxes on not-committed rows | profit-tracker-api/prisma (CashoutCommitment), services/cashouts/pendingCommit.js + commits.js, routes/cashouts.js, shared/aiGuide.mjs; profit-tracker-app/src/pages/Cashout.jsx (CommitmentsPanel), hooks/cashout mutations | Ready for batch push (needs an AI_GUIDE_UPDATES note at the main push) | 2026-11-30 |
