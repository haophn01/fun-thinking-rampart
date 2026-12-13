import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
import { suiteTempDir } from '../../src/testing/temp-dir';

const tempDir = suiteTempDir();

const MIGRATIONS = resolve(import.meta.dirname, 'migrations');

const SQLITE_TABLES = (Object.values(sqliteSchema) as unknown[])
  .filter((value): value is SQLiteTable => is(value, SQLiteTable))
  .map((table) => getTableName(table))
  .sort();

/** What the migrations make: every SQLite table, plus the ones only Postgres has. */
const MIGRATED_TABLES = [
  ...SQLITE_TABLES,
  'ops_settings',
  'ssp_ai_draft',
  'file_scan',
  'refused_upload',
].sort();

/**
 * The migrations the journal holds: 0000_baseline, 0001_audit_triggers, 0002_ops_settings,
 * 0003_cui_files, 0004_ssp_ai_draft and 0005_virus_check.
 */
const MIGRATION_COUNT = 6;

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
  const folder = join(tempDir('pg-migrate'), 'migrations');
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
  const folder = join(tempDir('pg-migrate'), 'migrations');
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

/** A SQL string literal: quotes doubled, so `isn't` stays one string. */
const lit = (text: string) => `'${text.replaceAll("'", "''")}'`;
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

/**
 * `ok`, or the refusal: `check:<constraint>`, `unique:<constraint>`, `fk:<constraint>` or
 * `not-null:<column>`; anything else is thrown.
 */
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
    if (pgError.code === '23505') return `unique:${pgError.constraint_name ?? ''}`;
    if (pgError.code === '23503') return `fk:${pgError.constraint_name ?? ''}`;
    if (pgError.code === '23502') return `not-null:${pgError.column_name ?? ''}`;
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

/** One ssp_ai_draft row; each column a SQL literal, `null` included. */
interface DraftRow {
  id: string;
  assessment: string;
  requirement: string;
  state: string;
  runNow?: string;
  text: string;
  model: string;
  promptVersion: string;
  rubric: string;
  failure: string;
  queuedBy: string;
  startedAt: string;
  finishedAt: string;
  decidedAt: string;
  decidedBy: string;
}

/** A queued draft for 3.1.1 of `a1`, as `queueDrafts` stores one. */
const QUEUED: DraftRow = {
  id: lit('00000000-0000-4000-8000-000000000001'),
  assessment: lit('a1'),
  requirement: lit('3.1.1'),
  state: lit('queued'),
  text: 'null',
  model: 'null',
  promptVersion: 'null',
  rubric: 'null',
  failure: 'null',
  queuedBy: lit('u1'),
  startedAt: 'null',
  finishedAt: 'null',
  decidedAt: 'null',
  decidedBy: 'null',
};
const RUBRIC = lit('{"score":6,"pass":true}');
/** The same draft, drafted: text, model, prompt version and rubric. */
const DRAFTED: DraftRow = {
  ...QUEUED,
  state: lit('drafted'),
  text: lit('[a] Access is limited to authorized users.'),
  model: lit('qwen3:4b-instruct'),
  promptVersion: lit('ssp-draft-2'),
  rubric: RUBRIC,
  startedAt: lit(AT),
  finishedAt: lit(AT),
};
const ACCEPTED: DraftRow = {
  ...DRAFTED,
  state: lit('accepted'),
  decidedAt: lit(AT),
  decidedBy: lit('u1'),
};
const DISCARDED: DraftRow = { ...QUEUED, state: lit('discarded'), decidedAt: lit(AT) };
const FAILED: DraftRow = {
  ...QUEUED,
  state: lit('failed'),
  failure: lit("Ollama isn't running on this computer"),
  startedAt: lit(AT),
  finishedAt: lit(AT),
};
const RUNNING: DraftRow = { ...QUEUED, state: lit('running'), startedAt: lit(AT) };

function insertDraft(row: DraftRow): string {
  const runNow = row.runNow === undefined ? '' : ', run_now';
  const runNowValue = row.runNow === undefined ? '' : `, ${row.runNow}`;
  return `insert into ssp_ai_draft (id, assessment_id, requirement_id, state, draft_text, model,
    prompt_version, rubric, failure, queued_by, queued_at, started_at, finished_at, decided_at,
    decided_by${runNow})
    values (${row.id}, ${row.assessment}, ${row.requirement}, ${row.state}, ${row.text},
      ${row.model}, ${row.promptVersion}, ${row.rubric}, ${row.failure}, ${row.queuedBy}, '${AT}',
      ${row.startedAt}, ${row.finishedAt}, ${row.decidedAt}, ${row.decidedBy}${runNowValue})`;
}

/** A second row's id, so two rows can stand side by side. */
const SECOND = lit('00000000-0000-4000-8000-000000000002');

/** The D1 undo commands, as the sprint's "Undo commands" give them. */
const D1_UNDO = `DROP TABLE ssp_ai_draft;
DELETE FROM drizzle.__drizzle_migrations WHERE id = (SELECT max(id) FROM drizzle.__drizzle_migrations);
DELETE FROM ops_settings WHERE key = 'ai';`;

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
    // The commands undo the newest migration, so they run on a database 0003 was the last to
    // reach (later ones, 0005 then 0004, are undone first by their own commands).
    await runPgMigrations(url, { migrationsFolder: folderUpTo('0003_cui_files') });
    expect(await recorded(url)).toHaveLength(MIGRATION_COUNT - 2);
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
    expect(await recorded(url)).toHaveLength(MIGRATION_COUNT - 3);
    expect(await outcome(url, insertVersion(CUI_FILE))).toBe(`check:${KIND_CHECK}`);
    expect(await outcome(url, insertVersion({ ...PLAIN_FILE, version: 2 }))).toBe('ok');

    // A later start migrates again (0003, 0004, then 0005), and CUI files are allowed once more.
    await runPgMigrations(url);
    expect(await recorded(url)).toHaveLength(MIGRATION_COUNT);
    expect(await publicTables(url)).toEqual(MIGRATED_TABLES);
    expect(await outcome(url, insertVersion(CUI_FILE))).toBe('ok');
  });
});

describePg('0004', () => {
  it('0004 adds the AI draft store', { timeout: 60_000 }, async () => {
    const { url } = await scratchDb('aidrafts');
    // A database as 0003 left it, with a user and an assessment: no draft table yet.
    await runPgMigrations(url, { migrationsFolder: folderUpTo('0003_cui_files') });
    await query(url, SEED_ROWS);
    expect(await publicTables(url)).not.toContain('ssp_ai_draft');

    await runPgMigrations(url);
    expect(await recorded(url)).toHaveLength(MIGRATION_COUNT);
    expect(await publicTables(url)).toContain('ssp_ai_draft');
    // A second user and assessment, for decisions and a second assessment's drafts.
    await query(
      url,
      `insert into "user" (id, email, display_name, role, password_hash)
        values ('u2', 'b@example.com', 'B', 'contributor', 'x');
      insert into assessment (id, catalog_version) values ('a2', 'cat@1');`,
    );

    // Every state stores, with what it needs; run_now is false unless set.
    for (const row of [QUEUED, RUNNING, DRAFTED, ACCEPTED, DISCARDED, FAILED]) {
      expect(await outcome(url, insertDraft(row)), row.state).toBe('ok');
    }
    expect(await outcome(url, insertDraft({ ...QUEUED, runNow: 'true' }))).toBe('ok');
    expect(await outcome(url, insertDraft({ ...ACCEPTED, decidedBy: lit('u2') }))).toBe('ok');
    // A failed job may have started and finished, or not; an empty draft is still a draft.
    expect(await outcome(url, insertDraft({ ...FAILED, startedAt: 'null' }))).toBe('ok');
    expect(await outcome(url, insertDraft({ ...DRAFTED, text: lit('') }))).toBe('ok');
    // A discarded queued row, and a discarded draft that keeps its text.
    expect(
      await outcome(url, insertDraft({ ...DRAFTED, state: lit('discarded'), decidedAt: lit(AT) })),
    ).toBe('ok');
    await query(url, insertDraft(QUEUED));
    expect(await query(url, 'select run_now, state from ssp_ai_draft')).toEqual([
      { run_now: false, state: 'queued' },
    ]);
    await query(url, 'delete from ssp_ai_draft');

    const drafted = 'check:ssp_ai_draft_drafted_check';
    const decided = 'check:ssp_ai_draft_decided_check';
    const failed = 'check:ssp_ai_draft_failed_check';
    const nonEmpty = 'check:ssp_ai_draft_nonempty_check';
    const refused: [string, DraftRow, string][] = [
      [
        'a state outside the list',
        { ...QUEUED, state: lit('done') },
        'check:ssp_ai_draft_state_check',
      ],
      [
        'a state in another case',
        { ...QUEUED, state: lit('Queued') },
        'check:ssp_ai_draft_state_check',
      ],
      ['a drafted row without text', { ...DRAFTED, text: 'null' }, drafted],
      ['a drafted row without a model', { ...DRAFTED, model: 'null' }, drafted],
      ['a drafted row without a prompt version', { ...DRAFTED, promptVersion: 'null' }, drafted],
      ['a drafted row without its checks', { ...DRAFTED, rubric: 'null' }, drafted],
      ['an accepted row without text', { ...ACCEPTED, text: 'null' }, drafted],
      ['an accepted row without its checks', { ...ACCEPTED, rubric: 'null' }, drafted],
      ['an accepted row without decided_by', { ...ACCEPTED, decidedBy: 'null' }, decided],
      ['an accepted row without decided_at', { ...ACCEPTED, decidedAt: 'null' }, decided],
      ['a discarded row without decided_at', { ...DISCARDED, decidedAt: 'null' }, decided],
      ['a failed row without failure', { ...FAILED, failure: 'null' }, failed],
      ['a failed row with an empty failure', { ...FAILED, failure: lit('') }, nonEmpty],
      ['an empty model', { ...DRAFTED, model: lit('') }, nonEmpty],
      ['an empty prompt version', { ...DRAFTED, promptVersion: lit('') }, nonEmpty],
      ['no run_now', { ...QUEUED, runNow: 'null' }, 'not-null:run_now'],
      ['no queued_by', { ...QUEUED, queuedBy: 'null' }, 'not-null:queued_by'],
      ['no requirement', { ...QUEUED, requirement: 'null' }, 'not-null:requirement_id'],
      [
        'an unknown assessment',
        { ...QUEUED, assessment: lit('a9') },
        'fk:ssp_ai_draft_assessment_id_assessment_id_fk',
      ],
      [
        'an unknown queuer',
        { ...QUEUED, queuedBy: lit('u9') },
        'fk:ssp_ai_draft_queued_by_user_id_fk',
      ],
      [
        'an unknown decider',
        { ...ACCEPTED, decidedBy: lit('u9') },
        'fk:ssp_ai_draft_decided_by_user_id_fk',
      ],
    ];
    for (const [label, row, expected] of refused) {
      expect(await outcome(url, insertDraft(row)), label).toBe(expected);
    }

    // One open draft per requirement: queued, running and drafted are open.
    const open = 'unique:ssp_ai_draft_open_unique';
    await query(url, insertDraft(QUEUED));
    for (const second of [QUEUED, RUNNING, DRAFTED]) {
      expect(await outcome(url, insertDraft({ ...second, id: SECOND })), second.state).toBe(open);
    }
    // Closed rows sit beside the open one, and another requirement or assessment is its own.
    for (const second of [ACCEPTED, DISCARDED, FAILED]) {
      expect(await outcome(url, insertDraft({ ...second, id: SECOND })), second.state).toBe('ok');
    }
    expect(
      await outcome(url, insertDraft({ ...QUEUED, id: SECOND, requirement: lit('3.1.2') })),
    ).toBe('ok');
    expect(await outcome(url, insertDraft({ ...QUEUED, id: SECOND, assessment: lit('a2') }))).toBe(
      'ok',
    );
    // Moving the open row on to drafted keeps it the open one.
    await query(
      url,
      `update ssp_ai_draft set state = 'drafted', draft_text = 't', model = 'm',
        prompt_version = 'p', rubric = ${RUBRIC}, finished_at = '${AT}'`,
    );
    expect(await outcome(url, insertDraft({ ...QUEUED, id: SECOND }))).toBe(open);
    // Once discarded, a new draft may be queued.
    await query(url, `update ssp_ai_draft set state = 'discarded', decided_at = '${AT}'`);
    expect(await outcome(url, insertDraft({ ...QUEUED, id: SECOND }))).toBe('ok');

    // Exactly the contract's columns, checks and index.
    const columns = await query<{
      name: string;
      type: string;
      nullable: string;
      fallback: string | null;
    }>(
      url,
      `select column_name as name, data_type as type, is_nullable as nullable,
          column_default as fallback
        from information_schema.columns
        where table_schema = 'public' and table_name = 'ssp_ai_draft' order by ordinal_position`,
    );
    expect(
      columns.map((c) => `${c.name} ${c.type} ${c.nullable === 'YES' ? 'null' : 'not null'}`),
    ).toEqual([
      'id text not null',
      'assessment_id text not null',
      'requirement_id text not null',
      'state text not null',
      'run_now boolean not null',
      'draft_text text null',
      'model text null',
      'prompt_version text null',
      'rubric text null',
      'failure text null',
      'queued_by text not null',
      'queued_at text not null',
      'started_at text null',
      'finished_at text null',
      'decided_at text null',
      'decided_by text null',
    ]);
    expect(columns.find((c) => c.name === 'run_now')?.fallback).toBe('false');
    const constraints = await query<{ name: string; kind: string }>(
      url,
      `select conname as name, contype as kind from pg_constraint
        where conrelid = 'public.ssp_ai_draft'::regclass and contype in ('p', 'f', 'c')
        order by 1`,
    );
    expect(constraints).toEqual([
      { name: 'ssp_ai_draft_assessment_id_assessment_id_fk', kind: 'f' },
      { name: 'ssp_ai_draft_decided_by_user_id_fk', kind: 'f' },
      { name: 'ssp_ai_draft_decided_check', kind: 'c' },
      { name: 'ssp_ai_draft_drafted_check', kind: 'c' },
      { name: 'ssp_ai_draft_failed_check', kind: 'c' },
      { name: 'ssp_ai_draft_nonempty_check', kind: 'c' },
      { name: 'ssp_ai_draft_pkey', kind: 'p' },
      { name: 'ssp_ai_draft_queued_by_user_id_fk', kind: 'f' },
      { name: 'ssp_ai_draft_state_check', kind: 'c' },
    ]);
    const indexes = await query<{ name: string; definition: string }>(
      url,
      `select indexname as name, indexdef as definition from pg_indexes
        where schemaname = 'public' and tablename = 'ssp_ai_draft' order by 1`,
    );
    expect(indexes.map((index) => index.name)).toEqual([
      'ssp_ai_draft_open_unique',
      'ssp_ai_draft_pkey',
    ]);
    // No trigger: the store's functions guard each move.
    expect(
      await query(
        url,
        `select tgname from pg_trigger where tgrelid = 'public.ssp_ai_draft'::regclass
          and not tgisinternal`,
      ),
    ).toEqual([]);
  });

  it('the D1 undo commands take the draft store away', { timeout: 60_000 }, async () => {
    const { url } = await scratchDb('aiundo');
    // The commands undo the newest migration, so they run on a database 0004 was the last to
    // reach (a later one, 0005, is undone first by its own commands).
    await runPgMigrations(url, { migrationsFolder: folderUpTo('0004_ssp_ai_draft') });
    expect(await recorded(url)).toHaveLength(MIGRATION_COUNT - 1);
    await query(url, SEED_ROWS);
    await query(url, insertDraft(DRAFTED));
    await query(
      url,
      `insert into ops_settings (key, value, updated_by, updated_at)
        values ('ai', '{}', 'u1', '${AT}'), ('helper', 'null', 'u1', '${AT}')`,
    );

    await query(url, D1_UNDO);
    expect(await publicTables(url)).not.toContain('ssp_ai_draft');
    expect(await recorded(url)).toHaveLength(MIGRATION_COUNT - 2);
    expect(await query(url, 'select key from ops_settings order by key')).toEqual([
      { key: 'helper' },
    ]);

    // A later start migrates again, to an empty draft store.
    await runPgMigrations(url);
    expect(await recorded(url)).toHaveLength(MIGRATION_COUNT);
    expect(await publicTables(url)).toEqual(MIGRATED_TABLES);
    expect(await query(url, 'select count(*)::int as n from ssp_ai_draft')).toEqual([{ n: 0 }]);
  });
});

/** One file_scan row; each column a SQL literal, `null` included. */
interface ScanRow {
  sha256: string;
  state: string;
  antivirus: string;
  threat: string;
  checkedAt: string;
}

const CLEAN_SCAN: ScanRow = {
  sha256: lit(PLAIN_SHA),
  state: lit('clean'),
  antivirus: lit('Norton 360'),
  threat: 'null',
  checkedAt: lit(AT),
};
const THREAT_SCAN: ScanRow = {
  ...CLEAN_SCAN,
  state: lit('threat'),
  antivirus: lit('Windows Security'),
  threat: lit('Malware found'),
};
const NOT_CHECKED_SCAN: ScanRow = { ...CLEAN_SCAN, state: lit('not_checked'), antivirus: 'null' };

function insertScan(row: ScanRow): string {
  return `insert into file_scan (sha256, state, antivirus, threat, checked_at)
    values (${row.sha256}, ${row.state}, ${row.antivirus}, ${row.threat}, ${row.checkedAt})`;
}

/** One refused_upload row; each column a SQL literal, `null` included. */
interface RefusedRow {
  id: string;
  fileName: string;
  sha256: string;
  size: string;
  threat: string;
  antivirus: string;
  place: string;
  itemId: string;
  uploadedBy: string;
  reviewedBy: string;
  reviewedAt: string;
}

const REFUSED: RefusedRow = {
  id: lit('00000000-0000-4000-8000-000000000011'),
  fileName: lit('invoice.pdf'),
  sha256: lit(PLAIN_SHA),
  size: '2048',
  threat: lit('Malware found'),
  antivirus: lit('Norton 360'),
  place: lit('evidence'),
  itemId: lit('e-plain'),
  uploadedBy: lit('u1'),
  reviewedBy: 'null',
  reviewedAt: 'null',
};
const REVIEWED: RefusedRow = { ...REFUSED, reviewedBy: lit('u1'), reviewedAt: lit(AT) };

function insertRefused(row: RefusedRow): string {
  return `insert into refused_upload (id, file_name, sha256, size, threat, antivirus, place,
    item_id, uploaded_by, uploaded_at, reviewed_by, reviewed_at)
    values (${row.id}, ${row.fileName}, ${row.sha256}, ${row.size}, ${row.threat},
      ${row.antivirus}, ${row.place}, ${row.itemId}, ${row.uploadedBy}, '${AT}',
      ${row.reviewedBy}, ${row.reviewedAt})`;
}

/** The scan sprint's D1 undo commands, as its "Undo commands" give them. */
const SCAN_D1_UNDO = `DROP TABLE refused_upload;
DROP TABLE file_scan;
DELETE FROM drizzle.__drizzle_migrations WHERE id = (SELECT max(id) FROM drizzle.__drizzle_migrations);
DELETE FROM ops_settings WHERE key IN ('virusCheck', 'fileCheck');`;

describePg('0005', () => {
  it('0005 adds the virus check store', { timeout: 60_000 }, async () => {
    const { url } = await scratchDb('viruscheck');
    // A database as 0004 left it, with a user, an assessment and a stored file.
    await runPgMigrations(url, { migrationsFolder: folderUpTo('0004_ssp_ai_draft') });
    await query(url, SEED_ROWS);
    await query(url, insertVersion(PLAIN_FILE));
    expect(await publicTables(url)).not.toContain('file_scan');
    expect(await publicTables(url)).not.toContain('refused_upload');

    await runPgMigrations(url);
    expect(await recorded(url)).toHaveLength(MIGRATION_COUNT);
    expect(await publicTables(url)).toEqual(MIGRATED_TABLES);
    // Nothing already there changed: the stored file is still there, and has no record yet.
    expect(await query(url, 'select count(*)::int as n from evidence_version')).toEqual([{ n: 1 }]);
    expect(await query(url, 'select count(*)::int as n from file_scan')).toEqual([{ n: 0 }]);
    await query(
      url,
      `insert into "user" (id, email, display_name, role, password_hash)
        values ('u2', 'b@example.com', 'B', 'contributor', 'x')`,
    );

    // file_scan: each state stores with what it needs.
    for (const row of [CLEAN_SCAN, THREAT_SCAN, NOT_CHECKED_SCAN]) {
      expect(await outcome(url, insertScan(row)), row.state).toBe('ok');
    }
    // A clean answer from an antivirus with no name, and a not-checked one that names one.
    expect(await outcome(url, insertScan({ ...CLEAN_SCAN, antivirus: 'null' }))).toBe('ok');
    expect(
      await outcome(url, insertScan({ ...NOT_CHECKED_SCAN, antivirus: lit('Norton 360') })),
    ).toBe('ok');
    const sha = 'check:file_scan_sha256_check';
    const threat = 'check:file_scan_threat_check';
    const scanRefused: [string, ScanRow, string][] = [
      [
        'a state outside the list',
        { ...CLEAN_SCAN, state: lit('infected') },
        'check:file_scan_state_check',
      ],
      [
        'a state in another case',
        { ...CLEAN_SCAN, state: lit('Clean') },
        'check:file_scan_state_check',
      ],
      ['a threat row without a threat', { ...THREAT_SCAN, threat: 'null' }, threat],
      ['a threat row with an empty threat', { ...THREAT_SCAN, threat: lit('') }, threat],
      ['a clean row with a threat', { ...CLEAN_SCAN, threat: lit('Malware found') }, threat],
      ['a not-checked row with a threat', { ...NOT_CHECKED_SCAN, threat: lit('x') }, threat],
      ['an upper-case sha256', { ...CLEAN_SCAN, sha256: lit('A'.repeat(64)) }, sha],
      ['a short sha256', { ...CLEAN_SCAN, sha256: lit('a'.repeat(63)) }, sha],
      ['a long sha256', { ...CLEAN_SCAN, sha256: lit('a'.repeat(65)) }, sha],
      ['a sha256 that is not hex', { ...CLEAN_SCAN, sha256: lit(`${'a'.repeat(63)}g`) }, sha],
      ['no state', { ...CLEAN_SCAN, state: 'null' }, 'not-null:state'],
      ['no time', { ...CLEAN_SCAN, checkedAt: 'null' }, 'not-null:checked_at'],
      ['no sha256', { ...CLEAN_SCAN, sha256: 'null' }, 'not-null:sha256'],
    ];
    for (const [label, row, expected] of scanRefused) {
      expect(await outcome(url, insertScan(row)), label).toBe(expected);
    }
    // One record per file.
    await query(url, insertScan(CLEAN_SCAN));
    expect(await outcome(url, insertScan(THREAT_SCAN))).toBe('unique:file_scan_pkey');
    await query(url, 'delete from file_scan');

    // refused_upload: a new refusal, a reviewed one, one with no antivirus name, and a policy's.
    for (const row of [
      REFUSED,
      REVIEWED,
      { ...REFUSED, antivirus: 'null' },
      { ...REFUSED, place: lit('policy'), itemId: lit('p1') },
      { ...REFUSED, size: '1' },
    ]) {
      expect(await outcome(url, insertRefused(row)), row.place).toBe('ok');
    }
    const reviewed = 'check:refused_upload_reviewed_check';
    const refusedRefused: [string, RefusedRow, string][] = [
      ['a size of 0', { ...REFUSED, size: '0' }, 'check:refused_upload_size_check'],
      ['a negative size', { ...REFUSED, size: '-1' }, 'check:refused_upload_size_check'],
      ['an empty threat', { ...REFUSED, threat: lit('') }, 'check:refused_upload_threat_check'],
      ['no threat', { ...REFUSED, threat: 'null' }, 'not-null:threat'],
      [
        'an upper-case sha256',
        { ...REFUSED, sha256: lit('A'.repeat(64)) },
        'check:refused_upload_sha256_check',
      ],
      [
        'a short sha256',
        { ...REFUSED, sha256: lit('a'.repeat(63)) },
        'check:refused_upload_sha256_check',
      ],
      ['an unknown place', { ...REFUSED, place: lit('ssp') }, 'check:refused_upload_place_check'],
      [
        'a place in another case',
        { ...REFUSED, place: lit('Evidence') },
        'check:refused_upload_place_check',
      ],
      ['reviewed_at without reviewed_by', { ...REFUSED, reviewedAt: lit(AT) }, reviewed],
      ['reviewed_by without reviewed_at', { ...REFUSED, reviewedBy: lit('u1') }, reviewed],
      ['no file name', { ...REFUSED, fileName: 'null' }, 'not-null:file_name'],
      ['no item', { ...REFUSED, itemId: 'null' }, 'not-null:item_id'],
      ['no place', { ...REFUSED, place: 'null' }, 'not-null:place'],
      ['no uploader', { ...REFUSED, uploadedBy: 'null' }, 'not-null:uploaded_by'],
      [
        'an unknown uploader',
        { ...REFUSED, uploadedBy: lit('u9') },
        'fk:refused_upload_uploaded_by_user_id_fk',
      ],
      [
        'an unknown reviewer',
        { ...REVIEWED, reviewedBy: lit('u9') },
        'fk:refused_upload_reviewed_by_user_id_fk',
      ],
    ];
    for (const [label, row, expected] of refusedRefused) {
      expect(await outcome(url, insertRefused(row)), label).toBe(expected);
    }
    // The id is a UUID: anything else is refused before it is stored.
    await expect(query(url, insertRefused({ ...REFUSED, id: lit('r1') }))).rejects.toMatchObject({
      code: '22P02',
    });

    // Exactly the contract's columns and constraints, and no trigger.
    const columnsOf = async (table: string) =>
      (
        await query<{ name: string; type: string; nullable: string }>(
          url,
          `select column_name as name, data_type as type, is_nullable as nullable
            from information_schema.columns
            where table_schema = 'public' and table_name = '${table}' order by ordinal_position`,
        )
      ).map((c) => `${c.name} ${c.type} ${c.nullable === 'YES' ? 'null' : 'not null'}`);
    expect(await columnsOf('file_scan')).toEqual([
      'sha256 text not null',
      'state text not null',
      'antivirus text null',
      'threat text null',
      'checked_at text not null',
    ]);
    expect(await columnsOf('refused_upload')).toEqual([
      'id uuid not null',
      'file_name text not null',
      'sha256 text not null',
      'size integer not null',
      'threat text not null',
      'antivirus text null',
      'place text not null',
      'item_id text not null',
      'uploaded_by text not null',
      'uploaded_at text not null',
      'reviewed_by text null',
      'reviewed_at text null',
    ]);
    const constraints = await query<{ name: string; kind: string }>(
      url,
      `select conname as name, contype as kind from pg_constraint
        where conrelid in ('public.file_scan'::regclass, 'public.refused_upload'::regclass)
          and contype in ('p', 'f', 'c', 'u')
        order by 1`,
    );
    expect(constraints).toEqual([
      { name: 'file_scan_pkey', kind: 'p' },
      { name: 'file_scan_sha256_check', kind: 'c' },
      { name: 'file_scan_state_check', kind: 'c' },
      { name: 'file_scan_threat_check', kind: 'c' },
      { name: 'refused_upload_pkey', kind: 'p' },
      { name: 'refused_upload_place_check', kind: 'c' },
      { name: 'refused_upload_reviewed_by_user_id_fk', kind: 'f' },
      { name: 'refused_upload_reviewed_check', kind: 'c' },
      { name: 'refused_upload_sha256_check', kind: 'c' },
      { name: 'refused_upload_size_check', kind: 'c' },
      { name: 'refused_upload_threat_check', kind: 'c' },
      { name: 'refused_upload_uploaded_by_user_id_fk', kind: 'f' },
    ]);
    expect(
      await query(
        url,
        `select tgname from pg_trigger
          where tgrelid in ('public.file_scan'::regclass, 'public.refused_upload'::regclass)
          and not tgisinternal`,
      ),
    ).toEqual([]);
  });

  it('the scan D1 undo commands take the virus check store away', { timeout: 60_000 }, async () => {
    const { url } = await scratchDb('virusundo');
    await runPgMigrations(url);
    await query(url, SEED_ROWS);
    await query(url, `${insertScan(THREAT_SCAN)}; ${insertRefused(REVIEWED)}`);
    await query(
      url,
      `insert into ops_settings (key, value, updated_by, updated_at)
        values ('virusCheck', '{}', 'u1', '${AT}'), ('fileCheck', '{}', 'u1', '${AT}'),
          ('helper', 'null', 'u1', '${AT}')`,
    );
    await query(
      url,
      `insert into audit_event (at, actor_user_id, action, entity_type, entity_id)
        values ('${AT}', 'u1', 'upload.threat_refused', 'refused_upload',
          '00000000-0000-4000-8000-000000000011')`,
    );

    await query(url, SCAN_D1_UNDO);
    expect(await publicTables(url)).not.toContain('file_scan');
    expect(await publicTables(url)).not.toContain('refused_upload');
    expect(await recorded(url)).toHaveLength(MIGRATION_COUNT - 1);
    expect(await query(url, 'select key from ops_settings order by key')).toEqual([
      { key: 'helper' },
    ]);
    // Audit events stay: the chain keeps them.
    expect(
      await query(
        url,
        "select count(*)::int as n from audit_event where entity_type = 'refused_upload'",
      ),
    ).toEqual([{ n: 1 }]);
    // Everything 0004 made is still there.
    expect(await publicTables(url)).toContain('ssp_ai_draft');

    // A later start migrates again, to an empty store.
    await runPgMigrations(url);
    expect(await recorded(url)).toHaveLength(MIGRATION_COUNT);
    expect(await publicTables(url)).toEqual(MIGRATED_TABLES);
    expect(await query(url, 'select count(*)::int as n from file_scan')).toEqual([{ n: 0 }]);
    expect(await query(url, 'select count(*)::int as n from refused_upload')).toEqual([{ n: 0 }]);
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
