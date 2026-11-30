// A new sale to a platform marked "Tax Exempt Place" is saved as a resale
// (not taxable, customer exempt, type Resale) unless the caller set the tax
// boxes itself.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const harness = require('../../qa/harness.cjs');
const { saleTaxFields } = require('../services/saleTax');
const { encryptKey } = require('../services/cashouts/crypto');
const ebAdapter = require('../services/cashouts/eb');
const { logPurchase } = require('../services/cashouts/logPurchase');
const { dealsCache, syncBlockedUntil } = require('../services/cashouts/service');

const EXEMPT = { taxable: false, customer_tax_exempt: true, exemption_type: 'Resale' };
const TAXABLE = { taxable: true, customer_tax_exempt: false, exemption_type: null };

describe('saleTaxFields', () => {
  it('uses the group flag only when the caller left the boxes unset', () => {
    expect(saleTaxFields({ tax_exempt_place: true })).toEqual(EXEMPT);
    expect(saleTaxFields({ tax_exempt_place: true }, { exemption_type: 'Nonprofit' })).toEqual({ ...EXEMPT, exemption_type: 'Nonprofit' });
    expect(saleTaxFields({ tax_exempt_place: true }, { taxable: 'true', customer_tax_exempt: false })).toEqual(TAXABLE);
    expect(saleTaxFields({ tax_exempt_place: false })).toEqual(TAXABLE);
    expect(saleTaxFields(null)).toEqual(TAXABLE);
  });
});

let server;
let baseUrl;
beforeAll(async () => {
  server = harness.app().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => server.close());
beforeEach(() => {
  harness.reset();
  vi.restoreAllMocks();
  dealsCache.clear();
  syncBlockedUntil.clear();
});

const call = async (method, path, body) => {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
};
const markExempt = () => { harness.db.platform.find((p) => p.id === harness.ids.platform).tax_exempt_place = true; };
const newestSale = () => harness.db.sales[harness.db.sales.length - 1];

describe('new sales to a Tax Exempt group', () => {
  it('Record Sale without tax boxes saves the sale as exempt', async () => {
    markExempt();
    const res = await call('POST', '/api/sales', { inventory_id: harness.ids.inventory, platform_id: harness.ids.platform, quantity: 1, unit_price: 150 });
    expect(res.status).toBe(200);
    expect(newestSale()).toMatchObject(EXEMPT);
  });

  it('keeps the boxes the user set by hand', async () => {
    markExempt();
    const res = await call('POST', '/api/sales', {
      inventory_id: harness.ids.inventory, platform_id: harness.ids.platform, quantity: 1, unit_price: 150,
      taxable: true, customer_tax_exempt: false,
    });
    expect(res.status).toBe(200);
    expect(newestSale()).toMatchObject(TAXABLE);
  });

  it('a group without the flag stays taxable', async () => {
    const res = await call('POST', '/api/sales', { inventory_id: harness.ids.inventory, platform_id: harness.ids.platform, quantity: 1, unit_price: 150 });
    expect(res.status).toBe(200);
    expect(newestSale()).toMatchObject(TAXABLE);
  });

  it('a cashout Log Purchase sale to an exempt group is exempt', async () => {
    process.env.CASHOUT_KEY_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    harness.db.platform.push({
      id: 'cashout-exempt', user_id: harness.ids.user, name: 'EB', type: 'Cashout',
      fee_pct: 0, workflow_preset: 'CASHOUT', tax_exempt_place: true,
    });
    harness.db.cashoutConnection.push({
      id: 'conn-1', user_id: harness.ids.user, provider: 'eb', display_name: 'EB Primary',
      encrypted_key: encryptKey('live_test_key_1234'), key_last4: '1234', status: 'active',
      platform_id: 'cashout-exempt', last_synced_at: new Date(), last_error: null,
      created_at: new Date(), updated_at: new Date(),
    });
    vi.spyOn(ebAdapter, 'fetchDeals').mockResolvedValue([{
      id: '2000', name: 'PS5 Pro', payout: 495, retail: 400, status: 'active',
      expiresAt: new Date(Date.now() + 86400000).toISOString(), items: [{ id: '101', name: 'PS5 Pro' }],
    }]);
    await logPurchase(harness.ids.user, {
      connectionId: 'conn-1', dealId: '2000', itemId: '101', dealName: 'PS5 Pro', itemName: 'PS5 Pro',
      quantity: 1, trackingCodes: [], vendorId: harness.ids.vendor, paymentMethodId: harness.ids.card,
      unitCost: 400, taxExempt: false, salesTax: 0, unitPayout: 480, purchaseDate: '2026-11-08',
    });
    const sale = harness.db.sales.find((s) => s.platform_id === 'cashout-exempt');
    expect(sale).toMatchObject(EXEMPT);
  });
});
