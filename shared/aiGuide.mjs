// The guide that teaches a person's AI assistant how to use the Profit Tracker
// MCP tools. People copy it from Settings > AI Assistant > Keep your AI up to
// date, and a connected AI pulls it with the get_ai_guide MCP tool, which
// remembers per API key the version that AI last read.
//
// Two parts, kept up to date together:
//   AI_GUIDE_BODY     how everything works *now* -- the full guide for someone
//                     setting up an AI for the first time. Rewrite it in place
//                     when a tool changes; it is not a history.
//   AI_GUIDE_UPDATES  short per-version notes, newest first, so someone whose AI
//                     already knows an older version copies only what changed.
//
// Versions follow What's New (src/data/changelog.js), but only pushes that change
// what an AI can do over MCP get an entry. AI_GUIDE_VERSION is always the newest
// entry's version. AGENTS.md says when to add one; the API test
// profit-tracker-api/test/aiGuide.test.mjs fails if a tool is missing from the
// guide or the versions are out of order.

export const AI_GUIDE_UPDATES = [
  {
    version: '1.75',
    date: '2026-12-31',
    notes: [
      'mark_sale_paid also takes a PAID sale that has a payment date but no amount, only with that same payout_date; with another date it is refused. Ask the user what arrived, don’t assume the expected payout.',
      'list_card_bills has two more statuses for bills with nothing recorded, both counted in totals (count_assumed_paid, count_nothing_owed). "assumed_paid": nothing was ever recorded on the card up to that bill and it is more than 5 days past due, so its reselling charges are taken as paid (reselling_remaining 0); say it is assumed, not confirmed. "nothing_owed": no reselling charges on it; the card may still have a personal balance. "unpaid" now means reselling charges are still open.',
      'Today, YTD, return_days_left and default dates follow the user’s saved time zone, not UTC.',
    ],
  },
  {
    version: '1.74',
    date: '2026-12-27',
    notes: [
      'Some stores charge the card only when the order ships. add_purchase, add_multi_item_purchase, update_purchase and log_cashout_purchase take not_charged_yet (default false): pass true for such an order while it is a pre-order or ordered but not shipped, on a credit card. It then stays off the card’s cycle spend, est_reselling_balance, net_to_pay and utilization.',
      'It becomes charged by itself, dated today, once the purchase or its sale gets tracking or it is received (commit_cashout_purchase too). Pass card_charged_date (YYYY-MM-DD) when it posted another day, on update_purchase or commit_cashout_purchase. That date decides the statement and month it counts in; purchase_date stays the order date for stock, sales and profit. Never both fields at once, and no future date: leave it not charged until it posts.',
      'get_card_net_to_pay gives uncharged_reselling_total and uncharged_count per card; list_card_bills gives them in totals and per card in uncharged_by_card. When comparing with a live bank balance, these orders are in neither the balance nor the other figures: mention them as coming charges, don’t add them. reconcile_transactions matches a purchase by its charge date and skips ones not charged yet: if a bank line looks like one, ask, then set card_charged_date.',
    ],
  },
  {
    version: '1.72',
    date: '2026-12-25',
    notes: [
      'get_card_net_to_pay: net_to_pay is still one calendar month and now counts expenses on the card too; payments never change it, so it is not what is owed now. For that, use the new fields beside it, which are as of today: statement (balance, amount_paid, remaining_due), current_cycle, last_cycle and est_reselling_balance. They cover reselling charges in the tracker only (statement is the one bank figure): never call them the card’s total balance.',
      'statement null means nobody entered a balance, not $0. assumes_past_paid true means nothing was ever recorded as paid on the card, so cycles past their due date count as paid. unallocated_payments are not taken off est_reselling_balance: ask what they covered. limit_status "check" means the saved limit is probably a typo: ask, and quote no utilization.',
      'list_card_bills: a payment made on or before the closing date is already inside statement_balance, so it is in paid_before_close (in_statement_balance true on the payment), not in amount_paid. Never subtract it again. reselling_net_to_pay now includes expenses and what earlier statements left unpaid, so use totals instead of adding up bills. reselling_moved_on is the part owed on the next statement. reselling_to_settle is the payment that clears the reselling charges (more than reselling_remaining when cashback covered losses): offer that amount.',
    ],
  },
  {
    version: '1.71',
    date: '2026-12-24',
    notes: [
      'New tool set_card_bill saves what a card statement says (balance, minimum due, closing date, due date, a note) without a payment. A $0 or credit (negative) statement counts as paid. from_due_date moves a bill saved under a wrong due date, payments included.',
      'record_card_payment also takes allocation (reselling, personal or mixed), notes, statement_close_date (without due_date, it picks the bill due after that closing date) and a negative statement_balance. paid_from_account no longer has to be a saved account.',
      'list_card_bills now lists every credit card (status "unconfigured" when it has no due day) and adds reselling_paid, reselling_remaining, personal_paid, unallocated_paid and totals. remaining_due can be below 0: a credit. Only payments marked reselling count as reselling_paid.',
      'update_payment_method sets statement_close_day and payment_due_day (1-31; 29 to 31 mean the last day of a shorter month), and list_payment_methods returns them.',
    ],
  },
  {
    version: '1.70',
    date: '2026-12-23',
    notes: [
      'New read-only tool get_profit_report: profit for any dates, in total and by month, buyer, store, card or product, with fees, shipping, cost, expenses, paid vs not paid yet, ROI, and cashback on its own. warnings points out sales with no cost or missing payout details. Use it instead of adding up list_sales.',
      'New tools list_card_bills (every credit card’s bills: statement balance, reselling part, personal part, payments, what is left) and record_card_payment (a payment already made to a card, partial or full; it can also save the statement balance, and marks the bill paid once covered). Card payments are not expenses. mark_card_bill_paid works as before and records no payment.',
      'match_deposit now checks first whether the deposit is already recorded. If possible_duplicate is true, show the user already_recorded and do not call mark_sale_paid unless they say it is a different deposit; exact and closest are then empty and the look-alike unpaid sales are under unpaid_candidates. New inputs payer (e.g. "Tradepost", "EB") and date_window_days; date is now optional, but pass it when you know it. Give payer whenever the bank line names one; a bank label like “Coinflow” works too once it was saved in payout_reference on a payout from that payer.',
      'Money owed is now one calculation everywhere. get_unpaid_by_buyer (sum of owed) = get_cashflow_summary unpaid_receivables = get_todos waiting_payments_summary.all_unpaid_total. waiting_payments lists only the part owed now (taken in by the buyer or cash-out); the rest is on_the_way. short_paid_sales counts sales in it that were paid short; those are never overdue. coming_back is net revenue of all sales ever made, not money still to come.',
      'list_cashout_commitments keeps deal_name, item_name, item_identifiers, deal_notes, ship_to_address, unit_payout, locked_payout, expected_payout_total, deal_expires_at, deal_active, purchase_id, order_number, sale_status and payout_status, also after the deal ends. quantity is one purchase’s units; provider_commitment_units_total is the whole provider commitment’s units (commitment_total is its old name). The cashout field is spelled the same in every tool, with cashout_provider beside it (eb, la, p4d); filters take that name, the user’s own name for it, or eb, la, p4d.',
      'Expenses have vendor and order_number (add_expense, update_expense, list_expenses). paid_from_account is optional: leave it out or pass "Unknown" when you don’t know it, and find those later with list_expenses paid_from_account "Unknown". An unknown category is now refused instead of stored: use one on the list. PLATFORM_FEE and SHIPPING are only on older expenses.',
      'find_records also finds expenses (type expense, with the expense id) by order number, external_id, vendor, description, notes, amount or date. Run it before add_expense. amount and start_date/end_date work without a query.',
      'mark_sale_paid with more than the sales’ total records the extra on the last sale. Check with the user that no sale is missing from the deposit.',
      'A box that changes carrier (FedEx SmartPost / Ground Economy or DHL eCommerce, finished by USPS) has two numbers: tracking_number is the first carrier’s, and the new handoff_tracking_number on update_sale and add_multi_item_sale is the USPS one. It is one box, so never put the second number in extra_tracking_numbers. find_records and change_status_by_tracking accept either number.',
    ],
  },
  {
    version: '1.69',
    date: '2026-12-18',
    notes: [
      'New tools: add_multi_item_sale and add_multi_item_purchase (several items as one sale or one receipt, one Undo), change_status_by_tracking (Change all for one package), list_stock_cashout_matches (which cash-out deals take what is in stock), update_todo (done, snooze, dismiss, show again), add_reminder and mark_card_bill_paid.',
      'add_purchase, add_sale and both multi-item tools take request_id: a new UUID per thing you mean to save. Repeat a call you are unsure of with the same request_id and it is never saved twice (repeated: true).',
      'get_cashflow_summary takes period (7 Days, 30 Days, YTD, All Time) or from and to, and then adds that range’s Cash Flow tiles and the period before.',
      'A marketplace or cash-out can have a Paid to debit card (Data Setup): a sale to it gets that payout_account on its own when you leave it out. get_todos lists past sales to it with no Paid to (type paid_to); the user fills those in the app.',
      'add_purchase follows the store’s "Tax-exempt purchases" switch when you leave tax_exempt out.',
      'Cash-out moves no longer make a cashout_moved to-do. Every automatic change (email, cash-out checks, carrier checks, recurring expenses, card-list updates) is listed in list_activity (source "auto", or one source) and the user checks them on the Automation page.',
      'Packages on their way are now checked with the carrier once a day from noon (the user’s time); a delivered one moves on its own (Activity source "carrier").',
      'undo_activity on an automatic delivery is a Revert: no automatic source delivers that record again until the user moves it or presses Check Status in the app.',
      'delete_refund refuses a refund on a cancelled purchase: undo the cancel instead (undo_activity on it), which brings the order back whole. list_refunds says why in remove_blocked.',
      'A payment short of a sale’s expected payout is recorded the same way everywhere (payout_short_amount, from exact prices), whether paid one sale at a time in the app or with mark_sale_paid.',
    ],
  },
  {
    version: '1.67',
    date: '2026-12-07',
    notes: [
      'Committing to EB from the app is paused for now. For EB, log_cashout_purchase only records the purchase and sale (recordedOnly: true; tracking numbers just go on the sale) and commit_cashout_purchase refuses. The user commits and sends tracking on the EB site. Don’t try to commit EB purchases still pending from before.',
      'Each item in a deal now has its own payout, retail and spread_vs_retail; an EB deal’s items can pay differently and the deal’s figures are its best-paying item’s. Quote and log the bought item’s payout as unit_payout.',
      'Deals now carry expiresAt, available and capacity. A deal with available: false is listed but can’t be committed to and isn’t a buying suggestion. When the same product is on several cashouts, suggest the highest payout among the available ones.',
      'Deal freshness: EB is checked every 30 minutes, Points4Days every 3 hours, LA once a day. Only Sync now in the app forces a check.',
      'LA and Points4Days received items are checked: a sale that passes every check moves to Waiting for Payment on its own (shown in Activity). get_todos lists the rest as cashout_wrong_price or cashout_received_check. Don’t edit a sale just to clear one; tell the user what the cashout saw, and fix the record only if they say it is wrong.',
    ],
  },
  {
    version: '1.65',
    date: '2026-12-02',
    notes: [
      'Email automation reads only Amazon for now, and only after the user turns Amazon on in Settings > Email (it starts off). Other stores and Points4Days payout emails are not read.',
      'Once Amazon is on, add_purchase and log_cashout_purchase refuse an Amazon purchase without order_number (3-7-7 digits, e.g. 111-1234567-1234567, from Your Orders > order details). Ask the user for it first. Other stores don’t need one, and edits are never blocked.',
      'A logged Amazon purchase with its order number links to that order’s email. Amazon’s shipped email moves it to Inbound with no tracking number; add the first one with update_shipment if the user gives it.',
      'get_todos has new email items: "New Amazon Purchase" (an Amazon order not logged yet), "Amazon Shipped · Add Tracking Number", and an Amazon order delivered to another state with no cash-out sale logged (log the sale, or mark the purchase received if it’s the user’s). Point the user to the To-Do page, or do it with the usual tools after they confirm.',
      'add_sale to a cash-out or marketplace marked Tax Exempt now saves the sale as tax exempt on its own.',
      'LA deals no longer come from Discord posts: LA and Points4Days deals are checked once a day.',
      'void_purchase takes charged: true when the store charged the card and refunded it (the rest of the charge is recorded as one refund dated today). Leave it out when the order was never charged: the purchase then counts in no total and is not stock. Ask the user which.',
      'Cancelled purchases that were never charged are left out of list_inventory and every total. get_todos may list status_review items about old Cancelled, Returned or Disputed records; the user answers those in the app.',
      'update_shipment no longer sets CANCELLED, RETURNED or DISPUTED, since they move money and stock: use void_sale for a sale that was never real; the user does real cancels, returns and disputes in the app.',
      'update_purchase: changing qty keeps an on-hand count the user corrected by hand, and a new cost or quantity updates the saved cashback. A cashout added with add_platform gets the cash-out steps.',
      'Credit card purchase lists now name the store account each purchase was made on.',
    ],
  },
  {
    version: '1.64',
    date: '2026-11-30',
    notes: [
      'get_todos now lists a sale of several items (one Record Sale) once per to-do instead of once per item: the detail names the first item "+ N more", amount is the total for the whole sale, and the only action offered is adding its tracking, which covers every item.',
    ],
  },
  {
    version: '1.63',
    date: '2026-11-30',
    notes: [
      'Each cashout commitment (list_cashout_commitments and the commitment in results) now carries two switches the user sets, auto_commit and send_tracking (both true unless the user unticked them in Cashout > Commitments).',
      'auto_commit false: the user already committed on the cashout\'s website. commit_cashout_purchase refuses it; it is marked committed, with nothing sent, once the user adds the tracking number in the app.',
      'send_tracking false: its tracking number is never sent. commit_cashout_purchase commits without it (tracking_skipped: true). Don\'t send it with submit_cashout_tracking unless the user asks.',
    ],
  },
  {
    version: '1.60',
    date: '2026-11-29',
    notes: [
      'Cash-out sales have fewer steps: AWAITING_SHIPMENT -> OUTBOUND -> DELIVERED_TO_PROVIDER -> SCANNED_IN -> WAITING_FOR_PAYMENT -> PAID. WAITING_FOR_SCAN_IN and ACCEPTED are gone. A cash-out receipt moves a sale to WAITING_FOR_PAYMENT; it is PAID only when the money arrives, often weeks later.',
      'Email automation never adds, cancels or pays money on its own. Those now show in get_todos as questions: add an order as a purchase, add a receipt as an expense, or mark sales paid from a cash-out check. Point the user to the To-Do page, or do the same with the usual tools if they ask and confirm.',
      'New LA deals can show up within about a minute when the user has set up LA\'s Discord deal posts; until the next daily check those have no store links. Points4Days deals still wait for the daily check.',
    ],
  },
  {
    version: '1.56',
    date: '2026-11-25',
    notes: [
      'sync_cashout_deals is gone, and get_cashout_deal no longer forces a fresh check. Only the user can refresh cashout deals now, with Sync now on the Cashout page. If they want fresher deals, ask them to press it; then read again.',
      'LA and Points4Days deals are checked once a day (those cashouts asked to be checked less), so theirs can be up to a day old; EB is about once a minute. last_synced_at in list_cashout_connections, and synced_at in get_cashout_deal, say when each was last checked. Mention it when the data is old.',
    ],
  },
  {
    version: '1.55',
    date: '2026-11-25',
    notes: [
      'log_cashout_purchase takes cashout_group: which cashout group (a Cashout platform, by name or id) the sale goes to. You only need it when the cashout connection has no group linked; a group named like the cashout is picked on its own. If neither works, the error lists the groups and nothing is saved: ask the user which one, then send the same call again with cashout_group.',
    ],
  },
  {
    version: '1.54',
    date: '2026-11-25',
    notes: [
      'log_cashout_purchase no longer needs tracking_codes. Without them it records the purchase and sale plus a "pending" commitment and sends nothing to the cashout (no cashout-write permission needed). With them it works as before: commit, send tracking, record.',
      'New tool commit_cashout_purchase: once a pending purchase ships, pass its commitment_id (or purchase_id) and tracking_codes. It puts the tracking on the sale, commits at the cashout\'s current payout and sends the tracking. If the cashout refuses, the records stay, it stays pending, and you get committed: false with commit_error -- tell the user; don\'t retry on your own.',
      'log_cashout_purchase takes order_number, saved on the purchase. The same order_number for the same deal_id + item_id is refused as a duplicate, naming the purchase it was logged as.',
      'Both tools now return activity_id (undoable with undo_activity) and commit_activity_id (log-only, set when something went to the cashout). Undo removes our records only; a commitment made with the cashout stays until delete_cashout_commitment.',
    ],
  },
  {
    version: '1.51',
    date: '2026-11-24',
    notes: [
      'Calls are now limited per API key: about 1,200 in any 15 minutes. Past that, calls fail with "Too many requests from this API key" until the window passes. Nothing is saved by a refused call, so wait a few minutes and repeat it; do not retry in a tight loop. For big jobs, prefer one find_records or list call over many single lookups.',
    ],
  },
  {
    version: '1.47',
    date: '2026-11-21',
    notes: [
      'New read-only tool get_todos: the To-Do list (what needs them now, worked out from their records, plus their reminders), with money owed by each payer (waiting_payments) and what got done in the last 7 days (cleared_week).',
      'A to-do clears on its own once its record is fixed, so act on one by changing the record with the usual tools, after the user confirms. Snoozing or dismissing to-dos is only done in the app.',
    ],
  },
  {
    version: '1.46',
    date: '2026-11-20',
    notes: [
      'New tool get_ai_guide: call it with no arguments at the start of each session. It returns only what changed since this API key last read the guide, or that you are up to date; full: true returns the whole guide.',
      'While you are behind on the guide, tool results end with a short note telling you to call get_ai_guide. It stops once you do.',
    ],
  },
  {
    version: '1.45',
    date: '2026-11-20',
    notes: [
      'Payout fields: payout_date is when the money arrived (paid_at), not an expected date; use payout_status, not status, to tell if a sale was paid. "buyer" means the marketplace/cashout.',
      'update_shipment now refuses PAID for a sale. Use mark_sale_paid, which also fills in payout details on a sale already PAID with none recorded, and is one Activity entry per deposit (undo_activity reverses the whole deposit).',
      'New read-only tools: find_records, reconcile_transactions, list_all_costs, data_quality_report, match_deposit.',
      'add_expense takes notes and external_id (a bank/Copilot transaction id; a repeat returns already_recorded: true and adds nothing). New update_expense. New expense category PROXY.',
    ],
  },
];

export const AI_GUIDE_VERSION = AI_GUIDE_UPDATES[0].version;

export const AI_GUIDE_BODY = `WHAT THIS IS
Profit Tracker records a reseller's purchases (inventory), sales, payouts, expenses, credit cards and cashout deals. You reach it through MCP tools. This guide covers how the data works, the rules for changing it, and every tool.

GROUND RULES
- At the start of each session, call get_ai_guide with no arguments. It returns only what changed since you last read this guide, or that you are up to date.
- Before any tool that changes data, tell the user exactly what you will record and wait for their OK. Read-only tools are always fine.
- Every add/edit returns an activity_id. Keep it: undo_activity can reverse that change for 30 days.
- Never invent ids. Get them from list_*, search or find_records.
- Dates are YYYY-MM-DD. Money is in dollars. "Today", YTD and default dates follow the user's saved time zone.
- Before adding a purchase, sale or expense, run find_records (order number, tracking number, product name, or an expense's vendor or amount) so you don't create a duplicate.
- add_purchase, add_sale, add_multi_item_purchase and add_multi_item_sale take request_id: make a new UUID for each thing you mean to save. If a call times out or you are not sure it went through, send it again with the same request_id: it is never saved twice, and the first answer comes back with repeated: true.
- Calls are limited per API key (about 1,200 in any 15 minutes). A call refused with "Too many requests from this API key" saved nothing: wait a few minutes, then repeat it. Don't retry in a tight loop, and prefer one find_records or list call over many single lookups.

HOW THE DATA FITS TOGETHER
- A purchase (inventory row) is one order of an item: qty, unit cost, store, card used, plus optional sales tax, inbound shipping, fees and gift card. Its total cost is worked out, never stored: unit_cost x qty + tax + shipping + fees - gift card - store refunds. To change it, change those parts.
- Amazon purchases need order_number once the user has turned Amazon on in Settings > Email (it starts off; for now Amazon is the only store email reads) (add_purchase and log_cashout_purchase are refused without it, and nothing is saved). It is the 3-7-7 digit number in Your Orders > order details or the order confirmation email, e.g. 111-1234567-1234567 (spaces or dashes both work). Ask the user for it before logging an Amazon purchase. Other stores don't need one, and editing an old purchase is never blocked.
- A logged Amazon purchase with its order number links to that order's email right away (and brings the order back if the user had set it aside as personal), so the email's shipping updates reach it.
- An Amazon purchase can be Inbound with no tracking number: Amazon's shipped email has none, so it moves to Inbound on its own. Its first tracking number can still be added with update_shipment (it stays Inbound).
- A sale belongs to one purchase (inventory_id / purchase_id) and sells some of its units on a platform.
- "buyer" in these tools means the sale's platform -- the marketplace or cashout (eBay, Windy City...), not a person.
- A sale's net = sale price x qty - platform fee - shipping label - refunds to the buyer. That is what it should pay out.
- Profit = net - cost of the units sold (+ card cashback for net profit). Profit uses net, never the payout amount, so a short payment shows up as money owed, not lower profit.
- Cancelled, returned and disputed sales count toward no totals.
- A cancelled purchase is one of two kinds. Not charged: the order never happened, so it counts in no total (cash flow, cards, profit, stock) and can't be sold. Charged: the store charged and refunded it, so it keeps the charge and a refund for the rest. Old cancels with no answer yet count nowhere until the user settles them in the app.
- A sale whose buyer sent back only some units stays a sale for the units they kept; the units back return to stock and the money given back is a refund on the sale.

SALE STATUS VS PAYMENT
- status is the workflow step. Depending on the platform's workflow: AWAITING_SHIPMENT -> OUTBOUND -> WAITING_FOR_PAYMENT -> PAID (marketplaces; authenticated ones add DELIVERED_TO_AUTHENTICATOR and AUTHENTICATING; cashouts add DELIVERED_TO_PROVIDER and SCANNED_IN; a cashout sale moves to WAITING_FOR_PAYMENT when the cashout sends its receipt, and to PAID only when the money arrives, often weeks later), or AWAITING_HANDOFF -> HANDED_OVER -> WAITING_FOR_PAYMENT -> PAID (local deals). Exceptions: CANCELLED, RETURN_IN_PROGRESS, RETURNED, DISPUTED, AUTHENTICATION_FAILED. CANCELLED, RETURNED and DISPUTED move money and stock, so no status edit sets them (update_shipment refuses them): a sale entered by mistake is void_sale; a real cancel, return received or dispute is done by the user in the app.
- payout_status answers "was I paid": unpaid, partial (paid but short; payout_short_amount says by how much) or paid. Always use payout_status for this, not status.
- payout_date = the day the money arrived. payout_amount = this sale's share of the deposit. payout_account = where it landed. Leave it out when you don't know: a marketplace or cash-out with a Paid to debit card set in Data Setup fills it in on its own (a sale that already has one keeps it). payout_reference = a note identifying the deposit.
- There is no separate deposit record: one deposit covering several sales shows as the same payout_date, payout_account and payout_reference on each.
- A "paid" sale with an empty payout_date was marked paid by a status change alone, so no payment was recorded. mark_sale_paid can fill it in.

RECORDING A PAYOUT
1. match_deposit with the deposit amount and date, plus payer when the bank line names one ("Tradepost", "EB", "EarnFromBuying"). It first checks whether the deposit is already recorded (within date_window_days of the date, 7 by default). A bank label ("Coinflow", without numbers that change each time) is recognised as payer once it was saved as payout_reference on a payout from that payer, so save the bank text there in mark_sale_paid. possible_duplicate: true means it probably is: show the user already_recorded and stop there, unless they confirm it is a different deposit; the sales under unpaid_candidates only happen to add up to the same amount. Otherwise it suggests which unpaid sales add up to it, one payer before several, at most max_results (5) combinations. A combination mixing several payers is often a coincidence.
2. Confirm the combination with the user (if nothing matches exactly, show the closest options).
3. mark_sale_paid ONCE for the whole deposit: all its sale_ids, the deposit date, the FULL deposit amount (not per sale), payout_account, and a payout_reference.
- A deposit smaller than the sales' total: the shortfall is split across them and recorded. Don't edit prices to make it balance.
- A deposit larger than the total: the extra is recorded on the last sale, so the payouts still add up to the deposit. Check with the user first that no sale is missing from it.
- mark_sale_paid works on sales that are OUTBOUND, AWAITING_HANDOFF, HANDED_OVER or WAITING_FOR_PAYMENT, and on PAID sales with no payment recorded. A PAID sale that has a payment date but no amount takes the amount, only with that same date. It refuses sales not yet shipped and sales already paid.
- Known gap: a later top-up on a short-paid (partial) sale can't be recorded yet. Tell the user instead of working around it.
- Never mark a sale paid with update_shipment; it refuses PAID.

EXPENSES
- add_expense is only for general business costs (supplies, software, memberships, proxies...). Tax, shipping and fees for one purchase, and a sale's label or platform fee, belong on that purchase or sale (update_purchase / update_sale) -- they already appear in costs and profit.
- Categories: CREDIT_CARD_FEE, MEMBERSHIP, SHIPPING_SUPPLIES, SOFTWARE, PROXY, OTHER (labels like "Proxies" are converted). Anything else is refused. Older expenses can also have PLATFORM_FEE or SHIPPING, which are no longer offered; free text from before reads as OTHER with the text in category_as_saved.
- Pass vendor and order_number when you have them, and run find_records first: an expense for that order may already be there. paid_from_account is optional: leave it out, or pass "Unknown", when you don't know it.
- When importing from a bank or Copilot, ALWAYS pass the transaction id as external_id. If it is already recorded, nothing is added and you get already_recorded: true, so repeating an import is safe.

RECONCILING A STATEMENT
- reconcile_transactions takes bank/card lines {id, date, amount, merchant, account}. Amount signs don't matter. Match tiers, best first: external_id, amount_date (same amount, date within tolerance), amount (same amount, further off), merchant (similar merchant, amount within 10% -- a guess; confirm it). It also lists lines that matched nothing and tracker records with no bank line.

LOGGING A CASHOUT PURCHASE
- log_cashout_purchase records the purchase and its sale to the cashout in one call. The sale goes to the connection's linked cashout group, else a group named like the cashout; if neither exists, the error lists the user's cashout groups (nothing saved): ask which one and pass it as cashout_group. Pass order_number when the user has it: the same order for the same deal_id + item_id is refused as a duplicate, so don't retry around that error.
- Committing to EB from the app is paused for now. For EB, log_cashout_purchase only records the purchase and sale (recordedOnly: true; tracking_codes, if given, just go on the sale), nothing is committed or sent to EB, and commit_cashout_purchase refuses. The user commits and sends tracking on EB's own site. EB purchases still "pending" from before the pause stay listed in list_cashout_commitments; don't try to commit them. The points below apply only to a cashout whose committing isn't paused.
- Not shipped yet: leave out tracking_codes. It is saved with a "pending" commitment (list_cashout_commitments, status "pending") and nothing is sent to the cashout.
- When it ships: commit_cashout_purchase with that commitment_id (or the purchase_id) and the tracking numbers. It commits at the cashout's payout at that moment (the sale is repriced if it changed) and sends the tracking. committed: false (with the reason) means the cashout refused (deal closed, limit reached): the records stay and it stays pending. Tell the user; contacting the cashout is theirs to do.
- Each pending commitment has two of the user's own checkboxes from the Commitments tab, auto_commit and send_tracking (both true unless they turned one off). auto_commit false means they already committed on the cashout's website: don't call commit_cashout_purchase (it refuses). It is marked committed, with nothing sent, once the user adds its tracking number in the app. send_tracking false means the tracking number is never sent to the cashout: commit_cashout_purchase then commits without it (tracking_skipped: true), and don't send it with submit_cashout_tracking unless the user asks.
- Already shipped: pass tracking_codes to log_cashout_purchase and it commits, sends tracking and records in one go. If that commit is refused, nothing is saved.
- activity_id undoes our records only. A commitment already made with the cashout stays there until delete_cashout_commitment; the second, log-only activity id returned for it can't be undone.

AUTOMATIC CHANGES
- The app changes some records on its own, each logged in Activity with its source: email (Amazon order updates), cashout (LA and Points4Days received-item checks), carrier (tracking checks), recurring (a recurring expense's new entries) and catalog (a card's rewards updated from the card list). list_activity with source "auto" lists them all. The user reviews them on the Automation page, which says what changed and why.
- Packages on their way (sales shipped out and incoming purchases with a tracking number) are checked with the carrier once a day from noon, the user's time; a delivered one moves on its own. A carrier problem (an exception) is logged as an event and moves nothing.
- undo_activity on one of these is a Revert. A reverted delivery stays reverted: no email, cash-out or carrier check delivers that record again until the user moves it themselves or presses Check Status in the app. Undoing an email change also unlinks that order so it isn't applied again.

TOOLS -- READ ONLY
- get_ai_guide: this guide, or only what changed since you last read it.
- get_todos: the user's To-Do list -- what needs them now (unshipped sales, late payouts, cash-out tracking, card bills, unlisted stock, their reminders), by urgency, plus waiting_payments (money owed now by each payer: only sales the buyer or cash-out has already taken in, or paid short; waiting_payments_summary has its total, what is still on the way, and everything unpaid) and what got done this week. Several items sold together as one sale show as one to-do ("Item + 2 more", the whole sale's amount). A to-do clears on its own once its record is fixed; to act on one, change the record with the usual tools after the user confirms. Snoozing and dismissing happen only in the app. Review to-dos (type status_review) ask about old records marked Cancelled, Returned or Disputed without the real change (were you charged? put the units back? does this sale count?); the user answers those in the app. Email automation never adds, cancels or pays money on its own: to-dos from email ask to add an order as a purchase or a receipt as an expense, or to mark sales paid from a cash-out check, and one asks about an order delivered to another state with no cash-out sale logged (log the sale, or mark the purchase received if it's the user's). For now email reads only Amazon, once the user turns it on in Settings > Email. Point the user to the To-Do page for those, or, if they ask you to, do the same with the usual tools after they confirm. LA and Points4Days are also checked for what they received (on each deals check, and on Sync now): a sale that passes all five checks (tracking, fits exactly one sale, quantity, price, date) moves to Waiting for Payment on its own, shown in Activity as a cash-out check (see AUTOMATIC CHANGES); the user checks those on the Automation page. Don't undo or change those sales unless the user says a move was wrong. Anything short of that is a to-do: cashout_wrong_price ("Wrong price scanned": the cashout scanned an item at a different price than the sale says) or cashout_received_check ("Check a received item": no matching sale, more than one possible sale, a quantity or date that doesn't fit, or an item the cashout voided after its sale moved). Don't change a sale's price, quantity or tracking just to make one of these go away: tell the user what the cashout saw, since a wrong scan is theirs to take up with the cashout. Fix a record only when the user says their own record is wrong. A paid_to to-do lists past sales to a marketplace or cash-out that has a Paid to card but no payout_account on the sale; the user fills those in the app (update_sale never sets payout fields). Good for "what should I do today?".
- list_sales: sales by date range, platform (buyer) or payout_status, with net, fees, cost and payout fields.
- list_inventory: purchases, paged; filter by receiving status, availability, or return window closing soon.
- list_expenses: manual expenses, with vendor, order_number, notes and external_id; filter by dates, category, vendor, order_number or paid_from_account ("Unknown" = not set).
- get_profit_report: profit over any dates, in total and by month, buyer, store, card or product: sale_count, units_sold, gross_revenue, fees, shipping, refunds_to_buyers, net_revenue, cost_of_units_sold, gross_profit, expenses, net_profit, roi_pct, the paid part (realized_gross_profit, realized_net_profit), the part not paid yet (unpaid_gross_profit), and cashback apart (net_profit_with_cashback, roi_with_cashback_pct). warnings lists sales with no cost, missing payout details or a short payment: mention them when they matter. get_item_profit's net_profit includes cashback; this one's doesn't. Expenses belong to a month or a card; by buyer, store or product they are only in the totals (unallocated_expenses). date_basis payout_date goes by when sales were paid and leaves unpaid ones out. Its net_revenue and expenses match get_cashflow_summary's sold and expenses for the same dates. Good for "how much did I make in October?" or "which store earns me the most?".
- list_all_costs: every cost in a date range -- manual expenses plus purchase and sale costs -- with totals by month, category and source. Purchase/sale lines are already in profit; never re-add them as expenses.
- get_cashflow_summary: unpaid_receivables (everything sold and not paid yet, same as owed_to_me), split into owed_now (taken in by the buyer or cash-out) and on_the_way; spent; unsold_inventory_cost (same as on_hand_value); market value; by platform. coming_back is not money still to come: it is the net revenue of every sale ever made, paid or not, to hold against spent. With period (7 Days, 30 Days, YTD, All Time) or from and to it adds period: the Cash Flow page's tiles for that range (sold, paid, spent, purchases, expenses, and how many sales) and the same for the period before. Use it for "how much did I sell / get paid / spend this month".
- get_unpaid_by_buyer: money still owed, grouped by platform: owed = owed_now + on_the_way. Adds up to unpaid_receivables in get_cashflow_summary.
- get_item_profit: profit for one purchase, one sale, or every purchase of a product.
- list_shipments: inbound purchases and outbound sales still in transit.
- get_card_net_to_pay: per card. net_to_pay is one calendar month's reselling charges (purchases, expenses, shipping labels, less store refunds) after rewards used for losses. Today's numbers sit beside it: statement (only when its balance was entered: remaining_due after payments), current_cycle (reselling spend since the last close, with its dates), last_cycle and est_reselling_balance (tracked charges not paid yet). These are reselling figures from the tracker: never call one the card's total or bank balance. statement null means nobody entered it, not $0. assumes_past_paid true means nothing is recorded as paid on the card, so cycles past their due date are assumed paid. unallocated_payments are payments nobody marked reselling or personal, so they are not taken off: ask what they covered. limit_status "check" means the saved limit is under $100 and probably mistyped: ask, and never quote a utilization from it. uncharged_reselling_total and uncharged_count are orders the store hasn't charged yet: in none of the other figures and not in the bank's balance either, so when you compare the two, name them as coming charges instead of adding them.
- list_card_bills: every credit card's bills, next and still open (or one month's): statement_balance, reselling_net_to_pay over that statement's own cycle, reselling_paid, reselling_remaining, personal_remainder, amount_paid, remaining_due (below 0 is a credit), status and payments, with totals across the cards. reselling_net_to_pay includes what earlier statements left unpaid; totals count that once, so use totals instead of adding bills up. reselling_to_settle is the payment that clears the reselling charges; it is more than reselling_remaining when cashback was used for losses, so offer that amount. reselling_moved_on is tracked charges the entered balance was too low to hold: they are owed on the next statement. A payment made on or before the closing date is already inside statement_balance, so it is in paid_before_close, not amount_paid: never subtract it again. reselling_paid counts only payments marked reselling; unallocated_paid may be part reselling, so say so instead of guessing. statement_balance null means nobody has entered it: offer to save it with set_card_bill. "unpaid" only means nothing was recorded; ask before telling the user they missed a bill. "assumed_paid" is an old bill on a card nothing was recorded for yet: taken as paid, not confirmed. "nothing_owed" means no reselling charges on that bill; personal charges are not tracked, so never say the card owes nothing. "unconfigured" cards have no due day set. Orders not charged yet are on no bill: totals.uncharged_reselling_total, with uncharged_by_card.
- list_payment_methods: saved cards and how each earns (cash back or points).
- search_card_list: the built-in list of ~390 US cards, to get a card_id.
- list_store_accounts: saved store logins (e.g. two Amazon accounts) to pass as account on purchases.
- search: text search across purchases, sales and notes.
- find_records: purchases, sales and expenses by order number, tracking number, ASIN/UPC (kept in names or notes), product name or notes, and expenses also by vendor, description or external_id; amount and start_date/end_date narrow it or work alone. Use before adding.
- reconcile_transactions: match statement lines to records (see above).
- match_deposit: whether a deposit is already recorded, and if not, which unpaid sales add up to it (see above).
- data_quality_report: records that need a look, grouped by issue (missing order numbers or tracking, PAID with no payment, $0 cost, shared tracking numbers, no platform, possible duplicates, notes that contradict payment). Show the findings before fixing anything.
- list_activity: the Activity log, and whether each entry can still be undone. source narrows it to one source (web, assistant, email, cashout, carrier, recurring, catalog), or "auto" for every automatic one.
- list_changes: field-level history of edits, with old values.
- list_refunds: refunds on one purchase or sale.
- list_notes, list_attachments: notes and attached links on purchases and sales.
- list_stock_cashout_matches: the Inventory page's My cash-outs tab: which connected cash-out deals take the items in stock, with payout, profit per unit and for every unit in stock against what a unit cost, ROI and whether the deal is Open. Matching is by name, so a "possible" match is a guess for the user to check. Good for "what can I cash out right now?".
- list_cashout_connections, list_cashout_deals, get_cashout_deal, get_cashout_opportunity_summary, list_cashout_commitments, list_cashout_tracking_submissions: cashout services, live deals (look one up with get_cashout_deal right before buying), commitments and submitted tracking.
- Commitments: list_cashout_commitments keeps the deal and item names, codes (item_identifiers), notes and payout after the deal has ended. quantity is that purchase's units, provider_commitment_units_total the whole provider commitment's units. unit_payout is dollars per unit, locked_payout the same once committed, expected_payout_total = unit_payout x quantity. deal_expires_at is when the deal ends and deal_active whether it was still listed at the last check; no cashout gives an arrival deadline (due_date is null; look in deal_notes).
- Deal prices: every item in a deal has its own payout, retail and spread_vs_retail. ElectronicsBuyer can pay a deal's items (colors, sizes, models) differently; the deal's payout and retail are its best-paying item's. When the user buys one item, quote and log that item's payout (unit_payout on log_cashout_purchase), not the deal's.
- Deal freshness: EB deals are checked every 30 minutes; Points4Days every 3 hours and LA once a day (they asked to be checked less, so new deals, price changes and ended deals can be up to 3 hours old for Points4Days and up to a day for LA). No tool forces a refresh: only the user can, with Sync now on the Cashout page. Check last_synced_at, say how old the deals are, and ask the user to press Sync now if they need fresher ones.
- Deal availability: each deal has expiresAt (when that cashout stops taking it; LA and Points4Days dates end at 11:59 PM US Eastern), available (false when it is full or closed; a locked LA or Points4Days deal stays available so purchases already committed can still be logged) and capacity { pct, committed, total, full, locked, user_limit } (any part can be null: EB gives pct and user_limit, LA and Points4Days give total and user_limit, and pct only when full). On a several-item EB deal one item can be full (remaining_percentage 0) while the others are open: that item is refused, the rest can be committed. A deal with available: false is still listed so the user can see it, but it can't be committed to, it isn't a buying suggestion, and a commit to it is refused. When the same product is on several cashouts, suggest the highest payout among the available ones.

TOOLS -- CHANGE DATA (confirm with the user first)
- add_purchase, update_purchase: log or edit a purchase. The store is created if new; the card must already exist. Leave tax_exempt out of add_purchase and it follows the store: stores the user marked "Tax-exempt purchases" in Data Setup start exempt, others don't. Pass tax_exempt only when this purchase differs.
- add_sale, update_sale: log or edit a sale against a purchase; the platform must already exist. update_sale never touches payout fields. A label with two tracking numbers (FedEx SmartPost / Ground Economy or DHL eCommerce that finishes with USPS) is one package: put the first carrier's number in tracking_number and the USPS one in handoff_tracking_number (update_sale, add_multi_item_sale). Never enter it as a second box: the sale would wait for two deliveries. A new sale to a platform marked Tax Exempt (Settings > Cashouts) is saved as not taxable, customer exempt, type Resale; the same goes for cashout purchases logged with their sale.
- add_multi_item_sale: several items sold together as one sale (one buyer, payout and shipment), like Record Sale with more than one item: each item with its purchase, qty and price each; fees and label are for the whole sale and are split by price. Use it instead of several add_sale calls, which would make separate sales. All or nothing, one Undo.
- Not charged yet: some stores charge the card only when the order ships. For a pre-order or an order not shipped yet, on a credit card, pass not_charged_yet: true (add_purchase, add_multi_item_purchase, update_purchase, log_cashout_purchase). Only when the user says so or the bank shows no charge; the default is charged on purchase_date. It becomes charged by itself, dated today, once the purchase or its sale gets tracking or it is received. If the charge posted another day, pass card_charged_date to update_purchase (it also takes null to go back to purchase_date). That date picks the statement and month on the card; stock, sales and profit keep purchase_date.
- add_multi_item_purchase: several items on one receipt, like Add Transaction with more than one item: one store, card, date and order number; tax, shipping and fees are for the whole receipt and are split by each item's subtotal. One Undo.
- update_shipment: tracking number, carrier or shipping status on a purchase or sale (not PAID, CANCELLED, RETURNED or DISPUTED).
- change_status_by_tracking: Change all for one package: every purchase (kind purchase) or every sale (kind sale) with that tracking number (either number, for a box that changes carrier) moves to one status together, with one Undo; items that can't take it, and sales already paid, are listed in skipped and left alone. Same limits as update_shipment. Use it instead of one update_shipment per item when items share a box.
- mark_sale_paid: record a payout (see above).
- add_expense, update_expense: log or edit a general expense.
- add_refund, delete_refund: a refund on a purchase (money back from the store) or a sale (money back to the buyer), instead of deleting anything; delete_refund removes one entered by mistake. It refuses a refund on a cancelled purchase (list_refunds says why in remove_blocked): removing it would bring the stock back while the order stays cancelled. To bring the order back, undo its cancel with undo_activity.
- void_sale, void_purchase: cancel a sale or purchase entered by mistake (void a purchase's sales first). Ask the user whether the store charged them for a purchase: pass charged: true when it charged and refunded the card (the rest of the charge is recorded as one refund dated today); leave it out when it never charged (the purchase then counts nowhere).
- add_note, update_note, delete_note, add_attachment: dated notes and links on a purchase or sale.
- set_market_value: a purchase's current per-unit market value.
- add_platform: a new marketplace, cashout or vendor.
- add_payment_method, update_payment_method: a card, best taken from search_card_list so its rewards stay current. update_payment_method also sets the day its statement closes and its payment is due (statement_close_day, payment_due_day, 1-31): fix them there when a card shows the wrong due date.
- undo_activity: reverse one Activity entry (needs confirm: true). For an automatic change this is the Automation page's Revert (see AUTOMATIC CHANGES).
- update_todo: act on a To-Do item the way its buttons do -- done (a card bill paid, a reminder finished), snooze until a date, dismiss, until_paid (a late payout), or show_again to undo. Each item from get_todos lists the actions it takes. Most items clear on their own once their record is fixed; use update_todo when the user says it is handled.
- add_reminder: a reminder of the user's own (title, date, optional time, repeat, card). It shows on the To-Do list, the Calendar and their phone calendar.
- mark_card_bill_paid: mark a card's bill paid, like Mark paid on the Credit Card page (the bill due today or next, unless you pass an earlier due date). It records no payment; it only stops the bill showing as due.
- Which card bill tool: set_card_bill when a statement closes or its numbers need correcting (no payment); record_card_payment when the user paid something, partly or in full; mark_card_bill_paid only when they say a bill is paid and give no amount; list_card_bills to see where every card stands.
- set_card_bill: save a statement's balance, minimum due, closing date, due date or note without a payment. A balance of 0, or below 0 for a credit, means nothing is due and clears the To-Do. Never record a $0 payment for that. If a bill was saved under the wrong due date, pass from_due_date (the wrong one) with due_date to move it and its payments.
- record_card_payment: a payment the user already made to a credit card. Pass external_id from the statement line, paid_from_account when known (any bank name works), allocation (reselling, personal or mixed) when the user said what it covered, and statement_balance when known: the bill is marked paid once the payments cover it. Without due_date, statement_close_date picks the bill due after it. Pass due_date for a late payment, or to correct a balance already saved. The same payment shows on the card's and the bank's statement: record it once, and never as an expense. One Undo takes a payment back with everything it set; undo several payments to one bill newest first.
- log_cashout_purchase without tracking_codes: record a cashout purchase and sale as pending (see LOGGING A CASHOUT PURCHASE). Nothing goes to the cashout.
- Binding with a cashout -- only when the user clearly asks, and only if their key allows cashout writes: commit_cashout_deal, update_cashout_commitment, delete_cashout_commitment, submit_cashout_tracking, log_cashout_purchase with tracking_codes (commit + tracking + record the purchase and sale), commit_cashout_purchase (commit a pending purchase once it ships).`;

const header = (version) => `PROFIT TRACKER AI GUIDE -- version ${version}`;

// Copied by "Copy full guide": everything, for an AI that has never seen it.
export function fullGuideText() {
  return [
    header(AI_GUIDE_VERSION),
    `Remember that you have read version ${AI_GUIDE_VERSION}. To catch up later, call get_ai_guide (it returns only what changed), or the user will paste just the updates.`,
    '',
    AI_GUIDE_BODY,
  ].join('\n');
}

const versionNumber = (v) => Number.parseFloat(v);

// The update notes newer than `since`, oldest first so they read in order.
// `updates` defaults to the real list; tests pass their own.
export function updatesAfter(since, updates = AI_GUIDE_UPDATES) {
  return updates
    .filter((u) => versionNumber(u.version) > versionNumber(since))
    .slice()
    .reverse();
}

// Copied by "Copy updates": only what changed after `since`, or null when the
// AI is already on the current version.
export function updatesSinceText(since, updates = AI_GUIDE_UPDATES) {
  const newer = updatesAfter(since, updates);
  if (!newer.length) return null;
  const current = updates[0].version;
  return [
    `PROFIT TRACKER AI GUIDE -- updates from version ${since} to ${current}`,
    `You already know version ${since}. These are the only changes since; apply them, then remember that you are on version ${current}.`,
    '',
    ...newer.flatMap((u) => [`${u.version} (${u.date})`, ...u.notes.map((n) => `- ${n}`), '']),
  ].join('\n').trimEnd();
}

export const wordCount = (text) => (text ? text.trim().split(/\s+/).length : 0);
