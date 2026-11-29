import postgres from 'postgres';
import type { TestProject } from 'vitest/node';
import { runPgMigrations } from '../../../db/pg/migrate';
import { checkPgServer, checkPgTestEnv, redactPassword } from './env';
import { testDatabasePrefix, withDatabase } from './scratch';

declare module 'vitest' {
  export interface ProvidedContext {
    /** `rampart_t_<epochSeconds>_<8 hex>`: every database this run makes starts with it. */
    pgRunId: string;
    /** The migrated database every lease is cloned from (`<pgRunId>_tpl`). */
    pgTemplate: string;
  }
}

/** A test database older than this is left from a crashed run, and the next run drops it. */
export const STALE_AFTER_MS = 6 * 60 * 60 * 1000;

/** `rampart_t_<epochSeconds>_<8 hex>`, then nothing or `_<suffix>`; group 1 is the epoch. */
const TEST_DATABASE = /^rampart_t_(\d+)_[0-9a-f]{8}(?:_[a-z0-9_]+)?$/;

/** The test databases in `names` made more than `STALE_AFTER_MS` before `now`, in order. */
export function staleTestDatabases(names: readonly string[], now: Date): string[] {
  const cutoffSeconds = (now.getTime() - STALE_AFTER_MS) / 1000;
  return names.filter((name) => {
    const epoch = TEST_DATABASE.exec(name)?.[1];
    return epoch !== undefined && Number(epoch) < cutoffSeconds;
  });
}

/** The databases in `names` that run `runId` made (`<runId>_<suffix>`), in order. */
export function runTestDatabases(names: readonly string[], runId: string): string[] {
  return names.filter((name) => name.startsWith(`${runId}_`) && TEST_DATABASE.test(name));
}

type Admin = postgres.Sql;

async function testDatabaseNames(admin: Admin): Promise<string[]> {
  const rows = await admin<{ datname: string }[]>`
    select datname from pg_database where datname like 'rampart\_t\_%' order by datname`;
  return rows.map((row) => row.datname);
}

async function dropAll(admin: Admin, names: readonly string[]): Promise<void> {
  // Every name matched TEST_DATABASE, so it needs no escaping beyond the quotes.
  for (const name of names) await admin.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
}

/** Runs `work` on a one-connection admin pool; errors never carry the URL's password. */
async function withAdmin<T>(url: string, work: (admin: Admin) => Promise<T>): Promise<T> {
  const admin = postgres(url, { max: 1, connect_timeout: 10, onnotice: () => undefined });
  try {
    return await work(admin);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    // No cause: it could carry the URL's password; the message carries the redacted reason.
    // eslint-disable-next-line preserve-caught-error
    throw new Error(`Postgres test setup: ${redactPassword(reason, url)}`);
  } finally {
    await admin.end({ timeout: 5 });
  }
}

/**
 * Global setup of the `@rampart/api` vitest project. Without TEST_DATABASE_URL it does nothing: the
 * `*.pg.test.ts` suites skip and every harness suite fails (CI refuses to run without it). With it,
 * the server must be reachable, Postgres 17+, and allow CREATE DATABASE. It then drops test
 * databases left from runs over 6 h old, makes this run's migrated template and provides
 * `pgRunId` and `pgTemplate`. Its teardown drops every database of this run.
 */
export default async function setup(
  project?: Pick<TestProject, 'provide'>,
): Promise<(() => Promise<void>) | undefined> {
  const url = checkPgTestEnv(process.env);
  if (url === null) return undefined;
  await checkPgServer(url);
  if (project === undefined) throw new Error('the Postgres global setup needs its vitest project');

  const runId = testDatabasePrefix();
  const template = `${runId}_tpl`;
  const teardown = () =>
    withAdmin(url, async (admin) => {
      await dropAll(admin, runTestDatabases(await testDatabaseNames(admin), runId));
    });
  try {
    await withAdmin(url, async (admin) => {
      await dropAll(admin, staleTestDatabases(await testDatabaseNames(admin), new Date()));
      await admin.unsafe(`CREATE DATABASE "${template}"`);
    });
    await runPgMigrations(withDatabase(url, template));
  } catch (error) {
    await teardown();
    throw error;
  }
  project.provide('pgRunId', runId);
  project.provide('pgTemplate', template);
  return teardown;
}
