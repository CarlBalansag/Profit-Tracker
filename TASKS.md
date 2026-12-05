# Active tasks

Shared ledger for agents/developers working on different branches at the same time. See `AGENTS.md`'s "Working with other agents in parallel" for the rules. Add a row before writing any code; remove it (or mark `Done`) in the same change that merges the branch.

| Branch | Task | Files / folders owned | Status | Started |
|---|---|---|---|---|
| feat-eb-v2 | Move the ElectronicsBuyer connection to /v2/api (prices per deal item) | profit-tracker-api/services/cashouts/{eb,dealPresenter,pendingCommit,service}.js, routes/mcp.js (cashout deal tools), shared/aiGuide.mjs, EB tests + fixtures; profit-tracker-app/src/pages/Cashout.jsx (Log Purchase payout, item picker) | Ready for batch push | 2026-12-05 |
