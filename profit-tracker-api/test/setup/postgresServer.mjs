// The one Postgres that a test run's database files share (testDatabase.mjs).
//
// It starts when the first test asks for a database, so a run without database
// tests never pays for it. The migrations run once, into a template database;
// each file then gets a copy of that template. Lives in the main Vitest process.
import { execFile } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import net from 'node:net';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import pg from 'pg';
import { stopPostgres } from './leaks.mjs';

const run = promisify(execFile);
const apiDir = join(import.meta.dirname, '..', '..');
const PASSWORD = 'isolated-qa-only';
const COPIES_AT_ONCE = 8;
const { Pool } = pg;

const freePort = () => new Promise((resolve, reject) => {
  const probe = net.createServer().once('error', reject);
  probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
});

// embedded-postgres ends the process with "success" once it has nothing left to
// do. In Vitest's main process that would turn a failed run into a passing one,
// so its two exit listeners go (the second throws without the first). Its
// Ctrl+C handling stays.
export async function loadEmbeddedPostgres() {
  const events = ['beforeExit', 'exit'];
  const before = events.map((event) => new Set(process.listeners(event)));
  const { default: EmbeddedPostgres } = await import('embedded-postgres');
  events.forEach((event, i) => {
    for (const listener of process.listeners(event)) if (!before[i].has(listener)) process.removeListener(event, listener);
  });
  return EmbeddedPostgres;
}

async function startPostgres() {
  const EmbeddedPostgres = await loadEmbeddedPostgres();
  const databaseDir = join(mkdtempSync(join(tmpdir(), 'profittracker-shared-')), 'db');
  let port = await freePort();
  const server = new EmbeddedPostgres({
    databaseDir, port, user: 'postgres', password: PASSWORD, persistent: true,
    initdbFlags: ['--encoding=UTF8', '--locale=C'],
    // Nothing here outlives the run, so it needn't survive a power cut: no
    // waiting for the disk. Every test worker has its own connection pool.
    postgresFlags: ['-c', 'fsync=off', '-c', 'synchronous_commit=off', '-c', 'full_page_writes=off',
      '-c', 'checkpoint_timeout=1d', '-c', 'max_wal_size=16GB', '-c', 'max_connections=500'],
    onLog: () => {}, onError: () => {},
  });
  // Only for a run that ends without its teardown; stop() clears `process`.
  process.once('exit', () => server.process?.kill());
  await server.initialise();
  // Making the database takes seconds, and another program can take the port
  // meanwhile, so one more try on a new one.
  await server.start().catch(async () => {
    port = await freePort();
    server.options.port = port;
    await server.start();
  });
  const url = (name) => `postgresql://postgres:${PASSWORD}@127.0.0.1:${port}/${name}`;
  try {
    await server.createDatabase('template_qa');
    await run(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], {
      cwd: apiDir, env: { ...process.env, DATABASE_URL: url('template_qa'), DIRECT_URL: url('template_qa') },
    });
    // Files ask at the same moment, so a few copies are made side by side.
    const admin = new Pool({ connectionString: url('postgres'), max: COPIES_AT_ONCE });
    admin.on('error', () => {});
    let made = 0;
    return {
      async create() {
        made += 1;
        const name = `qa_${made}`;
        // Copying files writes each page once; the default also logs them all.
        await admin.query(`CREATE DATABASE ${name} TEMPLATE template_qa STRATEGY FILE_COPY`);
        return { url: url(name) };
      },
      async stop() {
        await admin.end();
        await stopPostgres(server);
      },
    };
  } catch (error) {
    await stopPostgres(server);
    throw error;
  }
}

export default async function setup() {
  let postgres = null; // the promise, so files that ask together share one start
  const create = async () => {
    postgres ??= startPostgres();
    return (await postgres).create();
  };
  const door = net.createServer((socket) => {
    socket.on('error', () => {}); // a test worker that was stopped
    create().catch((error) => ({ error: error?.message || 'Postgres stopped before it was ready' })).then((result) => socket.end(JSON.stringify(result)));
  });
  await new Promise((resolve, reject) => { door.once('error', reject); door.listen(0, '127.0.0.1', resolve); });
  const before = process.env.TEST_POSTGRES_PORT;
  process.env.TEST_POSTGRES_PORT = String(door.address().port); // test workers inherit this
  return async () => {
    if (before === undefined) delete process.env.TEST_POSTGRES_PORT; else process.env.TEST_POSTGRES_PORT = before;
    await new Promise((resolve) => { door.close(resolve); });
    const server = await postgres?.catch(() => null);
    await server?.stop();
  };
}
