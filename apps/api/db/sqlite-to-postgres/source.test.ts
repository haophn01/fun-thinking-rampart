import { createHash, randomBytes } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, expect, it } from 'vitest';
import { auditHash } from '../../src/audit/chain';
import { verifyPassword } from '../../src/auth/password';
import { loadConfig } from '../../src/config';
import { decryptSecret, deriveKeys } from '../../src/security/secrets';
import { checkKey } from './key';
import { migrateSqliteToPostgres } from './migrate';
import { Refusal } from './refusal';
import { inspectSource, type SourceInspection } from './source';
import {
  buildSqliteFixture,
  editFixture,
  FIXTURE_ADMIN,
  FIXTURE_IDS,
  FIXTURE_SECRET_KEY,
  fixtureSummary,
  withoutAuditGuard,
  type FixtureOptions,
  type SqliteFixture,
} from './testing/fixture';
import { suiteTempDir } from '../../src/testing/temp-dir';

const tempDir = suiteTempDir();

const dirs: string[] = [];
const readOnly: string[] = [];
afterEach(() => {
  for (const path of readOnly.splice(0)) chmodSync(path, 0o644);
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function scratch(): string {
  const dir = tempDir('source-test');
  dirs.push(dir);
  return dir;
}

async function fixture(options: FixtureOptions = {}): Promise<SqliteFixture> {
  return buildSqliteFixture(join(scratch(), 'install'), options);
}

function sha256Of(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

/** The source phase on `install`, with a work folder of its own. */
function inspect(install: SqliteFixture, filesPath = install.filesPath): SourceInspection {
  return inspectSource({ sqlitePath: install.sqlitePath, filesPath, workDir: scratch() });
}

/** The Refusal `run` throws; fails the test if it throws anything else or nothing. */
function refusalOf(run: () => unknown): Refusal {
  try {
    const result = run();
    if (result !== null && typeof result === 'object' && 'close' in result) {
      (result as { close(): void }).close();
    }
  } catch (error) {
    if (error instanceof Refusal) return error;
    throw error;
  }
  return expect.unreachable('expected a Refusal');
}

/** A byte copy of the fixture's database (and its -wal when `wal`), opened, so tests can look. */
function openByteCopy(install: SqliteFixture, { wal = true } = {}): Database.Database {
  const path = join(scratch(), 'look.sqlite');
  writeFileSync(path, readFileSync(install.sqlitePath));
  if (wal && install.walPath !== null) writeFileSync(`${path}-wal`, readFileSync(install.walPath));
  const sqlite = new Database(path);
  opened.push(sqlite);
  return sqlite;
}
const opened: Database.Database[] = [];
afterEach(() => {
  for (const sqlite of opened.splice(0)) sqlite.close();
});

function count(sqlite: Database.Database, table: string): number {
  return (sqlite.prepare(`select count(*) as n from "${table}"`).get() as { n: number }).n;
}

const TABLES_SQL =
  "select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name <> '__drizzle_migrations' order by name";

it('the fixture is a full install', async () => {
  const install = await fixture();
  const sqlite = openByteCopy(install);

  // A row in all 25 tables, as the fixture reports.
  const tables = sqlite.prepare(TABLES_SQL).pluck().all() as string[];
  expect(tables).toHaveLength(25);
  const counts = Object.fromEntries(tables.map((table) => [table, count(sqlite, table)]));
  for (const [table, n] of Object.entries(counts)) expect(n, table).toBeGreaterThan(0);
  expect(install.rows).toEqual(counts);

  // Every stored file sits where the old app kept it, matching its row; one is stored twice.
  const versions = sqlite
    .prepare(
      `select 'evidence_version' as tbl, evidence_id as owner, version, size, sha256, storage_key
         from evidence_version where contains_cui = 0
         union all select 'policy_version', policy_id, version, size, sha256, storage_key
         from policy_version`,
    )
    .all() as { size: number; sha256: string; storage_key: string }[];
  expect(versions).toHaveLength(4);
  for (const version of versions) {
    const path = join(install.filesPath, version.sha256.slice(0, 2), version.sha256);
    expect(readFileSync(path)).toHaveLength(version.size);
    expect(sha256Of(path)).toBe(version.sha256);
    expect(version.storage_key).toBe(version.sha256);
  }
  expect(new Set(versions.map((version) => version.sha256)).size).toBe(3);
  expect(install.files.map((file) => file.sha256).sort()).toEqual(
    [...new Set(versions.map((version) => version.sha256))].sort(),
  );

  // A chain Verify passes: walked as Verify walks it, every event hashed and linked.
  const events = sqlite.prepare('select * from audit_event order by id').all() as Record<
    string,
    string | number | null
  >[];
  expect(events).toHaveLength(12);
  let expected: string | null = null;
  for (const event of events) {
    expect(event.prev_hash, String(event.id)).toBe(expected);
    const hash = auditHash({
      prevHash: event.prev_hash as string | null,
      at: event.at as string,
      actorUserId: event.actor_user_id as string | null,
      assessmentId: event.assessment_id as string | null,
      action: event.action as string,
      entityType: event.entity_type as string,
      entityId: event.entity_id as string,
      before: event.before as string | null,
      after: event.after as string | null,
      requestId: event.request_id as string | null,
    });
    expect(event.hash, String(event.id)).toBe(hash);
    expected = hash;
  }
  expect(install.audit.head).toBe(expected);

  // An admin with a real argon2 hash, a secret the key opens, and 10 recovery codes; the
  // contributor's enrollment was never confirmed.
  const admin = sqlite.prepare('select * from user where id = ?').get(FIXTURE_IDS.admin) as {
    password_hash: string;
    mfa_secret_enc: string;
    mfa_enrolled_at: string | null;
  };
  expect(admin.password_hash).toMatch(/^\$argon2id\$/);
  expect(await verifyPassword(admin.password_hash, FIXTURE_ADMIN.password)).toBe(true);
  const key = deriveKeys(Buffer.from(FIXTURE_SECRET_KEY, 'hex')).mfaSecret;
  const opened = decryptSecret(key, admin.mfa_secret_enc, `user:${FIXTURE_IDS.admin}`);
  expect(opened).toBe(install.admin.totpSecret);
  expect(admin.mfa_enrolled_at).not.toBeNull();
  const codes = sqlite
    .prepare('select count(*) from mfa_recovery_code where user_id = ?')
    .pluck()
    .get(FIXTURE_IDS.admin);
  expect(codes).toBe(10);
  const contributor = sqlite
    .prepare('select mfa_enrolled_at, mfa_secret_enc from user where id = ?')
    .get(FIXTURE_IDS.contributor) as { mfa_enrolled_at: string | null; mfa_secret_enc: string };
  expect(contributor.mfa_enrolled_at).toBeNull();
  expect(decryptSecret(key, contributor.mfa_secret_enc, `user:${FIXTURE_IDS.contributor}`)).toBe(
    install.contributor.pendingTotpSecret,
  );
  expect(readFileSync(install.keyPath, 'utf8')).toBe(`${FIXTURE_SECRET_KEY}\n`);

  // sqlite_sequence is ahead of the max id in both tables, which lost their newest rows.
  for (const table of ['password_history', 'mfa_recovery_code']) {
    const max = sqlite.prepare(`select max(id) from "${table}"`).pluck().get() as number;
    const seq = sqlite
      .prepare('select seq from sqlite_sequence where name = ?')
      .pluck()
      .get(table) as number;
    expect(seq, table).toBeGreaterThan(max);
    expect(install.sequences[table], table).toBe(seq);
  }

  // What make-fixture.ts prints: the paths the tool takes and how to sign in.
  const summary = fixtureSummary(install).join('\n');
  for (const shown of [
    install.sqlitePath,
    install.filesPath,
    install.keyPath,
    FIXTURE_ADMIN.email,
    FIXTURE_ADMIN.password,
    install.admin.totpSecret ?? '',
  ]) {
    expect(summary).toContain(shown);
  }
});

it('reads the source by copy, WAL included', async () => {
  const install = await fixture({ wal: true });
  const walPath = install.walPath ?? '';
  expect(existsSync(walPath)).toBe(true);
  // The last transaction is only in the -wal: the main file alone doesn't have it.
  const mainOnly = openByteCopy(install, { wal: false });
  expect(mainOnly.prepare('select count(*) from session').pluck().get()).toBe(0);

  const listing = readdirSync(install.dir).sort();
  const before = { main: sha256Of(install.sqlitePath), wal: sha256Of(walPath) };
  for (const path of [install.sqlitePath, walPath]) {
    chmodSync(path, 0o444);
    readOnly.push(path);
  }

  const workDir = scratch();
  const source = inspectSource({
    sqlitePath: install.sqlitePath,
    filesPath: install.filesPath,
    workDir,
  });
  try {
    // The copy holds every row, the last transaction included.
    for (const [table, n] of Object.entries(install.rows)) {
      expect(count(source.db, table), table).toBe(n);
    }
    const session = source.db.prepare('select id from session').pluck().all() as string[];
    expect(session).toEqual([install.lastTransaction.sessionId]);
    expect(source.db.prepare('select max(id) from audit_event').pluck().get()).toBe(
      install.lastTransaction.auditEventId,
    );
    expect(source.copyPath.startsWith(workDir)).toBe(true);
    // What was hashed is what was read.
    expect(source.files.main).toEqual({
      path: install.sqlitePath,
      bytes: readFileSync(install.sqlitePath).byteLength,
      sha256: before.main,
    });
    expect(source.files.wal).toEqual({
      path: walPath,
      bytes: readFileSync(walPath).byteLength,
      sha256: before.wal,
    });
    expect(source.files.journal).toBeNull();
  } finally {
    source.close();
  }

  // The source is byte for byte as it was, and nothing new appeared beside it (no -shm).
  expect(sha256Of(install.sqlitePath)).toBe(before.main);
  expect(sha256Of(walPath)).toBe(before.wal);
  expect(readdirSync(install.dir).sort()).toEqual(listing);
});

it('brings an older source to 0006 and refuses an unknown one', async () => {
  const old = await fixture({ level: 4 });
  const before = sha256Of(old.sqlitePath);
  const source = inspect(old);
  try {
    expect(source.level).toBe(4);
    // The working copy is at 0006: its tables and all seven migrations are there.
    expect(source.db.prepare(TABLES_SQL).pluck().all()).toHaveLength(25);
    expect(count(source.db, '__drizzle_migrations')).toBe(7);
    expect(count(source.db, 'user')).toBe(2);
    expect(source.chain.kind).toBe('legacy');
  } finally {
    source.close();
  }
  expect(sha256Of(old.sqlitePath)).toBe(before);

  const noHistory = await fixture();
  editFixture(noHistory, (sqlite) => sqlite.exec('drop table __drizzle_migrations'));
  const none = refusalOf(() => inspect(noHistory));
  expect(none.reason).toMatch(/no migration history/);
  expect(none.reason).toContain('__drizzle_migrations');

  const changed = await fixture();
  editFixture(changed, (sqlite) => {
    sqlite
      .prepare(
        'update __drizzle_migrations set hash = ? where created_at = (select max(created_at) from __drizzle_migrations)',
      )
      .run('ab'.repeat(32));
  });
  expect(refusalOf(() => inspect(changed)).reason).toMatch(/migration 0006_sec_auth\b.*hash/);

  const newer = await fixture();
  editFixture(newer, (sqlite) => {
    sqlite
      .prepare('insert into __drizzle_migrations (hash, created_at) values (?, ?)')
      .run('cd'.repeat(32), 1_900_000_000_000);
  });
  const unknown = refusalOf(() => inspect(newer));
  expect(unknown.reason).toMatch(/doesn't know/);
  expect(unknown.reason).toContain('cdcdcdcdcdcd');

  const added = await fixture();
  editFixture(added, (sqlite) => sqlite.exec('alter table user add column nickname text'));
  const shape = refusalOf(() => inspect(added));
  expect(shape.reason).toMatch(/isn't a fresh 0006/);
  expect(shape.details).toEqual(['user.nickname: column only in the source']);
});

it("values Postgres can't hold refuse first", async () => {
  const { admin, contributor, evidenceFiles, policy } = FIXTURE_IDS;
  const cases: { name: string; sql: string; detail: string; value?: string }[] = [
    {
      name: 'a boolean 2',
      sql: `update user set must_change_password = 2 where id = '${contributor}'`,
      detail: `user (id ${contributor}), column must_change_password: isn't 0 or 1, as a boolean must be`,
    },
    {
      name: 'text in an integer column',
      sql: `update user set failed_sign_ins = 'many-sign-ins' where id = '${admin}'`,
      detail: `user (id ${admin}), column failed_sign_ins: is stored as text, not as integer`,
      value: 'many-sign-ins',
    },
    {
      name: 'an integer past 2^31-1',
      sql: `update user set failed_sign_ins = 2147483648 where id = '${admin}'`,
      detail: `user (id ${admin}), column failed_sign_ins: is outside Postgres integer's range`,
      value: '2147483648',
    },
    {
      name: 'invalid UTF-8',
      sql: `update policy set title = cast(x'5469746c65c328' as text) where id = '${policy}'`,
      detail: `policy (id ${policy}), column title: isn't valid UTF-8`,
      value: 'Title',
    },
    {
      name: 'a U+0000',
      sql: `update policy set description = cast(x'4e554c2d0062797465' as text) where id = '${policy}'`,
      detail: `policy (id ${policy}), column description: holds U+0000, which Postgres text can't`,
      value: 'NUL-',
    },
    {
      name: "a storage_key that isn't its sha256",
      sql: `update evidence_version set storage_key = '${'e'.repeat(64)}' where evidence_id = '${evidenceFiles}' and version = 2`,
      detail: `evidence_version (evidence_id ${evidenceFiles}, version 2), column storage_key: isn't the row's sha256`,
      value: 'eeeeeeee',
    },
    {
      // A session's key is its token's digest: its rows are named by rowid, never by key.
      name: 'a bad value in a session',
      sql: 'update session set mfa_pending = 7',
      detail: "session (rowid 1), column mfa_pending: isn't 0 or 1, as a boolean must be",
    },
    {
      // A bad key column names the row by rowid, so its value can't leak through the key.
      name: 'a key that is not valid UTF-8',
      sql: `update objective_result set objective_id = cast(x'332e312e315b61c3' as blob)`,
      detail: 'objective_result (rowid 1), column objective_id: is stored as blob, not as text',
    },
  ];
  for (const planted of cases) {
    const install = await fixture();
    editFixture(install, (sqlite) => sqlite.exec(planted.sql));
    const refusal = refusalOf(() => inspect(install));
    expect(refusal.reason, planted.name).toMatch(/can't be stored in Postgres/);
    // Named by table, key and column; the value itself never appears.
    expect(refusal.details, planted.name).toEqual([planted.detail]);
    if (planted.value !== undefined) {
      expect(`${refusal.reason}\n${refusal.details.join('\n')}`).not.toContain(planted.value);
    }
  }
});

it('a lost file refuses', async () => {
  const restore = /from a backup of the files folder, then run again/;
  const { evidenceFiles, policy } = FIXTURE_IDS;

  const missing = await fixture();
  const png = missing.files.find((file) => file.name === 'network.png');
  unlinkSync(png?.path ?? '');
  const gone = refusalOf(() => inspect(missing));
  expect(gone.reason).toMatch(restore);
  expect(gone.details).toEqual([
    `evidence_version (evidence_id ${evidenceFiles}, version 2), SHA-256 ${png?.sha256 ?? ''}: missing at ${png?.path ?? ''}`,
  ]);

  const changed = await fixture();
  const docx = changed.files.find((file) => file.name === 'access-control-policy.docx');
  const bytes = readFileSync(docx?.path ?? '');
  bytes[10] = (bytes[10] ?? 0) ^ 0xff;
  writeFileSync(docx?.path ?? '', bytes);
  const flipped = refusalOf(() => inspect(changed));
  expect(flipped.reason).toMatch(restore);
  expect(flipped.details).toEqual([
    `policy_version (policy_id ${policy}, version 1), SHA-256 ${docx?.sha256 ?? ''}: changed (its SHA-256 differs) at ${docx?.path ?? ''}`,
  ]);

  const longer = await fixture();
  const pdf = longer.files.find((file) => file.name === 'ssp-export.pdf');
  writeFileSync(pdf?.path ?? '', Buffer.concat([readFileSync(pdf?.path ?? ''), Buffer.from('x')]));
  const size = pdf?.bytes.byteLength ?? 0;
  const sized = refusalOf(() => inspect(longer));
  expect(sized.reason).toMatch(restore);
  // Both versions that hold the file are listed.
  expect(sized.details).toEqual(
    [1, 3].map(
      (version) =>
        `evidence_version (evidence_id ${evidenceFiles}, version ${String(version)}), SHA-256 ${pdf?.sha256 ?? ''}: ${String(size + 1)} bytes, not ${String(size)}, at ${pdf?.path ?? ''}`,
    ),
  );

  // With no stored file, a files folder that doesn't exist is fine.
  const noFiles = await fixture();
  editFixture(noFiles, (sqlite) => {
    sqlite.exec('delete from evidence_version where contains_cui = 0; delete from policy_version');
  });
  const source = inspect(noFiles, join(noFiles.dir, 'no-such-folder'));
  try {
    expect(source.stored.versions).toEqual([]);
    expect(source.stored.objects).toEqual([]);
  } finally {
    source.close();
  }
});

it('the key must open every sealed secret', async () => {
  const install = await fixture();
  const { admin, contributor } = FIXTURE_IDS;
  const fromFile = { hosted: false, secretKeyHex: null, secretKeyPath: install.keyPath };
  const source = inspect(install);
  try {
    expect(checkKey(source, fromFile).check).toEqual({
      from: { kind: 'file', path: install.keyPath },
      opened: 2,
      sealed: 2,
    });
    const fromEnv = checkKey(source, { ...fromFile, secretKeyHex: FIXTURE_SECRET_KEY });
    expect(fromEnv.check.from).toEqual({ kind: 'env' });

    const wrong = refusalOf(() =>
      checkKey(source, { ...fromFile, secretKeyHex: randomBytes(32).toString('hex') }),
    );
    expect(wrong.reason).toMatch(/^the key opens 0 of 2 sealed two-step secrets/);
    expect(wrong.details).toEqual([
      `${FIXTURE_ADMIN.email} (user ${admin}): their sealed secret didn't open`,
      `${install.contributor.email} (user ${contributor}): their sealed secret didn't open`,
    ]);

    const missingPath = join(install.dir, 'gone', 'rampart-secret.key');
    const missing = refusalOf(() => checkKey(source, { ...fromFile, secretKeyPath: missingPath }));
    expect(missing.reason).toContain(missingPath);
    expect(missing.reason).toMatch(/does not exist/);
    expect(existsSync(join(install.dir, 'gone'))).toBe(false);

    // Hosted, the key comes only from RAMPART_SECRET_KEY, as the app reads it.
    const hosted = refusalOf(() => checkKey(source, { ...fromFile, hosted: true }));
    expect(hosted.reason).toMatch(/^HOSTED=true needs RAMPART_SECRET_KEY/);
    expect(
      checkKey(source, { ...fromFile, hosted: true, secretKeyHex: FIXTURE_SECRET_KEY }).check,
    ).toEqual({ from: { kind: 'env' }, opened: 2, sealed: 2 });
  } finally {
    source.close();
  }

  const damaged = await fixture();
  editFixture(damaged, (sqlite) => {
    const enc = sqlite
      .prepare('select mfa_secret_enc from user where id = ?')
      .pluck()
      .get(contributor) as string;
    // One character of the ciphertext changed: GCM refuses it.
    const changed = `${enc.slice(0, 10)}${enc.charAt(10) === 'A' ? 'B' : 'A'}${enc.slice(11)}`;
    sqlite.prepare('update user set mfa_secret_enc = ? where id = ?').run(changed, contributor);
  });
  const one = inspect(damaged);
  try {
    const refusal = refusalOf(() => checkKey(one, { ...fromFile, secretKeyPath: damaged.keyPath }));
    expect(refusal.reason).toMatch(/^the key opens 1 of 2 sealed two-step secrets/);
    expect(refusal.details).toEqual([
      `${damaged.contributor.email} (user ${contributor}): their sealed secret didn't open`,
    ]);
  } finally {
    one.close();
  }

  const unsealed = await fixture();
  editFixture(unsealed, (sqlite) => sqlite.exec('update user set mfa_secret_enc = null'));
  const none = inspect(unsealed);
  try {
    expect(checkKey(none, { ...fromFile, secretKeyPath: unsealed.keyPath }).check).toEqual({
      from: { kind: 'file', path: unsealed.keyPath },
      opened: 0,
      sealed: 0,
    });
  } finally {
    none.close();
  }
});

it('a broken chain refuses', async () => {
  const intact = inspect(await fixture());
  try {
    expect(intact.chain).toMatchObject({ kind: 'hashed', events: 12 });
  } finally {
    intact.close();
  }
  const legacy = inspect(await fixture({ chain: 'legacy' }));
  try {
    expect(legacy.chain).toMatchObject({ kind: 'legacy', events: 12 });
  } finally {
    legacy.close();
  }

  const edited = await fixture({ chain: 'broken' });
  const third = refusalOf(() => inspect(edited));
  expect(third.reason).toMatch(/^the audit chain is broken at event 3 \(/);
  // Named as Verify names it: its id, time, action and problem.
  expect(third.reason).toContain('(2026-10-01T09:01:03.000Z, user.created)');
  expect(third.reason).toContain('hash_mismatch');

  const removed = await fixture();
  editFixture(removed, (sqlite) => {
    withoutAuditGuard(sqlite, () => sqlite.exec('delete from audit_event where id = 6'));
  });
  const gap = refusalOf(() => inspect(removed));
  expect(gap.reason).toMatch(/^the audit chain is broken at event 7 \(/);
  expect(gap.reason).toContain('prev_mismatch');

  const unhashed = await fixture();
  editFixture(unhashed, (sqlite) => {
    sqlite.exec(
      `insert into audit_event (at, action, entity_type, entity_id)
         values ('2026-11-01T00:00:00.000Z', 'user.updated', 'user', 'u')`,
    );
  });
  const after = refusalOf(() => inspect(unhashed));
  expect(after.reason).toMatch(/^the audit chain is broken at event 13 \(/);
  expect(after.reason).toContain('unchained');

  // A legacy log with a stray prev_hash: the app's own fill would fail on it, so it is refused.
  const stray = await fixture({ chain: 'legacy' });
  editFixture(stray, (sqlite) => {
    withoutAuditGuard(sqlite, () => {
      sqlite.exec(`update audit_event set prev_hash = '${'0'.repeat(64)}' where id = 4`);
    });
  });
  const half = refusalOf(() => inspect(stray));
  expect(half.reason).toMatch(/^the audit chain is broken at event 4 \(/);
});

it('a -journal beside the source is copied with it, and the source is left alone', async () => {
  const install = await fixture();
  // PERSIST mode leaves the rollback journal beside the file after each write.
  editFixture(install, (sqlite) => {
    sqlite.pragma('journal_mode = PERSIST');
    sqlite.exec(`update settings set sign_in_notice = 'Changed in rollback mode'`);
  });
  const journal = `${install.sqlitePath}-journal`;
  expect(existsSync(journal)).toBe(true);
  const listing = readdirSync(install.dir).sort();
  const before = { main: sha256Of(install.sqlitePath), journal: sha256Of(journal) };
  const source = inspect(install);
  try {
    expect(source.files.wal).toBeNull();
    expect(source.files.journal).toEqual({
      path: journal,
      bytes: readFileSync(journal).byteLength,
      sha256: before.journal,
    });
    expect(source.db.prepare('select sign_in_notice from settings').pluck().get()).toBe(
      'Changed in rollback mode',
    );
  } finally {
    source.close();
  }
  expect(sha256Of(install.sqlitePath)).toBe(before.main);
  expect(sha256Of(journal)).toBe(before.journal);
  expect(readdirSync(install.dir).sort()).toEqual(listing);
});

it('a missing source, or one that is not SQLite, refuses', async () => {
  const install = await fixture();
  const missing = join(install.dir, 'no-such.sqlite');
  expect(
    refusalOf(() =>
      inspectSource({ sqlitePath: missing, filesPath: install.filesPath, workDir: scratch() }),
    ).reason,
  ).toBe(`the SQLite file ${missing} does not exist`);
  const folder = refusalOf(() =>
    inspectSource({ sqlitePath: install.dir, filesPath: install.filesPath, workDir: scratch() }),
  );
  expect(folder.reason).toBe(`the SQLite file ${install.dir} isn't a file`);
  const notSqlite = join(install.dir, 'notes.sqlite');
  writeFileSync(notSqlite, 'plain text, not a database '.repeat(40));
  expect(
    refusalOf(() =>
      inspectSource({ sqlitePath: notSqlite, filesPath: install.filesPath, workDir: scratch() }),
    ).reason,
  ).toBe(`${notSqlite} isn't a SQLite database, or it is damaged`);
});

it('a source refusal prints the lines so far, and that nothing was written', async () => {
  const install = await fixture();
  editFixture(install, (sqlite) => {
    sqlite.exec(`update policy set description = cast(x'610062' as text)`);
  });
  const config = loadConfig({
    // Never reached: the run stops in the source phase.
    DATABASE_URL: 'postgres://tool@127.0.0.1:1/never',
    S3_ENDPOINT: 'http://127.0.0.1:1',
    S3_BUCKET: 'rampart',
    S3_ACCESS_KEY_ID: 'unused',
    S3_SECRET_ACCESS_KEY: 'unused-placeholder', // gitleaks:allow
    SECRET_KEY_PATH: install.keyPath,
  });
  const lines: string[] = [];
  const tempRoot = scratch();
  const run = (root: string) =>
    migrateSqliteToPostgres({
      sqlitePath: install.sqlitePath,
      filesPath: install.filesPath,
      check: false,
      config,
      print: (line) => lines.push(line),
      tempRoot: root,
    });
  expect((await run(tempRoot)).ok).toBe(false);
  expect(lines[0]).toMatch(/^Source: .*, \d+ bytes, SHA-256 [0-9a-f]{64}; write-ahead log none$/);
  expect(lines.slice(1)).toEqual([
    'Schema: migration 0006',
    `  policy (id ${FIXTURE_IDS.policy}), column description: holds U+0000, which Postgres text can't`,
    "RESULT: FAILED: 1 stored value can't be stored in Postgres as it is: correct it in the old app, then run again",
    'Nothing was written to Postgres; the source is unchanged.',
  ]);
  expect(readdirSync(tempRoot)).toEqual([]);

  // No work folder at all: the failure is reported the same way.
  lines.length = 0;
  expect((await run(join(tempRoot, 'no-such-folder'))).ok).toBe(false);
  expect(lines).toHaveLength(2);
  expect(lines[0]).toMatch(/^RESULT: FAILED: Error: ENOENT: /);
  expect(lines[1]).toBe('Nothing was written to Postgres.');
});
