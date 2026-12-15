// Recreates the test database and applies the migrations. Run by `npm test`.

import postgres from 'postgres';
import { adminUrl, authDatabaseUrl, databaseUrl } from '../src/db.ts';
import { migrate } from '../src/migrate.ts';

/** The test database. Runs side by side, such as in several worktrees, each set HOMING_TEST_DB to their own. */
const testDatabase = process.env.HOMING_TEST_DB ?? 'homing_test';
if (!/^[a-z_][a-z0-9_]*$/.test(testDatabase)) throw new Error(`HOMING_TEST_DB isn't a plain database name: ${testDatabase}`);

/** Points a database URL at the test database. */
export function inTestDatabase(url: string, name = testDatabase): string {
  const test = new URL(url);
  test.pathname = `/${name}`;
  return test.toString();
}

/**
 * A new database of its own, for a test about the instance as a whole, such
 * as before anyone has set it up, or about a migration, by stopping before it.
 */
export function freshDatabase(name: string, options: { before?: string } = {}) {
  const database = `${testDatabase}_${name}`;
  return alone(async (sql) => {
    await sql.unsafe(`drop database if exists ${database} with (force)`);
    await sql.unsafe(`create database ${database}`);
    const urls = {
      app: inTestDatabase(databaseUrl, database),
      auth: inTestDatabase(authDatabaseUrl, database),
      admin: inTestDatabase(adminUrl, database),
    };
    await migrate(urls.admin, urls.app, urls.auth, options);
    return urls;
  });
}

/** Migrates a test's own database further, such as one freshDatabase stopped before a migration, one at a time as freshDatabase does. */
export function migrateAlone(...args: Parameters<typeof migrate>) {
  return alone(() => migrate(...args));
}

/**
 * Work on one connection, holding a lock on the shared database meanwhile: migrating ends by
 * changing the roles every database shares, which two at once can't do.
 */
async function alone<T>(work: (sql: postgres.Sql) => Promise<T>): Promise<T> {
  const sql = postgres(adminUrl, { max: 1, onnotice: () => {} });
  try {
    await sql`select pg_advisory_lock(hashtext('homing.fresh_database'))`;
    return await work(sql);
  } finally {
    await sql.end();
  }
}

if (import.meta.main) {
  const sql = postgres(adminUrl, { onnotice: () => {} });
  await sql.unsafe(`drop database if exists ${testDatabase} with (force)`);
  await sql.unsafe(`create database ${testDatabase}`);
  await sql.end();
  await migrate(inTestDatabase(adminUrl), inTestDatabase(databaseUrl), inTestDatabase(authDatabaseUrl));
}
