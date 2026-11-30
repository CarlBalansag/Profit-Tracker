# Active tasks

Shared ledger for agents/developers working on different branches at the same time. See `AGENTS.md`'s "Working with other agents in parallel" for the rules. Add a row before writing any code; remove it (or mark `Done`) in the same change that merges the branch.

| Branch | Task | Files / folders owned | Status | Started |
|---|---|---|---|---|
| feat-multi-sale-followups | Multi-item sale follow-ups: Statuses grouped card (title, contents, units, Mark all paid, box link layout), Shipping grouped row title, one To-Do per sale, Cash Flow owed one row per sale | profit-tracker-app/src/pages/Statuses.jsx + test, Shipping.jsx + test, src/components/Sales/ExtraBoxes.jsx; profit-tracker-api/services/todos.js, services/cashFlow.js + tests | Ready for batch push | 2026-11-30 |
| feat-error-reports | Error alerts + Report an issue page + Discord /recap | profit-tracker-api/services/errorReports.js, routes/errorReports.js, routes/discordInteractions.js, middleware/errorHandler.js, index.js, prisma (ErrorReport); profit-tracker-app/src/utils/errorReporter.js, monitoring.js, main.jsx, hooks/useApi.js (apiFetch only), pages/ReportIssue.jsx, Layout/Sidebar.jsx + pageList.js, App.jsx, lazyPages.js; qa/harness.cjs (errorReport) | Ready for batch push | 2026-11-30 |
