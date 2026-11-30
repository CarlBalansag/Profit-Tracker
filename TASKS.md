# Active tasks

Shared ledger for agents/developers working on different branches at the same time. See `AGENTS.md`'s "Working with other agents in parallel" for the rules. Add a row before writing any code; remove it (or mark `Done`) in the same change that merges the branch.

| Branch | Task | Files / folders owned | Status | Started |
|---|---|---|---|---|
| fix-discord-429 | Error alerts: wait and retry when Discord answers 429, resend alerts that never went out, log what Discord said; same for /recap registration | profit-tracker-api/services/errorReports.js, routes/discordInteractions.js, services/notificationRun.js (resend hook) + tests | Ready for batch push | 2026-11-30 |
