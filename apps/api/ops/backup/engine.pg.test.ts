import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { delimiter, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import postgres from 'postgres';
import { afterEach, describe, expect, it } from 'vitest';
import {
  bannedWordsIn,
  engineResultSchemas,
  engineStateSchema,
  stagedRestoreSchema,
  type EngineState,
} from '../../src/contract';
import { openPgDb } from '../../db/pg/client';
import { runPgMigrations } from '../../db/pg/migrate';
import { ensureBackupRole } from '../../db/pg/roles';
import { recordAudit } from '../../src/audit/record';
import { writeTx } from '../../src/db';
import * as tables from '../../src/db/tables';
import { pgTestUrl } from '../../src/testing/pg/env';
import { testDatabasePrefix, withDatabase } from '../../src/testing/pg/scratch';
import { runEngine, type EngineContext, type EngineOutcome } from './engine';
import { takeEngineLock, watchParent } from './engine-lock';
import {
  BACKUP_FILE_NAME,
  backupBytes,
  backupFileName,
  confirmSheet,
  deriveSlotKey,
  formatBackupPassword,
  newBackupLock,
  openBackup,
  readBackupHeader,
  readLockFile,
  startSheet,
  writeBackupFile,
  writeLockFile,
  type BackupLock,
  type BackupManifest,
  type SlotKey,
} from './index';
import { suiteTempDir } from '../../src/testing/temp-dir';

const newTempDir = suiteTempDir();

// The backup engine's commands against a real Postgres (TEST_DATABASE_URL) with real pg_dump and
// pg_restore, 17 or newer: RAMPART_PG_BIN, the assembled folder's (RAMPART_PACKAGE_DIR), the
// fetched cache (`node installer/fetch.ts`), or one on PATH. Each test makes its own install: a
// migrated database with a backup role from Q2's `ensureBackupRole` (pg_read_all_data and
// CREATEDB, never a superuser), a data folder and a backup place in a temp folder. The engine
// signs in as that role through RAMPART_BACKUP_DATABASE_URL, as tests and source runs do.

const REPO = fileURLToPath(new URL('../../../../', import.meta.url));
const EXE = process.platform === 'win32' ? '.exe' : '';

/** A folder holding pg_dump and pg_restore 17 or newer, or null. */
function findPgBin(env: NodeJS.ProcessEnv = process.env): string | null {
  const candidates = [
    env.RAMPART_PG_BIN,
    env.RAMPART_PACKAGE_DIR === undefined
      ? undefined
      : join(env.RAMPART_PACKAGE_DIR, 'pgsql', 'bin'),
    join(REPO, 'installer', '.cache', 'postgres', 'pgsql', 'bin'),
    ...(env.PATH ?? '').split(delimiter),
  ];
  for (const dir of candidates) {
    if (dir === undefined || dir === '') continue;
    const dump = join(dir, `pg_dump${EXE}`);
    if (!existsSync(dump) || !existsSync(join(dir, `pg_restore${EXE}`))) continue;
    const version = spawnSync(dump, ['--version'], { encoding: 'utf8', timeout: 30_000 });
    if (Number(/(\d+)/.exec(version.stdout)?.[1] ?? 0) >= 17) return dir;
  }
  return null;
}

/** Whether the suite runs here: it runs, it skips (saying why in its name), or it fails. */
type EnginePlan = { run: true } | { run: false; skip: string } | { run: false; fail: string };

/**
 * The plan for `env`, given the test database's URL and the pg tools found (or null). Without
 * either the suite skips and says which, except that CI's Windows runner, which sets up Postgres 17
 * on PATH, must run it: as `describePg`'s CI rule does for TEST_DATABASE_URL, a missing pg_dump 17
 * fails there. CI's ubuntu runner has only the OS's older pg_dump, so there it skips.
 */
function enginePlan(env: NodeJS.ProcessEnv, url: string | null, bin: string | null): EnginePlan {
  if (url === null) return { run: false, skip: 'TEST_DATABASE_URL is not set' };
  if (bin !== null) return { run: true };
  if (env.CI === 'true' && env.RUNNER_OS === 'Windows') {
    return {
      run: false,
      fail:
        "CI's Windows runner has no pg_dump 17 (looked in RAMPART_PG_BIN, RAMPART_PACKAGE_DIR, " +
        "installer/.cache and PATH): the backup engine's Postgres suite must run there",
    };
  }
  return { run: false, skip: 'no pg_dump 17; set RAMPART_PG_BIN' };
}

const adminUrl = pgTestUrl();
const pgBin = adminUrl === null ? null : findPgBin();
const plan = enginePlan(process.env, adminUrl, pgBin);
const describeEngine = describe.skipIf(!plan.run);
const skipReason = 'skip' in plan ? ` (skipped: ${plan.skip})` : '';

if ('fail' in plan) {
  // Not a skip that would read as a pass: the suite fails, saying why.
  describe('the backup engine', () => {
    it('finds pg_dump and pg_restore 17', () => {
      expect.fail(plan.fail);
    });
  });
}

describe('where the engine suite runs', () => {
  const URL_SET = 'postgres://u@127.0.0.1:1/x';
  const WINDOWS_CI = { CI: 'true', RUNNER_OS: 'Windows' };
  it("fails on CI's Windows runner without pg_dump 17, and skips elsewhere", () => {
    // CI's Windows runner has Postgres 17 on PATH: not finding its tools there is a failure.
    const windows = enginePlan(WINDOWS_CI, URL_SET, null);
    expect('fail' in windows ? windows.fail : `not a failure: ${JSON.stringify(windows)}`).toMatch(
      /^CI's Windows runner has no pg_dump 17/,
    );
    // CI's ubuntu runner has only the OS's older pg_dump, and a dev PC may have none: skip, saying why.
    expect(enginePlan({ CI: 'true', RUNNER_OS: 'Linux' }, URL_SET, null)).toEqual({
      run: false,
      skip: 'no pg_dump 17; set RAMPART_PG_BIN',
    });
    expect(enginePlan({}, URL_SET, null)).toEqual({
      run: false,
      skip: 'no pg_dump 17; set RAMPART_PG_BIN',
    });
    expect(enginePlan({ RUNNER_OS: 'Windows' }, URL_SET, null)).toMatchObject({ run: false });
    expect(enginePlan({ RUNNER_OS: 'Windows' }, URL_SET, null)).not.toHaveProperty('fail');
    // No database is the global setup's to refuse in CI; here it only skips.
    expect(enginePlan(WINDOWS_CI, null, null)).toEqual({
      run: false,
      skip: 'TEST_DATABASE_URL is not set',
    });
    // With both, it runs everywhere.
    expect(enginePlan(WINDOWS_CI, URL_SET, 'C:\\pg\\bin')).toEqual({ run: true });
    expect(enginePlan({}, URL_SET, '/usr/lib/postgresql/17/bin')).toEqual({ run: true });
  });
});

/** How many migrations this build has: the journal's entries, so a new migration needs no edit. */
const MIGRATIONS = (
  JSON.parse(
    readFileSync(new URL('../../db/pg/migrations/meta/_journal.json', import.meta.url), 'utf8'),
  ) as { entries: unknown[] }
).entries.length;

const MASTER_HEX = createHash('sha256').update('e2 test master key').digest('hex');
const MASTER = Buffer.from(MASTER_HEX, 'hex');
const BACKUP_PASSWORD = 'E2TESTPASSWRD0123456789ABCDEFGHJ'; // gitleaks:allow (made up for the tests)
const WORDS = ['wizard', 'oxygen', 'unwrapped', 'tulip', 'jockey', 'yo-yo'];
/** Low scrypt cost for the tests' own keys; the product's is 2^17. */
const COST = { N: 2 ** 14 } as const;
/** Text in a row, in a stored file and in the key that must never be readable in a backup. */
const ROW_TEXT = 'e2-row-text-only-in-the-database-7731';
const FILE_TEXT = 'e2-file-bytes-only-in-a-stored-file-7731';

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
}, 120_000);

function tempDir(label: string): string {
  const dir = newTempDir(`e2-${label}`);
  cleanups.push(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function adminSql(database = 'postgres'): postgres.Sql {
  const sql = postgres(withDatabase(adminUrl ?? '', database), {
    max: 1,
    connect_timeout: 10,
    onnotice: () => undefined,
  });
  cleanups.push(() => sql.end({ timeout: 5 }));
  return sql;
}

function asRole(url: string, user: string, pass: string, database: string): string {
  const parsed = new URL(withDatabase(url, database));
  parsed.username = user;
  parsed.password = pass;
  return parsed.toString();
}

function sha256(bytes: Uint8Array | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}

interface Install {
  dataDir: string;
  place: string;
  database: string;
  role: string;
  rolePassword: string;
  /** The admin's URL on the install's database. */
  adminDbUrl: string;
  backupUrl: string;
  lock: BackupLock;
  /** The stored files, by SHA-256. */
  files: Map<string, Buffer>;
  ctx: EngineContext;
}

interface InstallOptions {
  place?: boolean;
  sheet?: boolean;
}

async function withSheet(base: BackupLock): Promise<BackupLock> {
  const started = await startSheet(base, MASTER, WORDS, { cost: COST });
  const [a, b] = started.confirm;
  const confirmed = confirmSheet(started.lock, MASTER, started.sheetId, {
    [String(a)]: WORDS[a - 1] ?? '',
    [String(b)]: WORDS[b - 1] ?? '',
  });
  if (!confirmed.ok) throw new Error('could not confirm the test sheet');
  return confirmed.lock;
}

/**
 * An install: a migrated database with rows, audit events, two stored files and the backup role;
 * a data folder with install.json, the key, the lock (with its sheet) and the files; and a backup
 * place saved in `ops_settings`.
 */
async function makeInstall(label: string, options: InstallOptions = {}): Promise<Install> {
  const prefix = testDatabasePrefix();
  const database = `${prefix}_${label}`;
  const role = `${prefix}_backup`;
  const rolePassword = randomBytes(20).toString('hex');
  const admin = adminSql();
  await admin.unsafe(`CREATE DATABASE "${database}"`);
  cleanups.push(async () => {
    const drop = postgres(adminUrl ?? '', { max: 1, onnotice: () => undefined });
    try {
      const owned = await drop<{ datname: string }[]>`
        select datname from pg_database where pg_get_userbyid(datdba) = ${role}`;
      for (const { datname } of owned) {
        await drop.unsafe(`DROP DATABASE IF EXISTS "${datname}" WITH (FORCE)`);
      }
      await drop.unsafe(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
      await drop.unsafe(`DROP ROLE IF EXISTS "${role}"`);
    } finally {
      await drop.end({ timeout: 5 });
    }
  });
  const adminDbUrl = withDatabase(adminUrl ?? '', database);
  await runPgMigrations(adminDbUrl);
  await ensureBackupRole(adminUrl ?? '', { database, backup: role, backupPassword: rolePassword });

  const root = tempDir(label);
  const dataDir = join(root, 'data');
  const place = join(root, 'place');
  for (const dir of ['config', 'key', 'files']) mkdirSync(join(dataDir, dir), { recursive: true });
  mkdirSync(place);
  const port = Number(new URL(adminUrl ?? '').port || '5432');
  writeFileSync(
    join(dataDir, 'config', 'install.json'),
    JSON.stringify({
      schema: 1,
      dataDir,
      version: '1.2.3',
      ports: { postgres: port, app: 3250 },
      database: { name: database },
    }),
  );
  writeFileSync(join(dataDir, 'key', 'rampart-secret.key'), `${MASTER_HEX}\n`);
  writeFileSync(join(dataDir, 'key', 'backup-password'), BACKUP_PASSWORD);
  const base = await newBackupLock({ installId: randomUUID(), password: BACKUP_PASSWORD }, COST);
  const lock = options.sheet === false ? base : await withSheet(base);
  await writeLockFile(join(dataDir, 'key', 'backup-lock.json'), lock);

  const files = new Map<string, Buffer>();
  for (const bytes of [Buffer.from(FILE_TEXT), randomBytes(3 * 1024 * 1024)]) {
    const sha = sha256(bytes);
    files.set(sha, bytes);
    mkdirSync(join(dataDir, 'files', sha.slice(0, 2)), { recursive: true });
    writeFileSync(join(dataDir, 'files', sha.slice(0, 2), sha), bytes);
  }
  await seed(adminDbUrl, [...files.entries()], options.place === false ? null : place);

  const backupUrl = asRole(adminUrl ?? '', role, rolePassword, database);
  return {
    dataDir,
    place,
    database,
    role,
    rolePassword,
    adminDbUrl,
    backupUrl,
    lock,
    files,
    ctx: {
      dataDir,
      env: { RAMPART_BACKUP_DATABASE_URL: backupUrl, RAMPART_PG_BIN: pgBin ?? '' },
    },
  };
}

/** Rows in several tables, chained audit events, file versions naming the files, the place. */
async function seed(url: string, files: [string, Buffer][], place: string | null): Promise<void> {
  const handle = openPgDb(url, { max: 1 });
  try {
    const at = new Date('2026-12-01T10:00:00.000Z');
    const iso = at.toISOString();
    await writeTx(handle.db, async (tx) => {
      await tx.insert(tables.assessment).values({ id: 'a1', catalogVersion: 'r2' });
      await tx.insert(tables.user).values({
        id: 'u1',
        email: 'owner@example.com',
        displayName: ROW_TEXT,
        role: 'admin',
        passwordHash: 'not-a-real-hash',
      });
      const [first, second] = files;
      await tx.insert(tables.evidenceItem).values({
        id: 'e1',
        assessmentId: 'a1',
        title: 'Evidence',
        containsCui: false,
        createdBy: 'u1',
        createdAt: iso,
        updatedBy: 'u1',
        updatedAt: iso,
      });
      await tx.insert(tables.evidenceVersion).values({
        evidenceId: 'e1',
        version: 1,
        containsCui: false,
        fileName: 'a.txt',
        size: first?.[1].length ?? 0,
        sha256: first?.[0] ?? '',
        storageKey: first?.[0] ?? '',
        createdBy: 'u1',
        createdAt: iso,
      });
      await tx.insert(tables.policy).values({
        id: 'p1',
        assessmentId: 'a1',
        title: 'Policy',
        createdBy: 'u1',
        createdAt: iso,
        updatedBy: 'u1',
        updatedAt: iso,
      });
      await tx.insert(tables.policyVersion).values({
        policyId: 'p1',
        version: 1,
        fileName: 'b.pdf',
        size: second?.[1].length ?? 0,
        sha256: second?.[0] ?? '',
        storageKey: second?.[0] ?? '',
        createdBy: 'u1',
        createdAt: iso,
      });
      for (let i = 0; i < 5; i += 1) {
        await recordAudit(tx, {
          at,
          actorUserId: 'u1',
          action: 'user.updated',
          entityType: 'user',
          entityId: 'u1',
          before: { n: i },
          after: { n: i + 1 },
        });
      }
      if (place !== null) {
        await tx.insert(tables.opsSettings).values({
          key: 'backupPlace',
          value: JSON.stringify({ kind: 'folder', path: place, savedAt: iso }),
          updatedBy: 'u1',
          updatedAt: iso,
        });
      }
    });
  } finally {
    await handle.close();
  }
}

function readState(install: Install): EngineState {
  return engineStateSchema.parse(
    JSON.parse(readFileSync(join(install.dataDir, 'backup', 'state.json'), 'utf8')),
  );
}

/** The engine's answer, which must be a good one. */
function ok(answer: EngineOutcome, command: EngineOutcome['command']) {
  expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true, command });
  if (!answer.ok) throw new Error('not ok');
  return answer.result;
}

function backupsIn(place: string): string[] {
  return readdirSync(place)
    .filter((name) => BACKUP_FILE_NAME.test(name))
    .sort();
}

async function countRows(url: string): Promise<Record<string, number>> {
  const sql = postgres(url, { max: 1, onnotice: () => undefined });
  try {
    const names = await sql<{ schema: string; name: string }[]>`
      select n.nspname as schema, c.relname as name from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      where c.relkind in ('r', 'p') and n.nspname not in ('pg_catalog', 'information_schema')
        and n.nspname not like 'pg_toast%'`;
    const counts: Record<string, number> = {};
    for (const { schema, name } of names) {
      const [row] = await sql.unsafe<{ n: string }[]>(
        `select count(*) as n from "${schema}"."${name}"`,
      );
      counts[schema === 'public' ? name : `${schema}.${name}`] = Number(row?.n ?? -1);
    }
    return counts;
  } finally {
    await sql.end({ timeout: 5 });
  }
}

/** Each entry of the backup at `path`, opened with `lock`'s keys, with its bytes. */
async function entriesOf(path: string, lock: BackupLock) {
  const opened = await openBackup(path, { method: 'lock', lock });
  const entries: { kind: string; name: string; bytes: Buffer }[] = [];
  let manifest: BackupManifest | null = null;
  let parts: Buffer[] = [];
  for await (const event of opened.entries) {
    if (event.type === 'start') parts = [];
    if (event.type === 'data') parts.push(event.bytes);
    if (event.type === 'manifest') manifest = event.manifest;
    if (event.type === 'end') {
      entries.push({ kind: event.kind, name: event.name, bytes: Buffer.concat(parts) });
    }
  }
  if (manifest === null) throw new Error('no manifest');
  return { header: opened.header, manifest, entries };
}

function keysOf(lock: BackupLock): SlotKey[] {
  if (lock.sheet === null) throw new Error('no sheet');
  return [
    {
      method: 'sheet',
      id: lock.sheet.id,
      kdf: lock.sheet.kdf,
      kek: Buffer.from(lock.sheet.kek, 'hex'),
    },
    {
      method: 'password',
      id: lock.password.id,
      kdf: lock.password.kdf,
      kek: Buffer.from(lock.password.kek, 'hex'),
    },
  ];
}

/** A small, good backup of `installId` made at `createdAt`, locked with `lock`'s keys. */
async function fakeBackup(place: string, createdAt: Date, lock: BackupLock): Promise<string> {
  const backupId = randomUUID();
  const name = backupFileName(createdAt);
  await writeBackupFile(join(place, name), {
    fixed: {
      backupId,
      installId: lock.installId,
      createdAt: createdAt.toISOString(),
      kind: 'daily',
      rampartVersion: '1.2.3',
      schema: { applied: 3, hash: 'cd'.repeat(32) },
    },
    keys: keysOf(lock),
    content: {
      manifest: {
        format: 1,
        backupId,
        rampartVersion: '1.2.3',
        schema: { applied: 3, hash: 'cd'.repeat(32) },
        tables: { user: 1 },
        files: [],
        database: { tool: 'pg_dump', format: 'custom' },
      },
      database: Buffer.from('PGDMP and not much else'),
      file: () => Buffer.alloc(0),
      key: Buffer.from(`${MASTER_HEX}\n`),
    },
  });
  return name;
}

async function databasesLike(pattern: string): Promise<string[]> {
  const sql = adminSql();
  const rows = await sql<{ datname: string }[]>`
    select datname from pg_database where datname like ${pattern} order by datname`;
  return rows.map(({ datname }) => datname);
}

describeEngine(`the backup engine${skipReason}`, () => {
  it('a backup holds the database, every file and the key', { timeout: 300_000 }, async () => {
    const install = await makeInstall('holds');
    const before = await countRows(install.adminDbUrl);
    // Rows written after the snapshot is taken, while the dump runs, are in neither the counts
    // nor the dump.
    const phases: string[] = [];
    const answer = await runEngine(
      { command: 'run', reason: 'manual' },
      {
        ...install.ctx,
        onPhase: (phase) => {
          phases.push(phase);
        },
        afterSnapshot: async () => {
          const sql = postgres(install.adminDbUrl, { max: 1, onnotice: () => undefined });
          try {
            await sql`insert into assessment (id, catalog_version) values ('a2', 'r2')`;
            await sql`insert into evidence_link (evidence_id, objective_id) values ('e1', 'o1')`;
          } finally {
            await sql.end({ timeout: 5 });
          }
        },
      },
    );
    const result = engineResultSchemas.run.parse(ok(answer, 'run'));
    expect(phases).toContain('snapshot');

    // One verified file in the place, and nothing else.
    expect(readdirSync(install.place)).toEqual([result.file]);
    const { header, manifest, entries } = await entriesOf(
      join(install.place, result.file),
      install.lock,
    );
    expect(header.fixed).toMatchObject({
      backupId: result.backupId,
      installId: install.lock.installId,
      kind: 'manual',
      rampartVersion: '1.2.3',
    });
    expect(header.slots.map((slot) => slot.method)).toEqual(['sheet', 'password']);
    expect(result.bytes).toBe(statSync(join(install.place, result.file)).size);

    // The counts are the snapshot's: before the two rows written during the backup.
    expect(manifest.tables).toEqual(before);
    expect(manifest.tables.assessment).toBe(1);
    expect(manifest.tables.evidence_link).toBe(0);
    expect(manifest.tables.audit_event).toBe(5);
    expect(manifest.tables['drizzle.__drizzle_migrations']).toBe(MIGRATIONS);
    expect(manifest.schema.applied).toBe(MIGRATIONS);

    // Every referenced file, then the key, each byte for byte.
    expect(entries.map((entry) => entry.kind)).toEqual([
      'manifest',
      'database',
      'file',
      'file',
      'key',
      'end',
    ]);
    expect(manifest.files).toEqual(
      [...install.files.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([sha, bytes]) => ({ sha256: sha, bytes: bytes.length })),
    );
    for (const entry of entries.filter((e) => e.kind === 'file')) {
      expect(entry.bytes.equals(install.files.get(entry.name) ?? Buffer.alloc(0))).toBe(true);
    }
    expect(entries.find((e) => e.kind === 'key')?.bytes.toString()).toBe(`${MASTER_HEX}\n`);
    expect(
      entries
        .find((e) => e.kind === 'database')
        ?.bytes.subarray(0, 5)
        .toString(),
    ).toBe('PGDMP');

    // The state records the good backup.
    const state = readState(install);
    expect(state.lastBackup).toMatchObject({
      outcome: 'ok',
      kind: 'manual',
      file: result.file,
      bytes: result.bytes,
      code: null,
    });
    expect(state.lastGood).toMatchObject({ file: result.file, backupId: result.backupId });

    // A second backup in the same second takes the next second's name.
    const at = new Date(Date.parse(header.fixed.createdAt));
    const again = engineResultSchemas.run.parse(
      ok(
        await runEngine({ command: 'run', reason: 'manual' }, { ...install.ctx, now: () => at }),
        'run',
      ),
    );
    expect(again.file).toBe(backupFileName(new Date(at.getTime() + 1000)));
    expect(backupsIn(install.place)).toEqual([result.file, again.file]);
  });

  it(
    'a stored file that is missing is left out and logged, and the backup is still made',
    { timeout: 300_000 },
    async () => {
      const install = await makeInstall('missing');
      const [gone, kept] = [...install.files.keys()].sort();
      rmSync(join(install.dataDir, 'files', (gone ?? '').slice(0, 2), gone ?? ''));
      const answer = await runEngine({ command: 'run', reason: 'daily' }, install.ctx);
      const result = engineResultSchemas.run.parse(ok(answer, 'run'));
      expect(answer.details).toContain(`a stored file is missing: ${gone ?? ''}`);
      const { manifest } = await entriesOf(join(install.place, result.file), install.lock);
      expect(manifest.files.map((f) => f.sha256)).toEqual([kept]);
    },
  );

  it('a backup packs each stored file by its storage key', { timeout: 300_000 }, async () => {
    const install = await makeInstall('keyed');
    // A version whose stored bytes aren't its plaintext, as a sealed CUI file's: the row's sha256
    // and size are the plaintext's, and storage_key names the bytes the store holds.
    const plain = Buffer.from(`the plaintext a user sees ${randomUUID()}`);
    const stored = Buffer.concat([Buffer.from('RCUI'), Buffer.from([1]), randomBytes(64)]);
    const storageKey = sha256(stored);
    expect(storageKey).not.toBe(sha256(plain));
    mkdirSync(join(install.dataDir, 'files', storageKey.slice(0, 2)), { recursive: true });
    writeFileSync(join(install.dataDir, 'files', storageKey.slice(0, 2), storageKey), stored);
    const sql = adminSql(install.database);
    await sql`
      insert into evidence_version
        (evidence_id, version, contains_cui, file_name, size, sha256, storage_key, created_by,
         created_at)
      values ('e1', 2, false, 'sealed.txt', ${plain.length}, ${sha256(plain)}, ${storageKey},
        'u1', '2026-12-02T10:00:00.000Z')`;

    const result = engineResultSchemas.run.parse(
      ok(await runEngine({ command: 'run', reason: 'manual' }, install.ctx), 'run'),
    );
    const { manifest, entries } = await entriesOf(join(install.place, result.file), install.lock);

    // The manifest and the entry name the stored bytes; the plaintext's hash is in neither.
    const expected = new Map([...install.files.entries(), [storageKey, stored]]);
    expect(manifest.files).toEqual(
      [...expected.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, bytes]) => ({ sha256: key, bytes: bytes.length })),
    );
    expect(JSON.stringify(manifest)).not.toContain(sha256(plain));
    const files = entries.filter((entry) => entry.kind === 'file');
    expect(files.map((entry) => entry.name).sort()).toEqual([...expected.keys()].sort());
    for (const entry of files) {
      const bytes = expected.get(entry.name) ?? Buffer.alloc(0);
      expect(entry.bytes.equals(bytes), entry.name).toBe(true);
    }

    // The weekly test restores that backup and finds it whole.
    const tested = engineResultSchemas.test.parse(
      ok(await runEngine({ command: 'test' }, install.ctx), 'test'),
    );
    expect(tested).toMatchObject({ backupId: result.backupId, files: expected.size });
  });

  it('nothing in a backup file reads without a secret', { timeout: 300_000 }, async () => {
    const install = await makeInstall('sealed');
    const result = engineResultSchemas.run.parse(
      ok(await runEngine({ command: 'run', reason: 'daily' }, install.ctx), 'run'),
    );
    const bytes = readFileSync(join(install.place, result.file));
    const secrets = [
      ROW_TEXT,
      'owner@example.com',
      FILE_TEXT,
      MASTER_HEX,
      install.lock.sheet?.kek ?? 'no sheet',
      install.lock.password.kek,
      install.rolePassword,
      BACKUP_PASSWORD,
      ...WORDS,
    ];
    for (const secret of secrets) {
      for (const encoding of ['utf8', 'utf16le', 'latin1'] as const) {
        expect(bytes.includes(Buffer.from(secret, encoding)), secret).toBe(false);
      }
    }
    for (const stored of install.files.values()) {
      expect(bytes.includes(stored.subarray(0, 64))).toBe(false);
    }
    expect(bytes.includes(MASTER)).toBe(false);
    // Only the header is readable, and it holds no table, file or key.
    const header = bytes.subarray(0, 4096).toString('latin1');
    expect(header).not.toMatch(/audit_event|assessment|PGDMP/);
  });

  it(
    "a backup that can't be made says why and leaves nothing behind",
    { timeout: 300_000 },
    async () => {
      const cases: { label: string; code: string; make: () => Promise<Install> }[] = [
        {
          label: 'noplace',
          code: 'not_set_up',
          make: () => makeInstall('noplace', { place: false }),
        },
        {
          label: 'nosheet',
          code: 'not_set_up',
          make: () => makeInstall('nosheet', { sheet: false }),
        },
        {
          label: 'gone',
          code: 'place_unreachable',
          make: async () => {
            const install = await makeInstall('gone');
            rmSync(install.place, { recursive: true });
            return install;
          },
        },
        {
          label: 'full',
          code: 'place_full',
          make: async () => {
            const install = await makeInstall('full');
            install.ctx = { ...install.ctx, freeBytes: () => Promise.resolve(4096) };
            return install;
          },
        },
        {
          label: 'down',
          code: 'database_unreachable',
          make: async () => {
            const install = await makeInstall('down');
            // Nothing listens on 3259, the top of this slice's range.
            const down = new URL(install.backupUrl);
            down.port = '3259';
            install.ctx = {
              ...install.ctx,
              env: { ...install.ctx.env, RAMPART_BACKUP_DATABASE_URL: down.toString() },
            };
            return install;
          },
        },
      ];
      for (const { label, code, make } of cases) {
        const install = await make();
        const answer = await runEngine({ command: 'run', reason: 'daily' }, install.ctx);
        expect(answer, label).toMatchObject({ ok: false, command: 'run', code });
        if (answer.ok) continue;
        expect(answer.message.length, label).toBeGreaterThan(10);
        expect(bannedWordsIn(answer.message), label).toEqual([]);
        expect(JSON.stringify(answer), label).not.toContain(install.rolePassword);
        if (existsSync(install.place)) expect(readdirSync(install.place), label).toEqual([]);
        const state = readState(install);
        expect(state.lastBackup, label).toMatchObject({
          outcome: 'failed',
          kind: 'daily',
          file: null,
          code,
          message: answer.message,
        });
        expect(state.lastGood, label).toBeNull();
      }
    },
  );

  it('14 backups are kept and nothing else is touched', { timeout: 300_000 }, async () => {
    const install = await makeInstall('keep');
    const { place, lock } = install;
    const day = (n: number) => new Date(Date.UTC(2026, 10, 1 + n, 2, 0, 0));
    // 14 good backups of this install, oldest first.
    const ours: string[] = [];
    for (let n = 0; n < 14; n += 1) ours.push(await fakeBackup(place, day(n), lock));
    // Another install's backup, older than all of ours.
    const other = await newBackupLock({ installId: randomUUID(), password: BACKUP_PASSWORD }, COST);
    const otherFile = await fakeBackup(place, day(-5), await withSheet(other));
    // A damaged file with a backup's name, older than ours; other names.
    const damaged = backupFileName(day(-4));
    writeFileSync(join(place, damaged), randomBytes(5000));
    writeFileSync(join(place, 'notes.txt'), 'the shop keeps its notes here');
    writeFileSync(join(place, 'Rampart-backup-copy.rampart'), 'not a backup name');
    // .partial files: ours fresh, ours a day and more old, another install's old, one unreadable.
    const partial = async (at: Date, from: BackupLock, ageHours: number) => {
      const name = `${await fakeBackup(place, at, from)}.partial`;
      const { renameSync } = await import('node:fs');
      renameSync(join(place, name.replace(/\.partial$/, '')), join(place, name));
      const when = new Date(Date.now() - ageHours * 3_600_000);
      utimesSync(join(place, name), when, when);
      return name;
    };
    const freshPartial = await partial(day(20), lock, 1);
    const oldPartial = await partial(day(21), lock, 25);
    const otherPartial = await partial(day(22), await withSheet(other), 30);
    const shortPartial = `${backupFileName(day(23))}.partial`;
    writeFileSync(join(place, shortPartial), 'cut short');
    const old = new Date(Date.now() - 30 * 3_600_000);
    utimesSync(join(place, shortPartial), old, old);

    // The 15th good backup removes the oldest of ours, and only it.
    const result = engineResultSchemas.run.parse(
      ok(await runEngine({ command: 'run', reason: 'daily' }, install.ctx), 'run'),
    );
    const left = readdirSync(place).sort();
    expect(left).toEqual(
      [
        ...ours.slice(1),
        result.file,
        otherFile,
        damaged,
        'notes.txt',
        'Rampart-backup-copy.rampart',
        freshPartial,
        otherPartial,
        shortPartial,
      ].sort(),
    );
    expect(left).not.toContain(oldPartial);
    expect(left).not.toContain(ours[0]);

    // A backup dated after the one just made (a clock that was wrong) never removes the new one.
    const future = await makeInstall('future');
    for (let n = 0; n < 14; n += 1) {
      await fakeBackup(future.place, new Date(Date.UTC(2099, 0, 1 + n)), future.lock);
    }
    const made = engineResultSchemas.run.parse(
      ok(await runEngine({ command: 'run', reason: 'daily' }, future.ctx), 'run'),
    );
    const kept = backupsIn(future.place);
    expect(kept).toHaveLength(14);
    expect(kept).toContain(made.file);
    expect(kept).not.toContain(backupFileName(new Date(Date.UTC(2099, 0, 1))));
  });

  it(
    'the weekly test restores into a scratch database and drops it',
    { timeout: 300_000 },
    async () => {
      const install = await makeInstall('weekly');
      // Nothing to test yet.
      expect(await runEngine({ command: 'test' }, install.ctx)).toMatchObject({
        ok: false,
        code: 'not_found',
      });
      expect(readState(install).lastTest).toMatchObject({
        outcome: 'failed',
        backupId: null,
        code: 'not_found',
      });
      const made = engineResultSchemas.run.parse(
        ok(await runEngine({ command: 'run', reason: 'daily' }, install.ctx), 'run'),
      );
      // A scratch database a crashed test left behind, owned by the backup role.
      const asBackup = postgres(withDatabase(install.backupUrl, install.database), {
        max: 1,
        onnotice: () => undefined,
      });
      cleanups.push(() => asBackup.end({ timeout: 5 }));
      const stale = `rampart_restore_test_${randomBytes(4).toString('hex')}`;
      await asBackup.unsafe(`CREATE DATABASE "${stale}"`);

      // Watch the scratch database exist while the test runs, as the backup role's own.
      const seen: { name: string; owner: string }[] = [];
      const watcher = adminSql();
      const answer = await runEngine(
        { command: 'test' },
        {
          ...install.ctx,
          onPhase: async (phase) => {
            if (phase !== 'checking') return;
            seen.push(
              ...(await watcher<{ name: string; owner: string }[]>`
                select datname as name, pg_get_userbyid(datdba) as owner from pg_database
                where datname like 'rampart\_restore\_test\_%'`),
            );
          },
        },
      );
      const result = engineResultSchemas.test.parse(ok(answer, 'test'));
      const { manifest } = await entriesOf(join(install.place, made.file), install.lock);
      expect(result).toEqual({
        backupId: made.backupId,
        tables: Object.keys(manifest.tables).length,
        files: 2,
      });
      // While it checked, its own scratch database existed, owned by the backup role, and the
      // stale one was already gone.
      expect(seen).toEqual([
        {
          name: expect.stringMatching(/^rampart_restore_test_[0-9a-f]{8}$/) as string,
          owner: install.role,
        },
      ]);
      expect(seen[0]?.name).not.toBe(stale);
      // The stale one and the test's own are gone.
      expect(
        (await databasesLike('rampart\\_restore\\_test\\_%')).filter((name) =>
          name.startsWith('rampart_restore_test_'),
        ),
      ).toEqual([]);
      const state = readState(install);
      expect(state.lastTest).toMatchObject({ outcome: 'ok', backupId: made.backupId, code: null });
      expect(state.lastGoodTest).toMatchObject({ backupId: made.backupId });

      // A backup whose manifest's counts disagree with its dump fails, and its database goes too.
      const { header, entries } = await entriesOf(join(install.place, made.file), install.lock);
      const backupId = randomUUID();
      const createdAt = new Date(Date.parse(header.fixed.createdAt) + 60_000);
      const wrong = { ...manifest, backupId, tables: { ...manifest.tables, audit_event: 4 } };
      const files = new Map(
        entries.filter((e) => e.kind === 'file').map((e) => [e.name, e.bytes] as const),
      );
      await writeBackupFile(join(install.place, backupFileName(createdAt)), {
        fixed: { ...header.fixed, backupId, createdAt: createdAt.toISOString() },
        keys: keysOf(install.lock),
        content: {
          manifest: wrong,
          database: entries.find((e) => e.kind === 'database')?.bytes ?? Buffer.alloc(0),
          file: (sha) => files.get(sha) ?? Buffer.alloc(0),
          key: Buffer.from(`${MASTER_HEX}\n`),
        },
      });
      const failed = await runEngine({ command: 'test' }, install.ctx);
      expect(failed).toMatchObject({ ok: false, command: 'test', code: 'backup_damaged' });
      if (!failed.ok) expect(bannedWordsIn(failed.message)).toEqual([]);
      expect(
        (await databasesLike('rampart\\_restore\\_test\\_%')).filter((name) =>
          name.startsWith('rampart_restore_test_'),
        ),
      ).toEqual([]);
      const after = readState(install);
      expect(after.lastTest).toMatchObject({
        outcome: 'failed',
        backupId,
        code: 'backup_damaged',
      });
      // The last good test is still the good one.
      expect(after.lastGoodTest).toMatchObject({ backupId: made.backupId });
    },
  );

  it('stage-restore unpacks a backup for the restore step', { timeout: 300_000 }, async () => {
    const install = await makeInstall('stage');
    const made = engineResultSchemas.run.parse(
      ok(await runEngine({ command: 'run', reason: 'manual' }, install.ctx), 'run'),
    );
    const file = join(install.place, made.file);
    const restore = join(install.dataDir, 'restore');
    const staged = join(restore, 'staged');

    // Words: `unlocked` comes before anything is written, then the staged layout.
    const nothingYet: boolean[] = [];
    const words = await runEngine(
      {
        command: 'stage-restore',
        file,
        secret: {
          method: 'sheet',
          words: WORDS.map((w, i) => ` ${String(i + 1)}. ${w.toUpperCase()}`),
        },
      },
      {
        ...install.ctx,
        onPhase: (phase) => {
          if (phase === 'unlocked')
            nothingYet.push(!existsSync(restore) || readdirSync(restore).length === 0);
        },
      },
    );
    const staging = engineResultSchemas['stage-restore'].parse(ok(words, 'stage-restore'));
    expect(nothingYet).toEqual([true]);
    expect(staging).toMatchObject({ backupId: made.backupId, rampartVersion: '1.2.3' });
    expect(readdirSync(restore)).toEqual(['staged']);
    const record = stagedRestoreSchema.parse(
      JSON.parse(readFileSync(join(staged, 'staged.json'), 'utf8')),
    );
    const { manifest, entries } = await entriesOf(file, install.lock);
    expect(record).toEqual({
      backupId: made.backupId,
      createdAt: expect.any(String) as string,
      rampartVersion: '1.2.3',
      schema: manifest.schema,
      tables: manifest.tables,
      files: manifest.files,
      stagedAt: staging.stagedAt,
      unlockedWith: 'sheet',
    });
    expect(
      readFileSync(join(staged, 'database.dump')).equals(
        entries.find((e) => e.kind === 'database')?.bytes ?? Buffer.alloc(1),
      ),
    ).toBe(true);
    for (const [sha, bytes] of install.files) {
      expect(readFileSync(join(staged, 'files', sha.slice(0, 2), sha)).equals(bytes)).toBe(true);
    }
    expect(readdirSync(join(staged, 'key')).sort()).toEqual([
      'backup-lock.json',
      'rampart-secret.key',
    ]);
    expect(readFileSync(join(staged, 'key', 'rampart-secret.key'), 'utf8')).toBe(`${MASTER_HEX}\n`);
    // The sheet is adopted, with this computer's password slot: the restored Rampart keeps
    // locking backups with both, and the words still check.
    const adopted = await readLockFile(join(staged, 'key', 'backup-lock.json'));
    expect(adopted).toMatchObject({
      installId: install.lock.installId,
      password: { id: install.lock.password.id },
      sheet: {
        id: install.lock.sheet?.id,
        kek: install.lock.sheet?.kek,
        checks: install.lock.sheet?.checks,
      },
      pending: null,
    });

    // R1's restore step reads this staged folder and accepts it (it then can't stop Rampart, a
    // fake that refuses here, so it changes nothing and says so).
    if (process.platform === 'win32') {
      expect(await r1Accepts(install)).toBe(true);
    }

    // The password stages itself as this computer's new backup password, with a lock that
    // matches it: on a computer whose own password and lock are another install's, the staged
    // lock is the backup's install, locked by the restored password, with no sheet (its words
    // were never typed here, so a new sheet is made). The computer's old lock never survives.
    rmSync(staged, { recursive: true, force: true });
    const otherPassword = 'N4OTHERPCPASSWRD0123456789ABCDEF'; // gitleaks:allow (made up)
    writeFileSync(join(install.dataDir, 'key', 'backup-password'), otherPassword);
    const otherLock = await withSheet(
      await newBackupLock({ installId: randomUUID(), password: otherPassword }, COST),
    );
    await writeLockFile(join(install.dataDir, 'key', 'backup-lock.json'), otherLock);
    const typed = formatBackupPassword(BACKUP_PASSWORD).toLowerCase().replace(/0/g, 'o');
    const byPassword = await runEngine(
      { command: 'stage-restore', file, secret: { method: 'password', password: typed } },
      install.ctx,
    );
    ok(byPassword, 'stage-restore');
    expect(readdirSync(join(staged, 'key')).sort()).toEqual([
      'backup-lock.json',
      'backup-password',
      'rampart-secret.key',
    ]);
    expect(readFileSync(join(staged, 'key', 'backup-password'), 'utf8')).toBe(BACKUP_PASSWORD);
    expect(
      stagedRestoreSchema.parse(JSON.parse(readFileSync(join(staged, 'staged.json'), 'utf8')))
        .unlockedWith,
    ).toBe('password');
    const reconciled = await readLockFile(join(staged, 'key', 'backup-lock.json'));
    expect(reconciled).toMatchObject({
      installId: install.lock.installId,
      password: { id: install.lock.password.id },
      sheet: null,
      pending: null,
    });
    expect(reconciled?.installId).not.toBe(otherLock.installId);
    // Its key is the restored password's, under the salt the backup's install used for every
    // backup it made, so this lock opens them all: the backup install's own password key.
    expect(reconciled?.password).toEqual(install.lock.password);
    expect((await deriveSlotKey(BACKUP_PASSWORD, install.lock.password.kdf)).toString('hex')).toBe(
      reconciled?.password.kek,
    );
    const stagedKeys = ['backup-lock.json', 'backup-password', 'rampart-secret.key'].map(
      (name) => [name, readFileSync(join(staged, 'key', name))] as const,
    );
    if (process.platform === 'win32') expect(await r1Accepts(install)).toBe(true);

    // After that restore (its keys put in place) and a new sheet, the next backup opens with the
    // restored password and the new sheet, and Keep-14 follows the backup's install.
    for (const [name, bytes] of stagedKeys) {
      rmSync(join(install.dataDir, 'key', name));
      writeFileSync(join(install.dataDir, 'key', name), bytes);
    }
    const restoredLock = await readLockFile(join(install.dataDir, 'key', 'backup-lock.json'));
    if (restoredLock === null) throw new Error('the restored lock is missing');
    expect(
      (await runEngine({ command: 'run', reason: 'daily' }, install.ctx)).ok,
      'no sheet yet: not set up',
    ).toBe(false);
    await writeLockFile(
      join(install.dataDir, 'key', 'backup-lock.json'),
      await withSheet(restoredLock),
    );
    const after = engineResultSchemas.run.parse(
      ok(await runEngine({ command: 'run', reason: 'daily' }, install.ctx), 'run'),
    );
    const next = join(install.place, after.file);
    expect((await readBackupHeader(next)).header.fixed.installId).toBe(install.lock.installId);
    const byRestored = await openBackup(next, { method: 'password', password: BACKUP_PASSWORD });
    expect(byRestored.slot.method).toBe('password');
    const bySheet = await openBackup(next, { method: 'sheet', words: WORDS });
    expect(bySheet.slot.method).toBe('sheet');
    // Each reads to its end: every chunk's tag checks.
    for (const opened of [byRestored, bySheet]) {
      const kinds: string[] = [];
      for await (const event of opened.entries) if (event.type === 'end') kinds.push(event.kind);
      expect(kinds.at(-1)).toBe('end');
    }
    await expect(
      openBackup(next, { method: 'password', password: otherPassword }),
    ).rejects.toMatchObject({ code: 'unlock_failed' });
    // And the re-lock reaches the backups made before the restore: each gets the new sheet.
    const relocked = await readLockFile(join(install.dataDir, 'key', 'backup-lock.json'));
    ok(await runEngine({ command: 'relock' }, install.ctx), 'relock');
    const old = (await readBackupHeader(file)).header.slots.find((s) => s.method === 'sheet');
    expect(old?.id).toBe(relocked?.sheet?.id);
    expect(old?.id).not.toBe(install.lock.sheet?.id);

    // This computer's own keys stage only the key, replacing the staged backup already there.
    ok(
      await runEngine(
        { command: 'stage-restore', file, secret: { method: 'this-computer' } },
        install.ctx,
      ),
      'stage-restore',
    );
    expect(readdirSync(join(staged, 'key'))).toEqual(['rampart-secret.key']);

    // A wrong secret, or a backup from a newer Rampart, writes nothing; nor does a missing file.
    rmSync(restore, { recursive: true, force: true });
    const wrongWords = [...WORDS.slice(0, 5), 'zebra'];
    const refusals = [
      {
        answer: await runEngine(
          { command: 'stage-restore', file, secret: { method: 'sheet', words: wrongWords } },
          install.ctx,
        ),
        code: 'unlock_failed',
      },
      {
        answer: await runEngine(
          {
            command: 'stage-restore',
            file,
            secret: { method: 'password', password: 'ZZZZ'.repeat(8) },
          },
          install.ctx,
        ),
        code: 'unlock_failed',
      },
      {
        answer: await runEngine(
          {
            command: 'stage-restore',
            file: join(install.place, 'Rampart-backup-20990101T000000Z.rampart'),
            secret: { method: 'this-computer' },
          },
          install.ctx,
        ),
        code: 'not_found',
      },
    ];
    // A newer schema: the same backup, its header saying one more migration than this build has.
    const newer = join(install.place, backupFileName(new Date(Date.UTC(2030, 0, 1))));
    const { header } = await readBackupHeader(file);
    const parts: Buffer[] = [];
    for await (const part of backupBytes({
      fixed: { ...header.fixed, schema: { applied: 99, hash: 'ab'.repeat(32) } },
      keys: keysOf(install.lock),
      content: {
        manifest: { ...manifest, files: [], schema: { applied: 99, hash: 'ab'.repeat(32) } },
        database: Buffer.from('PGDMP'),
        file: () => Buffer.alloc(0),
        key: Buffer.from(`${MASTER_HEX}\n`),
      },
    })) {
      parts.push(part);
    }
    writeFileSync(newer, Buffer.concat(parts));
    refusals.push({
      answer: await runEngine(
        { command: 'stage-restore', file: newer, secret: { method: 'this-computer' } },
        install.ctx,
      ),
      code: 'newer_version',
    });
    // The words with no backup password on this computer to adopt with them.
    const passwordFile = join(install.dataDir, 'key', 'backup-password');
    rmSync(passwordFile);
    refusals.push({
      answer: await runEngine(
        { command: 'stage-restore', file, secret: { method: 'sheet', words: WORDS } },
        install.ctx,
      ),
      code: 'not_set_up',
    });
    for (const { answer, code } of refusals) {
      expect(answer).toMatchObject({ ok: false, command: 'stage-restore', code });
      if (!answer.ok) expect(bannedWordsIn(answer.message)).toEqual([]);
      expect(existsSync(restore)).toBe(false);
    }
  });

  it('relock and list work on the place', { timeout: 300_000 }, async () => {
    const install = await makeInstall('relock');
    const { place, lock } = install;
    const old = await fakeBackup(place, new Date(Date.UTC(2026, 10, 1)), lock);
    const other = await fakeBackup(
      place,
      new Date(Date.UTC(2026, 10, 2)),
      await withSheet(
        await newBackupLock({ installId: randomUUID(), password: BACKUP_PASSWORD }, COST),
      ),
    );

    // A new sheet: this install's backup is re-locked to it, the other install's is left alone.
    const relocked = await withSheet({ ...lock, sheet: null });
    await writeLockFile(join(install.dataDir, 'key', 'backup-lock.json'), relocked);
    const otherBefore = readFileSync(join(place, other));
    const answer = await runEngine({ command: 'relock' }, install.ctx);
    expect(engineResultSchemas.relock.parse(ok(answer, 'relock'))).toEqual({
      relocked: 1,
      current: 0,
      pending: 0,
    });
    expect(readFileSync(join(place, other)).equals(otherBefore)).toBe(true);
    expect(readState(install).relock).toMatchObject({ outcome: 'ok', pending: 0 });
    // A second run finds it current.
    expect(ok(await runEngine({ command: 'relock' }, install.ctx), 'relock')).toEqual({
      relocked: 0,
      current: 1,
      pending: 0,
    });

    // list: the place's backups by header; or another folder's, with --place.
    const listed = engineResultSchemas.list.parse(
      ok(await runEngine({ command: 'list' }, install.ctx), 'list'),
    );
    expect(listed.backups.map((b) => [b.fileName, b.sheetCurrent, b.opensHere])).toEqual([
      [other, false, false],
      [old, true, true],
    ]);
    const elsewhere = tempDir('elsewhere');
    expect(ok(await runEngine({ command: 'list', place: elsewhere }, install.ctx), 'list')).toEqual(
      { backups: [] },
    );
    expect(
      await runEngine({ command: 'list', place: join(elsewhere, 'missing') }, install.ctx),
    ).toMatchObject({ ok: false, code: 'place_unreachable' });

    // With the place gone, relock fails and says so in the state.
    rmSync(place, { recursive: true });
    expect(await runEngine({ command: 'relock' }, install.ctx)).toMatchObject({
      ok: false,
      code: 'place_unreachable',
    });
    expect(readState(install).relock).toMatchObject({ outcome: 'failed' });
  });

  it('one engine command at a time', { timeout: 300_000 }, async () => {
    const install = await makeInstall('onetime');
    const lockPath = join(install.dataDir, 'backup', 'engine.lock');

    // A live holder: every command is busy, and nothing is recorded or written.
    const held = await takeEngineLock(lockPath);
    for (const request of [
      { command: 'run', reason: 'daily' } as const,
      { command: 'test' } as const,
      { command: 'relock' } as const,
      { command: 'list' } as const,
    ]) {
      expect(await runEngine(request, install.ctx)).toMatchObject({
        ok: false,
        command: request.command,
        code: 'busy',
      });
    }
    expect(readdirSync(install.place)).toEqual([]);
    expect(existsSync(join(install.dataDir, 'backup', 'state.json'))).toBe(false);
    await held.release();
    expect(existsSync(lockPath)).toBe(false);

    // A dead holder's lock is taken over.
    const gone = spawnSync(process.execPath, ['-e', ''], { timeout: 30_000 }).pid;
    writeFileSync(lockPath, JSON.stringify({ pid: gone, startedAt: new Date().toISOString() }));
    ok(await runEngine({ command: 'list' }, install.ctx), 'list');
    expect(existsSync(lockPath)).toBe(false);
    // So is one older than any command may run: its pid now belongs to another process.
    const longAgo = new Date(Date.now() - 8 * 3_600_000).toISOString();
    writeFileSync(lockPath, JSON.stringify({ pid: process.pid, startedAt: longAgo }));
    ok(await runEngine({ command: 'list' }, install.ctx), 'list');
    // A lock not yet written (its holder is making it now) is busy; one left so is taken over.
    writeFileSync(lockPath, '');
    expect(await runEngine({ command: 'list' }, install.ctx)).toMatchObject({ code: 'busy' });
    const aMinuteAgo = new Date(Date.now() - 60_000);
    utimesSync(lockPath, aMinuteAgo, aMinuteAgo);
    ok(await runEngine({ command: 'list' }, install.ctx), 'list');
    expect(existsSync(lockPath)).toBe(false);

    // A parent that goes away stops a run part way, and its .partial goes too.
    const controller = new AbortController();
    const partials: string[][] = [];
    const stopped = await runEngine(
      { command: 'run', reason: 'daily' },
      {
        ...install.ctx,
        signal: controller.signal,
        onPhase: (phase) => {
          if (phase !== 'writing') return;
          partials.push(readdirSync(install.place));
          controller.abort();
        },
      },
    );
    expect(partials).toEqual([[expect.stringMatching(/\.rampart\.partial$/) as string]]);
    expect(stopped).toMatchObject({ ok: false, command: 'run', code: 'internal' });
    expect(readdirSync(install.place)).toEqual([]);
    expect(existsSync(lockPath)).toBe(false);

    // The parent watch: a parent that exits is seen within 5 s.
    const parent = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)'], {
      stdio: 'ignore',
    });
    cleanups.push(() => {
      parent.kill();
    });
    const watch = watchParent(parent.pid ?? 0);
    cleanups.push(() => {
      watch.stop();
    });
    await new Promise((done) => setTimeout(done, 1500));
    expect(watch.signal.aborted).toBe(false);
    const killedAt = Date.now();
    parent.kill();
    await new Promise<void>((done) => {
      watch.signal.addEventListener('abort', () => {
        done();
      });
    });
    expect(Date.now() - killedAt).toBeLessThan(5000);
  });
});

/**
 * Whether R1's `restore.ts apply` accepts the staged folder: with a fake app folder, Postgres
 * answers and a Rampart that refuses to stop, apply refuses with "couldn't stop" only after its
 * steps 1 and 2 (the staged files and the schema) passed; a staged folder it can't trust would
 * be refused as damaged first.
 */
async function r1Accepts(install: Install): Promise<boolean> {
  const restorePath = join(REPO, 'installer', 'setup', 'restore.ts');
  const r1 = (await import(pathToFileURL(restorePath).href)) as {
    runRestore: (argv: string[], deps: Record<string, unknown>) => Promise<number>;
  };
  const app = tempDir('r1app');
  for (const path of [
    ['node', 'node.exe'],
    ['pgsql', 'bin', 'psql.exe'],
    ['pgsql', 'bin', 'pg_restore.exe'],
    ['app', 'api', 'dist', 'migrate.js'],
  ]) {
    mkdirSync(join(app, ...path.slice(0, -1)), { recursive: true });
    writeFileSync(join(app, ...path), '');
  }
  const journal = join(app, 'app', 'api', 'db', 'pg', 'migrations', 'meta');
  mkdirSync(journal, { recursive: true });
  writeFileSync(
    join(journal, '_journal.json'),
    readFileSync(join(REPO, 'apps', 'api', 'db', 'pg', 'migrations', 'meta', '_journal.json')),
  );
  mkdirSync(join(install.dataDir, 'key', 'setup'), { recursive: true });
  for (const name of ['database-admin-password', 'database-owner-password']) {
    writeFileSync(join(install.dataDir, 'key', 'setup', name), randomBytes(20).toString('hex'));
  }
  // Setup makes the restore journal's folder (sprint beta-safety); without it apply refuses.
  mkdirSync(join(install.dataDir, 'restore-journal'), { recursive: true });
  const errors: string[] = [];
  const code = await r1.runRestore(['apply', '--data-dir', install.dataDir, '--app-dir', app], {
    run: (file: string) =>
      file.toLowerCase().endsWith('whoami.exe')
        ? { status: 0, stdout: '"pc\\me","S-1-5-21-1-2-3-1001"\r\n', stderr: '' }
        : { status: 0, stdout: 'rampart\n', stderr: '' },
    services: {
      stop: () => Promise.reject(new Error('not on this computer')),
      start: () => Promise.resolve(),
    },
    health: () => Promise.resolve(200),
    out: () => undefined,
    err: (line: string) => errors.push(line),
    now: () => new Date(),
    sleep: () => Promise.resolve(),
  });
  const result = JSON.parse(
    readFileSync(join(install.dataDir, 'restore', 'result.json'), 'utf8'),
  ) as { outcome: string; message: string };
  return code === 1 && result.outcome === 'refused' && /couldn.t stop/.test(result.message)
    ? true
    : (console.error(errors.join('\n'), result), false);
}
