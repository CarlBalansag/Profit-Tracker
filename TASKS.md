# Active tasks

Shared ledger for agents/developers working on different branches at the same time. See `AGENTS.md`'s "Working with other agents in parallel" for the rules. Add a row before writing any code; remove it (or mark `Done`) in the same change that merges the branch.

| Branch | Task | Files / folders owned | Status | Started |
|---|---|---|---|---|
| feat-eb-commit-pause | Pause EB committing from the app (Log Purchase records only, no commit prompt or commit To-Dos) until the EB rework | profit-tracker-api/services/cashouts/{appCommits,registry,logPurchase,pendingCommit}.js, routes/cashouts.js, services/todos.js, routes/mcp.js (two tool descriptions), shared/aiGuide.mjs, related tests | In progress | 2026-12-05 |
