# Active tasks

Shared ledger for agents/developers working on different branches at the same time. See `AGENTS.md`'s "Working with other agents in parallel" for the rules. Add a row before writing any code; remove it (or mark `Done`) in the same change that merges the branch.

| Branch | Task | Files / folders owned | Status | Started |
|---|---|---|---|---|
| feat-multi-sale-followups | Multi-item sale follow-ups: Statuses grouped card (title, contents, units, Mark all paid, box link layout), Shipping grouped row title, one To-Do per sale, Cash Flow owed one row per sale | profit-tracker-app/src/pages/Statuses.jsx + test, Shipping.jsx + test, src/components/Sales/ExtraBoxes.jsx; profit-tracker-api/services/todos.js, services/cashFlow.js + tests | Ready for batch push | 2026-11-30 |
| feat-dashboard-custom-range | Dashboard "Custom" date range: calendar picker (sheet on phones), API date=Custom&from&to, Transactions shows the same days when opened from a card | profit-tracker-api/routes/analytics.js (dashboard route), validation/schemas.js (analyticsDashboardQuery), test/dashboardCustomRange.test.mjs; profit-tracker-app/src/pages/Dashboard.jsx, Transactions.jsx, src/components/Dashboard/DateRangePicker.jsx, src/utils/dateRange.js, src/hooks/useApi.js (dashboardQuery) + tests | Ready for batch push | 2026-11-30 |
