# Active tasks

Shared ledger for agents/developers working on different branches at the same time. See `AGENTS.md`'s "Working with other agents in parallel" for the rules. Add a row before writing any code; remove it (or mark `Done`) in the same change that merges the branch.

| Branch | Task | Files / folders owned | Status | Started |
|---|---|---|---|---|
| feat-inventory-cashout-tabs | Inventory tabs: cash-outs taking my items + other cash-outs (market feeds) | profit-tracker-app/src/pages/Inventory.jsx, profit-tracker-app/src/components/Inventory/CashoutTabs*, profit-tracker-api/routes/cashouts.js (new GET routes only), profit-tracker-api/services/cashouts/stockMatch.js, profit-tracker-api/services/marketFeeds/ | Ready for batch push (not merged) | 2026-12-09 |
| feat-store-tax-exempt-purchases | Store "Tax-exempt purchases" switch pre-ticks Tax Exempt on new purchases (Add Transaction, MCP add_purchase); needs AI_GUIDE_UPDATES note at main push | profit-tracker-app/src/components/Settings/Vendors.jsx, profit-tracker-app/src/pages/AddTransaction.jsx, profit-tracker-api/routes/platforms.js (tax switch), profit-tracker-api/routes/mcp.js (add_purchase), shared/aiGuide.mjs | Ready for batch push (not merged) | 2026-12-11 |
| feat-cashout-moved-todo | Low-priority To-Do to confirm sales LA/P4D auto-moved to Waiting for Payment (one per check, clears when paid) | profit-tracker-api/services/todos.js, profit-tracker-app/src/components/Todos/TodoItem.jsx, profit-tracker-app/src/components/Dashboard/TodoSummary.jsx, profit-tracker-app/src/hooks/useTodoActions.js, shared/aiGuide.mjs | In progress | 2026-12-15 |
