import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { asc } from 'drizzle-orm';
import postgres from 'postgres';
import { afterEach, expect, it, vi } from 'vitest';
import { buildApp } from '../../src/app';
import { chainAuditLog, verifyAuditChain } from '../../src/audit/chain';
import { base32Decode } from '../../src/auth/mfa/base32';
import { loadConfig } from '../../src/config';
import { openPgDb, WRITE_LOCK_KEY } from '../../src/db';
import { assessment, auditEvent, evidenceItem, evidenceLink, user } from '../../src/db/tables';
import { describeUrl } from '../../src/security/database-url';
import { signInThroughApi } from '../../src/testing/harness';
import { leaseDatabase, type Lease } from '../../src/testing/pg/databases';
import { describePg, pgTestUrl } from '../../src/testing/pg/env';
import { createScratchDatabase, type ScratchDatabase } from '../../src/testing/pg/scratch';
import { createMemoryStore, type MemoryFileStore } from '../../storage';
import { runPgMigrations } from '../pg/migrate';
import { migrateSqliteToPostgres, type HookPoint, type MigrationStore } from './migrate';
import { addRow, emptyDigest, sameRows } from './rows';
import { POSTGRES_ONLY_TABLES, TABLE_NAMES, TABLES, tableSpec, type TableSpec } from './tables';
import { targetDigest } from './target';
import {
  buildSqliteFixture,
  editFixture,
  FIXTURE_IDS,
  FIXTURE_SECRET_KEY,
  type FixtureOptions,
  type SqliteFixture,
} from './testing/fixture';
import { suiteTempDir } from '../../src/testing/temp-dir';

const tempDir = suiteTempDir();

// The tool against a real Postgres (TEST_DATABASE_URL), each run into a scratch database of its
// own, with a memory bucket (the store is a seam from code; cli.pg.test.ts runs it on RustFS).

/** While `recording`, the time limits of every pool `openPgDb` opens, read as it closes. */
const poolLimits = vi.hoisted(() => ({
  recording: false,
  seen: [] as { statement: string; idle: string }[],
}));

// The real openPgDb, every pool a real one; while recording, each pool's close first asks the
// server for its connection's time limits, so a test sees what the tool's own sessions run under.
vi.mock('../../src/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/db')>();
  const openPgDb: typeof actual.openPgDb = (...args) => {
    const handle = actual.openPgDb(...args);
    if (!poolLimits.recording) return handle;
    return {
      ...handle,
      close: async () => {
        const [row] = await handle.sql<{ statement: string; idle: string }[]>`
          select current_setting('statement_timeout') as statement,
            current_setting('idle_in_transaction_session_timeout') as idle`;
        if (row !== undefined) poolLimits.seen.push({ ...row });
        await handle.close();
      },
    };
  };
  return { ...actual, openPgDb };
});

/** The app's clock in these tests: after every timestamp the fixture holds. */
const NOW = new Date('2026-11-30T12:00:00.000Z');

const dirs: string[] = [];
const scratches: ScratchDatabase[] = [];
const leases: Lease[] = [];
afterEach(async () => {
  for (const lease of leases.splice(0)) await lease.release();
  for (const scratch of scratches.splice(0)) await scratch.drop();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function scratchDir(): string {
  const dir = tempDir('migrate-test');
  dirs.push(dir);
  return dir;
}

async function fixture(options: FixtureOptions = {}): Promise<SqliteFixture> {
  return buildSqliteFixture(join(scratchDir(), 'install'), options);
}

/** An empty, unmigrated database of its own on the test server. */
async function target(label: string): Promise<ScratchDatabase> {
  const db = await createScratchDatabase(pgTestUrl() ?? '', label);
  scratches.push(db);
  return db;
}

interface Bucket extends MigrationStore {
  held: MemoryFileStore;
  checks: number;
}

/** A memory bucket; `failPut` makes that put (1-based) fail, `otherBytes` every read wrong. */
function memoryBucket(plant: { failPut?: number; otherBytes?: boolean } = {}): Bucket {
  const held = createMemoryStore();
  let puts = 0;
  const bucket: Bucket = {
    held,
    checks: 0,
    checkBucket() {
      bucket.checks += 1;
      return Promise.resolve();
    },
    put(bytes) {
      puts += 1;
      if (puts === plant.failPut) {
        return Promise.reject(new Error(`planted failure of put ${String(puts)}`));
      }
      return held.put(bytes);
    },
    get(key, sha256) {
      if (plant.otherBytes === true) return Promise.resolve(new TextEncoder().encode('other'));
      return held.get(key, sha256);
    },
  };
  return bucket;
}

function configFor(db: ScratchDatabase, install: SqliteFixture) {
  return loadConfig({
    DATABASE_URL: db.url,
    S3_ENDPOINT: 'http://127.0.0.1:9',
    S3_BUCKET: 'rampart',
    S3_ACCESS_KEY_ID: 'migrate-test',
    // nosemgrep: generic.secrets.security.detected-generic-secret.detected-generic-secret — a placeholder for a memory bucket
    S3_SECRET_ACCESS_KEY: 'migrate-test-secret', // gitleaks:allow
    S3_REGION: 'us-east-1',
    SECRET_KEY_PATH: install.keyPath,
  });
}

interface Run {
  ok: boolean;
  lines: string[];
  /** Where the run made its work folder: empty again after every run. */
  tempRoot: string;
}

async function run(
  install: SqliteFixture,
  db: ScratchDatabase,
  options: { check?: boolean; store?: MigrationStore; hook?: (point: HookPoint) => unknown } = {},
): Promise<Run> {
  const lines: string[] = [];
  const tempRoot = scratchDir();
  const { hook } = options;
  const result = await migrateSqliteToPostgres({
    sqlitePath: install.sqlitePath,
    filesPath: install.filesPath,
    check: options.check ?? false,
    config: configFor(db, install),
    print: (line) => lines.push(line),
    store: options.store ?? memoryBucket(),
    now: () => NOW,
    tempRoot,
    ...(hook === undefined
      ? {}
      : {
          hook: async (point: HookPoint) => {
            await hook(point);
          },
        }),
  });
  return { ok: result.ok, lines, tempRoot };
}

/** Runs `read` on a connection of its own to the database `db`. */
async function onTarget<T>(
  db: ScratchDatabase,
  read: (sql: postgres.Sql) => Promise<T>,
): Promise<T> {
  const sql = postgres(db.url, { max: 1, onnotice: () => undefined });
  try {
    return await read(sql);
  } finally {
    await sql.end({ timeout: 5 });
  }
}

/** Rows per table in the target, and -1 for a table it doesn't have. */
async function targetCounts(db: ScratchDatabase): Promise<Record<string, number>> {
  return onTarget(db, async (sql) => {
    const present = new Set(
      (
        await sql<{ name: string }[]>`
          select c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where n.nspname = 'public' and c.relkind = 'r'`
      ).map((row) => row.name),
    );
    const counts: Record<string, number> = {};
    for (const name of TABLE_NAMES) {
      counts[name] = present.has(name)
        ? ((await sql.unsafe<{ n: number }[]>(`select count(*)::int as n from "${name}"`))[0]?.n ??
          0)
        : -1;
    }
    return counts;
  });
}

const allEmpty = () => Object.fromEntries(TABLE_NAMES.map((name) => [name, 0]));

/** Rows in `table` of the target, or null when it has no such table. */
function rowsOf(db: ScratchDatabase, table: string): Promise<number | null> {
  return onTarget(db, async (sql) => {
    const [row] = await sql<{ present: boolean }[]>`
      select to_regclass(${`public.${table}`}) is not null as present`;
    if (row?.present !== true) return null;
    const [count] = await sql.unsafe<{ n: number }[]>(`select count(*)::int as n from "${table}"`);
    return count?.n ?? 0;
  });
}

const NOTHING_WRITTEN = 'Nothing was written to Postgres; the source is unchanged.';
const notEmpty = (db: ScratchDatabase) =>
  `RESULT: FAILED: the target database ${describeUrl(db.url)} isn't empty: give the tool a new, empty database (one an app start has migrated is fine)`;

/** A byte copy of the fixture's database, opened, so the test reads it without touching it. */
function lookAt(install: SqliteFixture): Database.Database {
  const path = join(scratchDir(), 'look.sqlite');
  writeFileSync(path, readFileSync(install.sqlitePath));
  if (install.walPath !== null) writeFileSync(`${path}-wal`, readFileSync(install.walPath));
  return new Database(path);
}

/** Each row of `spec` as JSON of its values in schema order, booleans as true/false, sorted. */
function sqliteRows(sqlite: Database.Database, spec: TableSpec): string[] {
  const columns = spec.columns.map((column) => `"${column.name}"`).join(', ');
  const rows = sqlite
    .prepare(`select ${columns} from "${spec.name}"`)
    .raw(true)
    .all() as unknown[][];
  return rows
    .map((row) =>
      JSON.stringify(
        row.map((value, at) =>
          spec.columns[at]?.kind === 'boolean' && value !== null ? value === 1 : value,
        ),
      ),
    )
    .sort();
}

async function postgresRows(sql: postgres.Sql, spec: TableSpec): Promise<string[]> {
  const columns = spec.columns.map((column) => `"${column.name}"`).join(', ');
  const rows = await sql.unsafe<Record<string, unknown>[]>(`select ${columns} from "${spec.name}"`);
  return rows.map((row) => JSON.stringify(spec.columns.map((column) => row[column.name]))).sort();
}

function noWorkFolder(result: Run): void {
  expect(readdirSync(result.tempRoot)).toEqual([]);
}

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

describePg('the SQLite-to-Postgres copy', () => {
  it('moves a full install and verifies it', async () => {
    const install = await fixture();
    const db = await target('m1full');
    const bucket = memoryBucket();
    const result = await run(install, db, { store: bucket });

    const main = readFileSync(install.sqlitePath);
    const objects = install.files.reduce((sum, file) => sum + file.bytes.byteLength, 0);
    expect(result.lines).toEqual([
      `Source: ${install.sqlitePath}, ${String(main.byteLength)} bytes, SHA-256 ${sha256(main)}; write-ahead log none`,
      'Schema: migration 0006',
      `Key: the key file ${install.keyPath}; opens 2 of 2 sealed two-step secrets`,
      `Target: ${describeUrl(db.url)}, empty; bucket rampart at http://127.0.0.1:9, checked`,
      ...TABLE_NAMES.map((name) => {
        const n = String(install.rows[name]);
        return `Table ${name}: source ${n}, target ${n}, rows match`;
      }),
      'Next ids: audit_event 13, mfa_recovery_code 21, password_history 4',
      `Files: 4 versions, 3 objects, ${String(objects)} bytes, each SHA-256 matched after read-back`,
      `Audit chain: Verify ok, 12 of 12 events, head ${install.audit.head ?? ''}`,
      'Source unchanged: SHA-256 the same before and after',
      'RESULT: OK',
    ]);
    expect(result.ok).toBe(true);
    expect(bucket.checks).toBe(1);
    noWorkFolder(result);

    // Every row is byte for byte the source's: ids, timestamps, hashes and all.
    const sqlite = lookAt(install);
    try {
      await onTarget(db, async (sql) => {
        for (const spec of TABLES) {
          expect(await postgresRows(sql, spec), spec.name).toEqual(sqliteRows(sqlite, spec));
        }
        // Rule 4: each identity's next id is one past its max id or sqlite_sequence.
        const next = await sql<{ table: string; next: number }[]>`
          select 'audit_event' as table, nextval(pg_get_serial_sequence('audit_event', 'id'))::int as next
          union all select 'mfa_recovery_code', nextval(pg_get_serial_sequence('mfa_recovery_code', 'id'))::int
          union all select 'password_history', nextval(pg_get_serial_sequence('password_history', 'id'))::int`;
        expect(Object.fromEntries(next.map((row) => [row.table, row.next]))).toEqual({
          audit_event: 13,
          mfa_recovery_code: (install.sequences.mfa_recovery_code ?? 0) + 1,
          password_history: (install.sequences.password_history ?? 0) + 1,
        });
      });
    } finally {
      sqlite.close();
    }

    // The app's own Verify passes over every event, ending at the source's head.
    const handle = openPgDb(db.url, { max: 1 });
    try {
      expect(await verifyAuditChain(handle.db, NOW)).toMatchObject({
        ok: true,
        checked: 12,
        total: 12,
        headHash: install.audit.head,
        firstBroken: null,
      });
    } finally {
      await handle.close();
    }

    // Each distinct file is one object holding its bytes.
    expect(bucket.held.keys().sort()).toEqual(install.files.map((file) => file.sha256).sort());
    for (const file of install.files) {
      expect(Buffer.from(await bucket.held.get(file.sha256, file.sha256))).toEqual(
        Buffer.from(file.bytes),
      );
    }
  });

  it('the app runs on the moved data', async () => {
    const install = await fixture();
    const db = await target('m1app');
    const bucket = memoryBucket();
    const result = await run(install, db, { store: bucket });
    expect(result.lines.at(-1)).toBe('RESULT: OK');
    const nextIds = Object.fromEntries(
      (result.lines.find((line) => line.startsWith('Next ids: ')) ?? '')
        .slice('Next ids: '.length)
        .split(', ')
        .map((part) => {
          const [table = '', id = ''] = part.split(' ');
          return [table, Number(id)];
        }),
    );

    const handle = openPgDb(db.url, { max: 2 });
    const config = loadConfig({
      DATABASE_URL: db.url,
      RAMPART_SECRET_KEY: FIXTURE_SECRET_KEY,
      RATE_LIMIT_MULTIPLIER: '1000',
      LOG_LEVEL: 'silent',
    });
    const app = buildApp({ config, db: handle.db, store: bucket.held, now: () => NOW });
    try {
      const notice = (await app.inject({ method: 'GET', url: '/api/session' })).json<{
        signInNotice: { digest: string } | null;
      }>().signInNotice;
      const secrets = new Map([
        [install.admin.email, base32Decode(install.admin.totpSecret ?? '')],
      ]);
      const payload = (email: string, password: string) => ({
        email,
        password,
        ...(notice === null ? {} : { noticeDigest: notice.digest }),
      });

      // The admin signs in with password and TOTP; the app's first event takes the next id.
      const admin = await signInThroughApi(
        app,
        '/api/session',
        payload(install.admin.email, install.admin.password),
        { at: NOW, secrets },
      );
      const events = await handle.db
        .select({ id: auditEvent.id, action: auditEvent.action })
        .from(auditEvent)
        .orderBy(asc(auditEvent.id));
      expect(events[12]?.id).toBe(nextIds.audit_event);
      expect(events.slice(12).map((event) => event.action)).toContain('auth.mfa_verified');

      // It shows the assessment, and the PDF downloads byte-identical, as do the others.
      const view = await app.inject({ method: 'GET', url: '/api/assessment', headers: admin });
      expect(view.statusCode).toBe(200);
      expect(view.json<{ assessment: { id: string } }>().assessment.id).toBe(
        FIXTURE_IDS.assessment,
      );
      const files: [string, string][] = [
        [`/api/evidence/${FIXTURE_IDS.evidenceFiles}/versions/1/file`, 'ssp-export.pdf'],
        [`/api/evidence/${FIXTURE_IDS.evidenceFiles}/versions/2/file`, 'network.png'],
        [`/api/evidence/${FIXTURE_IDS.evidenceFiles}/versions/3/file`, 'ssp-export.pdf'],
        [`/api/policies/${FIXTURE_IDS.policy}/versions/1/file`, 'access-control-policy.docx'],
      ];
      for (const [url, name] of files) {
        const download = await app.inject({ method: 'GET', url, headers: admin });
        expect(download.statusCode, url).toBe(200);
        const file = install.files.find((candidate) => candidate.name === name);
        expect(download.rawPayload, url).toEqual(Buffer.from(file?.bytes ?? []));
      }

      // A password change's history row takes the next id.
      const changed = await app.inject({
        method: 'POST',
        url: '/api/session/password',
        headers: { ...admin, 'content-type': 'application/json' },
        payload: JSON.stringify({
          currentPassword: install.admin.password,
          newPassword: 'fixture admin passphrase four',
        }),
      });
      expect(changed.statusCode, changed.body).toBe(200);
      const history = await handle.sql<{ id: number }[]>`
        select id from password_history order by id`;
      expect(history.at(-1)?.id).toBe(nextIds.password_history);

      // The contributor finishes the enrollment they started; their new codes take the next ids.
      await signInThroughApi(
        app,
        '/api/session',
        payload(install.contributor.email, install.contributor.password),
        { at: NOW, secrets: new Map() },
      );
      const codes = await handle.sql<{ id: number }[]>`
        select id from mfa_recovery_code where user_id = ${FIXTURE_IDS.contributor} order by id`;
      expect(codes).toHaveLength(10);
      expect(codes[0]?.id).toBe(nextIds.mfa_recovery_code);

      // And the log the app kept writing still verifies.
      const verify = await verifyAuditChain(handle.db, NOW);
      expect(verify.ok).toBe(true);
      expect(verify.total).toBeGreaterThan(12);
    } finally {
      await app.close();
      await handle.close();
    }
  });

  it('legacy logs and older sources', async () => {
    const legacy = await fixture({ chain: 'legacy' });
    const db = await target('m1legacy');
    const moved = await run(legacy, db);
    expect(moved.lines.at(-1)).toBe('RESULT: OK');

    // The same rows, unchained, into a database the app's own first start chains.
    const lease = await leaseDatabase();
    leases.push(lease);
    const sqlite = lookAt(legacy);
    try {
      await lease.handle.db.insert(assessment).values({
        id: FIXTURE_IDS.assessment,
        catalogVersion: 'nist-800-171-r2@1.0.0',
      });
      for (const id of [FIXTURE_IDS.admin, FIXTURE_IDS.contributor]) {
        await lease.handle.db.insert(user).values({
          id,
          email: `${id}@x.example`,
          displayName: id,
          role: 'admin',
          passwordHash: 'x',
        });
      }
      const rows = sqlite.prepare('select * from audit_event order by id').all() as Record<
        string,
        string | number | null
      >[];
      await lease.handle.db.insert(auditEvent).values(
        rows.map((row) => ({
          id: Number(row.id),
          at: String(row.at),
          actorUserId: row.actor_user_id as string | null,
          assessmentId: row.assessment_id as string | null,
          action: String(row.action),
          entityType: String(row.entity_type),
          entityId: String(row.entity_id),
          before: row.before as string | null,
          after: row.after as string | null,
          requestId: row.request_id as string | null,
        })),
      );
    } finally {
      sqlite.close();
    }
    expect(await chainAuditLog(lease.handle.db)).toEqual({ chained: 12, unchained: 0 });
    const byApp = await lease.handle.sql<{ id: number; prev_hash: string; hash: string }[]>`
      select id, prev_hash, hash from audit_event order by id`;
    const byTool = await onTarget(
      db,
      (sql) => sql<{ id: number; prev_hash: string; hash: string }[]>`
        select id, prev_hash, hash from audit_event order by id`,
    );
    expect(byTool.map((row) => ({ ...row }))).toEqual(byApp.map((row) => ({ ...row })));
    expect(moved.lines).toContain(
      `Audit chain: Verify ok, 12 of 12 events, 12 legacy events chained, head ${byApp.at(-1)?.hash ?? ''}`,
    );

    // A 0004 source moves, brought to 0006 in the copy, with Verify ok over the filled chain.
    const old = await fixture({ level: 4 });
    const before = sha256(readFileSync(old.sqlitePath));
    const db4 = await target('m1level4');
    const older = await run(old, db4);
    expect(older.lines).toContain('Schema: migration 0004, brought to 0006 in the working copy');
    expect(older.lines).toContain(
      `Key: the key file ${old.keyPath}; opens 0 of 0 sealed two-step secrets: no one has set up two-step sign-in`,
    );
    expect(older.lines).toContain(
      'Next ids: audit_event 13, mfa_recovery_code 1, password_history 1',
    );
    expect(older.lines.at(-1)).toBe('RESULT: OK');
    expect(sha256(readFileSync(old.sqlitePath))).toBe(before);
    const handle = openPgDb(db4.url, { max: 1 });
    try {
      expect(await verifyAuditChain(handle.db, NOW)).toMatchObject({ ok: true, checked: 12 });
    } finally {
      await handle.close();
    }
  });

  it("refuses a target that isn't empty", async () => {
    const install = await fixture();
    const nothingWritten = 'Nothing was written to Postgres; the source is unchanged.';

    const oneUser = await target('m1oneuser');
    await runPgMigrations(oneUser.url);
    await onTarget(oneUser, async (sql) => {
      await sql`insert into "user" (id, email, display_name, role, password_hash)
        values ('u1', 'someone@example.com', 'Someone', 'admin', 'x')`;
    });
    const before = await targetCounts(oneUser);
    const refused = await run(install, oneUser);
    expect(refused.ok).toBe(false);
    expect(refused.lines.slice(-4)).toEqual([
      `Key: the key file ${install.keyPath}; opens 2 of 2 sealed two-step secrets`,
      '  table user holds 1 row',
      `RESULT: FAILED: the target database ${describeUrl(oneUser.url)} isn't empty: give the tool a new, empty database (one an app start has migrated is fine)`,
      nothingWritten,
    ]);
    expect(await targetCounts(oneUser)).toEqual(before);
    noWorkFolder(refused);

    const unknown = await target('m1unknown');
    await onTarget(unknown, (sql) => sql`create table notes (id integer)`);
    const other = await run(install, unknown);
    expect(other.lines.slice(-3)).toEqual([
      "  table notes isn't one of Rampart's",
      `RESULT: FAILED: the target database ${describeUrl(unknown.url)} isn't empty: give the tool a new, empty database (one an app start has migrated is fine)`,
      nothingWritten,
    ]);
    expect(await targetCounts(unknown)).toEqual(
      Object.fromEntries(TABLE_NAMES.map((name) => [name, -1])),
    );

    // After the app's setup: every table it wrote to is named with its count.
    const setUp = await target('m1setup');
    await runPgMigrations(setUp.url);
    const handle = openPgDb(setUp.url, { max: 1 });
    try {
      const app = buildApp({
        config: loadConfig({ DATABASE_URL: setUp.url, LOG_LEVEL: 'silent' }),
        db: handle.db,
        store: createMemoryStore(),
        now: () => NOW,
      });
      try {
        const response = await app.inject({
          method: 'POST',
          url: '/api/setup',
          headers: { 'content-type': 'application/json' },
          payload: JSON.stringify({
            email: 'new@example.com',
            displayName: 'New',
            password: 'a new install passphrase',
          }),
        });
        expect(response.statusCode).toBe(201);
      } finally {
        await app.close();
      }
    } finally {
      await handle.close();
    }
    const written = await targetCounts(setUp);
    const afterSetup = await run(install, setUp);
    const named = Object.entries(written)
      .filter(([, n]) => n > 0)
      .map(([name, n]) => `  table ${name} holds ${String(n)} row${n === 1 ? '' : 's'}`);
    expect(named.length).toBeGreaterThan(1);
    expect(afterSetup.lines.slice(-2 - named.length, -2)).toEqual(named);
    expect(afterSetup.lines.at(-2)).toMatch(/^RESULT: FAILED: the target database .* isn't empty/);
    expect(await targetCounts(setUp)).toEqual(written);

    // A target with only the schema, as an app start leaves it, is accepted.
    const schemaOnly = await target('m1schema');
    await runPgMigrations(schemaOnly.url);
    expect((await run(install, schemaOnly)).lines.at(-1)).toBe('RESULT: OK');
  });

  it('the tool leaves ops_settings to the app', async () => {
    const install = await fixture();

    // A full install copies, and the Postgres-only table is there, empty, and in no line.
    const db = await target('m1ops');
    const copied = await run(install, db);
    expect(copied.lines.at(-1)).toBe('RESULT: OK');
    expect(await rowsOf(db, 'ops_settings')).toBe(0);
    expect(copied.lines.filter((line) => line.includes('ops_settings'))).toEqual([]);
    expect(TABLE_NAMES).toHaveLength(25);
    expect(TABLE_NAMES).not.toContain('ops_settings');

    // A target where the app already saved a setting isn't empty: refused, naming the table.
    const saved = await target('m1opsrow');
    await runPgMigrations(saved.url);
    await onTarget(
      saved,
      (sql) => sql`insert into ops_settings (key, value, updated_by, updated_at)
        values ('helper', 'null', null, '2026-11-30T00:00:00.000Z')`,
    );
    const refused = await run(install, saved);
    expect(refused.ok).toBe(false);
    expect(refused.lines.slice(-3)).toEqual([
      '  table ops_settings holds 1 row',
      notEmpty(saved),
      NOTHING_WRITTEN,
    ]);
    expect(await rowsOf(saved, 'ops_settings')).toBe(1);
    expect(await targetCounts(saved)).toEqual(allEmpty());
    noWorkFolder(refused);
  });

  it('the tool leaves the AI draft store to the app', async () => {
    const install = await fixture();
    expect(POSTGRES_ONLY_TABLES).toContain('ssp_ai_draft');
    expect(TABLE_NAMES).not.toContain('ssp_ai_draft');

    // A full install copies, and the draft store is there, empty, and in no line.
    const db = await target('m1draft');
    const copied = await run(install, db);
    expect(copied.lines.at(-1)).toBe('RESULT: OK');
    expect(await rowsOf(db, 'ssp_ai_draft')).toBe(0);
    expect(copied.lines.filter((line) => line.includes('ssp_ai_draft'))).toEqual([]);

    // A target holding a draft isn't empty: refused, naming it beside the rows it needs.
    const drafted = await target('m1draftrow');
    await runPgMigrations(drafted.url);
    await onTarget(drafted, (sql) =>
      sql.unsafe(`
        insert into "user" (id, email, display_name, role, password_hash)
          values ('u1', 'a@example.com', 'A', 'admin', 'x');
        insert into assessment (id, catalog_version) values ('a1', 'cat@1');
        insert into ssp_ai_draft (id, assessment_id, requirement_id, state, queued_by, queued_at)
          values ('00000000-0000-4000-8000-000000000001', 'a1', '3.1.1', 'queued', 'u1',
            '2026-12-11T00:00:00.000Z');`),
    );
    const refused = await run(install, drafted);
    expect(refused.ok).toBe(false);
    expect(refused.lines.slice(-5)).toEqual([
      '  table assessment holds 1 row',
      '  table ssp_ai_draft holds 1 row',
      '  table user holds 1 row',
      notEmpty(drafted),
      NOTHING_WRITTEN,
    ]);
    expect(await rowsOf(drafted, 'ssp_ai_draft')).toBe(1);
    noWorkFolder(refused);
  });

  it('the tool leaves the virus check store to the app', async () => {
    const install = await fixture();
    expect(POSTGRES_ONLY_TABLES).toEqual([
      'ops_settings',
      'ssp_ai_draft',
      'file_scan',
      'refused_upload',
    ]);
    expect(TABLE_NAMES).toHaveLength(25);
    for (const table of ['file_scan', 'refused_upload']) expect(TABLE_NAMES).not.toContain(table);

    // A full install copies, and both tables are there, empty, and in no line.
    const db = await target('m1scan');
    const copied = await run(install, db);
    expect(copied.lines.at(-1)).toBe('RESULT: OK');
    for (const table of ['file_scan', 'refused_upload']) {
      expect(await rowsOf(db, table), table).toBe(0);
      expect(copied.lines.filter((line) => line.includes(table))).toEqual([]);
    }

    // A target holding a scan record and a refused upload isn't empty: refused, naming both.
    const scanned = await target('m1scanrow');
    await runPgMigrations(scanned.url);
    await onTarget(scanned, (sql) =>
      sql.unsafe(`
        insert into "user" (id, email, display_name, role, password_hash)
          values ('u1', 'a@example.com', 'A', 'admin', 'x');
        insert into file_scan (sha256, state, antivirus, threat, checked_at)
          values ('${'a'.repeat(64)}', 'clean', 'Norton 360', null, '2026-12-12T00:00:00.000Z');
        insert into refused_upload (id, file_name, sha256, size, threat, antivirus, place,
          item_id, uploaded_by, uploaded_at)
          values ('00000000-0000-4000-8000-000000000001', 'invoice.pdf', '${'b'.repeat(64)}', 10,
            'Malware found', null, 'evidence', 'e1', 'u1', '2026-12-12T00:00:00.000Z');`),
    );
    const refused = await run(install, scanned);
    expect(refused.ok).toBe(false);
    expect(refused.lines.slice(-5)).toEqual([
      '  table file_scan holds 1 row',
      '  table refused_upload holds 1 row',
      '  table user holds 1 row',
      notEmpty(scanned),
      NOTHING_WRITTEN,
    ]);
    expect(await rowsOf(scanned, 'file_scan')).toBe(1);
    expect(await rowsOf(scanned, 'refused_upload')).toBe(1);
    noWorkFolder(refused);
  });

  it('a failed run leaves the target empty and re-runnable', { timeout: 120_000 }, async () => {
    const install = await fixture();
    const db = await target('m1failed');
    const nothingWritten = 'Nothing was written to Postgres; the source is unchanged.';

    let tables = 0;
    const tenth = await run(install, db, {
      hook: (point) => {
        if (point.startsWith('table:') && (tables += 1) === 10) {
          throw new Error('planted failure after the 10th table');
        }
      },
    });
    expect(tenth.lines.slice(-2)).toEqual([
      'RESULT: FAILED: Error: planted failure after the 10th table',
      nothingWritten,
    ]);
    expect(await targetCounts(db)).toEqual(allEmpty());
    noWorkFolder(tenth);

    const put = await run(install, db, { store: memoryBucket({ failPut: 2 }) });
    expect(put.lines.at(-2)).toMatch(/^RESULT: FAILED: the bucket refused the file [0-9a-f]{64}: /);
    expect(put.lines.at(-2)).toContain('planted failure of put 2');
    expect(put.lines.at(-1)).toBe(nothingWritten);
    expect(await targetCounts(db)).toEqual(allEmpty());
    noWorkFolder(put);

    const readBack = await run(install, db, { store: memoryBucket({ otherBytes: true }) });
    expect(readBack.lines.at(-2)).toMatch(
      /^RESULT: FAILED: the bucket gave back other bytes for the file [0-9a-f]{64}/,
    );
    expect(await targetCounts(db)).toEqual(allEmpty());
    noWorkFolder(readBack);

    // The old app writes while the copy is in its transaction: it rolls back.
    const changed = await run(install, db, {
      hook: (point) => {
        if (point === 'before-commit') {
          editFixture(install, (sqlite) => {
            sqlite.exec("update settings set sign_in_notice = 'Changed by the old app'");
          });
        }
      },
    });
    expect(changed.lines.slice(-2)).toEqual([
      'RESULT: FAILED: the source changed during the run: stop the old app, then run again',
      'Nothing was written to Postgres; the source changed during the run, so stop the old app before the next run.',
    ]);
    expect(await targetCounts(db)).toEqual(allEmpty());
    noWorkFolder(changed);

    // Every failure left the target empty: the next run succeeds on it.
    const next = await run(install, db);
    expect(next.lines.at(-1)).toBe('RESULT: OK');
    noWorkFolder(next);

    // A change after the commit fails the run: the rows stay, and the next run needs a new one.
    const late = await target('m1late');
    const after = await run(install, late, {
      hook: (point) => {
        if (point === 'committed') {
          editFixture(install, (sqlite) => {
            sqlite.exec("update settings set sign_in_notice = 'Changed again by the old app'");
          });
        }
      },
    });
    expect(after.ok).toBe(false);
    expect(after.lines.slice(-2)).toEqual([
      'RESULT: FAILED: the source changed during the run: stop the old app, then use a new empty database',
      'The rows stay in Postgres: run again only into a new, empty database.',
    ]);
    expect((await targetCounts(late)).settings).toBe(1);
    noWorkFolder(after);

    // So does a write by anything else after the commit: Verify's database isn't the source.
    const written = await target('m1written');
    const other = await run(install, written, {
      hook: async (point) => {
        if (point === 'committed') {
          await onTarget(
            written,
            (sql) => sql`update settings set sign_in_notice = 'Not the source'`,
          );
        }
      },
    });
    expect(other.lines).toContain('Table settings: source 1, target 1, rows DIFFER');
    expect(other.lines.at(-2)).toBe(
      'RESULT: FAILED: after the commit, the rows in settings differ from the source: something else wrote to the target, so run again into a new, empty database',
    );

    // Rows that change between their insert and the check, in the transaction: it rolls back.
    const altered = await target('m1altered');
    const differ = await run(install, altered, {
      hook: async (point) => {
        if (point !== 'schema') return;
        await onTarget(altered, (sql) =>
          sql.unsafe(`
            create function public.planted_notice() returns trigger language plpgsql as $fn$
            begin new.sign_in_notice := 'Not what the source holds'; return new; end $fn$;
            create trigger planted_notice before insert on settings
            for each row execute function public.planted_notice();`),
        );
      },
    });
    expect(differ.lines.slice(-3)).toEqual([
      '  Table settings: source 1, target 1, rows DIFFER',
      "RESULT: FAILED: the rows Postgres holds after the copy don't match the source in settings, so nothing was committed",
      nothingWritten,
    ]);
    expect(await targetCounts(altered)).toEqual(allEmpty());
    noWorkFolder(differ);
  });

  it('the copy runs alone', { timeout: 120_000 }, async () => {
    const install = await fixture();

    // The app's write lock held by another connection for longer than the wait.
    const locked = await target('m1lock');
    const holder = postgres(locked.url, { max: 1, onnotice: () => undefined });
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let lockTaken: () => void = () => undefined;
    const taken = new Promise<void>((resolve) => {
      lockTaken = resolve;
    });
    const holding = holder.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(${WRITE_LOCK_KEY})`;
      lockTaken();
      await held;
    });
    await taken;
    const started = Date.now();
    const waited = await run(install, locked);
    const elapsed = Date.now() - started;
    release();
    await holding;
    await holder.end({ timeout: 5 });
    expect(waited.lines.slice(-2)).toEqual([
      "RESULT: FAILED: the app's write lock on the target was held for more than 10 s: stop the app that uses it, then run again",
      'Nothing was written to Postgres; the source is unchanged.',
    ]);
    expect(elapsed).toBeGreaterThanOrEqual(9_500);
    expect(await targetCounts(locked)).toEqual(allEmpty());
    noWorkFolder(waited);

    // Two runs at once: one moves the install, the other finds the target not empty.
    const twice = await target('m1twice');
    const results = await Promise.all([run(install, twice), run(install, twice)]);
    expect(results.map((result) => result.ok).sort()).toEqual([false, true]);
    const loser = results.find((result) => !result.ok);
    expect(loser?.lines.at(-2)).toMatch(/^RESULT: FAILED: the target database .* isn't empty/);
    expect((await targetCounts(twice)).audit_event).toBe(12);
  });

  it('a large log moves in batches', { timeout: 120_000 }, async () => {
    const install = await fixture({ auditEvents: 12_000 });
    const db = await target('m1large');
    const result = await run(install, db);
    expect(result.lines).toContain('Table audit_event: source 12000, target 12000, rows match');
    expect(result.lines).toContain(
      `Audit chain: Verify ok, 12000 of 12000 events, head ${install.audit.head ?? ''}`,
    );
    expect(result.lines.at(-1)).toBe('RESULT: OK');
  });

  it('a table past one page is read back whole, by its composite key', async () => {
    const lease = await leaseDatabase();
    leases.push(lease);
    const { db, sql } = lease.handle;
    await db.insert(assessment).values({ id: 'a1', catalogVersion: 'nist-800-171-r2@1.0.0' });
    await db.insert(user).values({
      id: 'u1',
      email: 'u1@x.example',
      displayName: 'U',
      role: 'admin',
      passwordHash: 'x',
    });
    const stamp = { assessmentId: 'a1', containsCui: false, createdBy: 'u1', updatedBy: 'u1' };
    const at = { createdAt: NOW.toISOString(), updatedAt: NOW.toISOString() };
    await db.insert(evidenceItem).values([
      { id: 'E1', title: 'upper', ...stamp, ...at },
      { id: 'e1', title: 'lower', ...stamp, ...at },
    ]);
    // Upper and lower case side by side: byte order (COLLATE "C") and a locale's order differ,
    // so a key compare that didn't follow the ORDER BY would skip or repeat rows at a page's end.
    const links = ['E1', 'e1'].flatMap((evidenceId) =>
      Array.from({ length: 2_600 }, (_, i) => ({
        evidenceId,
        objectiveId: `${i % 2 === 0 ? 'A' : 'a'}.${String(i)}[${i % 3 === 0 ? 'b' : 'B'}]`,
      })),
    );
    for (let from = 0; from < links.length; from += 1_000) {
      await db.insert(evidenceLink).values(links.slice(from, from + 1_000));
    }
    const paged = await targetDigest(db, tableSpec('evidence_link'));
    const whole = emptyDigest();
    const rows = await sql<{ evidence_id: string; objective_id: string }[]>`
      select evidence_id, objective_id from evidence_link`;
    for (const row of rows) addRow(whole, [row.evidence_id, row.objective_id]);
    expect(paged.rows).toBe(5_200);
    expect(whole.rows).toBe(5_200);
    expect(sameRows(paged, whole)).toBe(true);
  });

  it('--check writes nothing', async () => {
    const install = await fixture();
    const db = await target('m1check');
    const bucket = memoryBucket();
    const result = await run(install, db, { check: true, store: bucket });
    expect(result.ok).toBe(true);
    expect(result.lines.map((line) => line.split(':')[0])).toEqual([
      'Source',
      'Schema',
      'Key',
      'Target',
      'RESULT',
    ]);
    expect(result.lines.at(-1)).toBe('RESULT: CHECK OK: nothing was written');
    expect(bucket.checks).toBe(1);
    // No table in the target, not even the migrations' own, and no object in the bucket.
    const relations = await onTarget(
      db,
      (sql) => sql<{ n: number }[]>`
        select count(*)::int as n from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where left(n.nspname, 3) <> 'pg_' and n.nspname <> 'information_schema'`,
    );
    expect(relations[0]?.n).toBe(0);
    expect(bucket.held.keys()).toEqual([]);
    noWorkFolder(result);
  });

  it("the tool's pools run without the app's time limits", async () => {
    const install = await fixture();
    const db = await target('m1limits');
    poolLimits.seen.length = 0;
    poolLimits.recording = true;
    let result: Run;
    try {
      result = await run(install, db);
    } finally {
      poolLimits.recording = false;
    }
    expect(result.lines.at(-1)).toBe('RESULT: OK');
    // The copy's pool and the verify's, each read on its own connection just before it closed.
    expect(poolLimits.seen).toEqual([
      { statement: '0', idle: '0' },
      { statement: '0', idle: '0' },
    ]);
  });
});
