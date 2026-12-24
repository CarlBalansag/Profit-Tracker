# Card bills and payments: design

Approved 2026-12-24. Extends the card bills shipped in 1.70.

**Why:** see, per card, what the statement says, what was paid and what is left, split into reselling and personal, with the same numbers over MCP and on `/creditcard`.

## Approaches
1. **Extend the 1.70 tables and services (picked).** Saved payments and their Activity undo keep working.
2. Rebuild `CardBill`/`CardPayment` as first specified (FK from payment to bill, stored `paid_at`): a data migration, breaks older undo entries, and a stored status can disagree with the payments.
3. Compute in the page: two copies of the money math.

## Data
- `CardBill`: `+ statement_close_date` (YYYY-MM-DD), `+ notes`.
- `CardPayment`: `+ allocation` (`reselling` | `personal` | `mixed` | null), `+ paid_from_label` (the typed name when no saved account matches).
- Closing and due days accept 1–31; a short month uses its last day.
- Payments stay linked to a bill by card + due date. Status is worked out on read, never stored.

## Rules
- `remaining_due = statement_balance - amount_paid`; below zero is a credit.
- `paid`: payments cover a known balance (a balance of 0 or less always is), or marked paid by hand. `partial`: something paid. `unconfigured`: no due day and nothing recorded.
- `reselling_paid` counts only payments marked `reselling`. `mixed` and unmarked payments are added up in `unallocated_paid`, never guessed. `reselling_remaining` is 0 once the bill is paid.
- Totals: only what is still open counts in `total_remaining_due`; one card's credit never pays another's bill.
- When a bill becomes covered its To-Do is marked done; when it stops being covered that mark comes off, unless it was put there by hand before the payment.
- Undo stays newest first per bill. Any payment can be removed from the history; removing is logged and can be undone.
- A payment is never an expense.

## Surfaces
- Services: `cardBills.js` (reads and math), `cardBillWrites.js` (writes). MCP tools and `/api/creditcard` routes both call them.
- MCP: new `set_card_bill`; `record_card_payment`, `list_card_bills`, `update_payment_method`, `list_payment_methods` extended. `due_day` is called `payment_due_day` over MCP.
- Page: summary strip, and per card (in the details all four views share) a progress bar, reselling/personal split, Record payment, Set statement, payment history. The current month shows each card's next bill plus open ones; a past month shows the bills due in it.

## At push time
What's New and the guide's update note are written with the batch (AGENTS.md rules 8 and "AI guide"). Draft note:
> New tool set_card_bill saves a statement's balance, minimum, closing date and due date without a payment; a $0 or credit statement counts as paid. Its from_due_date moves a bill saved under a wrong due date, payments included. record_card_payment takes allocation (reselling, personal, mixed), statement_close_date and a negative statement_balance, and paid_from_account no longer has to be a saved account. list_card_bills adds reselling_paid, reselling_remaining, unallocated_paid and totals, and remaining_due can be below 0 (a credit). update_payment_method sets statement_close_day and payment_due_day (1-31).
