# Active tasks

Shared ledger for agents/developers working on different branches at the same time. See `AGENTS.md`'s "Working with other agents in parallel" for the rules. Add a row before writing any code; remove it (or mark `Done`) in the same change that merges the branch.

| Branch | Task | Files / folders owned | Status | Started |
|---|---|---|---|---|
| feat-faster-first-load | Smaller first load and card logos | profit-tracker-app/vite.config.js, profit-tracker-app/src/{main.jsx,pages/lazyPages.js,data/{pagePrefetch,persistedCache,version}.js,utils/{lazyDialog.jsx,errorReporter.js},components/{lazyDialogs.js,Layout/,TransactionDetails/,Tutorial/,Settings/IssuerLogo.jsx},context/TutorialContext.jsx,pages/ReportIssue.jsx,assets/payment_methods/}, qa/live-check.mjs | Ready for batch push | 2026-12-25 |
| feat-not-charged-yet | Delayed credit card charges (Not charged yet) | profit-tracker-api/{prisma/,validation/schemas.js,services/{cardCharge,cardLedger,cardNetToPay,cardBills,activityLog,refunds,cancelPurchase,statusTransitions,transactionEdit,bookkeeping,goalProgress,calendarFeed}.js,services/cashouts/logPurchase.js,routes/{inventory,mcp,cashouts,paymentMethods,calendarEvents}.js}, profit-tracker-app/src/{pages/{AddTransaction,Cashout}.jsx,components/{TransactionDetailModal.jsx,CreditCard/},data/changelog.js}, shared/aiGuide.mjs | In progress | 2026-12-27 |
| fix-signin-font-blocked | Landing and sign-in open when Google Fonts is blocked | profit-tracker-app/src/components/Landing/{landing.css,landingFont*}, profit-tracker-app/src/pages/Landing.jsx | Ready for batch push | 2026-12-27 |
