// Email settings: store switches, cash-out ship-to names, personal names.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import EmbeddedPostgres from 'embedded-postgres';

const require = createRequire(import.meta.url);
const { PrismaClient } = require('@prisma/client');

let pg, prisma, user, other, mine, theirs, getSettings, saveSettings, syncAccount;

const connection = (userId) => prisma.cashoutConnection.create({ data: { user_id: userId, provider: 'ellie', encrypted_key: 'x', key_last4: '1234' } });

describe('email settings', () => {
  beforeAll(async () => {
    process.env.EMAIL_TOKEN_KEY = 'c'.repeat(64);
    const socket = createServer();
    await new Promise((r) => socket.listen(0, '127.0.0.1', r));
    const { port } = socket.address();
    await new Promise((r) => socket.close(r));
    const directory = await mkdtemp(join(tmpdir(), 'profittracker-email-settings-'));
    pg = new EmbeddedPostgres({ databaseDir: join(directory, 'db'), port, user: 'postgres', password: 'isolated-qa-only', persistent: true, initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => {}, onError: () => {} });
    await pg.initialise();
    await pg.start();
    await pg.createDatabase('email_settings');
    const url = `postgresql://postgres:isolated-qa-only@127.0.0.1:${port}/email_settings`;
    execFileSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], { env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url }, stdio: 'pipe' });
    prisma = new PrismaClient({ datasources: { db: { url } } });
    user = await prisma.user.create({ data: { email: 'settings-qa@example.test' } });
    other = await prisma.user.create({ data: { email: 'settings-other@example.test' } });
    mine = await connection(user.id);
    theirs = await connection(other.id);
    require.cache[require.resolve('../prisma.js')] = { id: 'prisma', filename: require.resolve('../prisma.js'), loaded: true, exports: prisma };
    ({ getSettings, saveSettings } = require('../services/email/settings.js'));
    ({ syncAccount } = require('../services/email/sync.js'));
  }, 120000);

  afterAll(async () => { await prisma?.$disconnect(); await pg?.stop(); });

  it('starts with every store off (Amazon too), no names, and tracking To-Dos for cash-outs only', async () => {
    const s = await getSettings(prisma, user.id);
    expect(s).toMatchObject({ enabledStores: [], cashoutNames: [], personalNames: [], trackingTodos: 'cashout' });
  });

  it('only Amazon can be turned on for now; other stores are dropped', async () => {
    const s = await saveSettings(prisma, user.id, { enabledStores: ['amazon', 'nope', 'walmart', 'amazon', 7] });
    expect(s.enabledStores).toEqual(['amazon']);
    expect((await getSettings(prisma, user.id)).enabledStores).toEqual(['amazon']);
    expect((await saveSettings(prisma, user.id, { enabledStores: [] })).enabledStores).toEqual([]);
  });

  it('an old saved "turned off" list is ignored: stores stay off until turned on', async () => {
    const { storesOff } = require('../services/email/settings.js');
    await prisma.user.update({ where: { id: other.id }, data: { accounting_preferences: JSON.stringify({ emailAutomation: { disabledStores: [] } }) } });
    const off = storesOff(await getSettings(prisma, other.id));
    expect(off).toContain('amazon');
    expect(off).toContain('walmart');
    expect(off).toContain('points4days'); // cash-out payout emails are off for now too
    expect((await saveSettings(prisma, other.id, { enabledStores: ['amazon'] })).disabledStores).toBeUndefined();
    expect(storesOff(await getSettings(prisma, other.id))).not.toContain('amazon');
  });

  it('trackingTodos accepts only cashout or all', async () => {
    expect((await saveSettings(prisma, user.id, { trackingTodos: 'all' })).trackingTodos).toBe('all');
    expect((await saveSettings(prisma, user.id, { trackingTodos: 'bogus' })).trackingTodos).toBe('all');
    expect((await saveSettings(prisma, user.id, { trackingTodos: 'cashout' })).trackingTodos).toBe('cashout');
  });

  it('cashoutNames drops entries with another user\'s connection', async () => {
    const s = await saveSettings(prisma, user.id, {
      cashoutNames: [
        { name: ' CSG ', connectionId: mine.id },
        { name: 'Sneaky', connectionId: theirs.id },
        { name: '', connectionId: mine.id },
        { name: 'Ghost', connectionId: 'not-a-real-id' },
      ],
    });
    expect(s.cashoutNames).toEqual([{ name: 'CSG', connectionId: mine.id }]);
    // Other settings are untouched by a save that omits the field.
    expect((await saveSettings(prisma, user.id, { homeState: 'CA' })).cashoutNames).toEqual([{ name: 'CSG', connectionId: mine.id }]);
  });

  it('personalNames trims, dedupes and caps at 50', async () => {
    const names = ['  Nick ', 'Nick', ...Array.from({ length: 60 }, (_, i) => `Person ${i}`), 'x'.repeat(80)];
    const s = await saveSettings(prisma, user.id, { personalNames: names });
    expect(s.personalNames).toHaveLength(50);
    expect(s.personalNames[0]).toBe('Nick');
    expect(new Set(s.personalNames).size).toBe(50);
    expect((await saveSettings(prisma, user.id, { personalNames: ['x'.repeat(80)] })).personalNames[0]).toHaveLength(60);
    expect((await saveSettings(prisma, user.id, { personalNames: [] })).personalNames).toEqual([]);
  });

  it('sync searches nothing while every store is off, and only Amazon once it is turned on', async () => {
    const { encryptSecret } = require('../services/email/crypto.js');
    const account = await prisma.emailAccount.create({
      data: { user_id: user.id, provider: 'imap', preset: 'gmail', email_address: 'me@gmail.com', imap_host: 'imap.gmail.com', encrypted_secret: encryptSecret('pw'), sync_since: new Date('2026-01-01') },
    });
    const searches = [];
    const open = async () => ({
      async listFolders() { return []; },
      async openReadOnly() { return { uidValidity: 1, exists: 0 }; },
      async searchUids({ domains }) { searches.push(domains); return []; },
      async fetchHeaders() { return []; },
      async fetchSources() { return []; },
      async close() {},
    });
    await saveSettings(prisma, user.id, { enabledStores: [] });
    await syncAccount(account.id, { prisma, open, resolve: async () => '93.184.216.34' });
    // Nothing on: nothing is searched (an empty list would mean "all mail").
    expect(searches).toEqual([]);
    await saveSettings(prisma, user.id, { enabledStores: ['amazon'] });
    searches.length = 0;
    await syncAccount(account.id, { prisma, open, resolve: async () => '93.184.216.34' });
    expect(searches.length).toBeGreaterThan(0);
    for (const domains of searches) {
      expect(domains).toContain('amazon.com');
      expect(domains).not.toContain('walmart.com');
      expect(domains).not.toContain('points4days.com');
    }
  });

  it('the To-Do asks about Amazon orders only once Amazon is on, and never about a store that is off', async () => {
    const { listTodos } = require('../services/todos.js');
    const order = (merchant, n) => prisma.emailOrder.create({ data: {
      user_id: user.id, key: `${merchant}:${n}`, merchant, type: 'purchase', status: 'order', order_number: n, match_state: 'unmatched',
      leaning: 'ask', total: 10, first_seen: new Date(), last_seen: new Date(),
    } });
    const az = await order('amazon', '111-0000000-0000009');
    const wm = await order('walmart', '200000-1');
    const asked = async () => (await listTodos(prisma, user.id, new Date().toISOString().slice(0, 10))).items
      .filter((t) => t.type === 'email_add_purchase').map((t) => t.email_order.id);
    await saveSettings(prisma, user.id, { enabledStores: [] });
    expect(await asked()).toEqual([]);
    // Nor does a shipped Amazon order ask for tracking while Amazon is off.
    const tracking = async () => (await listTodos(prisma, user.id, new Date().toISOString().slice(0, 10))).items.filter((t) => t.type === 'email_add_tracking');
    const inv = await prisma.inventory.create({ data: { user_id: user.id, product_name: 'Echo', qty_purchased: 1, qty_on_hand: 1, unit_purchase_cost: 1, purchase_date: new Date(), receiving_status: 'INBOUND' } });
    const shipped = await prisma.emailOrder.create({ data: { user_id: user.id, key: 'amazon:ship', merchant: 'amazon', type: 'purchase', status: 'shipped', order_number: '111-0000000-0000008', match_state: 'linked', cashout_connection_id: mine.id, first_seen: new Date(), last_seen: new Date() } });
    await prisma.emailMatch.create({ data: { user_id: user.id, order_id: shipped.id, record_type: 'purchase', record_ids: [inv.id], score: 100, band: 'high', reasons: [], state: 'linked', auto: true } });
    expect(await tracking()).toEqual([]);
    await saveSettings(prisma, user.id, { enabledStores: ['amazon'] });
    expect((await tracking()).map((t) => t.email_tracking.order_id)).toEqual([shipped.id]);
    await prisma.emailMatch.deleteMany({ where: { order_id: shipped.id } });
    await prisma.emailOrder.delete({ where: { id: shipped.id } });
    await prisma.inventory.delete({ where: { id: inv.id } });
    await saveSettings(prisma, user.id, { enabledStores: [] });
    await saveSettings(prisma, user.id, { enabledStores: ['amazon'] });
    expect(await asked()).toEqual([az.id]);
    expect(await asked()).not.toContain(wm.id);
    await prisma.emailOrder.deleteMany({ where: { id: { in: [az.id, wm.id] } } });
  });

  it('does not read pending mail from a store that is off, but reads Amazon once on and other pending mail', async () => {
    const { encryptSecret } = require('../services/email/crypto.js');
    const { extractPending } = require('../services/email/sync.js');
    const account = await prisma.emailAccount.create({
      data: { user_id: user.id, provider: 'imap', preset: 'gmail', email_address: 'read@gmail.com', encrypted_secret: encryptSecret('pw'), sync_since: new Date('2026-01-01') },
    });
    const row = (uid, merchant) => prisma.emailMessage.create({
      data: { user_id: user.id, account_id: account.id, dedupe_key: `d-${uid}`, message_id: `<m${uid}@x>`, folder: 'INBOX', uid, uid_validity: '1', merchant, status: 'new', from_address: 'a@b.test' },
    });
    await row(1, 'amazon'); await row(2, null); await row(3, 'walmart');
    const fetched = [];
    const client = {
      async openReadOnly() { return { uidValidity: '1', exists: 3 }; },
      async fetchSources(uids) { fetched.push(...uids); return []; },
      async findUidByMessageId() { return null; },
    };
    await saveSettings(prisma, user.id, { enabledStores: ['amazon'] });
    await extractPending(prisma, client, account, { started: Date.now(), budgetMs: 40000 });
    expect(fetched.sort()).toEqual([1, 2]);
    expect((await prisma.emailMessage.findFirst({ where: { account_id: account.id, uid: 3 } })).status).toBe('new');
  });
});
