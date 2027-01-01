const { z } = require('zod');
const { taxDetails } = require('./scheduleC');
const { decimal, parseAmount } = require('../services/money');
const { SALE_WORKFLOW_TYPES } = require('../services/statusTransitions');
const { cleanTracking } = require('../services/saleTracking');

const emptyToUndefined = (value) => (value === '' ? undefined : value);
const emptyToNull = (value) => (value === '' ? null : value);

const requiredString = (field) =>
  z.string({ required_error: `${field} is required` }).trim().min(1, `${field} is required`).max(500);

const optionalString = z.preprocess(
  emptyToNull,
  z.string().trim().max(1000).nullable().optional()
);

// A tracking number, saved without the spaces labels print it with.
const trackingNumber = z.preprocess(
  (value) => (typeof value === 'string' ? cleanTracking(value) : value),
  z.string().max(1000).nullable().optional()
);

const id = z.preprocess(emptyToNull, z.string().trim().uuid().nullable().optional());
const requiredId = z.string().trim().uuid();

const optionalLast4 = z.preprocess(
  emptyToNull,
  z.string().trim().regex(/^\d{4}$/, 'Must be exactly 4 digits').nullable().optional()
);

// An Inventory record legitimately holds any status in its full lifecycle
// (confirmed by Inventory.jsx's own status-badge map and existing tests --
// e.g. a purchase can be directly marked COMPLETED or CANCELLED with no
// sale). A Sale record's status is a narrower post-sale-only subset. Both
// previously used an unrestricted string, which let a sale row end up with
// an inventory-only status like PURCHASED (ideas.md ISSUES #3) via the
// Transactions inline editor's shared dropdown offering every status to
// every row. Only Sales needs the narrower enum -- Inventory keeps the full
// union so no currently-valid inventory status is rejected.
const INVENTORY_STATUSES = ['Pre Order', 'On Hand', 'PURCHASED', 'SHIPPED_IN', 'DELIVERED', 'SCANNED_IN', 'LISTED', 'SOLD', 'SHIPPED_OUT', 'AUTHENTICATION', 'PAID', 'COMPLETED', 'RETURNED', 'DISPUTED', 'CANCELLED'];
const SALE_STATUSES = ['SOLD', 'SHIPPED_OUT', 'AUTHENTICATION', 'PAID', 'COMPLETED', 'RETURNED', 'DISPUTED', 'CANCELLED'];
const inventoryStatus = z.preprocess(emptyToUndefined, z.enum(INVENTORY_STATUSES).optional());
const saleStatus = z.preprocess(emptyToUndefined, z.enum(SALE_STATUSES).optional());

// The status-workflow vocabulary, read from the registry rather than retyped so
// a workflow added there cannot be rejected here. Unlike receiving_status and
// workflow_status (plain strings this schema type-checks and the service
// validates against the record's own workflow), the workflow type is a closed set
// that does not depend on the record, so it is checked at the boundary too.
const optionalSaleWorkflowType = z.preprocess(emptyToUndefined, z.enum(SALE_WORKFLOW_TYPES).optional());

const money = z.preprocess(
  emptyToUndefined,
  z.coerce.number().finite().min(0)
);

const optionalMoney = z.preprocess(
  emptyToUndefined,
  z.coerce.number().finite().min(0).optional()
);

// Exact-decimal money validator backed by services/money.js. By default
// rejects malformed, negative, non-finite and over-precision input instead
// of silently coercing it -- for fields a person types in directly, where
// extra precision is a mistake worth surfacing.
//
// `round: true` instead rounds to `scale` decimal places rather than
// rejecting them, for fields the server/client computes rather than a
// person enters directly (e.g. cashback_earned = cost * rate / 100), where
// float noise past the 2nd decimal is expected and not a user error.
function decimalAmount({ scale = 2, optional = false, defaultValue, round = false } = {}) {
  const schema = z.preprocess(emptyToUndefined, z.any()).transform((val, ctx) => {
    if (val === undefined) {
      // Only reached when the raw field was present but empty (e.g. '') --
      // a fully absent key is intercepted by .optional()/.default() below
      // before this transform ever runs. Matches the original
      // optionalMoney/optionalMoney.default(0) behavior for that case,
      // which left it undefined and relied on the route's own `|| 0`.
      if (optional || defaultValue !== undefined) return undefined;
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Amount is required.' });
      return z.NEVER;
    }
    try {
      if (round) {
        const result = decimal(val);
        if (result.isNegative()) throw new Error('Amount cannot be negative.');
        return result.toDecimalPlaces(scale).toNumber();
      }
      return parseAmount(val, scale).toNumber();
    } catch (err) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: err.message });
      return z.NEVER;
    }
  });
  // A real fully-absent key must be intercepted here (by .default() or
  // .optional()) rather than inside the transform above -- Zod never invokes
  // a field's schema at all when the raw value is undefined and the schema
  // is ZodOptional/ZodDefault, so defaultValue handling inside the transform
  // is unreachable for that case and must live here instead.
  if (defaultValue !== undefined) return schema.default(defaultValue);
  return optional ? schema.optional() : schema;
}

// Like decimalAmount({ optional: true }), but an explicit null or '' clears
// the stored value (for nullable columns a person can blank out on edit).
function nullableDecimalAmount(options = {}) {
  const inner = decimalAmount({ ...options, optional: true });
  return z.any().transform((val, ctx) => {
    if (val === '' || val === null) return null;
    const parsed = inner.safeParse(val);
    if (parsed.success) return parsed.data;
    for (const issue of parsed.error.issues) ctx.addIssue({ code: z.ZodIssueCode.custom, message: issue.message });
    return z.NEVER;
  }).optional();
}

const positiveInt = z.preprocess(
  emptyToUndefined,
  z.coerce.number().int().min(1)
);

const optionalNonNegativeInt = z.preprocess(
  emptyToUndefined,
  z.coerce.number().int().min(0).optional()
);

const boolish = z.union([z.boolean(), z.enum(['true', 'false'])]);
const optionalBoolish = boolish.optional();

const dateString = z.string().trim().min(1).refine(
  (value) => !Number.isNaN(new Date(value).getTime()),
  'Invalid date'
);

const calendarDate = z.string().trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'date must be YYYY-MM-DD')
  .refine((value) => {
    const [year, month, day] = value.split('-').map(Number);
    const parsed = new Date(Date.UTC(year, month - 1, day));
    return parsed.getUTCFullYear() === year
      && parsed.getUTCMonth() === month - 1
      && parsed.getUTCDate() === day;
  }, 'date must be a real calendar date');

const optionalDateString = z.preprocess(
  emptyToUndefined,
  dateString.optional()
);

const nullableOptionalDateString = z.preprocess(
  emptyToNull,
  dateString.nullable().optional()
);

const categoryRate = z.object({
  store: requiredString('store'),
  rate: z.coerce.number().finite().min(0),
  // Points per $1 at this store, for a points card (the server derives `rate`).
  points: z.coerce.number().finite().min(0).optional(),
  expires: optionalDateString,
}).passthrough();

const createInventory = z.object({
  product_name: requiredString('product_name'),
  vendor_id: id,
  account_id: id,
  payment_method_id: id,
  purchase_date: optionalDateString,
  return_by_date: optionalDateString,
  unit_purchase_cost: decimalAmount({ defaultValue: 0 }),
  qty_purchased: positiveInt.default(1),
  sales_tax: decimalAmount({ defaultValue: 0 }),
  shipping_cost_inbound: decimalAmount({ defaultValue: 0 }),
  fees: decimalAmount({ defaultValue: 0 }),
  gift_card_amount: decimalAmount({ defaultValue: 0 }),
  gift_card_cost: nullableDecimalAmount(),
  cashback_rate: decimalAmount({ scale: 6, optional: true }),
  cashback_earned: decimalAmount({ optional: true, round: true }),
  order_number: optionalString,
  tracking_number: trackingNumber,
  category: optionalString,
  tax_exempt: optionalBoolish,
  // Checked further in services/cardCharge.js.
  not_charged_yet: optionalBoolish,
  card_charged_date: nullableOptionalDateString,
  // One per form fill: the same request sent again saves nothing new.
  request_id: z.string().uuid('request_id must be a UUID').optional(),
  // A sale is recorded with the purchase only when has_sale is true.
  has_sale: z.boolean().optional(),
  sale_price: decimalAmount({ optional: true }),
  payout_date: optionalDateString,
  sale_tab: optionalString,
  cashout_platform_id: id,
  marketplace_platform_id: id,
  buyer_id: id,
  commission_fee: decimalAmount({ defaultValue: 0 }),
  sale_shipping: decimalAmount({ defaultValue: 0 }),
  sale_shipping_payment_method_id: id,
  sale_tax_collected: decimalAmount({ defaultValue: 0 }),
  sale_date: optionalDateString,
  qty_sold: positiveInt.optional(),
  status: inventoryStatus,
}).passthrough();

// Several purchases from one receipt (POST /api/inventory/batch). Each line is
// a purchase with no sale; the route checks the lines share store, account,
// card, date and order number.
const createInventoryBatch = z.object({
  items: z.array(createInventory.omit({
    request_id: true, has_sale: true, sale_price: true, payout_date: true, sale_tab: true, cashout_platform_id: true,
    marketplace_platform_id: true, buyer_id: true, commission_fee: true, sale_shipping: true,
    sale_shipping_payment_method_id: true, sale_tax_collected: true, sale_date: true, qty_sold: true,
  }).strip()).min(1, 'Add at least one item').max(25, 'One receipt can have at most 25 items'),
  request_id: z.string().uuid('request_id must be a UUID').optional(),
});

// Update schemas must not be derived from create schemas with .partial().
// Defaults in a create schema are still applied by Zod after .partial(), which
// would turn omitted fields into updates that overwrite stored values.
const updateInventory = z.object({
  product_name: requiredString('product_name').optional(),
  vendor_id: id,
  account_id: id,
  payment_method_id: id,
  purchase_date: optionalDateString,
  return_by_date: nullableOptionalDateString,
  unit_purchase_cost: decimalAmount({ optional: true }),
  qty_purchased: positiveInt.optional(),
  qty_on_hand: optionalNonNegativeInt,
  cashback_earned: decimalAmount({ optional: true, round: true }),
  sales_tax: decimalAmount({ optional: true }),
  shipping_cost_inbound: decimalAmount({ optional: true }),
  fees: decimalAmount({ optional: true }),
  gift_card_amount: decimalAmount({ optional: true }),
  gift_card_cost: nullableDecimalAmount(),
  cashback_rate: decimalAmount({ scale: 6, optional: true }),
  order_number: optionalString,
  tracking_number: trackingNumber,
  category: optionalString,
  tax_exempt: optionalBoolish,
  not_charged_yet: optionalBoolish,
  card_charged_date: nullableOptionalDateString,
  status: inventoryStatus,
}).passthrough();

// More boxes in one shipment: tracking numbers beyond the first.
const extraTracking = z.array(z.string().max(100)).max(20, 'One sale can have at most 21 boxes').optional();
// Second numbers of boxes that change carrier, one slot per box ('' = none).
const handoffTracking = z.array(z.string().max(100)).max(21, 'One sale can have at most 21 boxes').optional();

const createSale = z.object({
  inventory_id: requiredId,
  platform_id: id,
  buyer_id: id,
  quantity: positiveInt.default(1),
  unit_price: decimalAmount(),
  commission_fee: decimalAmount({ defaultValue: 0 }),
  sale_shipping: decimalAmount({ defaultValue: 0 }),
  sale_shipping_payment_method_id: id,
  sale_date: optionalDateString,
  payout_date: optionalDateString,
  status: saleStatus,
  taxable: optionalBoolish,
  sale_tax_collected: decimalAmount({ defaultValue: 0 }),
  customer_tax_exempt: optionalBoolish,
  exemption_type: optionalString,
  tracking_number: trackingNumber,
  extra_tracking_numbers: extraTracking,
  handoff_tracking_numbers: handoffTracking,
}).passthrough();

// Record Sale's saves carry a request_id: one save per tap
// (services/clientRequest.js). Kept off createSale, whose fields the edit
// window copies onto a new sale.
const saleRequestId = z.string().uuid('request_id must be a UUID').optional();
const createSaleRequest = createSale.extend({ request_id: saleRequestId });

// Several items sold together (Record Sale with more than one item).
const createSaleBatch = z.object({
  items: z.array(createSale.strip()).min(2, 'A sale with several items needs at least two').max(25, 'One sale can have at most 25 items'),
  request_id: saleRequestId,
}).strict();

const updateSale = z.object({
  platform_id: id,
  buyer_id: id,
  quantity: positiveInt.optional(),
  unit_price: decimalAmount({ optional: true }),
  commission_fee: decimalAmount({ optional: true }),
  sale_shipping: decimalAmount({ optional: true }),
  sale_shipping_payment_method_id: id,
  sale_date: optionalDateString,
  payout_date: nullableOptionalDateString,
  // The day it reached the buyer, for a sale delivered with no date recorded.
  delivered_at: calendarDate.optional(),
  status: saleStatus,
  taxable: optionalBoolish,
  sale_tax_collected: decimalAmount({ optional: true }),
  customer_tax_exempt: optionalBoolish,
  exemption_type: optionalString,
  tracking_number: trackingNumber,
  extra_tracking_numbers: extraTracking,
  handoff_tracking_numbers: handoffTracking,
}).passthrough();

// Body for the status-workflow action endpoints
// (POST /api/inventory/:id/actions/:action and POST /api/sales/:id/actions/:action).
//
// One schema for every action: *which* of these fields a given action requires
// depends on the record's current status, so that decision belongs to
// services/statusTransitions.js, not here. This schema only allowlists and
// type-checks. Deliberately NOT .passthrough() — stripping unknown keys is what
// stops a caller smuggling in `now` (the transition clock) or `user_id` (the
// ownership guard) alongside a legitimate payload.
//
// `paid_date`/`amount`/`reference` are the plan's wording for the Mark Paid form;
// `paid_at`/`paid_amount`/`paid_reference` are the stored column names. Both are
// accepted and the route normalizes them onto the column names.
//
// `workflow_type` is only ever sent alongside `workflow_status` by the "set a
// status on a sale that has none" form, where the sale's workflow is unknown and
// has to be chosen at the same time. Without it listed here the key would be
// stripped before the service saw it (this schema is deliberately not
// .passthrough()) and the sale would be filed under the default workflow.
const statusActionBody = z.object({
  tracking_number: trackingNumber,
  received_at: optionalDateString,
  delivered_at: optionalDateString,
  qty_on_hand: optionalNonNegativeInt,
  quantity: optionalNonNegativeInt,
  correction_note: optionalString,
  receiving_status: optionalString,
  workflow_status: optionalString,
  workflow_type: optionalSaleWorkflowType,
  paid_at: optionalDateString,
  paid_date: optionalDateString,
  paid_amount: decimalAmount({ optional: true }),
  amount: decimalAmount({ optional: true }),
  paid_reference: optionalString,
  reference: optionalString,
  payout_account: optionalString,
  // Cancel: did the store charge you? (services/cancelPurchase.js)
  charged: z.boolean().optional(),
  // Mark Return Received with fewer units than the sale holds: money given back.
  refund_amount: decimalAmount({ optional: true }),
});

const createExpense = z.object({
  name: requiredString('name'),
  amount: decimalAmount(),
  category: optionalString,
  date: dateString,
  notes: optionalString,
  external_id: z.string().max(200).nullable().optional(),
  // Private receipts are only ever set by POST /api/receipts/attach.
  receipt_url: optionalString.refine((v) => !v || !String(v).startsWith('private:'), 'Attach receipts with the receipt upload.'),
  payment_method_id: id,
  tax_details: taxDetails.optional(),
}).passthrough();

const updateExpense = createExpense.partial().extend({ expected_tax_version: z.number().int().min(0).optional() });

const optionalDay = z.preprocess(
  emptyToUndefined,
  z.coerce.number().int().min(1).max(31).optional()
);

const paymentMethod = z.object({
  name: requiredString('name'),
  type: requiredString('type'),
  default_cashback_rate: decimalAmount({ scale: 6, defaultValue: 0 }),
  preset_card_id: optionalString,
  last4: optionalLast4,
  category_rates: z.array(categoryRate).optional(),
  statement_close_day: optionalDay.nullable(),
  due_day: optionalDay.nullable(),
  credit_limit: decimalAmount({ optional: true }).nullable(),
  confirm_low_limit: z.boolean().optional(),
  min_payment_pct: decimalAmount({ scale: 6, optional: true }).nullable(),
  is_personal: optionalBoolish,
  reward_type: z.enum(['cashback', 'points']).optional(),
  points_base_rate: z.coerce.number().finite().min(0).max(1000).optional().nullable(),
  point_value_cents: z.coerce.number().finite().gt(0).max(100).optional().nullable(),
  rewards_label: z.string().trim().max(80).optional().nullable(),
  catalog_card_id: z.string().trim().max(120).optional().nullable(),
  rework_prompt_state: z.enum(['switched', 'kept']).optional().nullable(),
  // Take this card's rewards from the catalog card in catalog_card_id.
  apply_catalog: z.boolean().optional(),
  include_store_rates: z.boolean().optional(),
}).passthrough();

const reworkPrompt = z.object({
  state: z.enum(['switched', 'kept']),
});

const defaultReturnDays = z.preprocess(
  emptyToNull,
  z.coerce.number().int().min(0).max(3650).nullable().optional()
);

const platform = z.object({
  name: requiredString('name'),
  type: optionalString,
  fee_pct: decimalAmount({ scale: 6, defaultValue: 0 }),
  address: optionalString,
  notes: optionalString,
  tax_exempt_place: optionalBoolish,
  default_return_days: defaultReturnDays,
  payout_payment_method_id: z.string().uuid().nullable().optional(),
}).passthrough();

const updatePlatform = z.object({
  name: requiredString('name').optional(),
  type: optionalString,
  fee_pct: decimalAmount({ scale: 6, optional: true }),
  address: optionalString,
  notes: optionalString,
  tax_exempt_place: optionalBoolish,
  default_return_days: defaultReturnDays,
  payout_payment_method_id: z.string().uuid().nullable().optional(),
}).passthrough();

const mergePlatform = z.object({
  into: z.string().trim().uuid(),
});

const platformBatch = z.object({
  vendors: z.array(z.object({
    id: z.string().trim().uuid().optional(),
    name: requiredString('name'),
    type: optionalString,
    category: optionalString,
  }).passthrough()).min(1),
});

const buyer = z.object({
  name: requiredString('name'),
  avg_days_to_payout: optionalNonNegativeInt,
}).passthrough();

const updateBuyer = buyer.partial();

// Body for POST /api/sales/mark-paid-batch (and the MCP mark_sale_paid tool,
// which validates with this same schema). Deliberately not .passthrough() --
// an MCP client's payload is attacker-adjacent in a way the browser's own
// fetch calls are not, so unknown keys are stripped rather than passed through.
const markPaidBatch = z.object({
  sale_ids: z.array(requiredId).min(1, 'sale_ids must include at least one sale'),
  payout_date: dateString,
  payout_amount: decimalAmount(),
  payout_account: optionalString,
  payout_reference: optionalString,
});

const account = z.object({
  platform_id: requiredId,
  name: requiredString('name'),
  email: optionalString,
  username: optionalString,
  status: optionalString,
  notes: optionalString,
}).passthrough();

const updateAccount = account.omit({ platform_id: true }).partial();

const recurringExpense = z.object({
  name: requiredString('name'),
  amount: decimalAmount(),
  category: optionalString,
  frequency: z.enum(['weekly', 'biweekly', 'monthly']),
  start_date: dateString,
  end_date: optionalDateString,
  notes: optionalString,
  payment_method_id: id,
}).passthrough();

const updateRecurringExpense = recurringExpense.partial().extend({
  active: z.boolean().optional(),
});

const attachReceipt = z.object({
  itemType: z.enum(['inventory', 'expense']),
  itemId: requiredId,
  fileData: z.string().min(1),
  fileName: optionalString,
});

const detachReceipt = attachReceipt.pick({ itemType: true, itemId: true });

const ebayPriceQuery = z.object({
  q: requiredString('q').max(200),
});

const ebayPrice = z.object({
  product_name: requiredString('product_name').max(200),
  last_sold_price: optionalMoney.nullable(),
});

const dashboardPreferences = z.object({
  settings: z.record(z.string(), z.unknown()),
});

// Statuses page: which details a card shows. Each switch is optional; one the
// user never touched keeps the app's default.
const STATUSES_CARD_KEYS = [
  'storeLine', 'storeAccount', 'statusAge', 'tracking', 'receivedLine', 'qtyTags',
  'listedTag', 'statusLabel', 'date', 'money', 'quickStatus', 'compact',
];
const statusesPreferences = z.object({
  settings: z.object({
    cards: z.object(Object.fromEntries(STATUSES_CARD_KEYS.map((key) => [key, z.boolean().optional()]))).strict(),
  }).strict(),
});

const analyticsDashboardQuery = z.object({
  mode: z.enum(['All', 'Cashout', 'Marketplace']).optional(),
  date: z.enum(['All Time', '7 Days', '30 Days', 'YTD', 'Custom']).optional(),
  // Custom: the first and last day to include (UTC days, both inclusive).
  from: calendarDate.optional(),
  to: calendarDate.optional(),
  // The device's date, for a user with no saved time zone (services/userTime.js).
  today: z.string().optional(),
}).superRefine((query, ctx) => {
  if (query.date !== 'Custom') return;
  if (!query.from || !query.to) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['from'], message: 'Pick a start and an end date.' });
  } else if (query.from > query.to) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['to'], message: 'The end date is before the start date.' });
  }
});

const productNote = z.object({
  product_name: requiredString('product_name'),
  note: z.string().trim().max(2000),
});

const calendarEventFields = {
  title: requiredString('title').max(200),
  date: calendarDate,
  end_date: z.preprocess(emptyToNull, calendarDate.nullable().optional()),
  color: z.enum(['purple', 'blue', 'green', 'amber', 'red']).nullable().optional(),
  notes: z.preprocess(emptyToNull, z.string().trim().max(1000).nullable().optional()),
};

const validateCalendarDateRange = (event, context) => {
  if (event.date && event.end_date && event.end_date < event.date) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['end_date'], message: 'end_date cannot be before date' });
  }
};

const calendarEvent = z.object(calendarEventFields).superRefine(validateCalendarDateRange);

const updateCalendarEvent = z.object({
  title: calendarEventFields.title.optional(),
  date: calendarDate.optional(),
  end_date: z.preprocess(emptyToNull, calendarDate.nullable().optional()),
  color: calendarEventFields.color,
  notes: calendarEventFields.notes,
}).superRefine(validateCalendarDateRange);

// Goals: what they track, one target, and their own dates or a repeat. Rules
// that need more than one field (a card for cardSpend, an end date when the
// goal doesn't repeat, whole numbers for counts) run in routes/goals.js.
const goalNumber = z.preprocess(
  emptyToNull,
  z.coerce.number().finite().min(0).nullable().optional()
);
const goalActive = z.union([z.boolean(), z.enum(['true', 'false'])])
  .transform((value) => value === true || value === 'true');
const goalMetric = z.enum(['netProfit', 'totalRevenue', 'unitsSold', 'cardSpend', 'cashoutPayouts', 'oldStock', 'roi', 'taxSetAside', 'custom']);
const goalRepeat = z.preprocess(emptyToNull, z.enum(['week', 'month', 'quarter', 'year']).nullable().optional());
const goalDay = z.preprocess(emptyToNull, calendarDate.nullable().optional());
const goalText = (max) => z.preprocess(emptyToNull, z.string().trim().max(max).nullable().optional());
const goalFields = {
  name: goalText(80),
  target: goalNumber,
  repeat: goalRepeat,
  start_date: goalDay,
  end_date: goalDay,
  payment_method_id: id,
  include_expenses: goalActive.optional(),
  reward: goalText(80),
  reward_value: goalNumber,
  stock_days: z.preprocess(emptyToNull, z.coerce.number().int().min(1).max(3650).nullable().optional()),
  manual_progress: goalNumber,
  active: goalActive.optional(),
};
const goal = z.object({ metric: goalMetric, ...goalFields });
const updateGoal = z.object({ metric: goalMetric.optional(), ...goalFields });

// A refund on a purchase (inventory_id) or on a sale (sale_id) -- exactly one,
// enforced in routes/refunds.js. quantity = units physically returned.
const createRefund = z.object({
  inventory_id: id,
  sale_id: id,
  amount: decimalAmount({ defaultValue: 0 }),
  quantity: optionalNonNegativeInt,
  date: optionalDateString,
  note: optionalString,
}).passthrough();

// Cashouts with an API take api_key. Ones without (credentialType 'login',
// e.g. Points4Days) take the user's email and password instead; the service
// decides which one the provider needs. The password is never trimmed.
const cashoutLogin = {
  email: z.preprocess(emptyToUndefined, z.string().trim().max(320).optional()),
  password: z.preprocess(emptyToUndefined, z.string().max(500).optional()),
};

const createCashoutConnection = z.object({
  provider: requiredString('Provider'),
  display_name: optionalString,
  api_key: z.preprocess(emptyToUndefined, z.string().trim().min(1).optional()),
  ...cashoutLogin,
  platform_id: id,
}).strict();

const updateCashoutConnection = z.object({
  display_name: optionalString,
  api_key: z.preprocess(emptyToUndefined, z.string().trim().min(1).optional()),
  ...cashoutLogin,
  platform_id: id,
}).strict();

const dataReset = z.object({
  scope: z.enum(['transactions', 'everything']),
  confirmation: z.literal('RESET'),
}).strict();

// PUT /api/schedule-c/years/:year. Only the keys sent change; '' or null
// clears one. At least one key is required.
const blankToNull = (v) => (v === '' ? null : v);
const nullableInt = (min, max, message) => z.preprocess(blankToNull, z.coerce.number({ invalid_type_error: message }).int(message).min(min, message).max(max, message).nullable().optional());
const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter a date like 2026-11-21.')
  .refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v, 'Enter a real calendar date.');
const TAX_YEAR_SETTING_KEYS = ['untracked_inventory_end', 'home_office_sq_ft', 'home_office_months', 'home_total_sq_ft', 'vehicle_in_service', 'vehicle_commuting_miles', 'vehicle_other_miles'];
const taxYearSettingBody = z.object({
  untracked_inventory_end: nullableDecimalAmount(),
  home_office_sq_ft: nullableInt(1, 100000, 'Enter the square feet as a whole number.'),
  home_office_months: nullableInt(1, 12, 'Enter the months used, from 1 to 12.'),
  home_total_sq_ft: nullableInt(1, 1000000, 'Enter the square feet as a whole number.'),
  vehicle_in_service: z.preprocess(blankToNull, isoDay.nullable().optional()),
  vehicle_commuting_miles: nullableDecimalAmount({ scale: 1 }),
  vehicle_other_miles: nullableDecimalAmount({ scale: 1 }),
}).strict().superRefine((body, ctx) => {
  if (!TAX_YEAR_SETTING_KEYS.some((key) => body[key] !== undefined)) {
    ctx.addIssue({ code: 'custom', path: ['untracked_inventory_end'], message: 'Enter an amount, or leave it blank to clear it.' });
  }
  if (body.home_office_sq_ft != null && body.home_total_sq_ft != null && body.home_office_sq_ft > body.home_total_sq_ft) {
    ctx.addIssue({ code: 'custom', path: ['home_office_sq_ft'], message: 'The office can\'t be bigger than the whole home.' });
  }
});

// POST /api/schedule-c/years/:year/finalize. A reason is required for a
// revision (checked in the route, which knows whether one exists).
const finalizeBody = z.object({
  expected_revision: z.number({ invalid_type_error: 'Reload and try again.', required_error: 'Reload and try again.' }).int().min(0),
  reason: z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? null : v), z.string().trim().max(300, 'Keep the reason under 300 characters.').nullable().optional()),
}).strict();

// A business trip in the mileage log.
const mileageTripBody = z.object({
  date: isoDay,
  miles: decimalAmount({ scale: 1 }),
  destination: z.string().trim().min(1, 'Enter where you went.').max(200, 'Keep it under 200 characters.'),
  purpose: z.string().trim().min(1, 'Enter why you went.').max(200, 'Keep it under 200 characters.'),
  parking_tolls: nullableDecimalAmount(),
}).strict().superRefine((b, ctx) => {
  if (!(b.miles > 0)) ctx.addIssue({ code: 'custom', path: ['miles'], message: 'Enter the miles, above 0.' });
  else if (b.miles > 5000) ctx.addIssue({ code: 'custom', path: ['miles'], message: 'One trip can\'t be more than 5,000 miles. Split a long trip into days.' });
});

// Equipment used in the business. Amounts and dates only.
const DE_MINIMIS_LIMIT = 2500;
const taxAssetBody = z.object({
  name: z.string().trim().min(1, 'Enter what it is.').max(100, 'Keep the name under 100 characters.'),
  placed_in_service: isoDay,
  cost: decimalAmount(),
  business_percent: z.coerce.number({ invalid_type_error: 'Enter the business-use percentage, from 1 to 100.' }).int('Enter a whole percentage.').min(1, 'Enter the business-use percentage, from 1 to 100.').max(100, 'Enter the business-use percentage, from 1 to 100.'),
  method: z.enum(['de_minimis', 'section_179', 'macrs'], { errorMap: () => ({ message: 'Choose how to deduct it.' }) }),
  recovery_years: z.preprocess(blankToNull, z.coerce.number().refine((v) => v === 5 || v === 7, 'Choose 5 or 7 years.').nullable().optional()),
  disposed_date: z.preprocess(blankToNull, isoDay.nullable().optional()),
}).strict().superRefine((b, ctx) => {
  if (!(b.cost > 0)) ctx.addIssue({ code: 'custom', path: ['cost'], message: 'Enter what it cost, above $0.' });
  if (b.method === 'de_minimis' && b.cost > DE_MINIMIS_LIMIT) ctx.addIssue({ code: 'custom', path: ['method'], message: 'The de minimis safe harbor is for items up to $2,500. Use Section 179 or depreciation instead.' });
  if (b.method === 'section_179' && b.business_percent <= 50) ctx.addIssue({ code: 'custom', path: ['method'], message: 'Section 179 needs more than 50% business use. Use depreciation instead.' });
  if (b.method === 'macrs' && b.recovery_years == null) ctx.addIssue({ code: 'custom', path: ['recovery_years'], message: 'Choose 5 years (computers, printers) or 7 years (furniture, shelving).' });
  if (b.disposed_date && b.disposed_date < b.placed_in_service) ctx.addIssue({ code: 'custom', path: ['disposed_date'], message: 'It can\'t be gone before you started using it.' });
});

// A Form 1099-K entered by hand. Only amounts: never a TIN or account number.
const form1099KFields = {
  payer_name: z.string().trim().min(1, 'Enter who sent the form.').max(100, 'Keep the name under 100 characters.'),
  platform_id: z.preprocess((v) => (v === '' ? null : v), z.string().uuid().nullable().optional()),
  gross_amount: decimalAmount(),
  transaction_count: z.preprocess((v) => (v === '' ? null : v), z.coerce.number().int().min(0).max(100000000).nullable().optional()),
};
const createForm1099K = z.object(form1099KFields).strict();
const updateForm1099K = z.object({
  payer_name: form1099KFields.payer_name.optional(),
  platform_id: form1099KFields.platform_id,
  gross_amount: decimalAmount({ optional: true }),
  transaction_count: form1099KFields.transaction_count,
}).strict();

// PUT /api/tax/profile/:year. Amounts only: the schema is strict, so a name,
// SSN or anything else not listed is refused rather than stored.
const STATE_CODES = ['AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'DC', 'FL', 'GA', 'HI', 'ID', 'IL', 'IN', 'IA', 'KS', 'KY', 'LA', 'ME', 'MD', 'MA', 'MI', 'MN', 'MS', 'MO', 'MT', 'NE', 'NV', 'NH', 'NJ', 'NM', 'NY', 'NC', 'ND', 'OH', 'OK', 'OR', 'PA', 'RI', 'SC', 'SD', 'TN', 'TX', 'UT', 'VT', 'VA', 'WA', 'WV', 'WI', 'WY'];
const optionalCount = z.preprocess((v) => (v === '' ? null : v), z.coerce.number().int().min(0).max(30).nullable().optional());
const rate = z.preprocess((v) => (v === '' ? null : v), z.coerce.number().finite().min(0).max(1).nullable().optional());
const taxProfileBody = z.object({
  state: z.preprocess((v) => (v === '' ? null : v), z.enum(STATE_CODES).nullable().optional()),
  filing_status: z.enum(['single', 'mfj', 'mfs', 'hoh', 'qss']),
  non_business_income: nullableDecimalAmount(),
  wages: nullableDecimalAmount(),
  other_se_income: nullableDecimalAmount(),
  federal_withholding: nullableDecimalAmount(),
  state_withholding: nullableDecimalAmount(),
  qualifying_children: optionalCount,
  other_dependents: optionalCount,
  age65: z.boolean().optional(),
  spouse_age65: z.boolean().optional(),
  adjustments: nullableDecimalAmount(),
  itemized_deductions: nullableDecimalAmount(),
  prior_year_tax: nullableDecimalAmount(),
  prior_year_agi: nullableDecimalAmount(),
  reserve_mode: z.enum(['personalized', 'flat', 'conservative']).optional(),
  flat_rate: rate,
  buffer_rate: rate,
  forecast_method: z.preprocess((v) => (v === '' ? null : v), z.enum(['actual', 'run_rate', 'recent', 'seasonal', 'target']).nullable().optional()),
  profit_target: nullableDecimalAmount(),
}).strict().superRefine((p, ctx) => {
  if (p.wages != null && p.non_business_income != null && p.wages > p.non_business_income) {
    ctx.addIssue({ code: 'custom', path: ['wages'], message: 'W-2 wages are part of your income outside the business, so they can\'t be more than it.' });
  }
});

// POST /api/tax/reserves/:year: money moved aside for taxes, or taken back.
const taxReserveEntryBody = z.object({
  kind: z.enum(['set_aside', 'released']),
  amount: decimalAmount(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter a date like 2026-11-21.').refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v, 'Enter a real calendar date.'),
  note: z.preprocess((v) => (v === '' ? null : v), z.string().trim().max(200).nullable().optional()),
}).strict().refine((b) => b.amount > 0, { message: 'Enter an amount above $0.', path: ['amount'] });

// POST /api/tax/payments/:year: a tax payment the user made.
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter a date like 2026-11-21.')
  .refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v, 'Enter a real calendar date.');
const taxPaymentBody = z.object({
  jurisdiction: z.enum(['US', ...STATE_CODES]),
  period: z.enum(['Q1', 'Q2', 'Q3', 'Q4', 'extension', 'other']),
  amount: decimalAmount(),
  paid_date: isoDate,
  reference: z.preprocess((v) => (v === '' ? null : v), z.string().trim().max(100).nullable().optional()),
}).strict().refine((b) => b.amount > 0, { message: 'Enter an amount above $0.', path: ['amount'] });

// Invoices (routes/invoices.js). Dates are calendar days; the sales are ids.
const invoiceNotes = z.preprocess(emptyToNull, z.string().trim().max(2000).nullable().optional());
const invoiceSaleIds = z.array(requiredId).min(1, 'Pick at least one sale').max(200);
const createInvoice = z.object({
  buyer_id: requiredId,
  sale_ids: invoiceSaleIds,
  issue_date: calendarDate,
  due_date: calendarDate,
  notes: invoiceNotes,
}).strict();
const updateInvoice = z.object({
  sale_ids: invoiceSaleIds.optional(),
  issue_date: calendarDate.optional(),
  due_date: calendarDate.optional(),
  notes: invoiceNotes,
  status: z.enum(['DRAFT', 'SENT', 'PAID', 'CANCELLED']).optional(),
}).strict().refine((body) => Object.keys(body).length > 0, 'Nothing to change.');

module.exports = {
  calendarDate,
  createInvoice,
  updateInvoice,
  finalizeBody,
  mileageTripBody,
  taxAssetBody,
  TAX_YEAR_SETTING_KEYS,
  taxProfileBody,
  taxPaymentBody,
  taxReserveEntryBody,
  createForm1099K,
  updateForm1099K,
  taxYearSettingBody,
  dataReset,
  createCashoutConnection,
  updateCashoutConnection,
  createRefund,
  createInventory,
  createInventoryBatch,
  updateInventory,
  createSale,
  createSaleRequest,
  createSaleBatch,
  updateSale,
  createExpense,
  updateExpense,
  paymentMethod,
  reworkPrompt,
  platform,
  updatePlatform,
  mergePlatform,
  platformBatch,
  buyer,
  updateBuyer,
  markPaidBatch,
  account,
  updateAccount,
  recurringExpense,
  updateRecurringExpense,
  attachReceipt,
  detachReceipt,
  ebayPriceQuery,
  ebayPrice,
  dashboardPreferences,
  statusesPreferences,
  analyticsDashboardQuery,
  productNote,
  calendarEvent,
  updateCalendarEvent,
  goal,
  updateGoal,
  statusActionBody,
};
