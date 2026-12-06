// Received items read from a parsefile cashout (LA / Points4Days): every row is
// saved per connection, matched to the user's sales by tracking number, and a
// sale whose items are all certainly in (5 of 5 checks) moves once to Waiting
// for Payment, logged in Activity with Undo. In-memory harness.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';

const require = createRequire(import.meta.url);
const harness = require('../../qa/harness.cjs');
const { saveReceivedRows, applyReceivedMatches, loadCandidateUnits } = require('../services/cashouts/receivedSync');
const statusTransitions = require('../services/statusTransitions');

const TRACK = '1ZRECEIVED00001';
const P4D = randomUUID();
const CONN = 'conn-p4d';
let server;
let baseUrl;

beforeAll(async () => {
  server = harness.app().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => server.close());

const userId = () => harness.ids.user;

// A cash-out sale of `qty` at `price`, shipped with `tracking`.
function seedSale({ tracking = TRACK, price = 320, qty = 1, status = 'OUTBOUND', group = null, owner = harness.ids.user, paidAt = null } = {}) {
  const id = randomUUID();
  const invId = randomUUID();
  harness.db.inventory.push({
    id: invId, user_id: owner, product_name: `Received item ${id.slice(0, 4)}`, vendor_id: harness.ids.vendor, purchase_date: new Date('2026-11-20T12:00:00Z'),
    unit_purchase_cost: 280, qty_purchased: qty, qty_on_hand: 0, status: 'SOLD', receiving_status: 'DELIVERED', tracking_number: null,
    created_at: new Date(), refunded_amount: 0, refunded_qty: 0,
  });
  harness.db.sales.push({
    id, inventory_id: invId, platform_id: P4D, buyer_id: null, quantity: qty, unit_price: price, commission_fee: 0, sale_shipping: 0,
    sale_tax_collected: 0, taxable: false, customer_tax_exempt: false, status: paidAt ? 'PAID' : 'SOLD', workflow_type: 'CASHOUT',
    workflow_status: status, tracking_number: tracking, extra_tracking_numbers: [], sale_group_id: group, sale_date: new Date('2026-11-21T12:00:00Z'),
    payout_date: null, paid_at: paidAt, paid_amount: null, delivered_at: null, refunded_amount: 0, refunded_qty: 0, restored_qty: 0, voided_at: null,
  });
  return id;
}

// One row of the site's Received items table (price + commission = $320).
const raw = (over = {}) => ({
  f_id: 'L1', f_receipt: 'R100', f_created: 'Wed Dec 02 2026 10:15:00 -0800', f_item: 'Some item', f_qty: 1,
  f_ext_total: null, f_price: 300, f_commission: 20, f_status: 'Received', f_verified: 1, f_void: 0, f_paid: 0,
  f_tracking: TRACK, ...over,
});

const connection = () => harness.db.cashoutConnection.find((c) => c.id === CONN);
async function read(rows, connectionId = CONN) {
  const conn = harness.db.cashoutConnection.find((c) => c.id === connectionId);
  const saved = await saveReceivedRows(userId(), conn, rows);
  const applied = await applyReceivedMatches(userId(), connectionId);
  return { ...saved, ...applied };
}
const sale = (id) => harness.db.sales.find((s) => s.id === id);
const rowOf = (lineId, connectionId = CONN) => harness.db.cashoutReceivedItem.find((r) => r.line_id === lineId && r.connection_id === connectionId);
const cashoutEntries = () => harness.db.activityLog.filter((e) => e.source === 'cashout');

beforeEach(() => {
  harness.reset();
  harness.db.platform.push({ id: P4D, user_id: harness.ids.user, name: 'Points4Days', type: 'Cashout', fee_pct: 0 });
  // Checked before: not the first (baseline) read.
  harness.db.cashoutConnection.push({ id: CONN, user_id: harness.ids.user, provider: 'p4d', status: 'active', display_name: null, received_checked_at: new Date('2026-12-01T00:00:00Z'), received_last_error: 'old error' });
});

describe('received items: save, match and move', () => {
  it('saves rows, links a certain match and moves the sale to Waiting for Payment with an Activity entry', async () => {
    const id = seedSale();
    const result = await read([raw()]);

    expect(result).toMatchObject({ saved: 1, baseline: false, moved: 1, matched: 1, flagged: 0 });
    expect(rowOf('L1')).toMatchObject({ user_id: userId(), provider: 'p4d', qty: 1, match_state: 'matched', score: 5, problem: null, sale_id: id, baseline: false, verified: true, void: false, paid: false, tracking_numbers: [TRACK] });
    expect(connection().received_checked_at.getTime()).toBeGreaterThan(new Date('2026-12-01T00:00:00Z').getTime());
    expect(connection().received_last_error).toBeNull();
    expect(sale(id).workflow_status).toBe('WAITING_FOR_PAYMENT');
    expect(sale(id).delivered_at).toEqual(new Date('2026-12-02T12:00:00.000Z'));

    const entries = cashoutEntries();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ kind: 'status', record_type: 'sale', record_id: id });
    expect(entries[0].detail).toMatchObject({ from: 'OUTBOUND', to: 'WAITING_FOR_PAYMENT', received_line_ids: ['L1'], provider: 'p4d' });

    const undo = await fetch(`${baseUrl}/api/activity/${entries[0].id}/undo`, { method: 'POST', headers: { 'Content-Type': 'application/json' } });
    expect(undo.status).toBe(200);
    expect(sale(id).workflow_status).toBe('OUTBOUND');

    // Undone by the user: the next read doesn't move it again.
    expect((await read([raw()])).moved).toBe(0);
    expect(sale(id).workflow_status).toBe('OUTBOUND');
  });

  it('a received day stays that day in US time zones (saved at noon UTC)', async () => {
    const id = seedSale();
    await read([raw({ f_created: 'Wed Dec 02 2026 10:15:00 -0800' })]);
    const laDay = (d) => new Date(d).toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
    const nyDay = (d) => new Date(d).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });

    expect(laDay(rowOf('L1').created_on)).toBe('2026-12-02');
    expect(nyDay(rowOf('L1').created_on)).toBe('2026-12-02');
    expect(sale(id).workflow_status).toBe('WAITING_FOR_PAYMENT');
    expect(laDay(sale(id).delivered_at)).toBe('2026-12-02');
    expect(nyDay(sale(id).delivered_at)).toBe('2026-12-02');
  });

  it('the date check is unchanged: received on the purchase day passes, the day before fails', async () => {
    const id = seedSale();
    const inv = harness.db.inventory.find((i) => i.id === sale(id).inventory_id);
    inv.purchase_date = new Date('2026-12-02T12:00:00Z');
    expect((await read([raw({ f_created: 'Tue Dec 01 2026 10:15:00 -0800' })])).moved).toBe(0);
    expect(rowOf('L1').match_state).toBe('mismatch');
    expect((await read([raw({ f_created: 'Wed Dec 02 2026 10:15:00 -0800' })])).moved).toBe(1);
    expect(rowOf('L1').match_state).toBe('matched');
  });

  it("a multi-item sale whose second line can't move (409) moves neither line, then both on the next read", async () => {
    const group = randomUUID();
    const a = seedSale({ group, price: 320 });
    const b = seedSale({ group, price: 150 });
    const rows = [raw({ f_id: 'A1' }), raw({ f_id: 'B1', f_price: 140, f_commission: 10 })];
    const real = statusTransitions.applyTransition;
    let calls = 0;
    statusTransitions.applyTransition = async (...args) => {
      calls += 1;
      if (calls === 2) throw Object.assign(new Error('Sale changed while saving. Reload and retry.'), { status: 409 });
      return real(...args);
    };
    try {
      expect((await read(rows)).moved).toBe(0);
    } finally {
      statusTransitions.applyTransition = real;
    }
    expect(sale(a).workflow_status).toBe('OUTBOUND');
    expect(sale(b).workflow_status).toBe('OUTBOUND');
    expect(cashoutEntries()).toHaveLength(0);

    expect((await read(rows)).moved).toBe(2);
    expect(sale(a).workflow_status).toBe('WAITING_FOR_PAYMENT');
    expect(sale(b).workflow_status).toBe('WAITING_FOR_PAYMENT');
    expect(cashoutEntries()).toHaveLength(2);
  });

  it('a multi-item sale with a line changed by hand mid-read moves neither line, then both once it is back', async () => {
    const group = randomUUID();
    const a = seedSale({ group, price: 320 });
    const b = seedSale({ group, price: 150 });
    const rows = [raw({ f_id: 'A1' }), raw({ f_id: 'B1', f_price: 140, f_commission: 10 })];
    // The user moves line B by hand after the read scored the box, before it saves.
    const real = harness.prisma.activityLog.findFirst;
    harness.prisma.activityLog.findFirst = async (args) => {
      sale(b).workflow_status = 'WAITING_FOR_PAYMENT';
      return real(args);
    };
    try {
      expect((await read(rows)).moved).toBe(0);
    } finally {
      harness.prisma.activityLog.findFirst = real;
    }
    expect(sale(a).workflow_status).toBe('OUTBOUND');
    expect(cashoutEntries()).toHaveLength(0);

    sale(b).workflow_status = 'OUTBOUND';
    expect((await read(rows)).moved).toBe(2);
    expect(sale(a).workflow_status).toBe('WAITING_FOR_PAYMENT');
    expect(sale(b).workflow_status).toBe('WAITING_FOR_PAYMENT');
  });

  it('re-reading the same rows updates them and moves nothing twice', async () => {
    const id = seedSale();
    await read([raw()]);
    const again = await read([raw({ f_status: 'Paid', f_paid: 1 })]);

    expect(again.moved).toBe(0);
    expect(harness.db.cashoutReceivedItem).toHaveLength(1);
    expect(rowOf('L1')).toMatchObject({ status: 'Paid', paid: true, match_state: 'matched', sale_id: id });
    expect(cashoutEntries()).toHaveLength(1);
  });

  it('baseline read: links matches but moves nothing', async () => {
    connection().received_checked_at = null;
    const id = seedSale();
    const result = await read([raw()]);

    expect(result).toMatchObject({ baseline: true, moved: 0, matched: 1 });
    expect(rowOf('L1')).toMatchObject({ baseline: true, match_state: 'matched', sale_id: id });
    expect(sale(id).workflow_status).toBe('OUTBOUND');
    expect(cashoutEntries()).toHaveLength(0);

    // A later read keeps the row baseline (it was there before the feature), so it still never moves it.
    expect((await read([raw()])).moved).toBe(0);
    expect(rowOf('L1').baseline).toBe(true);
    expect(sale(id).workflow_status).toBe('OUTBOUND');
  });

  it('only links a sale already Waiting for Payment or Paid', async () => {
    const waiting = seedSale({ status: 'WAITING_FOR_PAYMENT', tracking: 'TRACKWAIT0001' });
    const paid = seedSale({ status: 'PAID', paidAt: new Date('2026-12-03T12:00:00Z'), tracking: 'TRACKPAID0001' });
    const result = await read([raw({ f_id: 'W1', f_tracking: 'trackwait0001' }), raw({ f_id: 'P1', f_tracking: 'TRACKPAID0001' })]);

    expect(result).toMatchObject({ moved: 0, matched: 2 });
    expect(rowOf('W1')).toMatchObject({ match_state: 'matched', sale_id: waiting });
    expect(rowOf('P1')).toMatchObject({ match_state: 'matched', sale_id: paid });
    expect(sale(waiting).workflow_status).toBe('WAITING_FOR_PAYMENT');
    expect(sale(paid).workflow_status).toBe('PAID');
    expect(cashoutEntries()).toHaveLength(0);
  });

  it('moves a multi-item sale only when every line is in', async () => {
    const group = randomUUID();
    const a = seedSale({ group, price: 320 });
    const b = seedSale({ group, price: 150 });

    const first = await read([raw({ f_id: 'A1' })]);
    expect(first.moved).toBe(0);
    expect(rowOf('A1')).toMatchObject({ match_state: 'matched', sale_id: a });
    expect(sale(a).workflow_status).toBe('OUTBOUND');

    const second = await read([raw({ f_id: 'A1' }), raw({ f_id: 'B1', f_price: 140, f_commission: 10 })]);
    expect(second.moved).toBe(2);
    expect(rowOf('B1')).toMatchObject({ match_state: 'matched', sale_id: b });
    expect(sale(a).workflow_status).toBe('WAITING_FOR_PAYMENT');
    expect(sale(b).workflow_status).toBe('WAITING_FOR_PAYMENT');
    expect(cashoutEntries().map((e) => e.detail.received_line_ids)).toEqual([['A1', 'B1'], ['A1', 'B1']]);
  });

  it('does not move a sale while another row in the same box is unresolved', async () => {
    const id = seedSale({ price: 320 });
    seedSale({ price: 150 });
    // L2 fits neither sale's price, so it links to no sale; the box isn't settled.
    const result = await read([raw(), raw({ f_id: 'L2', f_price: 90, f_commission: 0 })]);

    expect(rowOf('L1')).toMatchObject({ match_state: 'matched', sale_id: id });
    expect(rowOf('L2').match_state).toBe('mismatch');
    expect(result).toMatchObject({ moved: 0, matched: 1, flagged: 1 });
    expect(sale(id).workflow_status).toBe('OUTBOUND');
  });

  it('a sale shipped in two boxes moves once both boxes are scanned', async () => {
    const id = seedSale({ qty: 2, tracking: 'BOXONE0000001' });
    sale(id).extra_tracking_numbers = ['BOXTWO0000001'];
    const result = await read([raw({ f_id: 'B1', f_tracking: 'BOXONE0000001' }), raw({ f_id: 'B2', f_tracking: 'BOXTWO0000001' })]);

    expect(result).toMatchObject({ moved: 1, matched: 2 });
    expect(sale(id).workflow_status).toBe('WAITING_FOR_PAYMENT');
    expect(cashoutEntries()[0].detail.received_line_ids).toEqual(['B1', 'B2']);
  });

  it("a wrong scan in the sale's second box holds the sale", async () => {
    const id = seedSale({ tracking: 'BOXONE0000001' });
    sale(id).extra_tracking_numbers = ['BOXTWO0000001'];
    const result = await read([raw({ f_id: 'B1', f_tracking: 'BOXONE0000001' }), raw({ f_id: 'B2', f_tracking: 'BOXTWO0000001', f_price: 90, f_commission: 0 })]);

    expect(rowOf('B2').match_state).toBe('mismatch');
    expect(result.moved).toBe(0);
    expect(sale(id).workflow_status).toBe('OUTBOUND');
  });

  it('saving needs a connection id', async () => {
    harness.db.cashoutConnection.push({ id: 'conn-2', user_id: harness.ids.user, provider: 'la', status: 'active', received_checked_at: null });
    await expect(saveReceivedRows(userId(), {}, [raw()])).rejects.toMatchObject({ status: 404 });
    await expect(saveReceivedRows(userId(), null, [raw()])).rejects.toMatchObject({ status: 404 });
    expect(harness.db.cashoutReceivedItem).toHaveLength(0);
    // Never looked up without an id (Prisma would drop the filter and pick any connection).
    expect(harness.calls.filter((c) => c.model === 'cashoutConnection')).toHaveLength(0);
  });

  it('a row with no quantity never counts toward a move and holds the box', async () => {
    const id = seedSale();
    const result = await read([raw({ f_qty: 0, f_ext_total: null })]);

    expect(rowOf('L1')).toMatchObject({ qty: 0, match_state: 'mismatch', problem: 'The scan has no quantity.' });
    expect(result.moved).toBe(0);
    expect(sale(id).workflow_status).toBe('OUTBOUND');
  });

  it('voided after it moved: mismatch, sale not moved back', async () => {
    const id = seedSale();
    await read([raw()]);
    expect(sale(id).workflow_status).toBe('WAITING_FOR_PAYMENT');

    const result = await read([raw({ f_void: 1 })]);
    expect(rowOf('L1')).toMatchObject({ void: true, match_state: 'mismatch', problem: 'Voided by Points4Days.', sale_id: id });
    expect(result).toMatchObject({ moved: 0, flagged: 1 });
    expect(sale(id).workflow_status).toBe('WAITING_FOR_PAYMENT');
    expect(cashoutEntries()).toHaveLength(1);
  });

  it('never writes price, fees or profit', async () => {
    const id = seedSale();
    const money = (s) => ({ unit_price: s.unit_price, commission_fee: s.commission_fee, sale_shipping: s.sale_shipping, sale_tax_collected: s.sale_tax_collected, paid_amount: s.paid_amount, quantity: s.quantity, refunded_amount: s.refunded_amount });
    const before = money(sale(id));
    // Total $320 = price 315 + commission 5: still the sale's price, so it moves.
    await read([raw({ f_price: 315, f_commission: 5 })]);

    expect(sale(id).workflow_status).toBe('WAITING_FOR_PAYMENT');
    expect(money(sale(id))).toEqual(before);
    expect(Number(rowOf('L1').commission)).toBe(5);
  });

  it('same line id on two connections stays two rows', async () => {
    harness.db.cashoutConnection.push({ id: 'conn-la', user_id: harness.ids.user, provider: 'la', status: 'active', display_name: null, received_checked_at: new Date('2026-12-01T00:00:00Z') });
    await read([raw({ f_tracking: 'NOSALE0000001' })]);
    await read([raw({ f_tracking: 'NOSALE0000002' })], 'conn-la');

    expect(harness.db.cashoutReceivedItem).toHaveLength(2);
    expect(rowOf('L1', CONN)).toMatchObject({ provider: 'p4d', tracking_numbers: ['NOSALE0000001'], match_state: 'unmatched' });
    expect(rowOf('L1', 'conn-la')).toMatchObject({ provider: 'la', tracking_numbers: ['NOSALE0000002'], match_state: 'unmatched' });
  });

  it("ignores another user's sale with the same tracking", async () => {
    const theirs = seedSale({ owner: harness.ids.other });
    const result = await read([raw()]);

    expect(result).toMatchObject({ moved: 0, matched: 0, flagged: 1 });
    expect(rowOf('L1')).toMatchObject({ match_state: 'unmatched', sale_id: null });
    expect(sale(theirs).workflow_status).toBe('OUTBOUND');
    expect(cashoutEntries()).toHaveLength(0);
  });

  it('loadCandidateUnits finds sales by box tracking and brings the rest of their sale group', async () => {
    const group = randomUUID();
    const a = seedSale({ group, tracking: 'MAINBOX000001' });
    sale(a).extra_tracking_numbers = ['SECONDBOX0001'];
    const b = seedSale({ group, tracking: 'MAINBOX000001', price: 150 });
    seedSale({ tracking: 'UNRELATED0001' });

    const units = await loadCandidateUnits(userId(), ['secondbox0001']);
    expect([...units.keys()]).toEqual(['SECONDBOX0001']);
    expect(units.get('SECONDBOX0001')).toHaveLength(1);
    expect(units.get('SECONDBOX0001')[0].saleIds.sort()).toEqual([a, b].sort());
  });
});
