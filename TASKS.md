# Active tasks

Shared ledger for agents/developers working on different branches at the same time. See `AGENTS.md`'s "Working with other agents in parallel" for the rules. Add a row before writing any code; remove it (or mark `Done`) in the same change that merges the branch.

| Branch | Task | Files / folders owned | Status | Started |
|---|---|---|---|---|
| feat-cashout-group-rows | Cashout card group rows, fill ring, store pills, sync timing (EB 30 min, P4D/LA once a day) | profit-tracker-api/services/cashouts/{parsefile,p4d,la,eb,commits,pendingCommit,dealAlerts,service,syncScheduler}.js, profit-tracker-api/test/cashout*.test.mjs, shared/aiGuide.mjs, profit-tracker-app/src/utils/cashoutDeals.js, profit-tracker-app/src/pages/Cashout.jsx, profit-tracker-app/src/components/Cashout/GroupRow.jsx | In progress | 2026-11-30 |
