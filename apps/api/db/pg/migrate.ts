import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import { pgConnectionOptions } from './client';

/**
 * `apps/api/db/pg/migrations`. Resolved from this file, so it works from source; a bundled caller
 * passes `migrationsFolder` instead.
 */
const MIGRATIONS_FOLDER = fileURLToPath(new URL('./migrations', import.meta.url));

/** The session advisory lock every migration run holds, so concurrent starts apply each once. */
export const MIGRATION_LOCK_KEY = 0x52414d50;

export interface PgMigrateOptions {
  migrationsFolder?: string;
}

/**
 * Applies every pending migration to the database at `url`, in one transaction (drizzle's
 * `postgres-js` migrator, journal in the `drizzle` schema), while holding `MIGRATION_LOCK_KEY`.
 * A second run is a no-op; a failing migration rolls back all of the run's migrations.
 */
export async function runPgMigrations(
  url: string,
  { migrationsFolder = MIGRATIONS_FOLDER }: PgMigrateOptions = {},
): Promise<void> {
  // One connection, never closed while idle: the advisory lock belongs to that session.
  // Only where the URL says, as the app's pool connects (pgConnectionOptions): no URL query and no
  // PG* variable can point the migrations at another server, or change their TLS.
  const sql = postgres({
    ...pgConnectionOptions(url, 'rampart-migrate'),
    max: 1,
    connect_timeout: 10,
    idle_timeout: 0,
    onnotice: () => undefined,
  });
  let locked = false;
  try {
    await sql`select pg_advisory_lock(${MIGRATION_LOCK_KEY})`;
    locked = true;
    await migrate(drizzle(sql), { migrationsFolder });
  } finally {
    try {
      if (locked) {
        // A failed migration leaves the session in an aborted transaction, where every statement,
        // the unlock included, fails with 25P02; and a session advisory lock survives ROLLBACK.
        // So end the transaction first, then release the lock in this session, before returning.
        await sql`rollback`.catch(() => undefined);
        await sql`select pg_advisory_unlock(${MIGRATION_LOCK_KEY})`;
      }
    } finally {
      // Ending the session frees the lock even if the unlock itself failed.
      await sql.end({ timeout: 5 });
    }
  }
}
