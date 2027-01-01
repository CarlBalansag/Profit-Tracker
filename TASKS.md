# Active tasks

Shared ledger for agents/developers working on different branches at the same time. See `AGENTS.md`'s "Working with other agents in parallel" for the rules. Add a row before writing any code; remove it (or mark `Done`) in the same change that merges the branch.

| Branch | Task | Files / folders owned | Status | Started |
|---|---|---|---|---|
| `fix-tax-exempt-totals` | Tax Exempt page: totals for exempt purchases and exempt sales kept apart, store refunds subtracted | `profit-tracker-app/src/pages/TaxExempt.jsx`, `profit-tracker-app/src/components/PageLoader.jsx`, `profit-tracker-app/src/pages/taxExempt*.test.jsx` | Ready for batch push | 2026-12-28 |
| `feat-tax-release-a` | Paid needs a date and amount everywhere, year-end check, read-only tax method comparison, date ranges in the user's time zone | `profit-tracker-api/services/{statusTransitions,trackingStatusChange,transactionEdit,scheduleCBooks,scheduleC,taxBasis,yearEndCheck,userTime}.js`, `profit-tracker-api/routes/{sales,scheduleC,analytics}.js`, `profit-tracker-app/src/components/{UI,Dashboard,ScheduleC}` | Ready for batch push | 2026-12-28 |
| `fix-db-wake-timeout` | API waits up to 15 s for a sleeping Neon database instead of failing at 5 s | `profit-tracker-api/{prisma,index}.js`, `profit-tracker-api/services/databaseConnection.js`, `profit-tracker-api/test/databaseConnection.test.mjs` | Ready for batch push | 2026-12-29 |
| `fix-card-bill-tests` | Tests that broke once their fixed December dates passed | `profit-tracker-api/test/{cardBills,emailPrefill,emailLinkLogged}Postgres.test.mjs` | Ready for batch push | 2026-12-29 |
| fix-bill-labels | Card bill labels: "Assumed paid" and "No reselling owed" instead of "Unpaid". At push: AI guide update entry (new list_card_bills statuses) | profit-tracker-api/services/cardBills.js, profit-tracker-app/src/utils/cardBills.js, components/CreditCard/BillsSummary.jsx | Ready for batch push | 2026-12-27 |
| fix-signin-font-blocked | Landing and sign-in open when Google Fonts is blocked | profit-tracker-app/src/components/Landing/{landing.css,landingFont*}, profit-tracker-app/src/pages/Landing.jsx | Ready for batch push | 2026-12-27 |
