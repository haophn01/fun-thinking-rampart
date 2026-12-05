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

/**
 * `rampart_t_<epochSeconds>_<8 hex>_<label>`: a role a test made (the provisioning suites' owner
 * and app roles); group 1 is the epoch.
 */
const TEST_ROLE = /^rampart_t_(\d+)_[0-9a-f]{8}_[a-z0-9_]+$/;

/** The test roles in `names` made more than `STALE_AFTER_MS` before `now`, in order. */
export function staleTestRoles(names: readonly string[], now: Date): string[] {
  const cutoffSeconds = (now.getTime() - STALE_AFTER_MS) / 1000;
  return names.filter((name) => {
    const epoch = TEST_ROLE.exec(name)?.[1];
    return epoch !== undefined && Number(epoch) < cutoffSeconds;
  });
}

/** What the stale sweep needs of the server. */
export interface SweepOps {
  databases(): Promise<string[]>;
  roles(): Promise<string[]>;
  dropDatabase(name: string): Promise<void>;
  dropRole(name: string): Promise<void>;
}

/** A role that still owns or holds something somewhere (2BP01) can't be dropped yet. */
function isStillUsed(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && (error as { code?: unknown }).code === '2BP01'
  );
}

/**
 * Drops what crashed runs left over 6 h ago: their databases first, then their roles, which a
 * database they own or are granted on would otherwise hold. A role something else still depends
 * on is left for a later run; any other failure is thrown.
 */
export async function sweepStaleTestObjects(ops: SweepOps, now: Date): Promise<void> {
  for (const name of staleTestDatabases(await ops.databases(), now)) await ops.dropDatabase(name);
  for (const name of staleTestRoles(await ops.roles(), now)) {
    try {
      await ops.dropRole(name);
    } catch (error) {
      if (!isStillUsed(error)) throw error;
    }
  }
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

/** The sweep's operations on the server behind `admin`. Every name it drops matched its pattern. */
function sweepOps(admin: Admin): SweepOps {
  return {
    databases: () => testDatabaseNames(admin),
    roles: async () =>
      (
        await admin<{ rolname: string }[]>`
          select rolname from pg_roles where rolname like 'rampart\_t\_%' order by rolname`
      ).map((row) => row.rolname),
    dropDatabase: async (name) => {
      await admin.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    },
    dropRole: async (name) => {
      await admin.unsafe(`DROP ROLE IF EXISTS "${name}"`);
    },
  };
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
 * databases left from runs over 6 h old, then their roles, makes this run's migrated template
 * and provides `pgRunId` and `pgTemplate`. Its teardown drops every database of this run.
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
      await sweepStaleTestObjects(sweepOps(admin), new Date());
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
