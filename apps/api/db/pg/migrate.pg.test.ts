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

/**
 * The migrations the journal holds: 0000_baseline, 0001_audit_triggers, 0002_ops_settings and
 * 0003_cui_files.
 */
const MIGRATION_COUNT = 4;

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

/** A migrations folder holding the real migrations up to and including `lastTag`. */
function folderUpTo(lastTag: string): string {
  const folder = join(mkdtempSync(join(tmpdir(), 'rampart-pg-migrate-')), 'migrations');
  dirs.push(resolve(folder, '..'));
  mkdirSync(join(folder, 'meta'), { recursive: true });
  const journal = JSON.parse(
    readFileSync(join(MIGRATIONS, 'meta', '_journal.json'), 'utf8'),
  ) as Journal;
  const last = journal.entries.findIndex((entry) => entry.tag === lastTag);
  if (last < 0) throw new Error(`no migration ${lastTag}`);
  const entries = journal.entries.slice(0, last + 1);
  for (const { tag } of entries) {
    copyFileSync(join(MIGRATIONS, `${tag}.sql`), join(folder, `${tag}.sql`));
  }
  writeFileSync(join(folder, 'meta', '_journal.json'), JSON.stringify({ ...journal, entries }));
  return folder;
}

const KIND_CHECK = 'evidence_version_kind_check';
const AT = '2026-12-04T10:00:00.000Z';
const PLAIN_SHA = 'a'.repeat(64);
const CUI_SHA = 'b'.repeat(64);

/** A user, an assessment, a plain item `e-plain` and a CUI item `e-cui`, by raw SQL. */
const SEED_ROWS = `
  insert into "user" (id, email, display_name, role, password_hash)
    values ('u1', 'a@example.com', 'A', 'admin', 'x');
  insert into assessment (id, catalog_version) values ('a1', 'cat@1');
  insert into evidence_item (id, assessment_id, title, contains_cui, created_by, created_at,
    updated_by, updated_at)
    values ('e-plain', 'a1', 'Plain', false, 'u1', '${AT}', 'u1', '${AT}'),
      ('e-cui', 'a1', 'CUI', true, 'u1', '${AT}', 'u1', '${AT}');`;

/** One evidence_version row; each column a SQL literal, `null` included. */
interface VersionRow {
  evidence: string;
  version: number;
  cui: boolean;
  fileName: string;
  size: string;
  sha256: string;
  storageKey: string;
  location: string;
  note?: string;
}

const lit = (text: string) => `'${text}'`;
/** A plain file, as every version of an item not flagged CUI has always been. */
const PLAIN_FILE: VersionRow = {
  evidence: 'e-plain',
  version: 1,
  cui: false,
  fileName: lit('net.png'),
  size: '10',
  sha256: lit(PLAIN_SHA),
  storageKey: lit(PLAIN_SHA),
  location: 'null',
};
/** A reference: where a CUI item's file lives, as CUI items have held until 0003. */
const CUI_REFERENCE: VersionRow = {
  evidence: 'e-cui',
  version: 1,
  cui: true,
  fileName: 'null',
  size: 'null',
  sha256: 'null',
  storageKey: 'null',
  location: lit('Safe 3, drawer 2'),
};
/** A CUI file: the plaintext's name, size and hash, and the sealed bytes' storage key. */
const CUI_FILE: VersionRow = {
  evidence: 'e-cui',
  version: 2,
  cui: true,
  fileName: lit('drawing.pdf'),
  size: '1200',
  sha256: lit(CUI_SHA),
  storageKey: lit('c'.repeat(64)),
  location: 'null',
};

function insertVersion(row: VersionRow): string {
  return `insert into evidence_version (evidence_id, version, contains_cui, file_name, size,
    sha256, storage_key, reference_location, reference_note, created_by, created_at)
    values ('${row.evidence}', ${String(row.version)}, ${String(row.cui)}, ${row.fileName},
      ${row.size}, ${row.sha256}, ${row.storageKey}, ${row.location}, ${row.note ?? 'null'},
      'u1', '${AT}')`;
}

/** `ok`, or `check:<constraint>` for a CHECK refusal; anything else is thrown. */
async function outcome(url: string, text: string): Promise<string> {
  const sql = postgres(url, { max: 1, onnotice: () => undefined });
  try {
    await sql.begin(async (tx) => {
      await tx.unsafe(text);
      // Rolled back either way, so each case starts from the same rows.
      throw new Error('rollback');
    });
    return 'unreachable';
  } catch (error) {
    if (error instanceof Error && error.message === 'rollback') return 'ok';
    const pgError = error as postgres.PostgresError;
    if (pgError.code === '23514') return `check:${pgError.constraint_name ?? ''}`;
    throw error;
  } finally {
    await sql.end();
  }
}

/** The CHECK's text in 0000_baseline.sql, as the undo commands put it back. */
function baselineKindCheck(): string {
  const baseline = readFileSync(join(MIGRATIONS, '0000_baseline.sql'), 'utf8');
  const start = baseline.indexOf(`CONSTRAINT "${KIND_CHECK}" CHECK (`);
  if (start < 0) throw new Error('no kind check in the baseline');
  const open = baseline.indexOf('(', start);
  let depth = 0;
  for (let at = open; at < baseline.length; at += 1) {
    if (baseline[at] === '(') depth += 1;
    if (baseline[at] === ')') depth -= 1;
    if (depth === 0) return baseline.slice(open + 1, at);
  }
  throw new Error('the kind check never closes');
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
    expect(rows.map((row) => row.times)).toEqual(Array.from(rows, () => 1));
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

  it('0003 lets a CUI item hold a file version', { timeout: 60_000 }, async () => {
    const { url } = await scratchDb('cuifiles');
    // A database as 0002 left it, with a file and a reference: a CUI item can't hold a file.
    await runPgMigrations(url, { migrationsFolder: folderUpTo('0002_ops_settings') });
    await query(url, SEED_ROWS);
    await query(url, `${insertVersion(PLAIN_FILE)}; ${insertVersion(CUI_REFERENCE)}`);
    expect(await outcome(url, insertVersion(CUI_FILE))).toBe(`check:${KIND_CHECK}`);
    const rowsBefore = await query(url, 'select * from evidence_version order by 1, 2');

    await runPgMigrations(url);
    expect(await recorded(url)).toHaveLength(MIGRATION_COUNT);
    // The rows already there are untouched, and the check keeps its name.
    expect(await query(url, 'select * from evidence_version order by 1, 2')).toEqual(rowsBefore);
    const checks = await query<{ name: string }>(
      url,
      `select conname as name from pg_constraint
        where conrelid = 'public.evidence_version'::regclass and contype = 'c' order by 1`,
    );
    expect(checks.map((row) => row.name)).toEqual([KIND_CHECK, 'evidence_version_version_check']);

    // The three kinds: a file, a CUI file, a reference.
    expect(await outcome(url, insertVersion({ ...PLAIN_FILE, version: 2 }))).toBe('ok');
    expect(await outcome(url, insertVersion(CUI_FILE))).toBe('ok');
    expect(await outcome(url, insertVersion({ ...CUI_REFERENCE, version: 2 }))).toBe('ok');
    expect(
      await outcome(url, insertVersion({ ...CUI_REFERENCE, version: 2, note: lit('n') })),
    ).toBe('ok');

    const refused: [string, VersionRow][] = [
      // A CUI row with both a file and a reference.
      ['a CUI file with a location', { ...CUI_FILE, location: lit('Safe 3') }],
      ['a CUI file with a note', { ...CUI_FILE, note: lit('n') }],
      // A file row without its storage key, CUI or not.
      ['a CUI file without a storage key', { ...CUI_FILE, storageKey: 'null' }],
      ['a file without a storage key', { ...PLAIN_FILE, version: 2, storageKey: 'null' }],
      // A CUI file missing any other file column, or with a bad one.
      ['a CUI file without a size', { ...CUI_FILE, size: 'null' }],
      ['a CUI file of 0 bytes', { ...CUI_FILE, size: '0' }],
      ['a CUI file without a sha256', { ...CUI_FILE, sha256: 'null' }],
      ['a CUI file with a short sha256', { ...CUI_FILE, sha256: lit('b'.repeat(63)) }],
      ['a CUI file with an upper-case sha256', { ...CUI_FILE, sha256: lit('B'.repeat(64)) }],
      ['a CUI file without a name', { ...CUI_FILE, fileName: 'null' }],
      // Still refused, as before: a reference without a location, or on an item not flagged.
      ['a reference without a location', { ...CUI_REFERENCE, version: 2, location: 'null' }],
      ['a reference not flagged CUI', { ...CUI_REFERENCE, version: 2, cui: false }],
      ['a file with a location', { ...PLAIN_FILE, version: 2, location: lit('Safe 3') }],
    ];
    for (const [label, row] of refused) {
      expect(await outcome(url, insertVersion(row)), label).toBe(`check:${KIND_CHECK}`);
    }
  });

  it("the undo commands put 0002's check back", { timeout: 60_000 }, async () => {
    const { url } = await scratchDb('cuiundo');
    await runPgMigrations(url);
    await query(url, SEED_ROWS);
    await query(url, `${insertVersion(PLAIN_FILE)}; ${insertVersion(CUI_REFERENCE)}`);
    // The undo runs only while no CUI file is stored.
    expect(
      await query(
        url,
        'SELECT count(*)::int AS n FROM evidence_version WHERE contains_cui AND file_name IS NOT NULL;',
      ),
    ).toEqual([{ n: 0 }]);
    await query(
      url,
      `ALTER TABLE evidence_version DROP CONSTRAINT evidence_version_kind_check;
      ALTER TABLE evidence_version ADD CONSTRAINT evidence_version_kind_check CHECK (${baselineKindCheck()});
      DELETE FROM drizzle.__drizzle_migrations WHERE id = (SELECT max(id) FROM drizzle.__drizzle_migrations);`,
    );
    expect(await recorded(url)).toHaveLength(MIGRATION_COUNT - 1);
    expect(await outcome(url, insertVersion(CUI_FILE))).toBe(`check:${KIND_CHECK}`);
    expect(await outcome(url, insertVersion({ ...PLAIN_FILE, version: 2 }))).toBe('ok');

    // A later start migrates again, and CUI files are allowed once more.
    await runPgMigrations(url);
    expect(await recorded(url)).toHaveLength(MIGRATION_COUNT);
    expect(await outcome(url, insertVersion(CUI_FILE))).toBe('ok');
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
