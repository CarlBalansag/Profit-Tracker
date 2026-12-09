# Active tasks

Shared ledger for agents/developers working on different branches at the same time. See `AGENTS.md`'s "Working with other agents in parallel" for the rules. Add a row before writing any code; remove it (or mark `Done`) in the same change that merges the branch.

| Branch | Task | Files / folders owned | Status | Started |
|---|---|---|---|---|
| feat-tracking-bulk-status | Change the status of every item sharing a tracking number at once (Statuses + Shipping) | profit-tracker-api/services/trackingStatusChange.js (new), profit-tracker-api/routes/sales.js + routes/inventory.js (one new POST route each), profit-tracker-app/src/pages/Statuses.jsx (group card), profit-tracker-app/src/pages/Shipping.jsx (rows), profit-tracker-app/src/components/UI/GroupStatusChange* (new), tests for these | In progress | 2026-12-09 |
