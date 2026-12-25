# Card ledger: design

Approved 2026-12-24. Follows the card bills shipped in 1.71.

**Why:** the Credit Card page mixed a calendar-month total with Cash Flow's running balance. Payments did not lower one, were taken off twice in the other, and charges dropped off when a statement closed at $0. A mixed-use card's reselling charges read like its bank balance.

## Approaches
1. **One ledger that places every charge in a statement cycle, worked out on read (picked).** Every screen and tool reads the same result. No migration.
2. Patch each formula where it is: the copies drift apart again.
3. Store cycles in the database: edits to old purchases would leave them wrong.

## Rules (`services/cardLedger.js`)
- Rows: purchases (items, tax, fees, inbound shipping, less gift cards), expenses, shipping labels on counting sales, and store refunds.
- Anything dated on the closing day belongs to the closing statement. A card with no closing day uses calendar months.
- An entered balance lower than the tracked charges moves the difference to the next cycle. A missing balance is never read as $0.
- A payment made on or before the closing date is already in the statement balance, so it is not taken off again.
- Only payments marked `reselling` lower the reselling balance, unless the whole statement is paid. The rest is reported as `unallocated_payments`.
- A paid mark settles only what was there the day it was made. A later charge is still owed and a later refund is a credit.
- `CardBill.updated_at` is the day the balance was saved. Edits that leave the balance alone keep it.
- A bill's reselling figures include what earlier statements left for it; totals count that once.
- Until a card has a saved statement, a payment or a paid mark, cycles past their due date count as paid ("Assumed paid"). After that nothing drops off unless it is paid. A card with no due day has no due date to wait for, so its closed cycles are assumed paid right away.
- A limit under $100 needs `confirm_low_limit` to be saved; one already saved shows "Check limit" and no utilization.

## Surfaces
- `GET /api/creditcard/dashboard` adds `ledger` per card; `GET /api/creditcard/ledger/:cardId` returns the rows by cycle.
- MCP `get_card_net_to_pay` keeps its monthly `net_to_pay` (now with expenses) and adds the ledger's numbers; `list_card_bills` uses the same cycles.
- Page: Statement due, Current cycle reselling, Est. reselling balance, and every charge behind them.

## At push time
What's New and the guide's update note are written with the batch.
