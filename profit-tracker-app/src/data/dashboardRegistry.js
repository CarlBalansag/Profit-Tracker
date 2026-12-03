import { formatMoney } from '../utils/money';
import {
  ShoppingCart, DollarSign, Tag, TrendingUp, Percent,
  Gauge, BarChart2, Receipt, Warehouse,
  ShoppingBag, Send, Package, ScanLine, CircleCheck, ListChecks,
  Undo2, AlertTriangle, XCircle, Hourglass, Truck, Shield, Clock, Wallet
} from 'lucide-react';

// The money-on-its-way cards: { value, units } from the API, or nothing from an
// older answer.
const moneyOf = (s, key) => s[key] || { value: 0, units: 0 };
const unitsText = (n) => `${n} ${n === 1 ? 'unit' : 'units'}`;

const grossOf = (s) => s.grossProfit ?? ((s.totalRevenue || 0) - (s.soldCost || 0));
// Net Profit = Gross Profit + cashback on the units sold.
const soldCashbackOf = (s) => (s.profit || 0) - grossOf(s);

// ── Stat Card Registry ────────────────────────────────────────────────────────
// scope: 'all'  → includes all purchases (sold + unsold)
// scope: 'sold' → sold items only
export const STAT_CARD_REGISTRY = {

  // ── ALL PURCHASES ────────────────────────────────────────────────────────────
  totalCost: {
    label: 'Purchase Spend',
    icon: ShoppingCart,
    color: 'blue',
    scope: 'all',
    formula: ['(Item Price × Quantity) + Purchase Tax + Shipping to You + Purchase Fees', '− Gift Cards'],
    description: 'How much you spent to buy inventory during the selected period. It includes item cost, purchase tax, shipping to you, and purchase fees, then subtracts gift cards.',
    getValue: (s) => `$${formatMoney(s.totalCost)}`,
    getSubtext: (s) => `${s.transactionCount} ${s.transactionCount === 1 ? 'purchase' : 'purchases'}`,
    // In a sales-channel view the API counts the cost of the units sold
    // there, not purchases, so the tile says so instead of keeping a label
    // that would suggest Marketplace spent more than All.
    channel: {
      label: 'Cost of Sales',
      formula: ['Cost of Each Unit Sold Through This Channel × Quantity'],
      description: 'What the units you sold through this channel cost you, for sales in the selected period. It is not your total purchase spend, which only the All view shows.',
      getSubtext: (s) => `${s.unitsSold ?? 0} ${s.unitsSold === 1 ? 'unit' : 'units'} sold here`,
    },
  },
  totalCashback: {
    label: 'Cashback Earned',
    icon: Tag,
    color: 'pink',
    scope: 'all',
    formula: ['Purchase Amount Eligible for Cashback × Card Cashback Rate %'],
    description: 'Cashback earned on inventory you bought in the selected period, sold or not, so it can differ from the cashback inside Net Profit, which counts only the units you sold. A sales-channel view includes only the cashback connected to units sold there.',
    getValue: (s) => `$${formatMoney(s.totalCashback)}`,
    getSubtext: (s) => `on purchases · ${s.avgCashbackRate.toFixed(2)}% avg`,
    channel: {
      label: 'Cashback on Sales',
      formula: ['Cashback Earned on the Units Sold Through This Channel'],
      description: 'The card cashback earned on the units you sold through this channel in the selected period. This is the same cashback that Net Profit adds.',
      getSubtext: (s) => `${s.avgCashbackRate.toFixed(2)}% avg rate`,
    },
  },
  totalTax: {
    label: 'Total Tax Paid',
    icon: Receipt,
    color: 'orange',
    scope: 'all',
    formula: ['Purchase Sales Tax Added Together'],
    description: 'Purchase sales tax paid on inventory you bought during the selected period.',
    getValue: (s) => `$${formatMoney(s.totalTax ?? 0)}`,
    getSubtext: () => 'all purchases',
  },
  inventoryValue: {
    label: 'Inventory Value',
    icon: Warehouse,
    color: 'sky',
    scope: 'all',
    formula: ['Cost of Each Unsold Unit × Quantity On Hand'],
    description: 'What your current unsold inventory cost you. This is a current snapshot, so the dashboard date filter does not change it.',
    getValue: (s) => `$${formatMoney(s.inventoryValue ?? 0)}`,
    getSubtext: () => 'unsold stock at cost',
  },

  // ── SOLD ONLY ────────────────────────────────────────────────────────────────
  totalRevenue: {
    label: 'Sale Revenue',
    icon: DollarSign,
    color: 'green',
    scope: 'sold',
    formula: ['(Sale Price × Quantity) − Marketplace Commission − Shipping to Buyer'],
    description: 'Money received from sales during the selected period, after marketplace commission and shipping to the buyer are subtracted. Cancelled, returned, and disputed sales are not counted.',
    getValue: (s) => `$${formatMoney(s.totalRevenue)}`,
    getSubtext: (s) => `${s.unitsSold ?? 0} units sold`,
  },
  grossProfit: {
    label: 'Gross Profit',
    icon: TrendingUp,
    color: 'emerald',
    scope: 'sold',
    formula: ['Sale Revenue', '− Cost of Sold Items'],
    description: 'Sale Revenue minus what the sold items cost you. Cashback is not added yet.',
    getValue: (s) => `$${formatMoney(s.grossProfit ?? (s.totalRevenue - (s.soldCost ?? 0)))}`,
    getSubtext: () => 'before cashback',
    getBreakdown: (s) => `$${formatMoney(s.totalRevenue)} − $${formatMoney(s.soldCost ?? 0)} = $${formatMoney(s.grossProfit ?? (s.totalRevenue - (s.soldCost ?? 0)))}`,
  },
  profit: {
    label: 'Net Profit',
    icon: TrendingUp,
    color: 'emerald',
    scope: 'sold',
    formula: ['Gross Profit', '+ Cashback on Sold Items'],
    description: 'Gross Profit plus the cashback earned on the units you sold. Regular business expenses, such as subscriptions, rent, or supplies, are not subtracted here.',
    getValue: (s) => `$${formatMoney(s.profit)}`,
    // Shows its two parts, so it reconciles with Gross Profit on the next card.
    getSubtext: (s) => `$${formatMoney(grossOf(s))} gross + $${formatMoney(soldCashbackOf(s))} cashback`,
    getBreakdown: (s) => `$${formatMoney(grossOf(s))} + $${formatMoney(soldCashbackOf(s))} cashback on sold items = $${formatMoney(s.profit)}`,
  },
  roi: {
    label: 'ROI',
    icon: Percent,
    color: 'purple',
    scope: 'sold',
    formula: ['(Net Profit ÷ Cost of Sold Items) × 100'],
    description: 'How much Net Profit you made for each dollar spent on the items you sold. For example, 25% ROI means you made $0.25 for every $1.00 of sold-item cost. It uses your totals, not an average of each sale.',
    getValue: (s) => `${s.roi.toFixed(2)}%`,
    getSubtext: () => 'sold items only',
  },

  netMargin: {
    label: 'Net Margin',
    icon: Gauge,
    color: 'cyan',
    scope: 'sold',
    formula: ['(Net Profit ÷ Sale Revenue) × 100'],
    description: 'The percentage of Sale Revenue left as Net Profit. For example, a 20% margin means you kept $0.20 as profit for every $1.00 of Sale Revenue.',
    getValue: (s) => `${s.totalRevenue > 0 ? ((s.profit / s.totalRevenue) * 100).toFixed(2) : '0.00'}%`,
    getSubtext: () => 'sold items only',
  },
  avgSalePrice: {
    label: 'Avg Sale Price',
    icon: BarChart2,
    color: 'violet',
    scope: 'sold',
    formula: ['Sale Revenue ÷ Units Sold'],
    description: 'The average Sale Revenue kept for each unit sold, after commission and shipping to the buyer are subtracted.',
    getValue: (s) => `$${formatMoney(s.unitsSold > 0 ? s.totalRevenue / s.unitsSold : 0)}`,
    getSubtext: () => 'sold items only',
  },
  avgCostPerUnit: {
    label: 'Avg Cost/Unit',
    icon: ShoppingCart,
    color: 'blue',
    scope: 'sold',
    formula: ['Cost of Sold Items ÷ Units Sold'],
    description: 'The average amount the sold units cost you. It divides the total cost of sold inventory by the number of units sold.',
    getValue: (s) => `$${formatMoney(s.unitsSold > 0 ? (s.soldCost ?? 0) / s.unitsSold : 0)}`,
    getSubtext: () => 'sold items only',
  },

  inventoryQty: {
    label: 'Inventory Qty',
    icon: Package,
    color: 'sky',
    scope: 'all',
    formula: ['Unsold Units Currently On Hand Added Together'],
    description: 'How many unsold units you currently have on hand. This is a current snapshot, so the dashboard date filter does not change it.',
    getValue: (s) => s.inventoryQty ?? 0,
    getSubtext: () => 'units currently on hand',
  },

  unitsSold: {
    label: 'Units Sold',
    icon: ShoppingBag,
    color: 'green',
    scope: 'sold',
    formula: ['Units Sold During the Selected Period Added Together'],
    description: 'How many units you sold during the selected period. Cancelled, returned, and disputed sales are not counted.',
    getValue: (s) => s.unitsSold ?? 0,
    getSubtext: () => 'total sold items',
  },
};

// The money on its way: unpaid sales at their expected payout, and stock on
// its way to you. Right now, whatever the date filter, like the Status
// Pipeline's in-progress steps. `to` is the page the card opens.
Object.assign(STAT_CARD_REGISTRY, {
  waitingForPayment: {
    label: 'Waiting for Payment',
    icon: Hourglass,
    color: 'amber',
    scope: 'sold',
    to: '/statuses',
    formula: ['Expected Payout of Each Sale in Waiting for Payment'],
    description: 'Sales delivered or handed over whose payment has not arrived yet, at their expected payout (sale price less fees). This is right now, so the date filter does not change it.',
    getValue: (s) => `$${formatMoney(moneyOf(s, 'waitingForPayment').value)}`,
    getSubtext: (s) => `${unitsText(moneyOf(s, 'waitingForPayment').units)} delivered, not paid`,
  },
  latePayouts: {
    label: 'Late Payouts',
    icon: AlertTriangle,
    color: 'red',
    scope: 'sold',
    to: '/statuses',
    formula: ['Expected Payout of Sales Waiting for Payment 7+ Days'],
    description: 'Sales that have been waiting for payment for 7 days or more. These are the payouts worth chasing. This is right now, so the date filter does not change it.',
    getValue: (s) => `$${formatMoney(moneyOf(s, 'latePayouts').value)}`,
    getSubtext: (s) => `${unitsText(moneyOf(s, 'latePayouts').units)} waiting 7+ days`,
  },
  owedToYou: {
    label: 'Owed to You',
    icon: Wallet,
    color: 'teal',
    scope: 'sold',
    to: '/cashflow',
    formula: ['Expected Payout of Sales Taken In, Not Paid Yet'],
    description: 'What you are owed right now, as on Cash Flow: sales the buyer or cash-out provider has taken in (scanned in, handed over or waiting for payment) that have not been paid yet, at their expected payout. Sales still on their way to them are not counted yet. This is right now, so the date filter does not change it.',
    getValue: (s) => `$${formatMoney(moneyOf(s, 'owedToYou').value)}`,
    getSubtext: (s) => `${unitsText(moneyOf(s, 'owedToYou').units)} taken in, not paid`,
  },
  inbound: {
    label: 'Inbound',
    icon: Truck,
    color: 'purple',
    scope: 'all',
    to: '/shipping',
    formula: ['Cost of Each Unit on Its Way to You'],
    description: 'Stock you bought that is on its way to you, at what it cost. This is right now, so the date and Cashout/Marketplace filters do not change it.',
    getValue: (s) => `$${formatMoney(moneyOf(s, 'inbound').value)}`,
    getSubtext: (s) => `${unitsText(moneyOf(s, 'inbound').units)} on the way`,
  },
});

// ── Pipeline Card Registry ─────────────────────────────────────────────────────
export const PIPELINE_CARD_REGISTRY = {
  'Pre Order':      { label: 'Pre Ordered',               icon: Clock,         color: 'indigo', description: 'Items ordered before they are available. The vendor has not sent them yet.' },
  PURCHASED:        { label: 'Purchased',                 icon: ShoppingBag,   color: 'blue',   description: 'Items you bought that have not been marked as shipped to you yet.' },
  SHIPPED:          { label: 'Inbound',                   icon: Send,          color: 'purple', description: 'Purchased items currently on the way to you.' },
  'On Hand':        { label: 'On Hand',                   icon: Package,       color: 'teal',   description: 'Unsold items you have received and currently have available.' },
  LISTED:           { label: 'Listed',                    icon: ListChecks,    color: 'amber',  description: 'On-hand items currently listed for sale.' },
  SOLD:             { label: 'Sold — Waiting to Fulfill', icon: DollarSign,    color: 'green',  description: 'Sold items that still need to be shipped or handed over.' },
  IN_TRANSIT_OUT:   { label: 'Outbound / In Progress',    icon: Truck,         color: 'sky',    description: 'Sold items on their way out, including cash-out items waiting for the provider to scan them.' },
  DELIVERED:        { label: 'Delivered / Accepted',      icon: Package,       color: 'orange', description: 'Sold items delivered to an authenticator or cash-out provider, or handed over locally.' },
  SCANNED_IN:       { label: 'Scanned In',                icon: ScanLine,      color: 'cyan',   description: 'Cash-out items the provider has confirmed receiving at its facility.' },
  AUTHENTICATION:   { label: 'Authenticating',            icon: Shield,        color: 'violet', description: 'Sold items currently being checked by a marketplace for authenticity.' },
  PENDING_PAYMENT:  { label: 'Waiting for Payment',       icon: CircleCheck,   color: 'amber',  description: 'The item has been delivered or handed over, but the payment or payout has not arrived yet.' },
  PAID:             { label: 'Paid',                      icon: CircleCheck,   color: 'emerald', description: 'Sales for which you have received the payment or payout.' },
  RETURNED:         { label: 'Returned / Failed',         icon: Undo2,         color: 'red',    description: 'Sales being returned, already returned, or rejected during authentication.' },
  DISPUTED:         { label: 'Disputed',                  icon: AlertTriangle, color: 'rose',   description: 'Sales with a payment or transaction dispute that still needs to be resolved.' },
  CANCELLED:        { label: 'Cancelled',                 icon: XCircle,       color: 'gray',   description: 'Cancelled sales kept in your history. They are not included in sales totals.' },
};

// Saved dashboard preferences used the legacy status names before the workflow
// migration. Mapping them here preserves each user's visibility and order while
// the dashboard adopts the aggregate keys now returned by analytics.
export const PIPELINE_CARD_ID_ALIASES = {
  SHIPPED_IN: 'SHIPPED',
  SHIPPED_OUT: 'IN_TRANSIT_OUT',
};

export const CHART_SERIES_REGISTRY = {
  totalCost: {
    label: 'Purchase Spend',
    icon: ShoppingCart,
    color: '#38bdf8',
    formula: ['Running Total of Purchase Spend'],
    description: 'How much you have spent buying inventory, added up day by day (or month by month) across the selected period.',
  },
  grossProfit: {
    label: 'Gross Profit',
    icon: TrendingUp,
    color: '#f87171',
    formula: ['Running Total of Sale Revenue Minus Cost of Sold Items'],
    description: 'Your Gross Profit (Sale Revenue minus what the sold items cost you), added up across the selected period. Cashback is not included yet.',
  },
  netProfit: {
    label: 'Net Profit',
    icon: TrendingUp,
    color: '#10b981',
    formula: ['Running Total of Gross Profit Plus Cashback on Sold Items'],
    description: 'Your Net Profit (Gross Profit plus cashback earned on sold items), added up across the selected period.',
  },
  cashback: {
    label: 'Cashback',
    icon: Tag,
    color: '#ec4899',
    formula: ['Running Total of Cashback Earned on Purchases'],
    description: 'Cashback earned from inventory purchases, added up across the selected period. Earned at the time of purchase, for every item, not just the ones you have sold.',
  },
  totalTax: {
    label: 'Tax',
    icon: Receipt,
    color: '#f97316',
    formula: ['Running Total of Purchase Sales Tax Paid'],
    description: 'Purchase sales tax paid on inventory, added up across the selected period, including items you have not sold yet.',
  },
  totalRevenue: {
    label: 'Sale Revenue',
    icon: DollarSign,
    color: '#22c55e',
    formula: ['Running Total of Sale Revenue'],
    description: 'Money received from sales, added up across the selected period, after marketplace commission and shipping to the buyer are subtracted.',
  },
  soldCost: {
    label: 'Cost of Sold Items',
    icon: ShoppingCart,
    color: '#60a5fa',
    formula: ['Running Total of Cost of Sold Items'],
    description: 'What your sold items cost you, added up across the selected period.',
  },
};

// The Status Pipeline's steps, in workflow order, for its show/hide settings.
// Every step any view (All, Cashout, Marketplace) can show.
export const PIPELINE_STEPS = [
  'PRE_ORDER', 'PURCHASED', 'INBOUND', 'ON_HAND',
  'AWAITING_SHIPMENT', 'AWAITING_HANDOFF', 'OUTBOUND', 'HANDED_OVER',
  'DELIVERED_TO_PROVIDER', 'DELIVERED_TO_AUTHENTICATOR', 'SCANNED_IN',
  'AUTHENTICATING', 'WAITING_FOR_PAYMENT', 'PAID',
];

// Empty steps: hidden on the All view only (it has the most steps), always, or never.
export const PIPELINE_EMPTY_STEP_OPTIONS = [
  ['all', 'Hide on All only'],
  ['always', 'Always hide'],
  ['never', 'Always show'],
];

export const RECENT_SALES_ROW_OPTIONS = [5, 10, 20];
export const RECENT_SALES_SHOW_OPTIONS = [
  ['all', 'All sales'],
  ['unpaid', 'Only unpaid'],
];

export const DASHBOARD_SECTION_REGISTRY = {
  statCards: { label: 'Summary Cards' },
  todo: { label: 'To-Do' },
  pipeline: { label: 'Status Pipeline' },
  goals: { label: 'Goals' },
  trendChart: { label: 'Middle Graph' },
  paymentMethods: { label: 'Payment Methods' },
  recentSales: { label: 'Recent Sales' },
};

export const RECENT_SALES_COLUMN_REGISTRY = {
  product: { label: 'Product', icon: Package },
  platform: { label: 'Place Sold', icon: Send },
  buyer: { label: 'Buyer', icon: Tag },
  cost: { label: 'Cost', icon: ShoppingCart },
  sale: { label: 'Payout', icon: DollarSign },
  status: { label: 'Status', icon: CircleCheck },
  date: { label: 'Date', icon: Hourglass },
};

// ── Default Settings ──────────────────────────────────────────────────────────
export const DEFAULT_DASHBOARD_SETTINGS = {
  defaultDateFilter: '30 Days',
  dashboardSections: [
    { id: 'statCards', visible: true, order: 0 },
    { id: 'pipeline', visible: true, order: 1 },
    { id: 'goals', visible: true, order: 2 },
    { id: 'trendChart', visible: true, order: 3 },
    { id: 'paymentMethods', visible: true, order: 4 },
    { id: 'recentSales', visible: true, order: 5 },
    { id: 'todo', visible: true, order: 6 },
  ],
  pipeline: { hiddenSteps: [], emptySteps: 'all' },
  recentSales: { rows: 10, show: 'all' },
  statCards: [
    { id: 'totalCost',      visible: true,  order: 0 },
    { id: 'grossProfit',    visible: true,  order: 1 },
    { id: 'profit',         visible: true,  order: 2 },
    { id: 'totalRevenue',   visible: true,  order: 3 },
    { id: 'totalCashback',  visible: true,  order: 4 },
    { id: 'roi',            visible: false, order: 5 },

    { id: 'netMargin',      visible: false, order: 7 },
    { id: 'avgSalePrice',   visible: false, order: 8 },
    { id: 'avgCostPerUnit', visible: false, order: 9 },
    { id: 'totalTax',       visible: false, order: 10 },
    { id: 'inventoryValue', visible: false, order: 11 },

    { id: 'inventoryQty',   visible: false, order: 13 },

    { id: 'unitsSold',      visible: false, order: 15 },
    { id: 'waitingForPayment', visible: false, order: 16 },
    { id: 'latePayouts',    visible: false, order: 17 },
    { id: 'owedToYou',      visible: false, order: 18 },
    { id: 'inbound',        visible: false, order: 19 },
  ],
  pipelineCards: [
    { id: 'Pre Order',       visible: true,  order: 0 },
    { id: 'PURCHASED',       visible: true,  order: 1 },
    { id: 'SHIPPED',         visible: true,  order: 2 },
    { id: 'On Hand',         visible: true,  order: 3 },
    { id: 'LISTED',          visible: true,  order: 4 },
    { id: 'SOLD',            visible: true,  order: 5 },
    { id: 'IN_TRANSIT_OUT',  visible: true,  order: 6 },
    { id: 'DELIVERED',       visible: true,  order: 7 },
    { id: 'SCANNED_IN',      visible: true,  order: 8 },
    { id: 'AUTHENTICATION',  visible: true,  order: 9 },
    { id: 'PENDING_PAYMENT', visible: true,  order: 10 },
    { id: 'PAID',            visible: true,  order: 11 },
    { id: 'RETURNED',        visible: false, order: 12 },
    { id: 'DISPUTED',        visible: false, order: 13 },
    { id: 'CANCELLED',       visible: false, order: 14 },
  ],
  chartSeries: [
    { id: 'totalRevenue', visible: true,  order: 0 },
    { id: 'totalCost',    visible: true,  order: 1 },
    { id: 'grossProfit',  visible: true,  order: 2 },
    { id: 'cashback',     visible: true,  order: 3 },
    { id: 'netProfit',    visible: false, order: 4 },
    { id: 'totalTax',     visible: false, order: 5 },
    { id: 'soldCost',     visible: false, order: 6 },
  ],
  recentSalesColumns: [
    { id: 'product',  visible: true, order: 0 },
    { id: 'platform', visible: true, order: 1 },
    { id: 'buyer',    visible: true, order: 2 },
    { id: 'cost',     visible: true, order: 3 },
    { id: 'sale',     visible: true, order: 4 },
    { id: 'status',   visible: true, order: 5 },
    { id: 'date',     visible: true, order: 6 },
  ],
};
