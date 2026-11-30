# Active tasks

Shared ledger for agents/developers working on different branches at the same time. See `AGENTS.md`'s "Working with other agents in parallel" for the rules. Add a row before writing any code; remove it (or mark `Done`) in the same change that merges the branch.

| Branch | Task | Files / folders owned | Status | Started |
|---|---|---|---|---|
| feat-multi-item-sale | Record Sale with several items: one total split by cost (or a price each), fees/shipping/tax split by price share, saved together with one Undo as a sale group; "1 of 3" tag on Transactions; tracking and Completed apply to the whole group | profit-tracker-app/src/pages/AddSale.jsx + test, src/utils/saleSplit.js (new), src/pages/Transactions.jsx (sale group tag), src/components/Dashboard/PipelineStatusPicker.jsx (group note); profit-tracker-api/routes/sales.js (POST /batch, group tracking, group complete), routes/inventory.js (list returns sale_group_id), validation/schemas.js, services/workflowPipeline.js (saleGroupId), prisma/schema.prisma (Sales.sale_group_id) + new migration, tests | Ready for batch push | 2026-11-29 |
