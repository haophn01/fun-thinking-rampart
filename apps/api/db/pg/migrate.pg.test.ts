import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { inspect } from 'node:util';
import { getTableName, is } from 'drizzle-orm';
import { SQLiteTable } from 'drizzle-orm/sqlite-core';
import postgres from 'postgres';
import { afterEach, describe, expect, it } from 'vitest';
import { pgTestUrl, describePg } from '../../src/testing/pg/env';
import { createScratchDatabase, type ScratchDatabase } from '../../src/testing/pg/scratch';
import * as sqliteSchema from '../schema';
import { MIGRATION_LOCK_KEY, runPgMigrations } from './migrate';

const MIGRATIONS = resolve(import.meta.dirname, 'migrations');

const SQLITE_TABLES = (Object.values(sqliteSchema) as unknown[])
  .filter((value): value is SQLiteTable => is(value, SQLiteTable))
  .map((table) => getTableName(table))
  .sort();

/** What the migrations make: every SQLite table, plus the one only Postgres has. */
const MIGRATED_TABLES = [...SQLITE_TABLES, 'ops_settings'].sort();

/** The migrations the journal holds: 0000_baseline, 0001_audit_triggers, 0002_ops_settings. */
const MIGRATION_COUNT = 3;

const scratches: ScratchDatabase[] = [];
const dirs: string[] = [];

afterEach(async () => {
  for (const scratch of scratches.splice(0)) await scratch.drop();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function scratchDb(label: string): Promise<ScratchDatabase> {
  const scratch = await createScratchDatabase(pgTestUrl() ?? '', label);
  scratches.push(scratch);
  return scratch;
}

/** Runs `query` on a fresh connection to `url`, then closes it. */
async function query<T extends postgres.MaybeRow>(url: string, text: string): Promise<T[]> {
  const sql = postgres(url, { max: 1, onnotice: () => undefined });
  try {
    return [...(await sql.unsafe<T[]>(text))];
  } finally {
    await sql.end();
  }
}

async function publicTables(url: string): Promise<string[]> {
  const rows = await query<{ name: string }>(
    url,
    "select tablename as name from pg_tables where schemaname = 'public' order by tablename",
  );
  return rows.map((row) => row.name);
}

async function recorded(url: string): Promise<{ hash: string; times: number }[]> {
  return query<{ hash: string; times: number }>(
    url,
    'select hash, count(*)::int as times from drizzle.__drizzle_migrations group by hash order by hash',
  );
}

interface Journal {
  entries: { tag: string }[];
}

/** A migrations folder: the real baseline, then a second migration that fails part way. */
function folderWithFailingSecond(): string {
  const folder = join(mkdtempSync(join(tmpdir(), 'rampart-pg-migrate-')), 'migrations');
  dirs.push(resolve(folder, '..'));
  mkdirSync(join(folder, 'meta'), { recursive: true });
  const journal = JSON.parse(
    readFileSync(join(MIGRATIONS, 'meta', '_journal.json'), 'utf8'),
  ) as Journal;
  const [baseline, second] = journal.entries;
  if (baseline === undefined || second === undefined) throw new Error('journal too short');
  copyFileSync(join(MIGRATIONS, `${baseline.tag}.sql`), join(folder, `${baseline.tag}.sql`));
  writeFileSync(
    join(folder, `${second.tag}.sql`),
    'CREATE TABLE "d1_probe" ("id" integer);--> statement-breakpoint\nSELECT 1 / 0;',
  );
  writeFileSync(
    join(folder, 'meta', '_journal.json'),
    JSON.stringify({ ...journal, entries: [baseline, second] }),
  );
  return folder;
}

describePg('runPgMigrations', () => {
  it('applies the baseline once', { timeout: 60_000 }, async () => {
    const { url } = await scratchDb('once');
    expect(await publicTables(url)).toEqual([]);
    await runPgMigrations(url);
    expect(SQLITE_TABLES).toHaveLength(25);
    expect(await publicTables(url)).toEqual(MIGRATED_TABLES);
    const extensions = await query<{ name: string }>(
      url,
      'select extname as name from pg_extension',
    );
    expect(extensions.map((row) => row.name)).toContain('citext');
    const [version] = await query<{ num: number }>(
      url,
      "select current_setting('server_version_num')::int as num",
    );
    expect(version?.num).toBeGreaterThanOrEqual(170000);
    const first = await recorded(url);
    expect(first).toHaveLength(MIGRATION_COUNT);

    await runPgMigrations(url);
    expect(await recorded(url)).toEqual(first);
    expect(await publicTables(url)).toEqual(MIGRATED_TABLES);
  });

  it('concurrent starts migrate once', { timeout: 60_000 }, async () => {
    const { url } = await scratchDb('concurrent');
    await expect(
      Promise.all([runPgMigrations(url), runPgMigrations(url), runPgMigrations(url)]),
    ).resolves.toEqual([undefined, undefined, undefined]);
    const rows = await recorded(url);
    expect(rows).toHaveLength(MIGRATION_COUNT);
    expect(rows.map((row) => row.times)).toEqual([1, 1, 1]);
    expect(await publicTables(url)).toEqual(MIGRATED_TABLES);
  });

  it('a failed migration rolls back and frees the lock', { timeout: 60_000 }, async () => {
    const { url } = await scratchDb('failing');
    // A session opened before the failing run, so it can't be helped by any later cleanup.
    const probe = postgres(url, { max: 1, onnotice: () => undefined });
    await probe`select 1`;
    const error: unknown = await runPgMigrations(url, {
      migrationsFolder: folderWithFailingSecond(),
    }).then(
      () => null,
      (caught: unknown) => caught,
    );
    // drizzle wraps the server's error; the cause is Postgres's own.
    expect(error).toBeInstanceOf(Error);
    expect(((error as Error).cause as Error | undefined)?.message).toBe('division by zero');
    // One transaction: the baseline's tables went with the failing migration's.
    expect(await publicTables(url)).toEqual([]);
    expect(await recorded(url)).toEqual([]);
    // The lock must be released in-session, before the migrator returns: a session that was
    // already open must win it on the first try, with no wait for server-side cleanup.
    try {
      const won = await probe`select pg_try_advisory_lock(${MIGRATION_LOCK_KEY}) as won`;
      expect(won).toEqual([{ won: true }]);
      await probe`select pg_advisory_unlock(${MIGRATION_LOCK_KEY})`;
    } finally {
      await probe.end({ timeout: 5 });
    }
    const locks = await query<{ held: number }>(
      url,
      `select count(*)::int as held from pg_locks where locktype = 'advisory'
        and objid = ${String(MIGRATION_LOCK_KEY)}
        and database = (select oid from pg_database where datname = current_database())`,
    );
    expect(locks).toEqual([{ held: 0 }]);

    await runPgMigrations(url);
    expect(await publicTables(url)).toEqual(MIGRATED_TABLES);
    expect(await recorded(url)).toHaveLength(MIGRATION_COUNT);
  });

  it(
    'connects only where the URL says, whatever the PG* variables say',
    { timeout: 60_000 },
    async () => {
      const { url } = await scratchDb('pgenv');
      // A shell profile or a host's environment naming somewhere else, and TLS the URL doesn't ask
      // for. postgres.js reads each for a part a raw URL leaves out.
      const elsewhere = {
        PGHOST: '192.0.2.1',
        PGPORT: '1',
        PGDATABASE: 'postgres',
        PGUSER: 'not_the_user',
        PGSSLMODE: 'require',
        PGSSLNEGOTIATION: 'direct',
        PGCHANNELBINDING: 'require',
        PGDEBUG: 'true',
      };
      const before = Object.keys(elsewhere).map((key) => [key, process.env[key]] as const);
      Object.assign(process.env, elsewhere);
      try {
        await runPgMigrations(url);
      } finally {
        for (const [key, value] of before) {
          if (value === undefined) Reflect.deleteProperty(process.env, key);
          else process.env[key] = value;
        }
      }
      expect(await publicTables(url)).toEqual(MIGRATED_TABLES);
      expect(await recorded(url)).toHaveLength(MIGRATION_COUNT);
    },
  );

  it('holds the lock while it migrates, so a second run waits', { timeout: 60_000 }, async () => {
    const { url } = await scratchDb('waits');
    const holder = postgres(url, { max: 1, onnotice: () => undefined });
    try {
      await holder`select pg_advisory_lock(${MIGRATION_LOCK_KEY})`;
      let done = false;
      const run = runPgMigrations(url).then(() => {
        done = true;
      });
      await new Promise((resolveWait) => setTimeout(resolveWait, 1_500));
      expect(done).toBe(false);
      expect(await publicTables(url)).toEqual([]);
      await holder`select pg_advisory_unlock(${MIGRATION_LOCK_KEY})`;
      await run;
      expect(done).toBe(true);
      expect(await publicTables(url)).toEqual(MIGRATED_TABLES);
    } finally {
      await holder.end();
    }
  });
});

describe('runPgMigrations without a server', () => {
  it('rejects without the password in its error', { timeout: 30_000 }, async () => {
    expect(MIGRATION_LOCK_KEY).toBe(0x52414d50);
    // nosemgrep: generic.secrets.security.detected-generic-secret — fake password of a closed port
    const url = 'postgres://rampart:s3cr3t-pw@127.0.0.1:5449/rampart';
    const error: unknown = await runPgMigrations(url).then(
      () => null,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(Error);
    expect(inspect(error, { depth: 10 })).not.toContain('s3cr3t');
  });
});
