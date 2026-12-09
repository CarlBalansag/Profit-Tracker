# Active tasks

Shared ledger for agents/developers working on different branches at the same time. See `AGENTS.md`'s "Working with other agents in parallel" for the rules. Add a row before writing any code; remove it (or mark `Done`) in the same change that merges the branch.

| Branch | Task | Files / folders owned | Status | Started |
|---|---|---|---|---|
| feat-dashboard-notes | Dashboard notes: one per-user reminder note in a dialog from the Dashboard header | profit-tracker-app/src/pages/Dashboard.jsx (header buttons only), profit-tracker-app/src/components/Dashboard/DashboardNotes*, profit-tracker-app/src/hooks/useDashboardNote*, profit-tracker-api/routes/dashboardNote.js, profit-tracker-api/index.js (mount line), qa/harness.cjs (fixture route + model), profit-tracker-api/prisma/schema.prisma (new DashboardNote model), new migration | In progress | 2026-12-09 |
