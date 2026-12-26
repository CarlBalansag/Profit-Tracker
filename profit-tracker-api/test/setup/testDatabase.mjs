// A private, fully migrated Postgres database for one test file.
//
//   beforeAll(async () => {
//     const { url } = await createTestDatabase();
//     db = new PrismaClient({ datasources: { db: { url } } });
//   });
//   afterAll(async () => { await db?.$disconnect(); });
//
// The whole run shares one throwaway Postgres (postgresServer.mjs) that applies
// the migrations once; every file gets its own copy, so files can't see each
// other's rows. The server and its databases go away when the run ends. What
// belongs to the server and not to a database (roles, pg_locks) is shared:
// join pg_stat_activity and filter by datname = current_database().
import net from 'node:net';

export function createTestDatabase() {
  const port = Number(process.env.TEST_POSTGRES_PORT);
  if (!port) throw new Error('No test Postgres: run the tests with "npm test" or "npx vitest run".');
  return new Promise((resolve, reject) => {
    let answer = '';
    const socket = net.connect({ port, host: '127.0.0.1' });
    socket.setEncoding('utf8');
    socket.on('data', (chunk) => { answer += chunk; });
    socket.once('error', reject);
    socket.once('close', () => {
      try {
        const { error, url } = JSON.parse(answer);
        if (error) reject(new Error(`Test Postgres: ${error}`)); else resolve({ url });
      } catch { reject(new Error('Test Postgres closed without an answer')); }
    });
  });
}

// Empties "User" and every table that hangs off it, for a beforeEach. The same
// tables as TRUNCATE "User" CASCADE, but that makes new files for all of them:
// about 340 ms a time against a few ms for deleting a test's handful of rows.
export async function clearUserData(db) {
  await db.$executeRawUnsafe(`DO $$
    DECLARE linked_table regclass;
    BEGIN
      SET LOCAL session_replication_role = replica; -- any order, no triggers
      FOR linked_table IN
        WITH RECURSIVE linked AS (
          SELECT '"User"'::regclass::oid AS id
          UNION SELECT conrelid FROM pg_constraint JOIN linked ON confrelid = linked.id WHERE contype = 'f'
        ) SELECT id::regclass FROM linked
      LOOP
        EXECUTE format('DELETE FROM %s', linked_table);
      END LOOP;
    END $$`);
}
