# Active tasks

Shared ledger for agents/developers working on different branches at the same time. See `AGENTS.md`'s "Working with other agents in parallel" for the rules. Add a row before writing any code; remove it (or mark `Done`) in the same change that merges the branch.

| Branch | Task | Files / folders owned | Status | Started |
|---|---|---|---|---|
| feat-speed-bench | Before/after speed benchmark | qa/bench/, .gitignore | In progress | 2026-12-25 |
| feat-parallel-ci (on top of feat-speed-bench, feat-shared-test-db, feat-faster-requests, feat-faster-startup), feat-faster-calendar-deals | Speed work: shared test database and leak check, Goals requests, API startup, CI side by side, calendar and cash-out deals requests | profit-tracker-api/test/, profit-tracker-api/vitest.config.mjs, qa/bench/, profit-tracker-app/src/data/pagePrefetch*, profit-tracker-api/services/ (goalProgress, todos, cloudinary, calendarFeed, dataReset, privateReceipts, push, email), profit-tracker-api/services/cashouts/ (service, dealAlerts), profit-tracker-api/routes/calendarEvents.js, profit-tracker-api/monitoring.js, profit-tracker-api/routes/ (receipts, email, mcp), .github/workflows/qa.yml | In progress | 2026-12-25 |
| feat-faster-import (on top of feat-faster-calendar-deals) | Save a cashout import in batches | profit-tracker-api/services/cashouts/importSold.js, profit-tracker-api/test/cashoutImportPostgres.test.mjs | In progress | 2026-12-25 |
| feat-faster-first-load (on top of feat-faster-import) | Smaller first load and card logos | profit-tracker-app/vite.config.js, profit-tracker-app/src/{main.jsx,pages/lazyPages.js,data/{pagePrefetch,persistedCache,version}.js,utils/{lazyDialog.jsx,errorReporter.js},components/{lazyDialogs.js,Layout/,TransactionDetails/,Tutorial/,Settings/IssuerLogo.jsx},context/TutorialContext.jsx,pages/ReportIssue.jsx,assets/payment_methods/}, qa/live-check.mjs | In progress | 2026-12-25 |
