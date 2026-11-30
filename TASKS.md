# Active tasks

Shared ledger for agents/developers working on different branches at the same time. See `AGENTS.md`'s "Working with other agents in parallel" for the rules. Add a row before writing any code; remove it (or mark `Done`) in the same change that merges the branch.

| Branch | Task | Files / folders owned | Status | Started |
|---|---|---|---|---|
| feat-money-map-stages | Cash Flow: split "Sold, unpaid" into not-delivered vs waiting for payout; new KPI tiles (Sold, Paid, Owed, Spent) with a date range | profit-tracker-api/services/cashFlow.js, profit-tracker-api/test/cashFlowOverview.test.mjs, profit-tracker-app/src/components/CashFlow/MoneyMap.jsx, profit-tracker-app/src/pages/CashFlow.jsx, profit-tracker-app/src/test/cashFlowFixture.js, profit-tracker-app/src/pages/screenReader.test.jsx, profit-tracker-app/src/components/CashFlow/RangeBar.jsx, profit-tracker-app/src/hooks/useCashFlowRange.js, profit-tracker-app/src/hooks/useApi.js, profit-tracker-api/routes/analytics.js, profit-tracker-app/src/components/CashFlow/TaxReservePanel.jsx (removed) | Ready for batch push | 2026-11-30 |
