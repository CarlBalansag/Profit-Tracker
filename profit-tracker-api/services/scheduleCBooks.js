// Schedule C Parts I and III (income and cost of goods sold) built from the
// purchases and sales already in ProfitTracker, plus the line 31 net profit and
// a reconciliation to the profit the rest of the app shows.
//
// Accounting rules used (cash method, specific identification at cost):
// - Gross receipts (line 1): sale price x quantity of realized sales, in the
//   year of the sale date. Sales tax recorded as collected is not included.
// - Returns and allowances (line 2): refunds to buyers, in the year the money
//   went back (from the Part II worksheet, which already reports them).
// - Inventory cost per unit: the purchase's batch cost (price, tax, inbound
//   shipping and fees, less gift cards and store refunds) plus what the gift
//   card amount cost the user when they entered it, less the card rewards
//   earned on it -- rewards are treated as a discount on the purchase, not
//   income -- spread over the units kept. A gift card with no cost entered is
//   counted as free (as the rest of the app does), and a note says so.
// - Units leave inventory on the sale date; a sale's units are the ones it
//   still keeps out of stock (quantity less units refunded or put back).
// - Cancelled purchases are not inventory.
// - COGS (line 42) = beginning inventory + purchases - ending inventory.
// - Stock not entered as purchases (e.g. owned before tracking began) is added
//   to beginning and ending inventory from the user's tax-year settings: one
//   December 31 amount per year, carried forward until changed. January 1 of a
//   year is the previous December 31.
//
// Everything is Decimal internally and rounded to cents once, on output.
const { Decimal, decimal, isRealizedSale, countsAsPurchase, batchCost, keptQuantity, keptSaleQuantity, effectiveCashbackRate, inventoryCashback, saleEconomics } = require('./decimalFinance');
const { payoutStatus } = require('./payoutStatus');
const { withExactFields, MAPPINGS } = require('./decimalRead');
const { mileageForYear, assetsForYear, homeOfficeForYear, vehicleInfo, strip } = require('./scheduleCRecords');

const ZERO = new Decimal(0);
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const yearOf = (value) => new Date(value).getUTCFullYear();
const money = (d) => decimal(d).toDecimalPlaces(2).toFixed(2);
// A purchase that doesn't count (see decimalFinance.countsAsPurchase): its
// cost and stock leave the books, but any sale of it still counts.
const isCancelledPurchase = (inv) => !countsAsPurchase(inv);
// Units a sale keeps out of stock (mirrors shared/finance.mjs heldSaleQuantity).
const unitsOut = (sale) => Math.max(0, num(sale.quantity) - num(sale.refunded_qty) - num(sale.restored_qty));

function batchFacts(raw) {
  const inv = withExactFields(raw, MAPPINGS.inventory);
  const kept = keptQuantity(inv);
  // Card rewards at the rate in effect on the purchase date, not today's.
  const rate = effectiveCashbackRate(inv, new Date(inv.purchase_date));
  const cashback = kept > 0 ? inventoryCashback(inv, rate) : ZERO;
  const giftCardAmount = decimal(inv.gift_card_amount || 0);
  const hasGiftCard = giftCardAmount.greaterThan(0);
  const giftCardCost = hasGiftCard && inv.gift_card_cost !== null && inv.gift_card_cost !== undefined
    ? decimal(inv.gift_card_cost) : null;
  const cost = batchCost(inv);
  const taxCost = cost.plus(giftCardCost ?? ZERO).minus(cashback);
  const unit = kept > 0 ? taxCost.div(kept) : ZERO;
  const sales = (inv.sales || []).map((s) => withExactFields(s, MAPPINGS.sales)).filter(isRealizedSale);
  return { inv, kept, cost, cashback, taxCost, unit, sales, rate, giftCardAmount, hasGiftCard, giftCardCost, purchaseYear: yearOf(inv.purchase_date) };
}

// Units of a batch still on hand at the end of `year` (0 if bought later).
function heldAtYearEnd(b, year) {
  if (b.purchaseYear > year || b.kept <= 0) return 0;
  const out = b.sales.filter((s) => yearOf(s.sale_date) <= year).reduce((n, s) => n + unitsOut(s), 0);
  return Math.max(0, b.kept - out);
}

// Entered 1099-K forms side by side with recorded sales on the same platform.
// difference = form gross - recorded gross (null when the form isn't linked
// to a platform, or the platform has no form).
function compare1099K(byPlatform, forms = [], platforms = []) {
  const names = new Map(platforms.map((p) => [p.id, p.name]));
  const list = forms.map((f) => ({
    id: f.id, payer_name: f.payer_name, platform_id: f.platform_id || null,
    platform_name: f.platform_id ? (names.get(f.platform_id) || null) : null,
    gross_amount: money(f.gross_amount), transaction_count: f.transaction_count ?? null,
  }));
  const rows = new Map();
  for (const [platform, v] of byPlatform) {
    rows.set(v.id || `name:${platform}`, { platform_id: v.id, platform, recordedGross: v.total, recordedCount: v.count, formGross: null, formCount: null });
  }
  for (const f of list.filter((x) => x.platform_id)) {
    const row = rows.get(f.platform_id) || { platform_id: f.platform_id, platform: f.platform_name || f.payer_name, recordedGross: ZERO, recordedCount: 0, formGross: null, formCount: null };
    row.formGross = (row.formGross || ZERO).plus(decimal(f.gross_amount));
    if (f.transaction_count !== null) row.formCount = (row.formCount || 0) + f.transaction_count;
    rows.set(f.platform_id, row);
  }
  const comparison = [...rows.values()].map((r) => ({
    platform_id: r.platform_id, platform: r.platform,
    recordedGross: money(r.recordedGross), recordedCount: r.recordedCount,
    formGross: r.formGross === null ? null : money(r.formGross), formCount: r.formCount,
    difference: r.formGross === null ? null : money(r.formGross.minus(r.recordedGross)),
  })).sort((a, b) => Number(b.recordedGross) - Number(a.recordedGross));
  const total = list.reduce((s, f) => s.plus(decimal(f.gross_amount)), ZERO);
  const unlinked = list.filter((f) => !f.platform_id).reduce((s, f) => s.plus(decimal(f.gross_amount)), ZERO);
  return { forms: list, platforms, comparison, total: money(total), unlinkedTotal: money(unlinked) };
}

// The untracked-stock amounts for `year` from TaxYearSetting rows (any years
// up to `year`). A year with no amount carries the latest earlier one.
function untrackedInventory(settings = [], year) {
  const entered = settings
    .filter((row) => row.untracked_inventory_end !== null && row.untracked_inventory_end !== undefined)
    .sort((a, b) => b.year - a.year);
  const latestBy = (y) => entered.find((row) => row.year <= y) || null;
  const end = latestBy(year);
  const start = latestBy(year - 1);
  return {
    start: start ? money(start.untracked_inventory_end) : '0.00',
    end: end ? money(end.untracked_inventory_end) : '0.00',
    // Exactly what the person typed for each date (null = nothing typed).
    startEntered: start && start.year === year - 1 ? money(start.untracked_inventory_end) : null,
    endEntered: end && end.year === year ? money(end.untracked_inventory_end) : null,
  };
}

// Lines 28 to 31 from the gross income and the reviewed expenses: adds the
// mileage, equipment and home office logs, each held to its own limit.
function finishProfit({ grossIncome, worksheetExpenses, records = null, year }) {
  // Lines 9, 13 and 22 from the mileage log and the equipment list.
  const mileage = mileageForYear(records?.trips || [], year, records?.mileageRates || {});
  const assetsBefore = assetsForYear(records?.assets || [], year);
  const beforeSection179 = grossIncome.minus(worksheetExpenses).minus(mileage._total)
    .minus(decimal(assetsBefore.depreciation)).minus(assetsBefore._line22);
  // Section 179 can't be more than business income plus wages.
  const assets = assetsForYear(records?.assets || [], year, { incomeLimit: beforeSection179.plus(decimal(records?.wages || 0)) });
  const recordExpenses = mileage._total.plus(assets._line13).plus(assets._line22);
  const expenses = worksheetExpenses.plus(recordExpenses);
  const tentativeProfit = grossIncome.minus(expenses);
  const homeOffice = homeOfficeForYear(records?.setting, tentativeProfit);
  return { mileage, assets, recordExpenses, expenses, tentativeProfit, homeOffice, netProfit: tentativeProfit.minus(homeOffice._total) };
}

/**
 * inventories: rows with sales (platform), payment_method and vendor.
 * worksheet: the Part II result from services/scheduleC.js for the same year.
 * expensesInYear: manual Expense rows dated in the year (for the reconciliation).
 * untracked: untrackedInventory() for the year (stock not entered as purchases).
 * forms1099K: TaxForm1099K rows for the year; platforms: [{ id, name, type }]
 * the user can link a form to.
 * records: the user's own logs for lines 9, 13, 22 and 30 -- { trips,
 * assets, setting (this year's TaxYearSetting row), mileageRates, wages }.
 * Returns { books, raw }: raw has the unrounded totals taxBasis.js starts from.
 */
function computeBooks({ inventories = [], year, worksheet, expensesInYear = [], untracked = untrackedInventory([], year), forms1099K = [], platforms = [], records = null }) {
  const batches = inventories.map((inv) => ({ ...batchFacts(inv), counts: !isCancelledPurchase(inv) }));
  let gross = ZERO; let purchases = ZERO; let beginning = ZERO; let ending = ZERO;
  let cashbackOnPurchases = ZERO; let salesTaxCollected = ZERO;
  // Gift cards on this year's purchases: with a cost entered, and without one.
  const giftCards = { costed: ZERO, cost: ZERO, uncosted: ZERO, uncostedCount: 0 };
  let appRevenue = ZERO; let appCost = ZERO; let appCashback = ZERO; let directCogs = ZERO;
  const byPlatform = new Map();
  const issues = { oversold: [], soldBeforePurchase: [], restoredOnRealized: 0 };
  const cutoff = [];
  let saleCount = 0;
  let earliestPurchaseYear = null;

  for (const b of batches) {
    if (b.counts && (earliestPurchaseYear === null || b.purchaseYear < earliestPurchaseYear)) earliestPurchaseYear = b.purchaseYear;
    if (b.counts && b.purchaseYear === year) {
      purchases = purchases.plus(b.taxCost);
      cashbackOnPurchases = cashbackOnPurchases.plus(b.cashback);
      if (b.giftCardCost) { giftCards.costed = giftCards.costed.plus(b.giftCardAmount); giftCards.cost = giftCards.cost.plus(b.giftCardCost); }
      else if (b.hasGiftCard) { giftCards.uncosted = giftCards.uncosted.plus(b.giftCardAmount); giftCards.uncostedCount++; }
    }
    if (b.counts) {
      beginning = beginning.plus(b.unit.times(heldAtYearEnd(b, year - 1)));
      ending = ending.plus(b.unit.times(heldAtYearEnd(b, year)));
    }
    const outEver = b.sales.reduce((n, s) => n + unitsOut(s), 0);
    if (b.kept > 0 && outEver > b.kept) issues.oversold.push({ inventory_id: b.inv.id, product_name: b.inv.product_name });

    for (const sale of b.sales) {
      if (yearOf(sale.sale_date) !== year) continue;
      saleCount++;
      const price = decimal(sale.unit_price || 0).times(num(sale.quantity));
      gross = gross.plus(price);
      salesTaxCollected = salesTaxCollected.plus(decimal(sale.sale_tax_collected || 0));
      const platform = sale.platform?.name || 'No platform';
      byPlatform.set(platform, (byPlatform.get(platform) || { total: ZERO, count: 0, id: sale.platform?.id || sale.platform_id || null }));
      const row = byPlatform.get(platform);
      row.total = row.total.plus(price); row.count++;
      directCogs = directCogs.plus(b.unit.times(unitsOut(sale)));
      // What the rest of the app counts for this sale (Dashboard / Analytics),
      // which uses today's card rate rather than the purchase-date rate.
      const econ = saleEconomics(b.inv, sale);
      appRevenue = appRevenue.plus(econ.revenue).plus(decimal(sale.commission_fee || 0)).plus(decimal(sale.sale_shipping || 0));
      appCost = appCost.plus(econ.cost);
      appCashback = appCashback.plus(econ.cashback);
      // A partial return keeps the sale for the kept units; only a counted
      // sale with nothing left out of stock is odd.
      if (num(sale.restored_qty) > 0 && unitsOut(sale) === 0) issues.restoredOnRealized++;
      if (new Date(sale.sale_date) < new Date(b.inv.purchase_date)) issues.soldBeforePurchase.push({ sale_id: sale.id, product_name: b.inv.product_name });
      // Sold this year, not paid by the end of it. One paid without a date
      // isn't listed: the Year-end check asks for the date instead.
      if (sale.paid_at ? yearOf(sale.paid_at) > year : payoutStatus(sale) === 'unpaid') {
        cutoff.push({ sale_id: sale.id, inventory_id: b.inv.id, product_name: b.inv.product_name, sale_date: new Date(sale.sale_date).toISOString().slice(0, 10), paid_at: sale.paid_at ? new Date(sale.paid_at).toISOString().slice(0, 10) : null, amount: money(price) });
      }
    }
  }

  const returns = decimal(worksheet?.returns_and_allowances?.total || 0);
  const netReceipts = gross.minus(returns);
  const trackedBeginning = beginning;
  const untrackedStart = decimal(untracked.start);
  const untrackedEnd = decimal(untracked.end);
  beginning = beginning.plus(untrackedStart);
  ending = ending.plus(untrackedEnd);
  const cogs = beginning.plus(purchases).minus(ending);
  const grossProfit = netReceipts.minus(cogs);
  const otherIncome = ZERO;
  const grossIncome = grossProfit.plus(otherIncome);
  const worksheetExpenses = decimal(worksheet?.total || 0);
  const { mileage, assets, recordExpenses, expenses, tentativeProfit, homeOffice, netProfit } = finishProfit({ grossIncome, worksheetExpenses, records, year });

  // Reconciliation: the app's profit on this year's sales, after all expenses
  // dated this year, versus line 31. Each line is one reason they differ.
  const salesFees = decimal(worksheet?.automatic?.total || 0);
  const appSalesProfit = appRevenue.minus(salesFees).minus(appCost).plus(appCashback);
  const appExpenses = expensesInYear.reduce((s, e) => s.plus(decimal(e.amount_decimal ?? e.amount ?? 0)), ZERO);
  const appProfitAfterExpenses = appSalesProfit.minus(appExpenses);
  const refundTiming = appRevenue.minus(netReceipts); // app nets each sale's refunds; tax counts refunds when paid
  const inventoryTiming = cogs.minus(appCost.minus(appCashback));
  const expenseDifference = worksheetExpenses.minus(salesFees).minus(appExpenses);
  const fromRecords = recordExpenses.plus(homeOffice._total);

  const lines = [
    { line: '1', label: 'Gross receipts or sales', amount: money(gross) },
    { line: '2', label: 'Returns and allowances', amount: money(returns) },
    { line: '3', label: 'Subtract line 2 from line 1', amount: money(netReceipts) },
    { line: '4', label: 'Cost of goods sold (line 42)', amount: money(cogs) },
    { line: '5', label: 'Gross profit', amount: money(grossProfit) },
    { line: '6', label: 'Other income', amount: money(otherIncome) },
    { line: '7', label: 'Gross income', amount: money(grossIncome) },
    { line: '28', label: 'Total expenses (Part II)', amount: money(expenses) },
    { line: '29', label: 'Tentative profit or (loss)', amount: money(tentativeProfit) },
    { line: '30', label: 'Business use of home', amount: homeOffice.total },
    { line: '31', label: 'Net profit or (loss)', amount: money(netProfit) },
  ];
  const partIII = [
    { line: '33', label: 'Method used to value closing inventory', value: 'Cost' },
    { line: '35', label: 'Inventory at beginning of year', amount: money(beginning) },
    { line: '36', label: 'Purchases less cost of items withdrawn for personal use', amount: money(purchases) },
    { line: '37', label: 'Cost of labor', amount: '0.00' },
    { line: '38', label: 'Materials and supplies', amount: '0.00' },
    { line: '39', label: 'Other costs', amount: '0.00' },
    { line: '40', label: 'Add lines 35 through 39', amount: money(beginning.plus(purchases)) },
    { line: '41', label: 'Inventory at end of year', amount: money(ending) },
    { line: '42', label: 'Cost of goods sold', amount: money(cogs) },
  ];

  const form1099K = compare1099K(byPlatform, forms1099K, platforms);

  const notes = [];
  if (untrackedStart.greaterThan(0)) {
    notes.push(`Beginning inventory includes $${money(untrackedStart)} of stock that isn't entered as purchases in ProfitTracker.`);
  } else if (earliestPurchaseYear === null || earliestPurchaseYear >= year) {
    notes.push(`Beginning inventory is $${money(beginning)} because ProfitTracker has no purchases from before ${year}. If you had stock before you started tracking, add what it cost you under "Stock not in ProfitTracker".`);
  }
  if (untracked.endEntered === null && untrackedEnd.greaterThan(0)) {
    notes.push(`No December 31 amount is entered for stock not in ProfitTracker, so all $${money(untrackedEnd)} of it is treated as still on hand. If you sold or used some of it, enter what was left.`);
  }
  if (giftCards.costed.greaterThan(0)) notes.push(`Gift cards paid $${money(giftCards.costed)} of this year's purchases. They cost you $${money(giftCards.cost)}, and that is what counts in your inventory cost.`);
  if (giftCards.uncostedCount > 0) notes.push(`${giftCards.uncostedCount} ${giftCards.uncostedCount === 1 ? 'purchase was' : 'purchases were'} paid partly with gift cards ($${money(giftCards.uncosted)}) with no gift card cost entered, so those gift cards count as free. If you bought them, add what they cost you on the purchase so your inventory cost is right.`);
  if (salesTaxCollected.greaterThan(0)) notes.push(`Sales tax you recorded collecting ($${money(salesTaxCollected)}) is not in gross receipts. If you collected and paid it to the state yourself, you may instead include it in gross receipts and deduct it as a tax on line 23; the result is the same.`);
  if (cashbackOnPurchases.greaterThan(0)) notes.push(`Card rewards on this year's purchases ($${money(cashbackOnPurchases)}) lower your inventory cost instead of counting as income, so they are not taxed twice.`);
  const over = form1099K.comparison.filter((r) => r.difference !== null && Number(r.difference) > 0);
  const under = form1099K.comparison.filter((r) => r.difference !== null && Number(r.difference) < 0);
  if (over.length) notes.push(`Your 1099-K ${over.length === 1 ? 'form shows' : 'forms show'} more than the sales you recorded on ${over.map((r) => r.platform).join(', ')}. That is common: a 1099-K counts shipping and sales tax the buyer paid and is before fees and refunds. Your gross receipts come from your sales records; keep a note of why they differ in case you're asked.`);
  if (under.length) notes.push(`You recorded more sales on ${under.map((r) => r.platform).join(', ')} than ${under.length === 1 ? 'its 1099-K shows' : 'their 1099-K forms show'}. All sales are income either way, but check those sales are on the right platform and year.`);
  if (mileage.rateMissing) notes.push(`ProfitTracker doesn't have the IRS mileage rate for ${year} yet, so those trips aren't counted. Parking and tolls still are.`);
  const fuel = (worksheet?.rows || []).filter((r) => r.source === 'manual' && r.status === 'reviewed' && /(^|[^a-z])(gas|gasoline|fuel)([^a-z]|$)/i.test(String(r.name || '')));
  if (mileage.trips > 0 && fuel.length) notes.push(`You're using the standard mileage rate and also deducting ${fuel.length === 1 ? 'an expense that looks' : `${fuel.length} expenses that look`} like gas (${fuel.map((r) => r.name).join(', ')}). The mileage rate already covers gas, so deduct one or the other, not both.`);
  if (Number(assets.section179Carryover) > 0) notes.push(`Section 179 is limited to your business income plus wages, so $${assets.section179Carryover} of it can't be deducted this year. It carries forward to next year; ProfitTracker doesn't track carryovers yet, so keep a note of it.`);
  if (assets.midQuarter) notes.push(`More than 40% of the equipment you're depreciating was put to use in October to December, so the IRS mid-quarter convention applies. The depreciation here uses the half-year convention, so ask a tax preparer to check it.`);
  if (homeOffice.limited) notes.push(`The home office deduction is limited to your profit before it ($${money(Decimal.max(ZERO, tentativeProfit))}), so $${homeOffice.total} of the $${homeOffice.beforeLimit} counts. With the simplified method the rest doesn't carry forward.`);
  const pending = (worksheet?.rows || []).filter((r) => r.status === 'pending');
  if (pending.length) notes.push(`${pending.length} ${pending.length === 1 ? 'expense is' : 'expenses are'} waiting for review and not included in Part II yet.`);

  const books = {
    year,
    basis: 'Cash method; inventory at cost (specific identification); sales counted on the sale date.',
    lines,
    partIII,
    netProfit: money(netProfit),
    sales: { count: saleCount, byPlatform: [...byPlatform].map(([platform, v]) => ({ platform, platform_id: v.id, gross: money(v.total), count: v.count })).sort((a, b) => Number(b.gross) - Number(a.gross)) },
    form1099K,
    reconciliation: {
      appProfitOnSales: money(appSalesProfit),
      appExpenses: money(appExpenses),
      appProfitAfterExpenses: money(appProfitAfterExpenses),
      differences: [
        { key: 'refund_timing', label: 'Refunds counted in the year they were paid, not against the sale', amount: money(refundTiming.negated()) },
        { key: 'inventory_cost', label: 'Cost of goods sold from beginning and ending inventory', amount: money(inventoryTiming.negated()) },
        { key: 'expenses', label: 'Expenses only count once reviewed and paid this year', amount: money(expenseDifference.negated()) },
        ...(fromRecords.isZero() ? [] : [{ key: 'records', label: 'Mileage, equipment and home office (not on the Expenses tab)', amount: money(fromRecords.negated()) }]),
      ],
      scheduleCNetProfit: money(netProfit),
    },
    untracked: { ...untracked, trackedBeginning: money(trackedBeginning) },
    // Part II lines from the user's logs (not on the Expenses tab).
    records: {
      lines: [
        { line: '9', label: 'Car and truck expenses', amount: mileage.total },
        { line: '13', label: 'Depreciation and Section 179', amount: assets.line13 },
        { line: '22', label: 'Equipment deducted in full (de minimis)', amount: assets.deMinimis },
      ],
      total: money(recordExpenses),
      mileage: strip(mileage),
      assets: strip(assets),
      homeOffice: strip(homeOffice),
      vehicle: vehicleInfo(records?.setting, mileage),
      // Taken once for the year, not earned over it: projections shouldn't scale them.
      yearly: money(assets._line13.plus(assets._line22).plus(homeOffice._total)),
    },
    checks: {
      negativeCogs: cogs.isNegative(),
      directCostOfUnitsSold: money(directCogs),
      oversold: issues.oversold,
      soldBeforePurchase: issues.soldBeforePurchase,
      salesWithRestoredUnits: issues.restoredOnRealized,
    },
    yearEndCutoff: { sales: cutoff, total: money(cutoff.reduce((s, c) => s.plus(c.amount), ZERO)) },
    notes,
  };
  return { books, raw: { gross, returns, cogs, worksheetExpenses } };
}

const scheduleCBooks = (input) => computeBooks(input).books;

module.exports = { scheduleCBooks, computeBooks, finishProfit, untrackedInventory, heldAtYearEnd, unitsOut, isCancelledPurchase, batchFactsForForecast: batchFacts };
