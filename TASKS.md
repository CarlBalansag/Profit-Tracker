# Active tasks

Shared ledger for agents/developers working on different branches at the same time. See `AGENTS.md`'s "Working with other agents in parallel" for the rules. Add a row before writing any code; remove it (or mark `Done`) in the same change that merges the branch.

| Branch | Task | Files / folders owned | Status | Started |
|---|---|---|---|---|
| remove-discord-deals | Remove the Discord LA deal reader (no longer needed) | profit-tracker-api/services/cashouts/discordDeals.js (deleted), services/cashouts/syncScheduler.js (call), test/discordDeals.test.mjs (deleted), comments in services/errorReports.js + routes/discordInteractions.js + prisma/schema.prisma | Ready for batch push | 2026-11-30 |
