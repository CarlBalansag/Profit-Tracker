const express = require('express');
const router = express.Router();
const prisma = require('../prisma');
const { validateQuery } = require('../middleware/validate');
const { analyticsDashboardQuery } = require('../validation/schemas');
const { Decimal, decimal, isRealizedSale, countsAsPurchase, batchCost, allocatedCost, effectiveCashbackRate, inventoryCashback, saleEconomics, keptQuantity, keptSaleQuantity, heldSaleQuantity } = require('../services/decimalFinance');
const { pipelineBucketOf } = require('../services/statusTransitions');
const { buildWorkflowPipelines } = require('../services/workflowPipeline');
const { payoutStatus } = require('../services/payoutStatus');
const { withExactFields, MAPPINGS } = require('../services/decimalRead');
const { computeCashFlow, computeCashFlowPeriod } = require('../services/cashFlow');
const { resolveToday, userTime } = require('../services/userTime');
const { ACCOUNT_SELECT, ownAccount, accountTag, splitToCents } = require('../services/storeAccounts');

const isAuthenticated = (req, res, next) => {
  if (req.user) return next();
  res.status(401).json({ message: 'Unauthorized' });
};

const dateKey = (date) => new Date(date).toISOString().slice(0, 10);
const zero = () => new Decimal(0);
// Money fields round to 2dp at the response boundary; this route computes
// everything else (ratios, rates) in Decimal too, then rounds those to the
// same 2dp for consistent display precision.
const money = (d) => d.toDecimalPlaces(2).toNumber();
// Every other screen reads the exact Decimal columns (GET /api/inventory goes
// through the same substitution). Summing the legacy Float columns here instead
// left Analytics a cent or more away from them on rows whose Float holds more
// than two decimals.
const exactInventory = (inv) => {
  const result = withExactFields(inv, MAPPINGS.inventory);
  if (result.payment_method) result.payment_method = withExactFields(result.payment_method, MAPPINGS.paymentMethod);
  return result;
};
const exactSale = (sale) => {
  const result = withExactFields(sale, MAPPINGS.sales);
  if (result.inventory) result.inventory = exactInventory(result.inventory);
  return result;
};

router.get('/dashboard', isAuthenticated, validateQuery(analyticsDashboardQuery), async (req, res, next) => {
  try {
    const userId = req.user.id;
    const mode = req.query.mode || 'All'; // 'All' | 'Cashout' | 'Marketplace'
    const dateParam = req.query.date || 'All Time';

    // Which day it is comes from the user's time zone (services/userTime.js), so
    // YTD starts over at their midnight. The cutoffs are UTC midnights, so items
    // stored at 00:00:00Z on the boundary date are always included: stored
    // dates are calendar days and are never converted.
    const { now, today } = await userTime(prisma, userId, { deviceToday: req.query.today });
    // "7 Days" is today and the 6 days before it, "30 Days" today and the 29
    // before it -- the same days the profit calendar draws. (It used to reach
    // back 7 / 30 whole days, which counted 8 / 31 days.)
    let dateFrom = null;
    if (dateParam === '7 Days') {
      const d = new Date(today + 'T00:00:00.000Z');
      d.setUTCDate(d.getUTCDate() - 6);
      dateFrom = d;
    } else if (dateParam === '30 Days') {
      const d = new Date(today + 'T00:00:00.000Z');
      d.setUTCDate(d.getUTCDate() - 29);
      dateFrom = d;
    } else if (dateParam === 'YTD') {
      dateFrom = new Date(`${now.getUTCFullYear()}-01-01T00:00:00.000Z`);
    }
    // Custom: the days the user picked, both ends included. dateTo is the
    // midnight after the last day (exclusive); the presets all end today, so
    // they have none.
    const isCustom = dateParam === 'Custom';
    let dateTo = null;
    let customDays = 0;
    if (isCustom) {
      dateFrom = new Date(`${req.query.from}T00:00:00.000Z`);
      dateTo = new Date(`${req.query.to}T00:00:00.000Z`);
      dateTo.setUTCDate(dateTo.getUTCDate() + 1);
      customDays = Math.round((dateTo - dateFrom) / (24 * 60 * 60 * 1000));
    }
    const windowEndKey = isCustom ? req.query.to : today;
    const inWindow = (gte) => (dateTo ? { gte, lt: dateTo } : { gte });

    // Fetch inventory (purchase-date filtered) and sales (sale-date/platform filtered)
    // in parallel. When date filtering is active we also need *all* inventories for
    // inventory value and pipeline counts — run that third query concurrently too.
    const inventoryWhere = { user_id: userId };
    if (dateFrom) inventoryWhere.purchase_date = inWindow(dateFrom);

    const salesWhere = { inventory: { user_id: userId } };
    if (dateFrom) salesWhere.sale_date = inWindow(dateFrom);
    if (mode === 'Cashout') salesWhere.platform = { type: 'Cashout' };
    else if (mode === 'Marketplace') salesWhere.platform = { type: 'Marketplace' };

    // Only fetch allInventories separately when we know we'll need it (date filter or non-All mode)
    const needsAllInventories = mode !== 'All' || dateFrom;

    // The window just before this one, the same length, for "vs last period".
    // YTD compares with the same stretch of last year; All Time has none.
    let priorFrom = null;
    let priorTo = null;
    if (dateParam === '7 Days' || dateParam === '30 Days') {
      const len = dateParam === '7 Days' ? 7 : 30;
      priorTo = dateFrom;
      priorFrom = new Date(dateFrom.getTime() - len * 24 * 60 * 60 * 1000);
    } else if (dateParam === 'YTD') {
      priorFrom = new Date(Date.UTC(now.getUTCFullYear() - 1, 0, 1));
      priorTo = new Date(Date.UTC(now.getUTCFullYear() - 1, now.getUTCMonth(), now.getUTCDate() + 1));
    } else if (isCustom) {
      // The same number of days just before the picked range.
      priorTo = dateFrom;
      priorFrom = new Date(dateFrom.getTime() - customDays * 24 * 60 * 60 * 1000);
    }
    const priorSalesWhere = priorFrom ? { ...salesWhere, sale_date: { gte: priorFrom, lt: priorTo } } : null;
    const expenseWhere = { user_id: userId };
    if (dateFrom) expenseWhere.date = inWindow(dateFrom);
    // The Status Pipeline shows sales still on the move whenever they sold, so
    // with a date range it needs every sale (in this mode), not just the range.
    const pipelineSalesWhere = { ...salesWhere };
    delete pipelineSalesWhere.sale_date;
    const [rawInventories, rawSales, allInventoriesFetched, rawPriorSales, rawExpenses, rawPipelineSales] = await Promise.all([
      prisma.inventory.findMany({
        where: inventoryWhere,
        include: { payment_method: true, vendor: true, account: ACCOUNT_SELECT },
      }),
      prisma.sales.findMany({
        where: salesWhere,
        include: {
          inventory: { include: { payment_method: true, vendor: true, account: ACCOUNT_SELECT } },
          platform: true,
          buyer: true,
        },
        orderBy: { sale_date: 'desc' },
      }),
      needsAllInventories
        ? prisma.inventory.findMany({ where: { user_id: userId } })
        : Promise.resolve(null),
      priorSalesWhere
        ? prisma.sales.findMany({ where: priorSalesWhere, include: { inventory: { include: { payment_method: true } } } })
        : Promise.resolve([]),
      // Business expenses are not tied to a sales channel, so they only
      // count in the All view.
      mode === 'All' ? prisma.expense.findMany({ where: expenseWhere }) : Promise.resolve(null),
      dateFrom
        ? prisma.sales.findMany({
          where: pipelineSalesWhere,
          include: { inventory: { include: { vendor: true, account: ACCOUNT_SELECT } }, platform: true },
        })
        : Promise.resolve(null),
    ]);

    // A cancelled order you weren't charged for counts nowhere (its sales, if
    // any, still count on their own).
    const inventories = rawInventories.filter(countsAsPurchase).map(exactInventory);
    const sales = rawSales.map(exactSale);

    // Precompute per-sale cost allocation once — avoids repeating the same
    // arithmetic 4× (stats, cardMap, trend, recentTransactions).
    // Cancelled, returned, and disputed records remain visible in the pipeline,
    // but are not realized revenue, profit, or units sold.
    const realizedSales = sales.filter(isRealizedSale);
    const saleAlloc = realizedSales.map(sale => {
      const inv = sale.inventory;
      // Units the buyer kept, over the units the batch kept after store returns.
      const purchased = keptQuantity(inv);
      const share = purchased > 0 ? new Decimal(heldSaleQuantity(sale)).div(purchased) : zero();
      const allocatedTax      = new Decimal(inv.sales_tax || 0).times(share);
      const allocatedShipping = new Decimal(inv.shipping_cost_inbound || 0).times(share);
      const allocatedFees     = new Decimal(inv.fees || 0).times(share);
      const allocatedGiftCard = new Decimal(inv.gift_card_amount || 0).times(share);
      const rate = effectiveCashbackRate(inv);
      const { cost: saleCost, cashback: saleCashback, revenue: saleRevenue, grossProfit } = saleEconomics(inv, sale, rate);
      return { sale, inv, allocatedTax, allocatedShipping, allocatedFees, allocatedGiftCard, saleCost, saleCashback, saleRevenue, grossProfit, rate };
    });

    // Calculate Primary Stats
    // totalCost is purchase spend. soldCost is COGS for items that have actually sold.
    let totalCost = zero();
    let soldCost = zero();
    let totalRevenue = zero();
    let totalCashback = zero();  // ALL purchases cashback
    let soldCashback = zero();   // sold-only cashback (used for profit calcs)
    let commissionFees = zero();
    let saleShipping = zero();
    let totalTax = zero();
    let storeRefunds = zero();   // money back from stores, already out of totalCost
    let buyerRefunds = zero();   // money back to buyers, already out of totalRevenue
    let soldTax = zero();        // tax allocated to sold items only

    // Purchase spend: all inventory purchases in the selected purchase-date window.
    // Cashback is earned at point of purchase, so totalCashback includes all purchases.
    inventories.forEach(inv => {
      const lineCost = batchCost(inv);
      totalCost = totalCost.plus(lineCost);
      totalTax = totalTax.plus(inv.sales_tax || 0);
      storeRefunds = storeRefunds.plus(decimal(inv.refunded_amount || 0));
      const rate = effectiveCashbackRate(inv);
      totalCashback = totalCashback.plus(inventoryCashback(inv, rate));
    });

    // Sold metrics: only sales in the selected sale-date/platform window.
    saleAlloc.forEach(({ sale, saleCost, saleCashback, allocatedTax, saleRevenue }) => {
      soldCost = soldCost.plus(saleCost);
      soldCashback = soldCashback.plus(saleCashback);
      soldTax = soldTax.plus(allocatedTax);
      totalRevenue = totalRevenue.plus(saleRevenue);
      commissionFees = commissionFees.plus(sale.commission_fee || 0);
      buyerRefunds = buyerRefunds.plus(decimal(sale.refunded_amount || 0));
      saleShipping = saleShipping.plus(sale.sale_shipping || 0);
    });

    // When scoped to Cashout or Marketplace: all summary numbers reflect only
    // items that actually sold through that channel. Unsold inventory is excluded.
    if (mode !== 'All') {
      totalCost = soldCost;
      totalCashback = soldCashback;
      totalTax = soldTax;
    }

    // Profit metrics use sold-only cashback (cashback attributable to items that moved).
    // totalCashback stat card shows all-purchases cashback (earned at point of purchase).
    const grossProfit = totalRevenue.minus(soldCost);
    const profit = grossProfit.plus(soldCashback);
    const roi = soldCost.greaterThan(0) ? profit.div(soldCost).times(100) : zero();

    // Inventory value: cost of unsold units on hand (always from all inventory regardless of mode/date)
    const allInventories = allInventoriesFetched?.filter(countsAsPurchase).map(exactInventory) ?? inventories;
    const inventoryValue = allInventories.reduce((sum, inv) => sum.plus(allocatedCost(inv, inv.qty_on_hand)), zero());

    let inventoryQty = 0;
    let listedQty = 0;
    allInventories.forEach(inv => {
      inventoryQty += inv.qty_on_hand;
      // is_listed is the status-workflow column for this; a row the rollout
      // hasn't reached yet (receiving_status null) has none, so it still falls
      // back to the legacy status string.
      if (inv.is_listed || (!inv.receiving_status && inv.status === 'LISTED')) {
        listedQty += inv.qty_on_hand;
      }
    });

    let unitsSold = 0;
    saleAlloc.forEach(({ sale }) => { unitsSold += heldSaleQuantity(sale); });

    // Sales velocity: sales count ÷ days in filter window
    const windowDays = dateParam === '7 Days' ? 7
      : dateParam === '30 Days' ? 30
      : dateParam === 'YTD' ? Math.ceil((now - new Date(Date.UTC(now.getUTCFullYear(), 0, 1))) / (24 * 60 * 60 * 1000)) || 1
      : isCustom ? customDays
      : null; // All Time: null means no velocity
    const salesVelocity = windowDays ? saleAlloc.length / windowDays : 0;

    // Top Cards (Payment Methods)
    // In All mode: rank all payment cards by total purchase spend.
    // In Cashout/Marketplace mode: only count spend on items that were sold via that channel.
    const cardMap = {};
    if (mode === 'All') {
      inventories.forEach(inv => {
        if (inv.payment_method) {
          const id = inv.payment_method.id;
          if (!cardMap[id]) cardMap[id] = { name: inv.payment_method.name, txns: 0, amount: zero(), cashback: zero() };
          cardMap[id].txns += 1;
          cardMap[id].amount = cardMap[id].amount.plus(batchCost(inv));
          cardMap[id].cashback = cardMap[id].cashback.plus(inventoryCashback(inv, effectiveCashbackRate(inv)));
        }
      });
    } else {
      // Filtered mode: accumulate proportional spend per payment card from filtered sales only
      saleAlloc.forEach(({ inv, saleCost, saleCashback }) => {
        if (inv.payment_method) {
          const id = inv.payment_method.id;
          if (!cardMap[id]) cardMap[id] = { name: inv.payment_method.name, txns: 0, amount: zero(), cashback: zero() };
          cardMap[id].txns += 1;
          cardMap[id].amount = cardMap[id].amount.plus(saleCost);
          cardMap[id].cashback = cardMap[id].cashback.plus(saleCashback);
        }
      });
    }
    const topCards = Object.values(cardMap)
      .map(card => ({
        ...card,
        amount: money(card.amount),
        cashback: money(card.cashback),
        cashbackRate: card.amount.greaterThan(0) ? money(card.cashback.div(card.amount).times(100)) : 0,
      }))
      .sort((a, b) => b.amount - a.amount);

    // ── Platform breakdown: how much each sales channel (Cashout or
    // Marketplace platform, or "Direct" when a sale has none) has actually
    // paid out, alongside its commission, profit, payout speed, and exception
    // rate. Built from the same mode/date-filtered `sales`/`saleAlloc` arrays
    // as every other stat above, so it automatically respects both filters.
    const platformMap = new Map();
    const platformKeyOf = (sale) => sale.platform_id || 'direct';
    const ensurePlatform = (sale) => {
      const key = platformKeyOf(sale);
      if (!platformMap.has(key)) {
        platformMap.set(key, {
          id: sale.platform_id || null,
          name: sale.platform?.name || (sale.platform_id ? 'Unknown Platform' : 'Direct'),
          type: sale.platform?.type || 'Direct',
          revenue: zero(), cost: zero(), commission: zero(), cashback: zero(),
          unitsSold: 0, salesCount: 0,
          paidDaysTotal: 0, paidCount: 0,
          returnedCount: 0, disputedCount: 0, cancelledCount: 0, exceptionCount: 0,
        });
      }
      return platformMap.get(key);
    };
    saleAlloc.forEach(({ sale, saleCost, saleRevenue, saleCashback }) => {
      const p = ensurePlatform(sale);
      p.revenue = p.revenue.plus(saleRevenue);
      p.cost = p.cost.plus(saleCost);
      p.commission = p.commission.plus(sale.commission_fee || 0);
      p.cashback = p.cashback.plus(saleCashback);
      p.unitsSold += heldSaleQuantity(sale);
      p.salesCount += 1;
      if (sale.paid_at) {
        const days = (new Date(sale.paid_at) - new Date(sale.sale_date)) / (24 * 60 * 60 * 1000);
        if (Number.isFinite(days) && days >= 0) { p.paidDaysTotal += days; p.paidCount += 1; }
      }
    });
    // Exceptions come from the OTHER side of isRealizedSale -- every sale in
    // the filtered window that function excludes is exactly a returned,
    // disputed, or cancelled one, so this is the complement of saleAlloc
    // rather than a second, separately-filtered query.
    sales.filter(s => !isRealizedSale(s)).forEach(sale => {
      const p = ensurePlatform(sale);
      p.exceptionCount += 1;
      const status = String(sale.workflow_status || sale.status || '').toUpperCase();
      if (status === 'RETURNED' || status === 'RETURN_IN_PROGRESS') p.returnedCount += 1;
      else if (status === 'DISPUTED') p.disputedCount += 1;
      else if (status === 'CANCELLED') p.cancelledCount += 1;
    });
    const platformBreakdown = Array.from(platformMap.values())
      .map(p => ({
        id: p.id,
        name: p.name,
        type: p.type,
        revenue: money(p.revenue),
        cost: money(p.cost),
        commission: money(p.commission),
        profit: money(p.revenue.minus(p.cost).plus(p.cashback)),
        unitsSold: p.unitsSold,
        salesCount: p.salesCount,
        avgPayoutDays: p.paidCount > 0 ? Math.round((p.paidDaysTotal / p.paidCount) * 10) / 10 : null,
        returnedCount: p.returnedCount,
        disputedCount: p.disputedCount,
        cancelledCount: p.cancelledCount,
        exceptionRatePct: (p.salesCount + p.exceptionCount) > 0
          ? money(new Decimal(p.exceptionCount).div(p.salesCount + p.exceptionCount).times(100))
          : 0,
      }))
      .sort((a, b) => b.revenue - a.revenue);

    // ── Vendor breakdown: spend per sourcing vendor. Mirrors the
    // totalCost/soldCost All-vs-channel-mode split above -- in All mode this
    // is every purchase; scoped to a sales channel, it's only the cost of
    // units that actually sold through that channel (same reasoning as the
    // top-of-route "mode !== 'All'" cutover for totalCost).
    const vendorMap = new Map();
    const vendorTotals = () => ({
      spend: zero(), units: 0, purchases: 0,
      soldCost: zero(), soldRevenue: zero(), soldProfit: zero(), unitsSold: 0,
    });
    const ensureVendor = (inv) => {
      const key = inv.vendor_id || 'direct';
      if (!vendorMap.has(key)) {
        vendorMap.set(key, {
          id: inv.vendor_id || null,
          name: inv.vendor?.name || 'No Vendor',
          ...vendorTotals(),
          accounts: new Map(),
        });
      }
      return vendorMap.get(key);
    };
    // The totals a purchase or sale counts towards: its store's, and within
    // that the store account it was bought on (or "No account").
    const vendorAndAccount = (inv) => {
      const vendor = ensureVendor(inv);
      const account = ownAccount(inv.account, userId);
      const key = account?.id ?? 'none';
      if (!vendor.accounts.has(key)) {
        vendor.accounts.set(key, { id: account?.id ?? null, name: account?.name ?? 'No account', ...vendorTotals() });
      }
      return [vendor, vendor.accounts.get(key)];
    };
    if (mode === 'All') {
      inventories.forEach(inv => vendorAndAccount(inv).forEach(v => {
        v.spend = v.spend.plus(batchCost(inv));
        v.units += keptQuantity(inv);
        v.purchases += 1;
      }));
    } else {
      saleAlloc.forEach(({ inv, saleCost, sale }) => vendorAndAccount(inv).forEach(v => {
        v.spend = v.spend.plus(saleCost);
        v.units += heldSaleQuantity(sale);
        v.purchases += 1;
      }));
    }
    // Store ROI: what the units bought at each store went on to make, from the
    // sales in this window (the same sold-side scope as Profit above).
    saleAlloc.forEach(({ inv, saleCost, saleRevenue, saleCashback, sale }) => vendorAndAccount(inv).forEach(v => {
      v.soldCost = v.soldCost.plus(saleCost);
      v.soldRevenue = v.soldRevenue.plus(saleRevenue);
      v.soldProfit = v.soldProfit.plus(saleRevenue.minus(saleCost).plus(saleCashback));
      v.unitsSold += heldSaleQuantity(sale);
    }));
    const vendorRow = (v) => ({
      id: v.id,
      name: v.name,
      spend: money(v.spend),
      units: v.units,
      purchases: v.purchases,
      avgCostPerUnit: v.units > 0 ? money(v.spend.div(v.units)) : 0,
      soldCost: money(v.soldCost),
      soldRevenue: money(v.soldRevenue),
      profit: money(v.soldProfit),
      unitsSold: v.unitsSold,
      roi: v.soldCost.greaterThan(0) ? money(v.soldProfit.div(v.soldCost).times(100)) : null,
    });
    // A store bought from on two or more accounts in this window lists each
    // one, best first, with anything on no account last. The money columns are
    // rounded together so the rows add up to the store's own figures.
    const accountRows = (v, row) => {
      const accounts = Array.from(v.accounts.values());
      if (accounts.filter(a => a.id).length < 2) return [];
      const split = {
        spend: splitToCents(accounts.map(a => a.spend), row.spend),
        soldCost: splitToCents(accounts.map(a => a.soldCost), row.soldCost),
        soldRevenue: splitToCents(accounts.map(a => a.soldRevenue), row.soldRevenue),
        profit: splitToCents(accounts.map(a => a.soldProfit), row.profit),
      };
      return accounts
        .map((a, i) => ({
          ...vendorRow(a),
          spend: split.spend[i],
          soldCost: split.soldCost[i],
          soldRevenue: split.soldRevenue[i],
          profit: split.profit[i],
        }))
        .sort((a, b) => (a.id === null) - (b.id === null) || b.profit - a.profit || a.name.localeCompare(b.name));
    };
    const vendorBreakdown = Array.from(vendorMap.values())
      .map(v => {
        const row = vendorRow(v);
        return { ...row, accounts: accountRows(v, row) };
      })
      .sort((a, b) => b.spend - a.spend);

    // ── Margin by price range: sales grouped by what one unit cost you.
    // Margin is profit over what the buyer paid (after fees), like the old
    // category breakdown; ROI is profit over cost.
    const PRICE_BANDS = [
      { key: 'under50', label: 'Under $50', max: 50 },
      { key: '50to150', label: '$50–150', max: 150 },
      { key: '150to300', label: '$150–300', max: 300 },
      { key: 'over300', label: '$300+', max: Infinity },
    ];
    const bandTotals = PRICE_BANDS.map(b => ({ ...b, revenue: zero(), cost: zero(), profit: zero(), unitsSold: 0, salesCount: 0 }));
    // Same store × channel scope: average profit per unit for every route an
    // item took, from the store it was bought at to where it sold.
    const routeMap = new Map();
    saleAlloc.forEach(({ sale, inv, saleCost, saleRevenue, saleCashback }) => {
      const units = heldSaleQuantity(sale);
      const profitHere = saleRevenue.minus(saleCost).plus(saleCashback);
      if (units > 0) {
        const unitCost = saleCost.div(units).toNumber();
        const band = bandTotals.find(b => unitCost < b.max);
        band.revenue = band.revenue.plus(saleRevenue);
        band.cost = band.cost.plus(saleCost);
        band.profit = band.profit.plus(profitHere);
        band.unitsSold += units;
        band.salesCount += 1;
      }
      const key = `${inv.vendor_id || 'none'}|${sale.platform_id || 'direct'}`;
      const r = routeMap.get(key) || {
        storeId: inv.vendor_id || null,
        store: inv.vendor?.name || 'No Vendor',
        channelId: sale.platform_id || null,
        channel: sale.platform?.name || 'Direct',
        channelType: sale.platform?.type || 'Direct',
        profit: zero(), revenue: zero(), cost: zero(), cashback: zero(), unitsSold: 0, salesCount: 0, items: [],
      };
      r.profit = r.profit.plus(profitHere);
      r.revenue = r.revenue.plus(saleRevenue);
      r.cost = r.cost.plus(saleCost);
      r.cashback = r.cashback.plus(saleCashback);
      r.unitsSold += units;
      r.salesCount += 1;
      // The sales behind the number, so a route can be opened on the page.
      r.items.push({
        id: sale.id,
        product: inv.product_name,
        date: dateKey(sale.sale_date),
        units,
        revenue: money(saleRevenue),
        cost: money(saleCost),
        cashback: money(saleCashback),
        profit: money(profitHere),
      });
      routeMap.set(key, r);
    });
    const priceBands = bandTotals.map(b => ({
      key: b.key,
      label: b.label,
      revenue: money(b.revenue),
      cost: money(b.cost),
      profit: money(b.profit),
      unitsSold: b.unitsSold,
      salesCount: b.salesCount,
      margin: b.revenue.greaterThan(0) ? money(b.profit.div(b.revenue).times(100)) : null,
      roi: b.cost.greaterThan(0) ? money(b.profit.div(b.cost).times(100)) : null,
    }));
    const storeChannels = Array.from(routeMap.values())
      .map(r => ({
        ...r,
        profit: money(r.profit),
        revenue: money(r.revenue),
        cost: money(r.cost),
        cashback: money(r.cashback),
        items: r.items.sort((a, b) => b.date.localeCompare(a.date)),
        profitPerUnit: r.unitsSold > 0 ? money(r.profit.div(r.unitsSold)) : 0,
      }))
      .sort((a, b) => b.profit - a.profit);

    // ── Category breakdown: profitability by product category. Sold-side
    // only (same scope as Gross/Net Profit above) -- a category's margin is
    // only meaningful once units in it have actually sold.
    const categoryMap = new Map();
    saleAlloc.forEach(({ inv, saleCost, saleRevenue, grossProfit, saleCashback, sale }) => {
      const key = inv.category || 'Uncategorized';
      if (!categoryMap.has(key)) {
        categoryMap.set(key, { category: key, revenue: zero(), cost: zero(), profit: zero(), unitsSold: 0 });
      }
      const c = categoryMap.get(key);
      c.revenue = c.revenue.plus(saleRevenue);
      c.cost = c.cost.plus(saleCost);
      c.profit = c.profit.plus(grossProfit).plus(saleCashback);
      c.unitsSold += heldSaleQuantity(sale);
    });
    const categoryBreakdown = Array.from(categoryMap.values())
      .map(c => ({
        category: c.category,
        revenue: money(c.revenue),
        cost: money(c.cost),
        profit: money(c.profit),
        margin: c.revenue.greaterThan(0) ? money(c.profit.div(c.revenue).times(100)) : 0,
        unitsSold: c.unitsSold,
      }))
      .sort((a, b) => b.profit - a.profit);

    // Status Pipeline Strategy
    // Unsold inventory goes into PURCHASED. Sales dictate the rest.
    const pipelineCounts = {
      'Pre Order': 0,
      'On Hand': 0,
      PURCHASED: 0,
      SHIPPED: 0,
      DELIVERED: 0,
      SCANNED_IN: 0,
      LISTED: 0,
      SOLD: 0,
      PAID: 0,
      COMPLETED: 0,
      RETURNED: 0,
      DISPUTED: 0,
      CANCELLED: 0,
      PENDING_PAYMENT: 0,
      IN_TRANSIT_OUT: 0,
      AUTHENTICATION: 0
    };

    // Unsold units go into their inventory status bucket (default PURCHASED).
    // Always use allInventories (ignores date filter) so items purchased before the
    // date window still show up in the pipeline — pipeline reflects current stock state.
    //
    // A record the status-workflow rollout has reached (receiving_status /
    // workflow_status set) is bucketed from that column via pipelineBucketOf,
    // since the action endpoints behind the Statuses board generally don't
    // keep the legacy `status` string in sync (see statusTransitions.js) — the
    // legacy string is only read as a fallback for a row the rollout hasn't
    // touched yet, exactly as before.
    if (mode === 'All') {
      allInventories.forEach(inv => {
        if (inv.qty_on_hand > 0) {
          const bucket = pipelineBucketOf(inv, 'inventory');
          if (bucket) {
            pipelineCounts[bucket] += inv.qty_on_hand;
            return;
          }
          const rawSt = inv.status || 'PURCHASED';
          let st = rawSt.toUpperCase();
          if (st === 'PRE ORDER') st = 'Pre Order';
          if (st === 'ON HAND') st = 'On Hand';

          if (pipelineCounts.hasOwnProperty(st)) {
            pipelineCounts[st] += inv.qty_on_hand;
          } else {
            pipelineCounts.PURCHASED += inv.qty_on_hand;
          }
        }
      });
    }

    // For sales, we count by status
    sales.forEach(sale => {
      const bucket = pipelineBucketOf(sale, 'sale');
      if (bucket) {
        pipelineCounts[bucket] += keptSaleQuantity(sale);
        return;
      }
      let st = (sale.status || '').toUpperCase();
      if (st === 'PRE ORDER') st = 'Pre Order';
      if (st === 'ON HAND') st = 'On Hand';

      if (pipelineCounts.hasOwnProperty(st)) {
        pipelineCounts[st] += keptSaleQuantity(sale);
      }
    });

    // Trend data — per-period deltas, not cumulative running totals.
    // Group key: YYYY-MM for YTD / All Time (monthly buckets), YYYY-MM-DD for 7/30 Days (daily).
    // A custom range is daily up to about three months, monthly beyond that.
    const useMonthly = dateParam === 'YTD' || dateParam === 'All Time' || (isCustom && customDays > 92);
    const bucketKey = (isoDate) => useMonthly ? isoDate.slice(0, 7) : isoDate.slice(0, 10);

    const trendByBucket = new Map();
    const ensureBucket = (key) => {
      if (!trendByBucket.has(key)) {
        trendByBucket.set(key, {
          date: key,
          totalCost: zero(),
          totalTax: zero(),
          cashback: zero(),
          totalRevenue: zero(),
          soldCost: zero(),
          grossProfit: zero(),
          netProfit: zero(),
          unitsSold: 0,
        });
      }
      return trendByBucket.get(key);
    };

    // Purchase cost side (anchored at purchase date).
    if (mode === 'All') {
      inventories.forEach(inv => {
        const key = bucketKey(dateKey(inv.purchase_date));
        const pt = ensureBucket(key);
        const lineCost = batchCost(inv);
        const rate = effectiveCashbackRate(inv);
        pt.totalCost = pt.totalCost.plus(lineCost);
        pt.totalTax = pt.totalTax.plus(inv.sales_tax || 0);
        pt.cashback = pt.cashback.plus(inventoryCashback(inv, rate));
      });
    } else {
      saleAlloc.forEach(({ inv, saleCost, allocatedTax, saleCashback }) => {
        const key = bucketKey(dateKey(inv.purchase_date));
        const pt = ensureBucket(key);
        pt.totalCost = pt.totalCost.plus(saleCost);
        pt.totalTax = pt.totalTax.plus(allocatedTax);
        pt.cashback = pt.cashback.plus(saleCashback);
      });
    }

    // Sale side (anchored at sale date).
    saleAlloc.forEach(({ sale, saleCost, saleRevenue, grossProfit, saleCashback }) => {
      const key = bucketKey(dateKey(sale.sale_date));
      const pt = ensureBucket(key);
      pt.totalRevenue = pt.totalRevenue.plus(saleRevenue);
      pt.soldCost = pt.soldCost.plus(saleCost);
      pt.grossProfit = pt.grossProfit.plus(grossProfit);
      pt.netProfit = pt.netProfit.plus(grossProfit.plus(saleCashback));
      pt.unitsSold += heldSaleQuantity(sale);
    });

    const trend = Array.from(trendByBucket.values())
      .sort((a, b) => a.date.localeCompare(b.date))
      .map(pt => ({
        date: pt.date,
        totalCost: money(pt.totalCost),
        totalTax: money(pt.totalTax),
        cashback: money(pt.cashback),
        totalRevenue: money(pt.totalRevenue),
        soldCost: money(pt.soldCost),
        grossProfit: money(pt.grossProfit),
        netProfit: money(pt.netProfit),
        unitsSold: pt.unitsSold,
      }));

    // For daily views, tell the frontend the window boundaries so it can fill
    // zero-points for inactive days in period mode without needing to know the
    // date range itself.
    const trendMeta = !useMonthly && dateFrom
      ? { windowStart: dateFrom.toISOString().slice(0, 10), windowEnd: windowEndKey }
      : null;

    const cashFlowTransactions = saleAlloc.map(({ sale: s, inv, saleCost, saleRevenue, saleCashback }) => ({
      id: s.id,
      // The purchase it came from, so the Dashboard can open its details.
      inventory_id: inv.id,
      product: inv.product_name,
      ...accountTag(inv, userId),
      platform: s.platform?.name || inv.vendor?.name || 'Direct',
      buyer: s.buyer?.name || 'Unknown',
      cost: money(saleCost),
      revenue: money(saleRevenue),
      commission: money(decimal(s.commission_fee)),
      refunded: money(decimal(s.refunded_amount || 0)),
      refunded_units: s.refunded_qty || 0,
      // Units in the sale, so the Dashboard can show "×2".
      quantity: s.quantity || 1,
      cashback: money(saleCashback),
      profit: money(saleRevenue.minus(saleCost).plus(saleCashback)),
      // workflow_status (set by the mark_paid action) takes precedence over
      // the legacy status column, same precedence services/decimalFinance.js
      // and the pipeline bucket already use -- a sale marked paid through the
      // new action never again looks "Pending" here just because its legacy
      // column was never touched.
      status: s.workflow_status || s.status,
      payout_status: payoutStatus(s),
      payout_account: s.payout_account || null,
      payout_short_amount: s.payout_short_amount ? money(decimal(s.payout_short_amount)) : 0,
      date: s.sale_date,
    }));

    // Last period, for the change on each stat and the dashed trend line.
    // Each prior point is moved forward onto the matching date of this
    // window (one window-length later), so the two lines share an x-axis.
    let priorStats = null;
    let priorTrend = [];
    if (priorFrom) {
      const priorAlloc = rawPriorSales.map(exactSale).filter(isRealizedSale)
        .map(sale => ({ sale, ...saleEconomics(sale.inventory, sale, effectiveCashbackRate(sale.inventory)) }));
      let pRevenue = zero(); let pCost = zero(); let pProfit = zero(); let pUnits = 0;
      const pBuckets = new Map();
      const shift = (d) => {
        const date = new Date(d);
        if (dateParam === 'YTD') date.setUTCFullYear(date.getUTCFullYear() + 1);
        else date.setUTCDate(date.getUTCDate() + (isCustom ? customDays : dateParam === '7 Days' ? 7 : 30));
        return bucketKey(dateKey(date));
      };
      priorAlloc.forEach(({ sale, cost, revenue, netProfit }) => {
        pRevenue = pRevenue.plus(revenue); pCost = pCost.plus(cost); pProfit = pProfit.plus(netProfit);
        pUnits += heldSaleQuantity(sale);
        const key = shift(sale.sale_date);
        const b = pBuckets.get(key) || { date: key, totalRevenue: zero(), netProfit: zero(), soldCost: zero() };
        b.totalRevenue = b.totalRevenue.plus(revenue); b.netProfit = b.netProfit.plus(netProfit); b.soldCost = b.soldCost.plus(cost);
        pBuckets.set(key, b);
      });
      priorStats = {
        from: dateKey(priorFrom),
        to: dateKey(new Date(priorTo.getTime() - 1)),
        totalRevenue: money(pRevenue),
        soldCost: money(pCost),
        profit: money(pProfit),
        roi: pCost.greaterThan(0) ? money(pProfit.div(pCost).times(100)) : 0,
        salesCount: priorAlloc.length,
        unitsSold: pUnits,
      };
      priorTrend = Array.from(pBuckets.values())
        .sort((a, b) => a.date.localeCompare(b.date))
        .map(b => ({ date: b.date, totalRevenue: money(b.totalRevenue), netProfit: money(b.netProfit), soldCost: money(b.soldCost) }));
    }

    // Business expenses from the Expenses page (software, supplies, storage)
    // dated in this window. Purchase tax, shipping and fees are not in here:
    // they are already part of item cost and sale revenue.
    const businessExpenses = rawExpenses
      ? rawExpenses.map(e => withExactFields(e, MAPPINGS.expense)).reduce((sum, e) => sum.plus(decimal(e.amount || 0)), zero())
      : null;

    // Profit calendar: one entry per day with sales in this window, with the
    // sales themselves so a day can be opened. 7 / 30 Days and YTD cover
    // exactly the filter's days (the same sales as every stat above); All
    // Time runs from the first sale to today, however long that is.
    const calendarByDay = new Map();
    saleAlloc.forEach(({ sale, inv, saleCost, saleRevenue, saleCashback }) => {
      const key = dateKey(sale.sale_date);
      const profitHere = saleRevenue.minus(saleCost).plus(saleCashback);
      const d = calendarByDay.get(key) || { date: key, profit: zero(), revenue: zero(), cost: zero(), sales: 0, units: 0, items: [] };
      d.profit = d.profit.plus(profitHere); d.revenue = d.revenue.plus(saleRevenue); d.cost = d.cost.plus(saleCost);
      d.sales += 1; d.units += heldSaleQuantity(sale);
      d.items.push({
        id: sale.id,
        inventory_id: inv.id,
        product: inv.product_name,
        ...accountTag(inv, userId),
        platform: sale.platform?.name || null,
        units: heldSaleQuantity(sale),
        revenue: money(saleRevenue),
        cost: money(saleCost),
        profit: money(profitHere),
      });
      calendarByDay.set(key, d);
    });
    const calendarDays = Array.from(calendarByDay.values()).sort((a, b) => a.date.localeCompare(b.date));
    const profitCalendar = {
      from: dateFrom ? dateKey(dateFrom) : (calendarDays[0]?.date ?? today),
      to: windowEndKey,
      days: calendarDays.map(d => ({
        date: d.date,
        profit: money(d.profit),
        revenue: money(d.revenue),
        cost: money(d.cost),
        sales: d.sales,
        units: d.units,
        items: d.items.sort((a, b) => b.profit - a.profit),
      })),
    };

    // In-progress sales whenever they sold; Completed only when paid in the range.
    const workflowPipelines = buildWorkflowPipelines(
      rawPipelineSales ? rawPipelineSales.map(exactSale) : sales,
      mode === 'All' ? allInventories : [],
      userId,
      { completedFrom: dateFrom, completedTo: dateTo },
    );
    const pipelineView = mode === 'Cashout' ? 'cashout' : mode === 'Marketplace' ? 'marketplace' : 'all';
    // The money on its way, for the summary cards: this mode's unpaid sales,
    // and stock on its way to you whatever the mode (like Inventory Value).
    const moneyOnTheWay = {
      ...workflowPipelines[pipelineView].totals,
      inbound: buildWorkflowPipelines([], allInventories).all.totals.inbound,
    };

    res.json({
      stats: {
        ...moneyOnTheWay,
        totalCost: money(totalCost),
        soldCost: money(soldCost),
        totalRevenue: money(totalRevenue),
        totalCashback: money(totalCashback),
        grossProfit: money(grossProfit),
        profit: money(profit),
        roi: money(roi),
        commissionFees: money(commissionFees),
        storeRefunds: money(storeRefunds),
        buyerRefunds: money(buyerRefunds),
        saleShipping: money(saleShipping),
        totalTax: money(totalTax),
        inventoryValue: money(inventoryValue),
        inventoryQty,
        listedQty,
        unitsSold,
        salesVelocity,
        transactionCount: mode !== 'All'
          ? new Set(saleAlloc.map(({ sale }) => sale.inventory_id)).size
          : inventories.length,
        salesCount: saleAlloc.length,
        avgCashbackRate: totalCost.greaterThan(0) ? money(totalCashback.div(totalCost).times(100)) : 0,
        businessExpenses: businessExpenses === null ? null : money(businessExpenses),
        profitAfterExpenses: businessExpenses === null ? null : money(profit.minus(businessExpenses)),
      },
      priorStats,
      priorTrend,
      profitCalendar,
      topCards,
      platformBreakdown,
      vendorBreakdown,
      priceBands,
      storeChannels,
      categoryBreakdown,
      pipelineCounts,
      // As steps (all / Cash-out / Marketplace): units, money and items in
      // each step, from the same mode/date-filtered sales as pipelineCounts.
      // The "all" view also counts unsold stock, as the classic pipeline does
      // in All mode; Cashout/Marketplace stock isn't tied to either yet.
      workflowPipelines,
      trend,
      trendMeta,
      recentTransactions: cashFlowTransactions.slice(0, 10),
      cashFlowTransactions,
    });

  } catch (err) {
    next(err);
  }
});

// GET /cashflow/period -- the Cash Flow tiles (sold, paid, spent) for a date
// range, with the period before it. Same date/from/to as /dashboard.
router.get('/cashflow/period', isAuthenticated, validateQuery(analyticsDashboardQuery), async (req, res, next) => {
  try {
    const { date, from, to } = req.query;
    const { now } = await userTime(prisma, req.user.id, { deviceToday: req.query.today });
    res.json(await computeCashFlowPeriod(prisma, req.user.id, { date: date || '30 Days', from, to }, now));
  } catch (err) {
    next(err);
  }
});

// GET /cashflow -- everything the Cash Flow page shows (services/cashFlow.js).
router.get('/cashflow', isAuthenticated, async (req, res, next) => {
  try {
    // The user's own day, so its card balances match the Credit Card page's.
    res.json(await computeCashFlow(prisma, req.user.id, new Date(`${resolveToday(req.query.today)}T12:00:00.000Z`)));
  } catch (err) {
    next(err);
  }
});

module.exports = router;
