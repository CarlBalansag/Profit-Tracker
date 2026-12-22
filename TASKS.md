# Active tasks

Shared ledger for agents/developers working on different branches at the same time. See `AGENTS.md`'s "Working with other agents in parallel" for the rules. Add a row before writing any code; remove it (or mark `Done`) in the same change that merges the branch.

| Branch | Task | Files / folders owned | Status | Started |
|---|---|---|---|---|
| feat-friends | Friends page: follow by username, see shared buys/sales/profit | profit-tracker-api/prisma/schema.prisma, profit-tracker-api/prisma/migrations/*_friends, profit-tracker-api/routes/friends.js, profit-tracker-api/services/friends*.js, profit-tracker-api/services/goalProgress.js (export only), profit-tracker-api/middleware/rateLimiters.js, profit-tracker-api/routes/push.js, profit-tracker-api/index.js (mount), profit-tracker-app/src/pages/Friend*.jsx, profit-tracker-app/src/components/Friends/, profit-tracker-app/src/hooks/useFriends.js, profit-tracker-app/src/hooks/usePendingFriendInvite.js, Sidebar.jsx, pageList.js, lazyPages.js, App.jsx, pagePrefetch.js, ProtectedRoute.jsx, Settings/Notifications.jsx, qa/harness.cjs, e2e/responsive.e2e.js | In progress (claim on branch only, per owner) | 2026-12-22 |
| transactions-search | Transactions search box matches every row detail (tracking, order #, buyer, notes...) | profit-tracker-app/src/utils/transactionSearch.js, profit-tracker-app/src/pages/Transactions.jsx, profit-tracker-app/src/pages/transactionsSearch.test.jsx, profit-tracker-app/e2e/transactions-search.e2e.js | Ready for batch push (merged into readymain e56e02e) | 2026-12-21 |
