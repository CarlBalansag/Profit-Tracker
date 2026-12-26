import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import EmbeddedPostgres from 'embedded-postgres';
import { stopPostgres } from './setup/leaks.mjs';
import { Client } from 'pg';

// Runs the cancel_kind migration in a throwaway PostgreSQL engine against the
// columns it reads, the same pattern as statusWorkflowMigrationSql.test.mjs.
let pg, client, migration;

beforeAll(async () => {
  const socket = createServer(); await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port; await new Promise(resolve => socket.close(resolve));
  const directory = await mkdtemp(join(tmpdir(), 'profittracker-cancel-kind-qa-'));
  pg = new EmbeddedPostgres({ databaseDir: join(directory, 'db'), port, user: 'postgres', password: 'isolated-qa-only', persistent: true, onLog: () => {}, onError: () => {} });
  await pg.initialise(); await pg.start(); await pg.createDatabase('cancel_kind_qa');
  client = new Client({ connectionString: `postgresql://postgres:isolated-qa-only@127.0.0.1:${port}/cancel_kind_qa` });
  await client.connect();
  migration = await readFile(new URL('../prisma/migrations/20261201010000_inventory_cancel_kind/migration.sql', import.meta.url), 'utf8');
}, 60000);
afterAll(async () => { if (client) await client.end(); await stopPostgres(pg); });

beforeEach(async () => {
  await client.query(`DROP SCHEMA public CASCADE; CREATE SCHEMA public;
    CREATE TABLE "Inventory" (id TEXT PRIMARY KEY, qty_purchased INTEGER NOT NULL, qty_on_hand INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'PURCHASED', cancelled_at TIMESTAMP(3));
    CREATE TABLE "Sales" (id TEXT PRIMARY KEY, inventory_id TEXT NOT NULL REFERENCES "Inventory"(id), quantity INTEGER NOT NULL,
      refunded_qty INTEGER NOT NULL DEFAULT 0, restored_qty INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'SOLD', workflow_status TEXT, voided_at TIMESTAMP(3));
    CREATE TABLE "Refund" (id TEXT PRIMARY KEY, inventory_id TEXT REFERENCES "Inventory"(id), sale_id TEXT);
    INSERT INTO "Inventory" (id, qty_purchased, qty_on_hand, cancelled_at) VALUES
      ('refunded', 2, 2, now()), ('plain', 3, 3, now()), ('held', 3, 1, now()), ('cancelled-sale', 2, 1, now()), ('live', 4, 4, NULL),
      ('refunded-held', 3, 1, now()), ('disputed', 2, 1, now()), ('voided', 2, 1, now());
    INSERT INTO "Inventory" (id, qty_purchased, qty_on_hand, status) VALUES ('dropdown', 1, 1, 'CANCELLED');
    INSERT INTO "Refund" VALUES ('r1', 'refunded', NULL), ('r2', 'refunded-held', NULL);
    INSERT INTO "Sales" (id, inventory_id, quantity) VALUES ('s3', 'refunded-held', 2);
    INSERT INTO "Sales" (id, inventory_id, quantity, status, workflow_status) VALUES ('s4', 'disputed', 1, 'DISPUTED', 'DISPUTED');
    INSERT INTO "Sales" (id, inventory_id, quantity, voided_at) VALUES ('s5', 'voided', 1, now());
    INSERT INTO "Sales" (id, inventory_id, quantity) VALUES ('s1', 'held', 2);
    INSERT INTO "Sales" (id, inventory_id, quantity, status, workflow_status) VALUES ('s2', 'cancelled-sale', 1, 'CANCELLED', 'CANCELLED');`);
});

const rows = async () => Object.fromEntries((await client.query('SELECT id, cancel_kind, qty_on_hand FROM "Inventory"')).rows
  .map((r) => [r.id, { kind: r.cancel_kind, onHand: r.qty_on_hand }]));

describe('20261201010000_inventory_cancel_kind', () => {
  it('settles existing cancels and leaves the rest alone', async () => {
    await client.query(migration);
    expect(await rows()).toEqual({
      // A cancel leaves no stock, refunded or not.
      refunded: { kind: 'refunded', onHand: 0 },
      // A sale still holding units (a dispute can be won) leaves it for review.
      'refunded-held': { kind: null, onHand: 1 },
      disputed: { kind: null, onHand: 1 },
      voided: { kind: 'not_charged', onHand: 0 },
      plain: { kind: 'not_charged', onHand: 0 },
      held: { kind: null, onHand: 1 },
      'cancelled-sale': { kind: 'not_charged', onHand: 0 },
      live: { kind: null, onHand: 4 },
      dropdown: { kind: null, onHand: 1 },
    });
  });
});
