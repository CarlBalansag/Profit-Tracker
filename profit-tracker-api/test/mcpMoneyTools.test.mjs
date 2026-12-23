import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
const harness = createRequire(import.meta.url)('../../qa/harness.cjs');
let server;
let baseUrl;
beforeAll(async () => {
  server = harness.app().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => server.close());
beforeEach(() => harness.reset());

let nextId = 1;
async function callTool(name, args = {}) {
  const response = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method: 'tools/call', params: { name, arguments: args } }),
  });
  const payload = await response.json();
  if (payload.error) return { rpcError: payload.error };
  const result = payload.result;
  const text = result.content?.[0]?.text;
  const data = text && !result.isError ? JSON.parse(text) : text;
  return { isError: result.isError || false, data };
}

// get_profit_report, the match_deposit duplicate guard and payer, the money
// owed shared by three tools, commitment details and expense search.
// Fixture: one purchase of 5 with total cost $520 ($104 each), one sale of 2 at
// $150 with $15 commission and a $12 label on 2026-09-03 (net $273, cost
// $208), and one $25 expense on 2026-09-01.
const WRITE_OPS = new Set(['create', 'createMany', 'update', 'updateMany', 'delete', 'deleteMany', 'upsert']);
const writes = () => harness.calls.filter((c) => WRITE_OPS.has(c.op));
const inv = () => harness.db.inventory[0];
const sale = () => harness.db.sales[0];
const day = (text) => new Date(`${text}T12:00:00Z`);
let extra = 0;
function addSale(fields = {}) {
  extra += 1;
  const id = `aaaaaaaa-1000-4000-8000-${String(extra).padStart(12, '0')}`;
  harness.db.sales.push({
    ...structuredClone(sale()), id, quantity: 1, commission_fee: 0, sale_shipping: 0, unit_price: 100,
    workflow_status: 'WAITING_FOR_PAYMENT', tracking_number: null, notes: null, ...fields,
  });
  return id;
}
const paid = (date, amount, fields = {}) => ({ workflow_status: 'PAID', paid_at: day(date), paid_amount: amount, unit_price: amount, ...fields });
function addPlatform(name, id) {
  harness.db.platform.push({ id, user_id: harness.ids.user, name, type: 'Cashout' });
  return id;
}
const P1 = '77777777-0000-4000-8000-0000000000a1';
const P2 = '77777777-0000-4000-8000-0000000000a2';
const RANGE = { start_date: '2026-09-01', end_date: '2026-12-31' };

describe('get_profit_report', () => {
  it('adds up one month, with the paid and unpaid parts', async () => {
    addSale(paid('2026-10-20', 200, { sale_date: day('2026-10-10') }));
    const { data } = await callTool('get_profit_report', RANGE);
    expect(data.filters).toMatchObject({ ...RANGE, group_by: 'month', date_basis: 'sale_date', include_unpaid: true, include_zero_months: false });
    expect(data.groups.map((g) => [g.key, g.label])).toEqual([['2026-09', 'September 2026'], ['2026-10', 'October 2026']]);
    expect(data.groups[0]).toMatchObject({
      sale_count: 1, units_sold: 2, gross_revenue: 300, fees: 15, shipping: 12, refunds_to_buyers: 0,
      net_revenue: 273, cost_of_units_sold: 208, gross_profit: 65, expenses: 25, net_profit: 40,
      realized_gross_profit: 0, unpaid_gross_profit: 65, realized_net_profit: -25, realized_net_profit_with_cashback: -25, roi_pct: 19.23,
    });
    expect(data.totals).toMatchObject({ sale_count: 2, units_sold: 3, net_revenue: 473, cost_of_units_sold: 312, gross_profit: 161, expenses: 25, net_profit: 136, realized_gross_profit: 96, unpaid_gross_profit: 65, realized_net_profit: 71, unallocated_expenses: 0 });
    expect(data.totals.net_profit_with_cashback).toBeCloseTo(data.totals.net_profit + data.totals.cashback, 2);
    expect(writes()).toEqual([]);
  });

  it('matches Cash Flow for the same dates, edges included, and leaves cancelled sales out', async () => {
    addSale({ sale_date: day('2026-09-30') });
    addSale({ sale_date: day('2026-10-01') });
    addSale({ sale_date: day('2026-09-10'), workflow_status: 'CANCELLED' });
    const range = { start_date: '2026-09-03', end_date: '2026-09-30' };
    const report = (await callTool('get_profit_report', range)).data;
    const flow = (await callTool('get_cashflow_summary', { from: range.start_date, to: range.end_date })).data;
    expect(report.totals.net_revenue).toBe(373);
    expect(report.totals.net_revenue).toBe(flow.period.sold);
    expect(report.totals.expenses).toBe(flow.period.expenses);
  });

  it('keeps expenses that belong to no group in the totals, and gives a card its own', async () => {
    for (const group_by of ['buyer', 'store', 'product']) {
      const { data } = await callTool('get_profit_report', { ...RANGE, group_by });
      expect(data.groups).toHaveLength(1);
      expect(data.groups[0]).toMatchObject({ gross_profit: 65, expenses: 0, net_profit: 65 });
      expect(data.totals).toMatchObject({ expenses: 25, unallocated_expenses: 25, net_profit: 40 });
    }
    harness.db.expense[0].payment_method_id = inv().payment_method_id;
    const { data } = await callTool('get_profit_report', { ...RANGE, group_by: 'card' });
    expect(data.groups[0]).toMatchObject({ label: 'QA Credit Card', expenses: 25, net_profit: 40 });
    expect(data.totals.unallocated_expenses).toBe(0);
  });

  it('sorts by net profit when not by month', async () => {
    addPlatform('Windy City', P1);
    addSale({ platform_id: P1, unit_price: 500 });
    const { data } = await callTool('get_profit_report', { ...RANGE, group_by: 'buyer' });
    expect(data.groups.map((g) => g.label)).toEqual(['Windy City', 'QA Marketplace']);
  });

  it('by payout date counts paid sales on the day they were paid, and says what it left out', async () => {
    addSale(paid('2026-11-02', 200, { sale_date: day('2026-10-10') }));
    const { data } = await callTool('get_profit_report', { ...RANGE, date_basis: 'payout_date' });
    expect(data.groups.map((g) => [g.key, g.sale_count])).toEqual([['2026-09', 0], ['2026-11', 1]]);
    expect(data.unpaid_excluded).toEqual({ sale_count: 1, net_revenue: 273 });
  });

  it('include_unpaid false leaves unpaid sales out; a short-paid one counts as realized', async () => {
    addSale(paid('2026-10-20', 180, { unit_price: 200, payout_short_amount: 20, sale_date: day('2026-10-10') }));
    const { data } = await callTool('get_profit_report', { ...RANGE, include_unpaid: false });
    expect(data.totals).toMatchObject({ sale_count: 1, net_revenue: 200, realized_gross_profit: 96, unpaid_gross_profit: 0 });
    expect(data.unpaid_excluded.sale_count).toBe(1);
  });

  it('lists empty months only when asked, and warns about records that need a look', async () => {
    addSale({ sale_date: day('2026-11-10'), workflow_status: 'PAID', paid_at: null, paid_amount: null });
    addSale(paid('2026-11-20', 90, { sale_date: day('2026-11-11'), payout_short_amount: 10 }));
    const plain = (await callTool('get_profit_report', RANGE)).data;
    expect(plain.groups.map((g) => g.key)).toEqual(['2026-09', '2026-11']);
    expect(plain.warnings.map((w) => [w.type, w.count]).sort()).toEqual([['paid_missing_details', 1], ['short_paid_sales', 1]]);
    const all = (await callTool('get_profit_report', { ...RANGE, include_zero_months: true })).data;
    expect(all.groups.map((g) => g.key)).toEqual(['2026-09', '2026-10', '2026-11', '2026-12']);
    expect(all.groups[1]).toMatchObject({ net_profit: 0, roi_pct: null });
    expect(all.totals).toEqual(plain.totals);
  });

  it('does the same sum as get_item_profit', async () => {
    Object.assign(sale(), { refunded_amount: 20 });
    const report = (await callTool('get_profit_report', { ...RANGE, group_by: 'product' })).data.groups[0];
    const item = (await callTool('get_item_profit', { purchase_id: harness.ids.inventory })).data;
    for (const key of ['fees', 'shipping', 'refunds_to_buyers', 'cost_of_units_sold', 'cashback']) expect(report[key], key).toBe(item[key]);
    expect(report.gross_revenue).toBe(item.revenue);
    expect(report.net_profit).toBe(item.profit_before_cashback);
    expect(report.net_profit_with_cashback).toBe(item.net_profit);
  });

  it('handles an empty range and refuses a backwards or malformed one', async () => {
    const { data } = await callTool('get_profit_report', { start_date: '2020-01-01', end_date: '2020-01-31' });
    expect(data.groups).toEqual([]);
    expect(data.totals).toMatchObject({ sale_count: 0, net_profit: 0 });
    expect((await callTool('get_profit_report', { start_date: '2026-10-02', end_date: '2026-10-01' })).isError).toBe(true);
    expect((await callTool('get_profit_report', { start_date: '10/2/2026' })).isError).toBe(true);
  });
});

describe('match_deposit: already recorded, and payer', () => {
  beforeEach(() => { sale().workflow_status = 'WAITING_FOR_PAYMENT'; });

  it('flags a deposit recorded over several sales and suggests nothing', async () => {
    const ref = { payout_account: 'Chase', paid_reference: 'ACH 1' };
    const a = addSale(paid('2026-10-07', 173, ref));
    const b = addSale(paid('2026-10-07', 100, ref));
    const { data } = await callTool('match_deposit', { amount: 273, date: '2026-10-08' });
    expect(data.possible_duplicate).toBe(true);
    expect(data.warning).toContain('2026-10-07');
    expect(data.already_recorded).toEqual([expect.objectContaining({
      payout_date: '2026-10-07', total_amount: 273, buyer_or_platform: 'QA Marketplace', payout_account: 'Chase', payout_reference: 'ACH 1',
      sale_ids: [a, b], match_reason: 'exact_group_sum', sale_count: 2,
    })]);
    expect(data.exact).toEqual([]);
    expect(data.closest).toEqual([]);
    // The $273 unpaid sale is still there, labelled.
    expect(data.unpaid_candidates.exact[0].sale_ids).toEqual([harness.ids.sale]);
    expect(data.unpaid_candidates.warning).toContain('Not recommended');
    expect(writes()).toEqual([]);
  });

  it('finds it when each sale was recorded with its own reference, or as part of a day', async () => {
    addSale(paid('2026-10-07', 60, { paid_reference: 'a' }));
    addSale(paid('2026-10-07', 41, { paid_reference: 'b' }));
    expect((await callTool('match_deposit', { amount: 101, date: '2026-10-08' })).data.already_recorded[0].match_reason).toBe('same_day_payer_total');
    addSale(paid('2026-10-07', 33, { paid_reference: 'c' }));
    expect((await callTool('match_deposit', { amount: 101, date: '2026-10-08' })).data.already_recorded[0].match_reason).toBe('part_of_a_day');
  });

  it('allows a cent of difference, and only looks date_window_days away', async () => {
    addSale(paid('2026-10-01', 90));
    const dup = async (args) => (await callTool('match_deposit', args)).data.possible_duplicate;
    expect(await dup({ amount: 90.01, date: '2026-10-08' })).toBe(true);
    expect(await dup({ amount: 90.02, date: '2026-10-08' })).toBe(false);
    expect(await dup({ amount: 90, date: '2026-10-09' })).toBe(false);
    expect(await dup({ amount: 90, date: '2026-10-09', date_window_days: 8 })).toBe(true);
    expect(await dup({ amount: 90 })).toBe(true);
  });

  it('payer narrows both the check and the candidates, and EB never means eBay', async () => {
    addPlatform('eBay', P1);
    addPlatform('Group two', P2);
    harness.db.cashoutConnection.push({ id: 'conn-eb', user_id: harness.ids.user, provider: 'eb', display_name: null, platform_id: P2, status: 'active' });
    addSale(paid('2026-10-07', 80, { platform_id: P1 }));
    const eb = addSale({ platform_id: P2, unit_price: 80 });
    const byEb = (await callTool('match_deposit', { amount: 80, date: '2026-10-08', payer: 'EB' })).data;
    expect(byEb).toMatchObject({ payer_matched: ['Group two'], possible_duplicate: false });
    expect(byEb.exact.map((c) => c.sale_ids)).toEqual([[eb]]);
    expect((await callTool('match_deposit', { amount: 80, date: '2026-10-08', payer: 'ELECTRONICSBUYER' })).data.payer_matched).toEqual(['Group two']);
    expect((await callTool('match_deposit', { amount: 80, date: '2026-10-08', payer: 'eba' })).data).toMatchObject({ payer_matched: ['eBay'], possible_duplicate: true });
    harness.db.cashoutConnection.length = 0;
    const none = await callTool('match_deposit', { amount: 80, payer: 'EB' });
    expect(none.isError).toBe(true);
    expect(none.data).toContain('leave payer out');
  });

  it('a new deposit is not a duplicate of one unit inside a bigger referenced deposit', async () => {
    const ref = { payout_account: 'Chase', paid_reference: 'ACH 9' };
    for (let i = 0; i < 3; i++) addSale(paid('2026-10-07', 65, ref));
    const fresh = addSale({ unit_price: 65 });
    const { data } = await callTool('match_deposit', { amount: 65, date: '2026-10-08' });
    expect(data).toMatchObject({ possible_duplicate: false, already_recorded: [] });
    expect(data.exact[0].sale_ids).toEqual([fresh]);
    expect(data.part_of_other_deposits[0]).toMatchObject({ total_amount: 65, recorded_deposit_total: 195 });
    expect((await callTool('match_deposit', { amount: 130, date: '2026-10-08' })).data.possible_duplicate).toBe(false);
    expect((await callTool('match_deposit', { amount: 195, date: '2026-10-08' })).data.possible_duplicate).toBe(true);
  });

  it('reads EB in a group name that no connection is linked to', async () => {
    addPlatform('EB (ElectronicsBuyer)', P1);
    addSale({ platform_id: P1 });
    expect((await callTool('match_deposit', { amount: 100, payer: 'eb' })).data.payer_matched).toEqual(['EB (ElectronicsBuyer)']);
  });

  it('knows a bank label from the payout references saved before, and platform decides when both are given', async () => {
    addPlatform('Tradepost', P1);
    addSale(paid('2026-08-07', 40, { platform_id: P1, paid_reference: 'COINFLOW 000123' }));
    const open = addSale({ platform_id: P1, unit_price: 77 });
    const byLabel = (await callTool('match_deposit', { amount: 77, date: '2026-10-08', payer: 'Coinflow' })).data;
    expect(byLabel).toMatchObject({ payer_matched: ['Tradepost'], payer_matched_by: 'payout_reference', possible_duplicate: false });
    expect(byLabel.exact[0].sale_ids).toEqual([open]);
    expect((await callTool('match_deposit', { amount: 77, payer: 'Challeng' })).isError).toBe(true);
    const both = (await callTool('match_deposit', { amount: 77, date: '2026-10-08', payer: 'Challeng', platform: 'Tradepost' })).data;
    expect(both).toMatchObject({ payer_matched: [], payer_matched_by: null });
    expect(both.exact[0].sale_ids).toEqual([open]);
    // A real payer that platform overrode is not reported as used.
    expect((await callTool('match_deposit', { amount: 77, date: '2026-10-08', payer: 'QA Marketplace', platform: 'Tradepost' })).data).toMatchObject({ payer_matched: [], payer_matched_by: null });
    // Same reference, other amount: shown, but not called a duplicate.
    const memo = (await callTool('match_deposit', { amount: 77, date: '2026-08-08', payer: 'COINFLOW 000123' })).data;
    expect(memo.possible_duplicate).toBe(false);
    expect(memo.same_reference[0]).toMatchObject({ total_amount: 40, match_reason: 'payout_reference' });
  });

  it('puts one payer before a mix, and returns at most max_results', async () => {
    addPlatform('Windy City', P1);
    const a = addSale({ unit_price: 50 });
    const b = addSale({ unit_price: 30 });
    const c = addSale({ unit_price: 20 });
    addSale({ platform_id: P1, unit_price: 50 });
    const { data } = await callTool('match_deposit', { amount: 100, date: '2026-10-08', max_results: 1 });
    expect(data.exact).toHaveLength(1);
    // Two sales across payers also make $100, but three from one payer win.
    expect([...data.exact[0].sale_ids].sort()).toEqual([a, b, c].sort());
  });

  it('measures a sale by what mark_sale_paid expects: a label paid by card is not taken off', async () => {
    sale().sale_shipping_payment_method_id = harness.db.paymentMethod[0].id;
    const { data } = await callTool('match_deposit', { amount: 285, date: '2026-10-08' });
    expect(data.exact[0].sale_ids).toEqual([harness.ids.sale]);
  });
});

describe('money owed is the same in every tool', () => {
  it('get_unpaid_by_buyer, get_cashflow_summary and get_todos agree', async () => {
    Object.assign(sale(), { workflow_status: 'OUTBOUND' });
    addSale({ sale_shipping: 8, sale_shipping_payment_method_id: harness.db.paymentMethod[0].id });
    addSale({ sale_date: day('2024-01-05'), unit_price: 40 });
    addSale(paid('2026-10-01', 70, { unit_price: 90, payout_short_amount: 20 }));
    addSale({ workflow_status: 'CANCELLED', status: 'CANCELLED', unit_price: 999 });
    addSale({ workflow_status: 'RETURNED', unit_price: 999 });
    addSale({ voided_at: new Date(), unit_price: 999 });
    const [byBuyer, flow, todos] = await Promise.all(['get_unpaid_by_buyer', 'get_cashflow_summary', 'get_todos'].map(async (t) => (await callTool(t)).data));
    // On the way $273; taken in $100 + $40 (over a year old) + $20 short.
    expect(byBuyer).toEqual([{ buyer: 'QA Marketplace', owed: 433, sale_count: 4, owed_now: 160, on_the_way: 273 }]);
    expect(flow).toMatchObject({ owed_to_me: 433, unpaid_receivables: 433, owed_now: 160, on_the_way: 273 });
    expect(flow.by_buyer[0].owed).toBe(433);
    expect(flow.unsold_inventory_cost).toBe(flow.on_hand_value);
    expect(todos.waiting_payments.reduce((t, p) => t + p.total, 0)).toBe(160);
    expect(todos.waiting_payments_summary).toMatchObject({ filtered_total: 160, on_the_way_total: 273, all_unpaid_total: 433, all_unpaid_sale_count: 4 });
    // The $20 short part is owed, but only the two unpaid sales can be overdue.
    expect(todos.waiting_payments[0]).toMatchObject({ sales: 3, short_paid_sales: 1 });
    expect(todos.waiting_payments[0].overdue_sales).toBeLessThanOrEqual(2);
    expect(todos.waiting_payments_summary.filter_applied).toMatch(/taken in/);
  });
});

describe('list_cashout_commitments', () => {
  const addCommitment = (fields = {}) => harness.db.cashoutCommitment.push({
    id: `commit-${harness.db.cashoutCommitment.length}`, user_id: harness.ids.user, connection_id: 'conn-eb', external_deal_id: '5271', external_item_id: '10425',
    external_commitment_id: 'x1', quantity: 2, status: 'active', sale_id: null, tracking_codes: [], created_at: new Date(), ...fields,
  });
  beforeEach(() => {
    harness.db.cashoutConnection.push({ id: 'conn-eb', user_id: harness.ids.user, provider: 'eb', display_name: null, platform_id: null, status: 'active' });
  });

  it('keeps names, payout and sale after the deal has ended', async () => {
    addCommitment({
      sale_id: harness.ids.sale, deal_name: 'Console deal', item_name: 'Console, white', item_upc: '012345678905', item_asin: 'B0ABCDEFGH', unit_payout: 650.5,
      deal_notes: 'Deliver To: Delaware Only\n\nDropship To:\nQA Dock\n1 Main St\nBear, DE 19701',
      deal_expires_at: day('2026-01-05'),
    });
    addCommitment({ quantity: 3, deal_name: 'Console deal' });
    const { data } = await callTool('list_cashout_commitments');
    const row = data.find((c) => c.id === 'commit-0');
    expect(row).toMatchObject({
      cashout: 'ElectronicsBuyer', deal_name: 'Console deal', item_name: 'Console, white', item_identifiers: { asin: 'B0ABCDEFGH', upc: '012345678905', model: null, sku: null },
      cashout_provider: 'eb', deal_active: false, due_date: null, delivery_restriction: 'Delaware Only', ship_to_address: expect.objectContaining({ city: 'Bear', state: 'DE' }),
      quantity: 2, provider_commitment_units_total: 5, commitment_total: 5, unit_payout: 650.5, locked_payout: 650.5, expected_payout_total: 1301,
      deal_expired: true, purchase_id: harness.ids.inventory, sale_id: harness.ids.sale, payout_status: 'unpaid',
    });
    expect(row.sale_status).toBeTruthy();
    expect(data.find((c) => c.id === 'commit-1')).toMatchObject({ purchase_id: null, sale_status: null, unit_payout: null, expected_payout_total: null });
  });

  it('falls back to the logged purchase and sale, and locks no price while pending', async () => {
    addCommitment({ sale_id: harness.ids.sale, status: 'pending', external_commitment_id: null });
    const { data } = await callTool('list_cashout_commitments');
    expect(data[0]).toMatchObject({ item_name: inv().product_name, unit_payout: 150, locked_payout: null, expected_payout_total: 300, provider_commitment_units_total: null });
  });

  it('says whether the deal is still listed, fills gaps from that list, and only reads', async () => {
    harness.db.cashoutConnection[0].id = 'conn-listed';
    harness.db.cashoutConnection[0].cached_deals = [{ id: '5271', name: 'Console deal', status: 'active', items: [{ id: '10425', name: 'Console, white', upcs: ['012345678905'], purchaseLinks: [] }] }];
    addCommitment({ connection_id: 'conn-listed' });
    addCommitment({ connection_id: 'conn-listed', external_deal_id: '9', status: 'committing' });
    harness.calls.length = 0;
    const { data } = await callTool('list_cashout_commitments');
    expect(data.find((c) => c.id === 'commit-0')).toMatchObject({ deal_active: true, deal_name: 'Console deal', item_name: 'Console, white' });
    expect(data.find((c) => c.id === 'commit-1')).toMatchObject({ deal_active: false, status: 'committing', locked_payout: null });
    expect(writes()).toEqual([]);
  });

  it('the to-do names the item, not its number', async () => {
    addCommitment({ item_name: 'Console, white', deal_expires_at: new Date(Date.now() + 2 * 86400000) });
    const text = JSON.stringify((await callTool('get_todos')).data);
    expect(text).toContain('Console, white');
    expect(text).not.toContain('Deal item 10425');
  });
});

describe('expenses: vendor, order number and search', () => {
  const add = (args = {}) => callTool('add_expense', { description: 'Label printer', amount: 100.68, date: '2026-10-05', vendor: 'Amazon', order_number: '111-7000000-1234567', ...args });

  it('saves without an account, and finds it by order number, vendor, amount and date', async () => {
    const { data } = await add({ notes: 'thermal' });
    expect(data).toMatchObject({ vendor: 'Amazon', order_number: '111-7000000-1234567', paid_from_account: null, category: null });
    expect(data.activity_id).toBeTruthy();
    harness.calls.length = 0;
    const found = async (args) => (await callTool('find_records', args)).data.results.filter((r) => r.type === 'expense');
    expect(await found({ query: '11170000001234567' })).toEqual([expect.objectContaining({ id: data.id, matched_on: ['order_number'], amount: 100.68, vendor: 'Amazon' })]);
    expect((await found({ query: 'amazon' }))[0]).toMatchObject({ id: data.id, matched_on: ['vendor'] });
    expect((await found({ query: 'printer', fields: ['description'] }))[0].id).toBe(data.id);
    expect((await found({ query: 'thermal', types: ['expense'] }))[0].matched_on).toEqual(['notes']);
    expect((await found({ amount: 100.68 })).map((r) => r.id)).toEqual([data.id]);
    expect((await found({ start_date: '2026-10-05', end_date: '2026-10-05' })).map((r) => r.id)).toEqual([data.id]);
    expect(await found({ query: 'amazon', amount: 1 })).toEqual([]);
    expect(await found({ query: 'amazon', types: ['purchase', 'sale'] })).toEqual([]);
    expect(writes()).toEqual([]);
    expect((await callTool('find_records', {})).isError).toBe(true);
    expect((await callTool('find_records', { query: '  ' })).isError).toBe(true);
  });

  it('takes null or Unknown for the account, but still refuses a name that does not exist', async () => {
    expect((await add({ paid_from_account: null })).data.paid_from_account).toBeNull();
    expect((await add({ paid_from_account: 'unknown' })).data.paid_from_account).toBeNull();
    expect((await add({ paid_from_account: 'Nope' })).isError).toBe(true);
    expect((await add({ paid_from_account: 'QA Credit Card' })).data.paid_from_account).toBe('QA Credit Card');
  });

  it('update_expense changes only what it is given, and can clear', async () => {
    const { data } = await add({ paid_from_account: 'QA Credit Card' });
    const edited = (await callTool('update_expense', { expense_id: data.id, vendor: 'Best Buy' })).data;
    expect(edited).toMatchObject({ vendor: 'Best Buy', order_number: '111-7000000-1234567', paid_from_account: 'QA Credit Card' });
    const cleared = (await callTool('update_expense', { expense_id: data.id, vendor: '', order_number: '', paid_from_account: null })).data;
    expect(cleared).toMatchObject({ vendor: null, order_number: null, paid_from_account: null });
  });

  it('list_expenses finds expenses by account, and the ones with none', async () => {
    const withCard = (await add({ paid_from_account: 'QA Credit Card', external_id: 'x-9' })).data;
    expect((await callTool('list_expenses', { paid_from_account: 'credit' })).data).toEqual([expect.objectContaining({ id: withCard.id, external_id: 'x-9' })]);
    expect((await callTool('list_expenses', { paid_from_account: 'Unknown' })).data.map((e) => e.id)).not.toContain(withCard.id);
    expect((await callTool('find_records', { query: 'X9', fields: ['external_id'] })).data.results[0].id).toBe(withCard.id);
  });

  it('list_expenses shows only listed categories, keeping old text beside them', async () => {
    harness.db.expense[0].category = 'SHIPPING';
    harness.db.expense.push({ ...harness.db.expense[0], id: 'e2', category: 'Storage' }, { ...harness.db.expense[0], id: 'e3', category: 'Fees' });
    const { data } = await callTool('list_expenses');
    expect(data.map((e) => [e.category, e.category_as_saved]).sort()).toEqual([['OTHER', 'Storage'], ['PLATFORM_FEE', undefined], ['SHIPPING', undefined]]);
    expect((await callTool('list_expenses', { category: 'storage' })).data.map((e) => e.id)).toEqual(['e2']);
    // An edit may keep the retired category it has, but not take a new one.
    const id = harness.db.expense[0].id;
    expect((await callTool('update_expense', { expense_id: id, category: 'SHIPPING', amount: 26 })).isError).toBe(false);
    expect((await callTool('update_expense', { expense_id: id, category: 'PLATFORM_FEE' })).isError).toBe(true);
  });
});
