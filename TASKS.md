# Active tasks

Shared ledger for agents/developers working on different branches at the same time. See `AGENTS.md`'s "Working with other agents in parallel" for the rules. Add a row before writing any code; remove it (or mark `Done`) in the same change that merges the branch.

| Branch | Task | Files / folders owned | Status | Started |
|---|---|---|---|---|
| feat-cashout-group-rows | Cashout card group rows, fill ring, store pills, sync timing (EB 30 min, P4D/LA once a day) | profit-tracker-api/services/cashouts/{parsefile,p4d,la,eb,commits,pendingCommit,dealAlerts,service,syncScheduler}.js, profit-tracker-api/test/cashout*.test.mjs, shared/aiGuide.mjs, profit-tracker-app/src/utils/cashoutDeals.js, profit-tracker-app/src/pages/Cashout.jsx, profit-tracker-app/src/components/Cashout/GroupRow.jsx | In progress | 2026-11-30 |
| feat-cashout-received | LA/P4D received items read on each deals visit, matched to sales (5 checks), To-Dos + Statuses; P4D back to 3 h | profit-tracker-api/services/cashouts/{p4d,service,syncScheduler,importSold,receivedMatch,receivedSync}.js, services/{todos,activityLog}.js, routes/{cashouts,mcp}.js, prisma schema + new migration, qa/harness.cjs, shared/aiGuide.mjs; profit-tracker-app/src/{pages/Statuses.jsx,hooks/useApi.js,components/Activity/ActivityFeed.jsx}; related tests | Ready for batch push | 2026-12-05 |
