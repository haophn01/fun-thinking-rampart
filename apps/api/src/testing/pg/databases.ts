import postgres from 'postgres';
import { inject } from 'vitest';
import { openPgDb, type PgHandle } from '../../db';
import { redactPassword, requireTestDatabaseUrl } from './env';
import { withDatabase } from './scratch';

/** A test database cloned from the run's migrated template, for one user at a time. */
export interface Lease {
  /** `<pgRunId>_w<VITEST_POOL_ID>_<n>`. */
  name: string;
  /** The admin URL with only its path changed to this database. */
  url: string;
  /** An open pool on the database. `release()` closes it. */
  handle: PgHandle;
  /** Closes `handle` and gives the database back to this worker. A second call is a no-op. */
  release(): Promise<void>;
}

/** Databases this worker released, for the next lease to reset and reuse. */
const released: string[] = [];
let nextLease = 0;
let admin: postgres.Sql | undefined;

function adminUrl(): string {
  return requireTestDatabaseUrl(process.env);
}

/** The worker's admin connection, on the server's admin database; it closes itself when idle. */
function adminSql(): postgres.Sql {
  admin ??= postgres(adminUrl(), {
    max: 1,
    connect_timeout: 10,
    idle_timeout: 5,
    onnotice: () => undefined,
  });
  return admin;
}

const DATABASE_EXISTS = '42P04';

/**
 * Clones the template as `name`. False when `name` exists already: an earlier test file on this
 * worker (same pool id, its module state gone) made it and is done with it.
 */
async function cloneTemplate(name: string): Promise<boolean> {
  try {
    // Both names are built from the run id, the pool id and a counter: nothing to escape.
    await adminSql().unsafe(
      `CREATE DATABASE "${name}" TEMPLATE "${inject('pgTemplate')}" STRATEGY FILE_COPY`,
    );
    return true;
  } catch (error) {
    if (error instanceof postgres.PostgresError && error.code === DATABASE_EXISTS) return false;
    const reason = error instanceof Error ? error.message : String(error);
    // No cause: it could carry the URL's password; the message carries the redacted reason.
    // eslint-disable-next-line preserve-caught-error
    throw new Error(`cannot lease a test database: ${redactPassword(reason, adminUrl())}`);
  }
}

/**
 * A migrated database with every table empty and every identity at 1, that no other open lease
 * has. It reuses one this worker released, after `resetDatabase`; otherwise it clones the run's
 * template, which the api project's global setup provides.
 */
export async function leaseDatabase(): Promise<Lease> {
  // Before anything else, so a run without Postgres says why at once.
  adminUrl();
  let name = released.pop();
  let needsReset = name !== undefined;
  if (name === undefined) {
    const poolId = process.env.VITEST_POOL_ID ?? '0';
    name = `${inject('pgRunId')}_w${poolId}_${String(nextLease)}`;
    nextLease += 1;
    needsReset = !(await cloneTemplate(name));
  }
  const leased = name;
  const url = withDatabase(adminUrl(), leased);
  const handle = openPgDb(url, { max: 4 });
  if (needsReset) {
    try {
      await resetDatabase(handle.sql);
    } catch (error) {
      await handle.close();
      throw error;
    }
  }
  let releasing: Promise<void> | undefined;
  return {
    name: leased,
    url,
    handle,
    release: () => {
      releasing ??= handle.close().then(() => {
        released.push(leased);
      });
      return releasing;
    },
  };
}

const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;

/** The schema the harness's DB helpers make their triggers, functions and tables in. */
export const HARNESS_SCHEMA = 'harness';

/**
 * Empties every `public` table and restarts every identity, in one transaction, after dropping
 * the harness helpers' schema (and with it every trigger they put on audit_event). The audit
 * guard's TRUNCATE trigger is disabled only inside it, so a failure anywhere rolls back with the
 * trigger on. Test databases only: nothing outside `src/testing` may call it.
 */
export async function resetDatabase(sql: postgres.Sql): Promise<void> {
  await sql.begin(async (tx) => {
    await tx.unsafe(`drop schema if exists ${HARNESS_SCHEMA} cascade`);
    await tx`alter table audit_event disable trigger audit_event_no_truncate`;
    const tables = await tx<{ tablename: string }[]>`
      select tablename from pg_tables where schemaname = 'public' order by tablename`;
    const list = tables.map((row) => `public.${quoted(row.tablename)}`).join(', ');
    await tx.unsafe(`truncate table ${list} restart identity cascade`);
    await tx`alter table audit_event enable trigger audit_event_no_truncate`;
  });
}
