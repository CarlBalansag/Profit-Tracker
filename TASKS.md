# Active tasks

Shared ledger for agents/developers working on different branches at the same time. See `AGENTS.md`'s "Working with other agents in parallel" for the rules. Add a row before writing any code; remove it (or mark `Done`) in the same change that merges the branch.

| Branch | Task | Files / folders owned | Status | Started |
|---|---|---|---|---|
| feat-sale-tax-exempt-group | New sales to a Tax Exempt group are saved exempt (server + Record Sale/Add Transaction prefill) | profit-tracker-api/services/saleTax.js, routes/sales.js, routes/inventory.js, routes/mcp.js, services/cashouts/logPurchase.js, services/cashouts/importSold.js, services/transactionEdit.js; profit-tracker-app/src/utils/saleTax.js, pages/AddSale.jsx, pages/AddTransaction.jsx; shared/aiGuide.mjs | Ready for batch push | 2026-11-30 |
| remove-discord-deals | Remove the Discord LA deal reader (no longer needed) | profit-tracker-api/services/cashouts/discordDeals.js (deleted), services/cashouts/syncScheduler.js (call), test/discordDeals.test.mjs (deleted), comments in services/errorReports.js + routes/discordInteractions.js + prisma/schema.prisma | Ready for batch push | 2026-11-30 |
