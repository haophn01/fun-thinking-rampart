import { spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { delimiter, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';
import { afterEach, describe, expect, it } from 'vitest';
import { bannedWordsIn, stagedRestoreSchema } from '../../src/contract';
import { openPgDb } from '../../db/pg/client';
import { runPgMigrations } from '../../db/pg/migrate';
import { ensureBackupRole } from '../../db/pg/roles';
import { verifyAuditChain } from '../../src/audit/chain';
import { recordAudit } from '../../src/audit/record';
import { writeTx } from '../../src/db';
import * as tables from '../../src/db/tables';
import { checkKeyFileLocked, currentAccountSid } from '../../src/security/key-acl';
import { loadSecretKey } from '../../src/security/secret-key';
import { pgTestUrl } from '../../src/testing/pg/env';
import { testDatabasePrefix, withDatabase } from '../../src/testing/pg/scratch';
import { createLocalStore } from '../../storage';
import type { CliIo } from './engine';
import { runEngine } from './engine';
import { EXPORT_WORDS, exportAnswerSchema, runExportCli, type ExportSeams } from './export';
import { BACKUP_FILE_NAME } from './format';
import { formatBackupPassword, parseSheetWords } from './sheet';
import { startTool } from './pg-tools';
import { suiteTempDir } from '../../src/testing/temp-dir';

const newTempDir = suiteTempDir();

// `backup.js export` against a scratch local-mode install: a migrated database on
// TEST_DATABASE_URL's server, signed in to as a limited role with a password, a folder file
// store and a key file the app made, all in temp folders. It needs pg_dump and pg_restore 17
// (RAMPART_PG_BIN, the assembled folder's, the fetched cache, or PATH), as the engine's suite
// does, and the same rule: CI's Windows runner must run it. The export runs in-process through
// `runExportCli`, the whole of what `node backup.js export` runs, with its output captured.

const REPO = fileURLToPath(new URL('../../../../', import.meta.url));
const EXE = process.platform === 'win32' ? '.exe' : '';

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

const adminUrl = pgTestUrl();
const pgBin = adminUrl === null ? null : findPgBin();
const windowsCi = process.env.CI === 'true' && process.env.RUNNER_OS === 'Windows';
const runs = adminUrl !== null && pgBin !== null;
const skipReason =
  adminUrl === null
    ? ' (skipped: TEST_DATABASE_URL is not set)'
    : pgBin === null
      ? ' (skipped: no pg_dump 17; set RAMPART_PG_BIN)'
      : '';

if (adminUrl !== null && pgBin === null && windowsCi) {
  describe('backup.js export', () => {
    it('finds pg_dump and pg_restore 17', () => {
      expect.fail(
        "CI's Windows runner has no pg_dump 17: the export's Postgres suite must run there",
      );
    });
  });
}

/** Low scrypt cost for the export's own keys in tests; the product's is 2^17. */
const COST = { N: 2 ** 14 } as const;
/** A backup password for the computer the words are typed on (stage-restore needs one). */
const PC_PASSWORD = 'M1TESTPASSWRD0123456789ABCDEFGHJ'; // gitleaks:allow (made up for the tests)
const ROW_TEXT = 'm1-row-text-only-in-the-database-5521';
/** Two exports' secrets for the output checks: long list words, and passwords with no hex run. */
const SECRET_WORDS = [
  ['unwrapped', 'saxophone', 'marmalade', 'jackknife', 'zigzagged', 'pyramid'],
  ['hazelnut', 'quicksand', 'overgrown', 'kangaroo', 'wildfire', 'kilometer'],
] as const;
const SECRET_PASSWORDS = [
  'MXQ7RVNZWPKT3HJGYMQ9NRVWZXTPJK2H', // gitleaks:allow (made up for the tests)
  'ZWRT8KVNXQPMGJ4YHWZRNQTVKMXP7GJY', // gitleaks:allow (made up for the tests)
] as const;

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
}, 120_000);

function tempDir(label: string): string {
  const dir = newTempDir(`m1-${label}`);
  cleanups.push(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function sha256(bytes: Uint8Array | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function asRole(url: string, user: string, pass: string, database: string): string {
  const parsed = new URL(withDatabase(url, database));
  parsed.username = user;
  parsed.password = pass;
  return parsed.toString();
}

interface Source {
  database: string;
  /** The admin's URL on the source database. */
  adminDbUrl: string;
  /** The limited role's password, which the export's URL carries. */
  rolePassword: string;
  storage: string;
  keyPath: string;
  /** The stored files, by storage key, as the store holds them. */
  files: Map<string, Buffer>;
  /** The settings the export reads, as an install's env file gives them. */
  env: NodeJS.ProcessEnv;
}

/** Windows' own variables, which a spawned tool needs; nothing else of this process's env. */
function baseEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of ['PATH', 'Path', 'SystemRoot', 'TEMP', 'TMP'] as const) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  return env;
}

/**
 * A local-mode install's data: a migrated database with rows and chained audit events, signed in
 * to as a role with a password; a folder store holding two files and a third whose stored bytes
 * aren't its plaintext (as a sealed CUI file's); and the key file the app makes on its first start.
 */
async function makeSource(label: string): Promise<Source> {
  const prefix = testDatabasePrefix();
  const database = `${prefix}_${label}`;
  const role = `${prefix}_reader`;
  const rolePassword = randomBytes(20).toString('hex');
  const admin = postgres(adminUrl ?? '', { max: 1, onnotice: () => undefined });
  try {
    await admin.unsafe(`CREATE DATABASE "${database}"`);
  } finally {
    await admin.end({ timeout: 5 });
  }
  cleanups.push(async () => {
    const drop = postgres(adminUrl ?? '', { max: 1, onnotice: () => undefined });
    try {
      const made = await drop<{ datname: string }[]>`
        select datname from pg_database where datname like ${`${prefix}_%`}`;
      for (const { datname } of made) {
        await drop.unsafe(`DROP DATABASE IF EXISTS "${datname}" WITH (FORCE)`);
      }
      await drop.unsafe(`DROP ROLE IF EXISTS "${role}"`);
    } finally {
      await drop.end({ timeout: 5 });
    }
  });
  const adminDbUrl = withDatabase(adminUrl ?? '', database);
  await runPgMigrations(adminDbUrl);
  await ensureBackupRole(adminUrl ?? '', { database, backup: role, backupPassword: rolePassword });

  const root = tempDir(label);
  const storage = join(root, 'files');
  const keyPath = join(root, 'key', 'rampart-secret.key');
  mkdirSync(join(root, 'key'));
  loadSecretKey({ hosted: false, secretKeyHex: null, secretKeyPath: keyPath });

  const store = createLocalStore(storage);
  const files = new Map<string, Buffer>();
  const plain = Buffer.from(`m1-file-bytes ${randomUUID()}`);
  const big = randomBytes(3 * 1024 * 1024);
  const sealed = Buffer.concat([Buffer.from('RCUI'), Buffer.from([1]), randomBytes(96)]);
  for (const bytes of [plain, big, sealed]) {
    const stored = await store.put(bytes);
    files.set(stored.key, bytes);
  }
  const sealedPlain = Buffer.from(`what the sealed file opens to ${randomUUID()}`);

  const handle = openPgDb(adminDbUrl, { max: 1 });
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
      await tx.insert(tables.evidenceVersion).values([
        {
          evidenceId: 'e1',
          version: 1,
          containsCui: false,
          fileName: 'a.txt',
          size: plain.length,
          sha256: sha256(plain),
          storageKey: sha256(plain),
          createdBy: 'u1',
          createdAt: iso,
        },
        {
          evidenceId: 'e1',
          version: 2,
          containsCui: false,
          fileName: 'sealed.txt',
          size: sealedPlain.length,
          sha256: sha256(sealedPlain),
          storageKey: sha256(sealed),
          createdBy: 'u1',
          createdAt: iso,
        },
      ]);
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
        size: big.length,
        sha256: sha256(big),
        storageKey: sha256(big),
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
    });
  } finally {
    await handle.close();
  }

  return {
    database,
    adminDbUrl,
    rolePassword,
    storage,
    keyPath,
    files,
    env: {
      ...baseEnv(),
      DATABASE_URL: asRole(adminUrl ?? '', role, rolePassword, database),
      STORAGE_PATH: storage,
      SECRET_KEY_PATH: keyPath,
    },
  };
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

/** Every file under `root`, by its path there, with its SHA-256. */
function filesUnder(root: string): Record<string, string> {
  const found: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else found[relative(root, path)] = sha256(readFileSync(path));
    }
  };
  if (existsSync(root)) walk(root);
  return found;
}

/** What an export must never change: the rows, the audit chain's head, the files and the key. */
async function sourceState(source: Source) {
  const sql = postgres(source.adminDbUrl, { max: 1, onnotice: () => undefined });
  try {
    const head = await sql<{ id: number; hash: string | null }[]>`
      select id, hash from audit_event order by id desc limit 1`;
    return {
      counts: await countRows(source.adminDbUrl),
      head: head[0] ?? null,
      files: filesUnder(source.storage),
      key: sha256(readFileSync(source.keyPath)),
    };
  } finally {
    await sql.end({ timeout: 5 });
  }
}

interface Ran {
  code: number;
  out: string[];
  err: string[];
  answer: ReturnType<typeof exportAnswerSchema.parse>;
}

/** `node backup.js export <args>` in-process, with `env` as its settings. */
async function exportWith(
  args: string[],
  env: NodeJS.ProcessEnv,
  seams: ExportSeams = {},
): Promise<Ran> {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = {
    env,
    readStdin: () => Promise.resolve(''),
    out: (line) => out.push(line),
    err: (line) => err.push(line),
  };
  const code = await runExportCli(args, io, { keyCost: COST, ...seams });
  const answer = exportAnswerSchema.parse(JSON.parse(out.at(-1) ?? 'null'));
  expect(code, [...out, ...err].join('\n')).toBe(answer.ok ? 0 : 1);
  return { code, out, err, answer };
}

/** The six words and the password, read back from the unlock file as a person would. */
function readUnlockFile(path: string): { words: string[]; password: string } {
  const text = readFileSync(path, 'utf8');
  const words = [...text.matchAll(/^\s*([1-6])\. ([a-z-]+)\s*$/gm)].map((match) => match[2] ?? '');
  const password = /^\s*([0-9A-Z]{4}(?:-[0-9A-Z]{4}){7})\s*$/m.exec(text)?.[1] ?? '';
  return { words, password };
}

/** A port nothing listens on. */
async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  await new Promise<void>((done) =>
    server.close(() => {
      done();
    }),
  );
  if (address === null || typeof address === 'string') throw new Error('no port');
  return address.port;
}

/** A folder this account can't write in: denied on Windows, read-only elsewhere. */
function unwritable(dir: string): void {
  if (process.platform === 'win32') {
    const sid = currentAccountSid();
    const denied = spawnSync('icacls.exe', [dir, '/deny', `*${sid}:(WD,AD)`], { encoding: 'utf8' });
    expect(denied.status, denied.stdout + denied.stderr).toBe(0);
    cleanups.push(() => {
      spawnSync('icacls.exe', [dir, '/remove:d', `*${sid}`], { encoding: 'utf8' });
    });
  } else {
    const chmod = spawnSync('chmod', ['0500', dir]);
    expect(chmod.status).toBe(0);
    cleanups.push(() => {
      spawnSync('chmod', ['0700', dir]);
    });
  }
}

/** The staged restore of `file` into a new data folder, opened with `secret`. */
async function stage(
  file: string,
  secret: { method: 'sheet'; words: string[] } | { method: 'password'; password: string },
) {
  const dataDir = join(tempDir('stage'), 'data');
  mkdirSync(join(dataDir, 'key'), { recursive: true });
  writeFileSync(join(dataDir, 'key', 'backup-password'), PC_PASSWORD);
  const answer = await runEngine(
    { command: 'stage-restore', file, secret },
    { dataDir, env: {}, keyCost: COST },
  );
  expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
  return join(dataDir, 'restore', 'staged');
}

/** The staged dump restored into a new database: its rows, and its audit chain verified. */
async function restoredDump(staged: string, label: string) {
  const database = `${testDatabasePrefix()}_${label}`;
  const admin = postgres(adminUrl ?? '', { max: 1, onnotice: () => undefined });
  try {
    await admin.unsafe(`CREATE DATABASE "${database}"`);
  } finally {
    await admin.end({ timeout: 5 });
  }
  cleanups.push(async () => {
    const drop = postgres(adminUrl ?? '', { max: 1, onnotice: () => undefined });
    try {
      await drop.unsafe(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
    } finally {
      await drop.end({ timeout: 5 });
    }
  });
  const url = withDatabase(adminUrl ?? '', database);
  const restored = spawnSync(
    join(pgBin ?? '', `pg_restore${EXE}`),
    ['--no-owner', '--no-privileges', '--exit-on-error', '-d', url, join(staged, 'database.dump')],
    { encoding: 'utf8', timeout: 120_000 },
  );
  expect(restored.status, restored.stderr).toBe(0);
  const handle = openPgDb(url, { max: 2 });
  try {
    return { counts: await countRows(url), audit: await verifyAuditChain(handle.db, new Date()) };
  } finally {
    await handle.close();
  }
}

describe.skipIf(!runs)(`backup.js export${skipReason}`, () => {
  it(
    'an export stages back with its words or its password, whole',
    { timeout: 300_000 },
    async () => {
      const source = await makeSource('whole');
      const before = await sourceState(source);
      const out = tempDir('out');

      // Rows and an audit event written once the snapshot is taken are in neither the counts,
      // the audit check nor the dump: all three read the one snapshot.
      const afterSnapshot = async () => {
        const handle = openPgDb(source.adminDbUrl, { max: 1 });
        try {
          await writeTx(handle.db, async (tx) => {
            await tx.insert(tables.assessment).values({ id: 'a2', catalogVersion: 'r2' });
            await recordAudit(tx, {
              at: new Date(),
              actorUserId: 'u1',
              action: 'user.updated',
              entityType: 'user',
              entityId: 'u1',
              before: { late: false },
              after: { late: true },
            });
          });
        } finally {
          await handle.close();
        }
      };
      const ran = await exportWith(['--out', out, '--pg-bin', pgBin ?? ''], source.env, {
        afterSnapshot,
      });
      expect(ran.answer, [...ran.out, ...ran.err].join('\n')).toMatchObject({
        ok: true,
        command: 'export',
      });
      if (!ran.answer.ok) throw new Error('not ok');
      const { result } = ran.answer;

      // One backup and its unlock file, nothing else; the answer counts what it holds.
      expect(result.file).toMatch(BACKUP_FILE_NAME);
      expect(readdirSync(out).sort()).toEqual([result.file, `${result.file}.unlock.txt`]);
      expect(result.bytes).toBe(statSync(join(out, result.file)).size);
      expect(result.tables).toEqual(before.counts);
      expect(result.files).toBe(source.files.size);
      expect(result.audit).toEqual({ checked: 5, headHash: before.head?.hash ?? null });
      for (const line of ran.out.slice(0, -1)) expect(JSON.parse(line)).toHaveProperty('phase');

      const unlock = readUnlockFile(join(out, `${result.file}.unlock.txt`));
      expect(unlock.words).toHaveLength(6);
      expect(unlock.password).not.toBe('');

      // Staged back with the words, and separately with the password: the same backup, whole.
      const byWords = await stage(join(out, result.file), { method: 'sheet', words: unlock.words });
      const byPassword = await stage(join(out, result.file), {
        method: 'password',
        password: unlock.password,
      });
      for (const staged of [byWords, byPassword]) {
        const record = stagedRestoreSchema.parse(
          JSON.parse(readFileSync(join(staged, 'staged.json'), 'utf8')),
        );
        expect(record.backupId).toBe(result.backupId);
        expect(record.tables).toEqual(before.counts);
        expect(record.files.map((f) => f.sha256).sort()).toEqual([...source.files.keys()].sort());
        // Each file byte for byte by its storage key, and the key file as the app made it.
        for (const [key, bytes] of source.files) {
          expect(readFileSync(join(staged, 'files', key.slice(0, 2), key)).equals(bytes), key).toBe(
            true,
          );
        }
        expect(
          readFileSync(join(staged, 'key', 'rampart-secret.key')).equals(
            readFileSync(source.keyPath),
          ),
        ).toBe(true);
      }

      // The dump restores to the same rows, and its audit chain verifies to the same head.
      const restored = await restoredDump(byWords, 'restored');
      expect(restored.counts).toEqual(before.counts);
      expect(restored.audit).toMatchObject({
        ok: true,
        checked: 5,
        headHash: before.head?.hash ?? null,
      });

      // The source is as it was, but for the two rows the test wrote meanwhile.
      const after = await sourceState(source);
      expect({ files: after.files, key: after.key }).toEqual({
        files: before.files,
        key: before.key,
      });
      expect(after.counts).toEqual({
        ...before.counts,
        assessment: (before.counts.assessment ?? 0) + 1,
        audit_event: (before.counts.audit_event ?? 0) + 1,
      });
    },
  );

  it('an export refuses rather than leave anything out', { timeout: 300_000 }, async () => {
    const source = await makeSource('refuses');
    const args = (out: string) => ['--out', out, '--pg-bin', pgBin ?? ''];

    /** One export that must refuse with `code`, changing nothing and leaving nothing behind. */
    const refuses = async (
      code: string,
      options: { env?: NodeJS.ProcessEnv; out?: string; seams?: ExportSeams } = {},
    ) => {
      const before = await sourceState(source);
      const out = options.out ?? tempDir('out');
      const ran = await exportWith(args(out), options.env ?? source.env, options.seams);
      expect(ran.answer, [...ran.out, ...ran.err].join('\n')).toMatchObject({
        ok: false,
        command: 'export',
        code,
      });
      if (ran.answer.ok) throw new Error('not a refusal');
      expect(bannedWordsIn(ran.answer.message)).toEqual([]);
      if (existsSync(out) && statSync(out).isDirectory()) expect(readdirSync(out)).toEqual([]);
      expect(await sourceState(source)).toEqual(before);
      return ran.answer;
    };

    const keys = [...source.files.keys()].sort();
    const [firstKey, secondKey] = keys;
    const pathOf = (key: string) => join(source.storage, key.slice(0, 2), key);

    // A stored file that is missing, then one that has changed: each named, never skipped.
    renameSync(pathOf(firstKey ?? ''), `${pathOf(firstKey ?? '')}.away`);
    const missing = await refuses('not_found');
    expect(missing.message).toContain(firstKey);
    renameSync(`${pathOf(firstKey ?? '')}.away`, pathOf(firstKey ?? ''));
    const original = readFileSync(pathOf(secondKey ?? ''));
    writeFileSync(pathOf(secondKey ?? ''), Buffer.from('changed on disk'));
    const changed = await refuses('not_found');
    expect(changed.message).toContain(secondKey);
    expect(changed.message).not.toContain(firstKey);
    writeFileSync(pathOf(secondKey ?? ''), original);

    // Data from a newer Rampart: a migration this build doesn't have.
    const admin = postgres(source.adminDbUrl, { max: 1, onnotice: () => undefined });
    cleanups.push(() => admin.end({ timeout: 5 }));
    await admin`
      insert into drizzle.__drizzle_migrations (hash, created_at) values ('from-a-newer-build', 9999999999999)`;
    expect((await refuses('newer_version')).message).toBe(EXPORT_WORDS.newer);
    await admin`delete from drizzle.__drizzle_migrations where hash = 'from-a-newer-build'`;

    // Its data out of reach.
    const down = new URL(source.env.DATABASE_URL ?? '');
    down.port = String(await closedPort());
    await refuses('database_unreachable', {
      env: { ...source.env, DATABASE_URL: down.toString() },
    });

    // A folder it can't write in, one that isn't there, and one without room.
    const locked = tempDir('locked');
    unwritable(locked);
    expect((await refuses('place_unreachable', { out: locked })).message).toBe(
      EXPORT_WORDS.folderLocked,
    );
    expect(
      (await refuses('place_unreachable', { out: join(tempDir('gone'), 'not-there') })).message,
    ).toBe(EXPORT_WORDS.folderMissing);
    await refuses('place_full', { seams: { freeBytes: () => Promise.resolve(1024) } });

    // An audit chain Verify calls broken: one event changed after it was written.
    await admin.unsafe('ALTER TABLE audit_event DISABLE TRIGGER audit_event_no_update');
    await admin`update audit_event set entity_id = 'someone-else' where id = (select min(id) from audit_event)`;
    await admin.unsafe('ALTER TABLE audit_event ENABLE TRIGGER audit_event_no_update');
    expect((await refuses('internal')).message).toBe(EXPORT_WORDS.brokenChain);

    // Every refusal above left the source as it was, and nothing in the folders.
  });

  it('the unlock file is the only place the words are written', { timeout: 300_000 }, async () => {
    for (const words of SECRET_WORDS) expect(parseSheetWords([...words]).ok).toBe(true);
    const source = await makeSource('secrets');
    const out = tempDir('out');
    const dumps: { args: string[]; env: NodeJS.ProcessEnv }[] = [];
    const watched: typeof startTool = (file, args, options) => {
      dumps.push({ args: [...args], env: options.env });
      return startTool(file, args, options);
    };
    const at = new Date('2026-12-04T12:00:00.000Z');
    // Fixed secrets, so a check for them can't be fooled by a short random word that happens to
    // be a table's name; each export draws the next set.
    const drawn = [
      { words: SECRET_WORDS[0], password: SECRET_PASSWORDS[0] },
      { words: SECRET_WORDS[1], password: SECRET_PASSWORDS[1] },
    ];
    let draw = 0;
    const seams: ExportSeams = {
      startTool: watched,
      now: () => at,
      newWords: () => [...(drawn[draw]?.words ?? [])],
      newPassword: () => {
        const password = drawn[draw]?.password ?? '';
        draw += 1;
        return password;
      },
    };
    const first = await exportWith(['--out', out, '--pg-bin', pgBin ?? ''], source.env, seams);
    if (!first.answer.ok) throw new Error([...first.out, ...first.err].join('\n'));
    const unlockPath = join(out, `${first.answer.result.file}.unlock.txt`);
    const unlockBytes = readFileSync(unlockPath);
    const { words, password } = readUnlockFile(unlockPath);
    expect(words).toEqual(SECRET_WORDS[0]);
    expect(password.replace(/-/g, '')).toBe(SECRET_PASSWORDS[0]);

    // Locked to this account and Administrators (0600 elsewhere).
    expect(checkKeyFileLocked(unlockPath)).toEqual({ ok: true });

    // A second export in the same second takes the next name, and the first unlock file stays.
    const second = await exportWith(['--out', out, '--pg-bin', pgBin ?? ''], source.env, seams);
    if (!second.answer.ok) throw new Error('the second export failed');
    expect(second.answer.result.file).not.toBe(first.answer.result.file);
    expect(readFileSync(unlockPath).equals(unlockBytes)).toBe(true);
    const secondUnlock = readUnlockFile(join(out, `${second.answer.result.file}.unlock.txt`));
    expect(secondUnlock.words).toEqual(SECRET_WORDS[1]);
    // The second backup opens with its own words, not the first's.
    await stage(join(out, second.answer.result.file), {
      method: 'sheet',
      words: secondUnlock.words,
    });

    // A refusal says nothing secret either.
    const refused = await exportWith(['--out', join(out, 'missing')], source.env, seams);
    expect(refused.answer.ok).toBe(false);

    // pg_dump got the password only through its environment.
    expect(dumps.length).toBe(2);
    for (const dump of dumps) {
      expect(dump.args.join(' ')).not.toContain(source.rolePassword);
      expect(dump.env.PGPASSWORD).toBe(source.rolePassword);
    }

    // No line printed holds a word, the password (whole or in groups), the URL's password or the
    // key; nor does a backup file, which holds the words and the password not at all.
    const key = readFileSync(source.keyPath, 'latin1').trim();
    const passwords = SECRET_PASSWORDS.flatMap((raw) => [
      raw,
      formatBackupPassword(raw),
      ...formatBackupPassword(raw).split('-'),
    ]);
    const printed = [first, second, refused].flatMap((run) => [...run.out, ...run.err]).join('\n');
    for (const secret of [...SECRET_WORDS.flat(), ...passwords, source.rolePassword, key]) {
      expect(printed.toLowerCase().includes(secret.toLowerCase()), secret).toBe(false);
    }
    const backups = [first.answer.result.file, second.answer.result.file].map((name) =>
      readFileSync(join(out, name), 'latin1'),
    );
    for (const secret of [...SECRET_WORDS.flat(), ...SECRET_PASSWORDS]) {
      for (const backup of backups) expect(backup.includes(secret), secret).toBe(false);
    }
  });
});
