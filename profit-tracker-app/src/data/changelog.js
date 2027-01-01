// Version history shown in the sidebar's "What's New" modal.
// Newest entry first. At most one new entry per push to main, in short,
// non-technical words, and small changes don't get their own version. See
// rule 8 in AGENTS.md.
export const CHANGELOG = [
  {
    version: '1.75',
    date: '2026-12-31',
    notes: "Ready for year end: Schedule C has a Year-end check that lists what's missing before you file, and shows your profit under each tax method side by side. Marking a sale Paid now always asks for the day and the amount you got. Also: clearer Tax Exempt totals and card bill labels, and dates that follow your own time zone.",
  },
  {
    version: '1.74',
    date: '2026-12-27',
    notes: "Ordered something the store hasn't charged yet? Mark it Not charged yet and it stays out of your credit card balance until it ships, then lands on the right statement. You can also set the day the card was really charged. The app also opens faster the first time.",
  },
  {
    version: '1.73',
    date: '2026-12-25',
    notes: "Faster in a few places: the app wakes up sooner after a quiet spell, Goals, Calendar and Cashout deals load with less work, and large cash-out imports save much quicker.",
  },
  {
    version: '1.72',
    date: '2026-12-25',
    notes: "Credit card balances are now worked out by statement cycle, the same way on the Credit Card page, Cash Flow, To-Do and Settings, so payments come off once and unpaid charges don't drop off. Each card shows its statement due, what you've spent on reselling since it last closed, and every charge behind those numbers.",
  },
  {
    version: '1.71',
    date: '2026-12-24',
    notes: "The Credit Card page now keeps track of your bills: save each card's statement, record full or partial payments, and see what's paid, what's left and how much of it was for reselling. A bill is marked paid once your payments cover it, every payment can be undone, and closing and due days can be any day of the month.",
  },
  {
    version: '1.70',
    date: '2026-12-23',
    notes: "New Friends page: follow people by username or invite link and see the buys, sales and profit they choose to share from the last 30 days, while you pick what each of your followers sees. Also new: a sale's box can carry two tracking numbers when it changes carrier, Transactions search matches every detail, old Automation steps clear themselves, what you're owed is worked out the same way everywhere, and AI assistants can give you a profit report, spot deposits already recorded and keep track of card bills.",
  },
  {
    version: '1.69',
    date: '2026-12-18',
    notes: "The Automation page now shows everything ProfitTracker changes on its own (email, cash-out checks, shipping, recurring expenses and card updates) with why it happened and a Revert that sticks, and packages on their way are checked with the carrier every day at noon. Also new: a Paid to card for each marketplace and cash-out, a Tax-exempt purchases switch for stores, more tools for AI assistants, and fixes so Record Sale saves once and a short payment stays owed.",
  },
  {
    version: '1.68',
    date: '2026-12-10',
    notes: "Items that share a tracking number can now be moved to a new status all at once from Statuses or Shipping, with one Undo, and each item can still be changed on its own. Also new: Inventory tabs showing which cash-outs take the items you have in stock, and a note you can keep on your Dashboard.",
  },
  {
    version: '1.67',
    date: '2026-12-07',
    notes: "Cashout deal cards now group each product's open deals with how full each one is and which stores they take, and LA and Points4Days are checked for what they received: sales that match move to Waiting for Payment on their own, and anything that doesn't fit shows on your To-Do. Also new: choose what each Statuses card shows, a note icon on each Transactions and Inventory row for that record's own note, and EB prices for each item in a deal. Committing to EB from the app is paused for now, so Log Purchase only records the purchase.",
  },
  {
    version: '1.66',
    date: '2026-12-02',
    notes: "A sale of several items now shows as one card on Statuses, even before it has tracking. The Edit Transaction window saves a sale's tracking together with your other changes, the Dashboard's Owed to You now matches Cash Flow, and store account names next to items stay readable.",
  },
  {
    version: '1.65',
    date: '2026-12-02',
    notes: "Email automation now works with Amazon (turn it on in Settings > Email): new orders show on your To-Do ready to log, and shipped ones move to Inbound and ask for tracking. Also new: Cash Flow totals for any date range, the store account next to item names when a store has several accounts, a fuller Edit Transaction window, Dashboard settings you can actually use with new Waiting for Payment, Late Payouts, Owed to You and Inbound cards, a Status Pipeline that keeps sales on the move in every date range, faster Transactions with more columns and filters, and cancelling a purchase now asks whether you were charged.",
  },
  {
    version: '1.64',
    date: '2026-11-30',
    notes: "Transactions now shows the same statuses as Statuses, marks purchases with none left as Sold (or \"2 of 6 sold\"), and a sale of several items reads as one sale on Statuses, Shipping, To-Do and Cash Flow. Also new: a Custom date range on the Dashboard, a Report an issue page, a Cards picker and price sorting on Cashout deals, and the store account on Statuses' Outbound cards.",
  },
  {
    version: '1.63',
    date: '2026-11-30',
    notes: "Record Sale has a new layout: pick items from the list on the left and build the sale on the right, with room for several tracking numbers when a sale ships in more than one box. On Cashout > Commitments, each EB purchase not committed yet has Commit to EB and Send tracking to EB boxes, so a purchase you already committed on EB yourself isn't committed again when you add its tracking.",
  },
  {
    version: '1.62',
    date: '2026-11-29',
    notes: "Record Sale can now hold several items sold together: enter one total or a price for each, and the fees, label and tax are split between them. Adding tracking or marking one Completed does the whole sale, and Transactions tags the items so you can see just that sale.",
  },
  {
    version: '1.61',
    date: '2026-11-29',
    notes: "You can now change an item's status right from the Dashboard's Status Pipeline: open a step, pick the new status next to the price and press the check mark. Marking a sale Completed asks the day you were paid first.",
  },
  {
    version: '1.60',
    date: '2026-11-29',
    notes: "A fresh look for the Dashboard, sidebar, Goals, Log a buy and Record Sale, with goals you set yourself, like a card's welcome bonus. Cash-outs take fewer steps and new LA deals show up within a minute, and email now asks on your To-Do before it adds or pays money, with a simpler Email automation page where you can still undo things you've checked.",
  },
  {
    version: '1.59',
    date: '2026-11-29',
    notes: "Items shipped straight to a cash-out are no longer marked On Hand when they're delivered. Their cash-out sale moves to Delivered to Provider instead, and ones marked wrong in the last 30 days are fixed on the next email check.",
  },
  {
    version: '1.58',
    date: '2026-11-29',
    notes: "Add Transaction can now hold several items from one receipt, like the same item in two colors: enter the store, card and tax once, and the tax is split by price. Purchases from the same receipt show a tag on Transactions that shows just that receipt.",
  },
  {
    version: '1.57',
    date: '2026-11-28',
    notes: "Removing a cashout commitment that wasn't committed yet now also deletes the purchase and sale it logged, with Undo. When a save can't go through, the message now says why instead of \"Internal Server Error\".",
  },
  {
    version: '1.56',
    date: '2026-11-25',
    notes: "LA and Points4Days deals are now checked once a day instead of every minute, at their request, and EB deals still update every minute. Sync now on the Cashout page is the only way to refresh them sooner (LA and Points4Days up to once an hour); your AI assistant can no longer trigger it.",
  },
  {
    version: '1.55',
    date: '2026-11-25',
    notes: "Your AI assistant can now say which cashout group a cashout purchase goes to, so logging works when a cashout isn't linked to a group yet.",
  },
  {
    version: '1.54',
    date: '2026-11-25',
    notes: "Your AI assistant can now log a cashout purchase before it ships and commit it once you have tracking, and it won't log the same order twice.",
  },
  {
    version: '1.53',
    date: '2026-11-25',
    notes: "The Credit Card page is rebuilt: see your cards with their real artwork as a wallet, a 3D deck, rows or tiles, find the best card for a store, and mark bills paid, with smooth animations you can turn off in Settings > Appearance. Store refunds now lower a card's estimated bill and balance, here and on Cash Flow.",
  },
  {
    version: '1.52',
    date: '2026-11-24',
    notes: "You can now mark to-dos done or dismiss them right on the Dashboard, and clicking one about a cancelled or refunded order shows the purchase it's about; it clears on its own once you cancel the purchase or record the refund. Two cashout groups that are the same buyer can be merged into one in Settings > Data Setup > Cashouts, with Undo.",
  },
  {
    version: '1.51',
    date: '2026-11-24',
    notes: "You can now download your transactions as a CSV, and the Credit Card page shows bills due soon with a Mark paid button. Restoring an undone cashout import is now reliable at any size, and invoice PDFs print quotes and dashes correctly.",
  },
  {
    version: '1.50',
    date: '2026-11-24',
    notes: "You can now make invoices from a buyer's sales and download them as a PDF, and Cashout shows the ROI on each deal (sort, filter and alert by it), how many you've bought and past payouts. Store accounts now show on Statuses, in what you're owed on Cash Flow, and as a per-account breakdown in Store ROI; LA and Points4Days purchases can be logged without a tracking number.",
  },
  {
    version: '1.49',
    date: '2026-11-23',
    notes: "New Schedule C page that plans your taxes from your records, and Email: connect your inbox in Settings and store emails get matched to your purchases, fill in shipping and return dates, and mark cash-out sales paid, with every automatic change listed on the new Automation page where you can undo it. Settings > Data can now import your sold cash-out items and fill in their costs from a store order file, and Cashout can alert you to new deals.",
  },
  {
    version: '1.48',
    date: '2026-11-22',
    notes: "Cashout now shows which store account you bought each item on: a new Account column in Commitments, and in the commit, tracking and withdraw prompts. Log Purchase picks your last account at that store and shows how many of the item each account already bought.",
  },
  {
    version: '1.47',
    date: '2026-11-21',
    notes: "New To-Do page: it lists what needs you, worked out from your records (sales to ship, late payouts, cash-out tracking, card bills, stock sitting unlisted), plus reminders you write, and the Dashboard shows the most urgent ones and who still owes you money. You can turn on phone notifications in Settings, and your AI assistant can read the list too.",
  },
  {
    version: '1.46',
    date: '2026-11-20',
    notes: "Settings > AI Assistant can now keep your AI up to date: an AI connected with your key catches up on new tools by itself, only reading what changed, and each key shows which version its AI knows. For other AIs, copy the full guide once and then just the updates.",
  },
  {
    version: '1.45',
    date: '2026-11-20',
    notes: "Expenses have a new Proxies category and an optional Transaction ID, so the same bank or Copilot charge can't be added twice. Your AI assistant can now match bank statements and deposits to your records, list every cost in one place, flag records that need a look, and fill in missing payout details on sales already marked paid.",
  },
  {
    version: '1.44',
    date: '2026-11-20',
    notes: "Activity now also shows changes to your setup (cards, store accounts, platforms, buyers, goals, recurring expenses, cashout connections, calendar events, notes, API keys and settings) next to your buys and sales, and most of them can be undone, including putting a removed card back on its purchases. Removing a card now asks first and offers Undo.",
  },
  {
    version: '1.43',
    date: '2026-11-18',
    notes: 'In Settings, Payment Methods now always shows the edit and delete card buttons on mobile and touch screens instead of requiring a hover.',
  },
  {
    version: '1.42',
    date: '2026-11-18',
    notes: "The app works much better on phones and tablets: pages no longer scroll sideways, dialogs and menus fit the screen, and tables become easy-to-read cards. Analytics, Goals and Top Cards can be swiped through, and on phones What's New, Data Setup, Guide and Theme are in the profile menu.",
  },
  {
    version: '1.41',
    date: '2026-11-18',
    notes: "Cashout Commitments now separates what isn't committed yet from what is, and you can type a purchase's tracking number right there to commit it.",
  },
  {
    version: '1.40',
    date: '2026-11-18',
    notes: "You can now log more of a cashout item you've already committed to, even on a different store account: each purchase is added to your commitment when its tracking number goes in. If the cashout won't take more, the purchase stays saved with a note to contact them, and cancelling a committed sale asks before lowering your commitment. Commitments groups purchases of the same item together.",
  },
  {
    version: '1.39',
    date: '2026-11-18',
    notes: "When you log a purchase, you can now pick which of your accounts at that store you used (for example, which Amazon account). The choice appears under Store only when you've saved accounts for that store in Data Setup. Add Transaction also explains what the Buyer field means.",
  },
  {
    version: '1.38',
    date: '2026-11-18',
    notes: "Committing to ElectronicsBuyer is safer: deals with several colors or models make you pick the exact one, a tracking number added to the purchase can be used to commit when the store ships straight to the cashout, and a box holding two items sends its tracking number once. If a commit hangs or a save fails, the app now checks with ElectronicsBuyer instead of committing twice, and your AI assistant can only commit or send tracking once you allow it in Settings.",
  },
  {
    version: '1.37',
    date: '2026-11-17',
    notes: "Cash Flow is rebuilt around money in vs out: who still owes you, which card bills are coming up and whether payouts land in time, and where your money is tied up. Analytics has new tabs with store ROI, cashback by card, a profit calendar you can click to see what sold, and a breakdown of which stores' items sell best where. On Cashout, ElectronicsBuyer deals get a link to the deal, and a new Best Card column shows which of your cards earns the most on each deal.",
  },
  {
    version: '1.36',
    date: '2026-11-17',
    notes: "Log Purchase on ElectronicsBuyer works again, and you can now log an item before it ships: leave the tracking number blank and nothing is committed yet. When you add the tracking number later, you'll be asked whether to commit to EB then, at that day's payout.",
  },
  {
    version: '1.35',
    date: '2026-11-17',
    notes: "Your AI assistant now understands points cards and the card list, and everything it adds or edits shows up on the Activity page so you can undo it. It can also undo changes for you, record a full refund in one step, and tell you which return windows close soon.",
  },
  {
    version: '1.34',
    date: '2026-11-17',
    notes: "Credit cards got a rework: pick from about 390 real cards that stay up to date on their own, and points cards like Amex Membership Rewards or Chase Ultimate Rewards are now tracked as points at a value you set, instead of a cashback %. Payment Methods splits credit and debit cards, shows only the perks that matter for reselling, and lets you switch a saved card to the right one from the list.",
  },
  {
    version: '1.33',
    date: '2026-11-17',
    notes: "New Activity page (in your profile menu) lists what you've added, edited, deleted, refunded or moved between statuses, and lets you undo any of it from the last 30 days -- an Undo button also appears right after each change. Refunds and returns are quicker too: record one straight from the three-dot menu on Statuses, with a one-click full refund.",
  },
  {
    version: '1.32',
    date: '2026-11-15',
    notes: "Connect your EarnFromBuying (LA) account to view live deals from LA alongside ElectronicsBuyer and Points4Days on the Cashout page.",
  },
  {
    version: '1.31',
    date: '2026-11-15',
    notes: "Admins can now create secure, single-use 3-day invite links from Settings to invite new members to register while keeping the app private.",
  },
  {
    version: '1.30',
    date: '2026-11-15',
    notes: "A brand-new home page for visitors, with a live preview of the app and a demo you can click around in without an account, plus a separate, cleaner sign-in page. The home page also opens right away instead of waiting for the server to wake up.",
  },
  {
    version: '1.29',
    date: '2026-11-15',
    notes: "Cashout now shows Points4Days deals next to ElectronicsBuyer -- sign in with your Points4Days login -- and lists each product once with every cashout's payout. Log Purchase asks for a tracking number, double-checks before committing to ElectronicsBuyer, and reminds you to commit on Points4Days after saving.",
  },
  {
    version: '1.28',
    date: '2026-11-15',
    notes: "Pages load faster and glide in smoothly, with an animated logo, a cleaner Status Pipeline and a fresh new Calendar look. Transactions now keeps every purchase's Buy row after it sells, and refunds show up as a yellow Refund tag.",
  },
  {
    version: '1.27',
    date: '2026-11-11',
    notes: "The Credit Card page has a new layout that matches the rest of the app, with clearer sidebar icons, easier-to-read labels, and a sharper Where Your Money Is section on Cash Flow.",
  },
  {
    version: '1.26',
    date: '2026-11-11',
    notes: "A fresh new look: a darker charcoal theme with a deep red accent and a cleaner font across the app, plus a redesigned Profit & Cost Trend chart on the Dashboard that animates in and lets you tap the key to show or hide each line.",
  },
  {
    version: '1.25',
    date: '2026-11-08',
    notes: "Cashouts can now commit you to a deal's price and submit the shipment's tracking number right from the app (or get your AI Assistant to do it) -- logging the purchase and sale in one step, with a Commitments panel to track everything you've committed to.",
  },
  {
    version: '1.24',
    date: '2026-11-07',
    notes: "Your AI Assistant can now see your live cashout deals and work out the numbers on them itself, right alongside your inventory and sales.",
  },
  {
    version: '1.23',
    date: '2026-11-07',
    notes: "Cashout deals can now be viewed as a table or as cards — pick the one you like next to the search box, and it'll remember your choice.",
  },
  {
    version: '1.22',
    date: '2026-11-06',
    notes: "Cashout now shows live deals from your connected cashout service — with estimated profit, retail price, expiration, and one-click links to buy. API keys for cashouts and other integrations are now managed from Settings > Data Setup.",
  },
  {
    version: '1.21',
    date: '2026-11-06',
    notes: "You can now reset your data from Settings > Data: clear just your transactions, or start over completely. A confirmation screen shows exactly what will be deleted first.",
  },
  {
    version: '1.20',
    date: '2026-11-05',
    notes: "Phones now have a bottom menu with a quick add button, and Record Sale, Add Transaction and Inventory are quicker to use on a small screen. Inventory also gets a working export and a Sell button.",
  },
  {
    version: '1.19',
    date: '2026-11-04',
    notes: "The app is much easier to use on a phone: summary cards sit side by side, long lists are shorter with a Show more button, and Recent Sales no longer scrolls sideways.",
  },
  {
    version: '1.18',
    date: '2026-11-04',
    notes: "Pages show a clear message instead of $0.00 when your data can't load, and the app opens faster. Light mode and the glass theme are easier to read, phones and keyboards work better, and refunds now show how many units you kept.",
  },
  {
    version: '1.17',
    date: '2026-11-04',
    notes: "Pages now look and line up the same across the app, with one style of summary card and button, and Invoices is now in the menu. Tables, filters and the calendar are much easier to use on a phone.",
  },
  {
    version: '1.16',
    date: '2026-11-04',
    notes: "Transactions now opens with the key columns so Sale and Profit fit on screen, and the rest are still in the Columns menu. Inventory's listing count now matches Analytics, and the Dashboard, page titles, small text and form fields are clearer and more consistent.",
  },
  {
    version: '1.15',
    date: '2026-11-04',
    notes: "Add a usual return window to a vendor and it fills in on new purchases, and you can still change it each time. The transaction editor now uses days too. Totals now match across Inventory, Transactions and Analytics, status names are easier to read, and dollar amounts have commas.",
  },
  {
    version: '1.14',
    date: '2026-11-04',
    notes: 'The transaction editor now matches Add Transaction: same sections, plus order number, tracking number, receipt and buyer tax-exempt details. The sold section only shows once an item has sold.',
  },
  {
    version: '1.13',
    date: '2026-11-04',
    notes: "The Schedule C worksheet now shows refunds to buyers as returns and allowances, separate from your expenses.",
  },
  {
    version: '1.12',
    date: '2026-11-04',
    notes: "Cash Flow now shows how much was refunded by stores and to buyers, and marks refunded sales.",
  },
  {
    version: '1.11',
    date: '2026-11-04',
    notes: "The AI assistant can now record, list and remove refunds.",
  },
  {
    version: '1.10',
    date: '2026-11-03',
    notes: 'The AI assistant can now record the shipping cost on a sale and which card paid for the label.',
  },
  {
    version: '1.09',
    date: '2026-11-03',
    notes: 'Add Transaction, Record Sale and Add Expense now default to today\'s date in the evening instead of tomorrow\'s.',
  },
  {
    version: '1.08',
    date: '2026-11-03',
    notes: 'A cancelled, voided or returned sale whose units went back into stock can no longer be moved back to an active status. Record a new sale instead.',
  },
  {
    version: '1.07',
    date: '2026-11-03',
    notes: 'Lowering the quantity of a cancelled or returned sale, or refunding it, can no longer add units back to your stock that were already put back.',
  },
  {
    version: '1.06',
    date: '2026-11-03',
    notes: 'You can now record refunds instead of deleting a transaction: money back from a store on a purchase, or money you refunded a buyer on a sale, with any units returned. Your costs, profit, stock and card totals all update.',
  },
  {
    version: '1.05',
    date: '2026-11-02',
    notes: 'Deleting a cancelled, voided or returned sale, or editing its purchase afterwards, no longer counts those units twice in your stock.',
  },
  {
    version: '1.04',
    date: '2026-11-02',
    notes: 'You can now add a store return window when adding a purchase, and Record Sale, Inventory and the transaction editor show how many days you have left to return it.',
  },
  {
    version: '1.03',
    date: '2026-11-02',
    notes: 'Analytics, Cash Flow, Settings, Tax Exempt and Schedule C now scroll, so nothing at the bottom of those pages is cut off.',
  },
  {
    version: '1.02',
    date: '2026-11-01',
    notes: 'Switching between light and dark mode no longer briefly shows the dashboard stat cards that are scrolled out of view.',
  },
  {
    version: '1.01',
    date: '2026-10-31',
    notes: 'Your AI assistant now shows a full profit breakdown including card cashback, tells sold-out items apart, and lists inventory a page at a time.',
  },
  {
    version: '1.00',
    date: '2026-10-31',
    notes: 'Each sale and purchase now has its own notes (with pinning), shown alongside the shared product note in the transaction details.',
  },
  {
    version: '0.99',
    date: '2026-10-30',
    notes: 'Light and dark mode now follow your device\'s setting automatically; the day/night switch still lets you pick one yourself.',
  },
  {
    version: '0.98',
    date: '2026-10-30',
    notes: 'Added a day/night switch in the bottom-right corner that changes the theme with a rippling wave and gently lifts cards as it passes.',
  },
  {
    version: '0.97',
    date: '2026-10-29',
    notes: 'The Schedule C tax worksheet is back in the sidebar. It now adds the shipping labels and platform fees from your sales automatically and warns you about expenses that look like duplicates. Turn it on in Settings.',
  },
  {
    version: '0.96',
    date: '2026-10-28',
    notes: 'You can now pick which card paid for a shipping label when recording a sale, and those labels count toward that card\'s spend and cashback on the Credit Card page.',
  },
  {
    version: '0.95',
    date: '2026-10-28',
    notes: 'The Expenses tab now lists the tax, shipping, and fees from your purchases and sales automatically, including gift cards as credits, so you no longer need to enter shipping labels or platform fees twice.',
  },
  {
    version: '0.94',
    date: '2026-10-28',
    notes: 'Fixed the Add Transaction page so you can scroll down to the sold section and the Add Transaction button.',
  },
  {
    version: '0.93',
    date: '2026-10-25',
    notes: 'Completed full brand unification to Profit Tracker across tutorials, calendars, documentation, and system services.',
  },
  {
    version: '0.92',
    date: '2026-10-23',
    notes: 'Updated KPI cards to a soft lavender hover glow and Status Pipeline cards to an expanding top accent indicator on hover.',
  },
  {
    version: '0.91',
    date: '2026-10-23',
    notes: 'Added a smooth purple accent hover animation with crisp white text to clickable KPI and pipeline cards on the Dashboard.',
  },
  {
    version: '0.90',
    date: '2026-10-23',
    notes: 'Updated all vertical and horizontal scrollbars across every page, table, and modal to match the purple accent scrollbar on the Dashboard.',
  },
  {
    version: '0.89',
    date: '2026-10-23',
    notes: 'Brought the entire website into the premium light color palette.',
  },
  {
    version: '0.88',
    date: '2026-10-23',
    notes: 'Made the Dashboard Goals widget about 10% smaller overall — ring, icon, and text.',
  },
  {
    version: '0.87',
    date: '2026-10-23',
    notes: 'Top Cards on the Dashboard now shows 3 at a time with page arrows on every screen size, instead of a long list that made that row taller than the chart next to it.',
  },
  {
    version: '0.86',
    date: '2026-10-23',
    notes: 'Tinted the Dashboard and sidebar scrollbars with the purple accent color instead of plain grey.',
  },
  {
    version: '0.85',
    date: '2026-10-23',
    notes: 'Made the sidebar text and icons smaller across the board for a more compact look.',
  },
  {
    version: '0.84',
    date: '2026-10-23',
    notes: 'Fixed the sidebar title wrapping onto two lines at some window sizes, and matched its scrollbar to the light theme.',
  },
  {
    version: '0.83',
    date: '2026-10-23',
    notes: 'Shrank the sidebar menu text slightly and fixed a stray black scrollbar on the Dashboard so it matches the light theme.',
  },
  {
    version: '0.82',
    date: '2026-10-23',
    notes: 'Switched the accent color from orange to purple, and made the sidebar and Dashboard headings/labels a true black instead of grey for better readability.',
  },
  {
    version: '0.81',
    date: '2026-10-21',
    notes: 'Gave the Dashboard sidebar a matching light look, darkened the page background slightly, and added a softer shadow under cards so they stand out.',
  },
  {
    version: '0.80',
    date: '2026-10-21',
    notes: 'Redesigned the main Dashboard with a clean, modern light look — rounded white cards, soft shadows, and a bold highlight for your Net Profit.',
  },
  {
    version: '0.79',
    date: '2026-10-21',
    notes: 'Simplified Settings > Appearance by removing the extra accent color choices, so there\'s now one consistent color scheme.',
  },
  {
    version: '0.78',
    date: '2026-10-21',
    notes: 'On the Glassmorphism Brown dashboard, the Goals card now sits next to Payment Cards as a pair of side-by-side cards instead of its own full-width row.',
  },
  {
    version: '0.77',
    date: '2026-10-21',
    notes: 'Fixed the Glassmorphism Brown dashboard so the Goals card no longer stretches to fill the whole screen, pushing everything else out of view until you scrolled.',
  },
  {
    version: '0.76',
    date: '2026-10-21',
    notes: 'Signing in after clicking your verification email link now continues on its own, instead of needing an extra "Continue" click.',
  },
  {
    version: '0.75',
    date: '2026-10-21',
    notes: 'Changing your password now opens a small popup from your Profile instead of a plain form always sitting at the top of Settings.',
  },
  {
    version: '0.74',
    date: '2026-10-21',
    notes: 'Added a built-in guide to Settings > AI Assistant showing everything your assistant can read and update, plus setup steps.',
  },
  {
    version: '0.73',
    date: '2026-10-21',
    notes: 'Your AI assistant can now check shipping status, update tracking numbers, and see what you still owe on each credit card. Also fixed the "Last 4 Digits" field on a card not actually saving.',
  },
  {
    version: '0.72',
    date: '2026-10-19',
    notes: 'Added a quick fade-in when paging through Goals, Status Pipeline, or Top Cards on the Dashboard.',
  },
  {
    version: '0.71',
    date: '2026-10-19',
    notes: 'On narrow screens, the Dashboard’s Status Pipeline and Top Cards now page through a few at a time instead of a long list. Also made the Dashboard’s two scroll bars easier to grab without accidentally clicking what’s above them.',
  },
  {
    version: '0.70',
    date: '2026-10-19',
    notes: 'Fixed the Tax Exempt page’s top revenue number spilling past its card on narrow phones.',
  },
  {
    version: '0.69',
    date: '2026-10-19',
    notes: 'Fixed two more sideways-scrolling glitches on small phones: a brief shift while the Tax Exempt page loads, and the date-range buttons on the Analytics page.',
  },
  {
    version: '0.68',
    date: '2026-10-18',
    notes: 'Fixed the Tax Exempt page shifting sideways on narrow phones — the page header and the tabs/search row now stack cleanly instead of overflowing.',
  },
  {
    version: '0.67',
    date: '2026-10-14',
    notes: 'Fixed the Dashboard greeting wrapping awkwardly onto three lines on tablet-sized screens.',
  },
  {
    version: '0.66',
    date: '2026-10-14',
    notes: 'Fixed the Credit Card page on narrow phones — numbers no longer get cut off, and the cashback badges now scroll instead of getting hidden.',
  },
  {
    version: '0.65',
    date: '2026-10-14',
    notes: 'Fixed the welcome tour on small screens — steps now scroll into view, stay fully on screen, and the menu opens automatically when a step points to it.',
  },
  {
    version: '0.64',
    date: '2026-10-13',
    notes: 'Fixed the Payment Methods page in Settings cutting off the "Perks" stat card on small screens.',
  },
  {
    version: '0.63',
    date: '2026-10-13',
    notes: 'Fixed a mobile bug where tapping "Recent Sales" on the Analytics page could shift the whole screen sideways and cut off text.',
  },
  {
    version: '0.62',
    date: '2026-10-13',
    notes: 'Fixed several mobile layout issues: the menu now closes after you tap a page, the add-purchase form no longer cuts off tax/shipping/fee amounts, the credit card date no longer overlaps its badge, and tapping "more" on a busy calendar day now opens a readable list.',
  },
  {
    version: '0.61',
    date: '2026-10-08',
    notes: 'Mark Paid now works once a sale has shipped, even before delivery — and your AI assistant can assign buyers and flag personal accounts too.',
  },
  {
    version: '0.60',
    date: '2026-10-07',
    notes: 'Payment methods can now be marked as personal, so the app can track what the business owes you back.',
  },
  {
    version: '0.59',
    date: '2026-10-07',
    notes: 'Added a Settings page for connecting an AI assistant to read and update your reselling data.',
  },
  {
    version: '0.58',
    date: '2026-10-07',
    notes: 'You can now pick who actually paid you (a buyer) when recording or editing a sale.',
  },
  {
    version: '0.57',
    date: '2026-10-07',
    notes: 'Cash Flow now shows Paid, Partial, or Pending accurately instead of always showing Pending.',
  },
  {
    version: '0.56',
    date: '2026-10-06',
    notes: "Fixed Edit Transaction failing to save for a handful of old sales with a leftover invalid status.",
  },
  {
    version: '0.55',
    date: '2026-10-06',
    notes: 'Analytics now shows how much each Cashout or Marketplace platform has paid you, spend by vendor, profit by category, and your cashback rate over time.',
  },
  {
    version: '0.54',
    date: '2026-10-06',
    notes: 'Dashboard quick info now explains summary numbers and status cards in clearer, everyday language.',
  },
  {
    version: '0.53',
    date: '2026-10-06',
    notes: 'Dashboard status cards now match the new workflow while keeping your existing visibility and order choices.',
  },
  {
    // This single entry replaces what was previously six separate version
    // bumps (0.52-0.57), one per commit made while this feature was still on
    // its branch. It only actually reached main in one push, on this date --
    // see AGENTS.md: a version bump belongs to an actual push to main, not to
    // each commit along the way.
    version: '0.52',
    date: '2026-10-04',
    notes: 'Added a new Statuses page to track every purchase and sale in one place, with grouped and correctable tracking numbers, accurate status counts, and properly tracked completed sales, plus matching updates to the Shipping page.',
  },
  {
    version: '0.51',
    date: '2026-10-03',
    notes: 'Dashboard settings now explain each option, use accurate per-unit averages, and omit the duplicate Completed status.',
  },
  {
    version: '0.50',
    date: '2026-10-01',
    notes: 'Fixed the Expense form losing focus while typing in the Name or Amount fields.',
  },
];

export const CURRENT_VERSION = CHANGELOG[0].version;
