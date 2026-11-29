# Active tasks

Shared ledger for agents/developers working on different branches at the same time. See `AGENTS.md`'s "Working with other agents in parallel" for the rules. Add a row before writing any code; remove it (or mark `Done`) in the same change that merges the branch.

| Branch | Task | Files / folders owned | Status | Started |
|---|---|---|---|---|
| feat-multi-item-purchase | Several items on one purchase receipt (shared details, tax split by price, same-receipt tag) | profit-tracker-app/src/pages/AddTransaction.jsx, profit-tracker-app/src/hooks/receiptUpload.js, profit-tracker-app/src/pages/Transactions.jsx (receipt tag only), profit-tracker-api/routes/inventory.js (new batch route), profit-tracker-api/validation/ (batch schema), profit-tracker-app/src/utils/receiptSplit.js + tests, API batch test | Ready for batch push (needs a What's New entry; no MCP change) | 2026-11-29 |
