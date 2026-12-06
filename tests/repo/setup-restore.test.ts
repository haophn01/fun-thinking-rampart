// Setup's restore step (installer/setup/restore.ts apply), as the restore task runs it, on a real
// install made by Setup's own data steps in a temp folder: the folder's Postgres on
// 127.0.0.1:5464 (sprint backup-update's port for R1), its pg_dump, pg_restore, psql and
// migrate.js, from the assembled app folder (RAMPART_PACKAGE_DIR, from `node installer/assemble.ts`).
// Each test stages a backup the way the engine does (a pg_dump custom archive, the files, the
// keys and staged.json) and runs `apply` in this process, so service control and Rampart's
// health are fakes that record what was asked: Rampart is never a real Windows service here.
//
// Who stands in for whom, as in setup-data.test.ts: this account plays NT SERVICE\Rampart (and
// Postgres's account); Administrators is the real group when the run is elevated (CI's runner),
// and this account otherwise (`--administrators`).
//
// A power cut (sprint beta-safety, contract "The restore journal") is `apply`'s `checkpoint`
// throwing right after a journal write: nothing after it runs, as if the PC lost power there. A
// test that wants the cut halfway through a step does that part of the step itself first.
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { bannedWordsIn } from '../../apps/api/src/contract/ops.ts';
import { checkKeyFileLocked } from '../../apps/api/src/security/key-acl.ts';
import { runTool, type RunTool, type ToolResult } from '../../installer/setup/data-folder.ts';
import {
  RECOVERY_SENTENCES,
  serviceControl,
  runRestore,
  type RestoreDeps,
} from '../../installer/setup/restore.ts';
import { suiteTempDir } from './helpers/temp-dir.ts';

const newTempDir = suiteTempDir();

const root = join(import.meta.dirname, '..', '..');
const onWindows = process.platform === 'win32';
const packageDir = process.env.RAMPART_PACKAGE_DIR ?? '';
const withPackage = onWindows && packageDir !== '';
/**
 * R1's scratch Postgres port (the sprint's port table); RAMPART_SETUP_RESTORE_PG_PORT moves it,
 * for a slice whose own range holds another.
 */
const PG_PORT = ((value) => {
  if (value === undefined || value === '') return 5464;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    throw new Error('RAMPART_SETUP_RESTORE_PG_PORT must be a port number');
  }
  return parsed;
})(process.env.RAMPART_SETUP_RESTORE_PG_PORT);
/** J1's app port (sprint beta-safety): only named in the health address, never listened on. */
const APP_PORT = 3200;
const SPAWNED = { timeout: 300_000 };

const sys = (name: string) => win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', name);
const pg = (tool: string) => join(packageDir, 'pgsql', 'bin', `${tool}.exe`);

// ---------- this account ----------

function whoami(args: string[]): string {
  const result = spawnSync(sys('whoami.exe'), args, { encoding: 'latin1', windowsHide: true });
  expect(result.status, result.stderr).toBe(0);
  return result.stdout;
}
const me = onWindows
  ? (/"(S-1-[\d-]+)"\s*$/.exec(whoami(['/user', '/fo', 'csv', '/nh']).trim())?.[1] ?? '')
  : '';
const elevated = onWindows && /S-1-16-(12288|16384)/.test(whoami(['/groups', '/fo', 'csv', '/nh']));
const adminArgs = elevated ? [] : ['--administrators', me];
const standIns = ['--rampart', me, ...adminArgs];

// ---------- folders ----------

const cleanups: (() => void)[] = [];
// A cleanup can stop a Postgres cluster (pg_ctl allows itself 90 s on a busy runner), so the
// hook gets more than vitest's default 10 s.
afterEach(() => {
  const failed: unknown[] = [];
  for (const cleanup of cleanups.splice(0).reverse()) {
    try {
      cleanup();
    } catch (error) {
      failed.push(error);
    }
  }
  if (failed.length > 0) throw failed[0];
}, 120_000);

function tempDir(label: string): string {
  const dir = newTempDir(`r1-${label}`);
  cleanups.push(() => {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  });
  return dir;
}

function baseEnv(): NodeJS.ProcessEnv {
  const windows = process.env.SystemRoot ?? 'C:\\Windows';
  return {
    SystemRoot: windows,
    PATH: `${join(windows, 'System32')};${windows}`,
    TEMP: tmpdir(),
    TMP: tmpdir(),
  };
}

function sha256(bytes: Buffer | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** Every file under `dir` and its SHA-256 (empty when there is no folder). */
function tree(dir: string, at = ''): Record<string, string> {
  const found: Record<string, string> = {};
  if (!existsSync(join(dir, at))) return found;
  for (const entry of readdirSync(join(dir, at), { withFileTypes: true })) {
    const path = at === '' ? entry.name : `${at}/${entry.name}`;
    if (entry.isDirectory()) Object.assign(found, tree(dir, path));
    else found[path] = sha256(readFileSync(join(dir, path)));
  }
  return found;
}

// ---------- an install, made by Setup's own steps ----------

function step(file: string, args: string[]) {
  const result = spawnSync(
    join(packageDir, 'node', 'node.exe'),
    [join(root, 'installer', 'setup', file), ...args],
    { env: baseEnv(), encoding: 'utf8', timeout: 170_000, windowsHide: true },
  );
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

interface Install {
  dataDir: string;
  admin: string;
  owner: string;
  app: string;
  /** psql as the superuser; the answer's text, trimmed. */
  ask: (sql: string, database?: string) => string;
}

function psql(role: string, password: string, database: string, command: string) {
  const args = ['-X', '-w', '-h', '127.0.0.1', '-p', String(PG_PORT), '-U', role, '-d', database];
  args.push('-At', '-v', 'ON_ERROR_STOP=1', '-c', command);
  const result = spawnSync(pg('psql'), args, {
    env: { ...baseEnv(), PGPASSWORD: password },
    encoding: 'utf8',
    timeout: 60_000,
  });
  return { status: result.status, out: `${result.stdout}${result.stderr}`.trim() };
}

/** A data folder with Setup's ACLs, a running cluster, both roles, migrated, and the backup role. */
function install(label: string): Install {
  const dataDir = tempDir(label);
  mkdirSync(join(dataDir, 'config'), { recursive: true });
  writeFileSync(
    join(dataDir, 'config', 'install.json'),
    `${JSON.stringify({ schema: 1, dataDir, version: '1.0.0', ports: { https: 443, app: APP_PORT, postgres: PG_PORT } }, null, 2)}\n`,
  );
  const acl = step('data-folder.ts', [
    'acl',
    '--data-dir',
    dataDir,
    '--rampart',
    me,
    '--postgres',
    me,
    '--caddy',
    me,
    ...adminArgs,
  ]);
  expect(acl.status, acl.stderr).toBe(0);
  const cluster = join(dataDir, 'data');
  // The log's folder goes after the cluster stops (cleanups run newest first).
  const log = join(tempDir(`${label}-log`), 'pg.log');
  cleanups.push(() => {
    if (!existsSync(join(cluster, 'postmaster.pid'))) return;
    spawnSync(pg('pg_ctl'), ['-D', cluster, '-m', 'fast', '-w', 'stop'], {
      env: baseEnv(),
      stdio: 'ignore',
      timeout: 90_000,
    });
  });
  const init = step('database.ts', [
    'init',
    '--data-dir',
    dataDir,
    '--pgsql',
    join(packageDir, 'pgsql'),
    ...adminArgs,
  ]);
  expect(init.status, init.stderr).toBe(0);
  const start = spawnSync(pg('pg_ctl'), ['-D', cluster, '-l', log, '-w', '-t', '60', 'start'], {
    env: baseEnv(),
    stdio: 'ignore',
    timeout: 90_000,
  });
  expect(start.status, existsSync(log) ? readFileSync(log, 'utf8') : '(no log)').toBe(0);
  const pkg = ['--data-dir', dataDir, '--app-dir', packageDir];
  const provision = step('database.ts', ['provision', ...pkg, ...standIns]);
  expect(provision.status, provision.stderr).toBe(0);
  const migrate = step('database.ts', ['migrate', ...pkg]);
  expect(migrate.status, migrate.stderr).toBe(0);

  const secret = (name: string) => readFileSync(join(dataDir, 'key', ...name.split('/')), 'utf8');
  const admin = secret('setup/database-admin-password');
  const ask = (sql: string, database = 'rampart') => {
    const result = psql('postgres', admin, database, sql);
    expect(result.status, result.out).toBe(0);
    return result.out;
  };
  // The backup role: Q2's provision makes it; made by hand only when this build's provision didn't.
  ask(
    "DO $$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'rampart_backup') THEN " +
      'CREATE ROLE rampart_backup LOGIN NOSUPERUSER NOCREATEROLE CREATEDB; END IF; END $$; ' +
      'GRANT CONNECT ON DATABASE rampart TO rampart_backup',
    'postgres',
  );
  // The live keys and one stored file.
  writeFileSync(join(dataDir, 'key', 'rampart-secret.key'), randomBytes(32).toString('hex'));
  writeFileSync(join(dataDir, 'key', 'backup-lock.json'), '{"schema":1,"live":true}\n');
  return {
    dataDir,
    admin,
    owner: secret('setup/database-owner-password'),
    app: secret('database-password'),
    ask,
  };
}

/** The settings rows, by key: what tells the live data and the backup's apart. */
function rowsOf(inst: Install, database = 'rampart'): string {
  return inst.ask("select string_agg(key, ',' order by key) from ops_settings", database);
}

function putRows(inst: Install, keys: string[]): void {
  inst.ask('delete from ops_settings');
  for (const key of keys) {
    inst.ask(
      `insert into ops_settings (key, value, updated_at) values ('${key}', '{}', '2026-12-03T00:00:00.000Z')`,
    );
  }
}

function databases(inst: Install): string {
  return inst.ask(
    "select string_agg(datname, ',' order by datname) from pg_database where datname like 'rampart%'",
    'postgres',
  );
}

/** Every public table and its row count in `database`. */
function tableCounts(inst: Install, database: string): Record<string, number> {
  const names = inst
    .ask(
      "select string_agg(table_name, ',' order by table_name) from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'",
      database,
    )
    .split(',');
  return Object.fromEntries(
    names.map((name) => [
      name,
      Number(inst.ask(`select count(*) from public."${name}"`, database)),
    ]),
  );
}

/** How many migrations the folder's build has. */
function buildMigrations(): number {
  const journal = JSON.parse(
    readFileSync(
      join(packageDir, 'app', 'api', 'db', 'pg', 'migrations', 'meta', '_journal.json'),
      'utf8',
    ),
  ) as { entries: unknown[] };
  return journal.entries.length;
}

// ---------- a staged backup ----------

interface Staged {
  dir: string;
  record: Record<string, unknown>;
  keys: Record<string, Buffer>;
  /** The staged file that the data folder doesn't hold yet, and one it does. */
  newFile: { sha: string; bytes: Buffer };
  sharedFile: { sha: string; bytes: Buffer };
}

function writeStagedRecord(staged: Staged): void {
  writeFileSync(join(staged.dir, 'staged.json'), `${JSON.stringify(staged.record, null, 2)}\n`);
}

/**
 * Stages the backup rows (`keys`) as the engine would: dumps `rampart` holding them, then puts
 * the live rows back, so the live data and the backup differ.
 */
function stage(inst: Install, backupRows: string[], liveRows: string[]): Staged {
  putRows(inst, backupRows);
  const dir = join(inst.dataDir, 'restore', 'staged');
  mkdirSync(join(dir, 'key'), { recursive: true });
  dump(inst, 'rampart', join(dir, 'database.dump'));
  const tables = tableCounts(inst, 'rampart');
  putRows(inst, liveRows);

  // One file the data folder already holds, and one it doesn't.
  const shared = Buffer.from(`shared file ${randomUUID()}`);
  const fresh = Buffer.from(`new file ${randomUUID()}`);
  const sharedSha = sha256(shared);
  const freshSha = sha256(fresh);
  const live = join(inst.dataDir, 'files', sharedSha.slice(0, 2));
  mkdirSync(live, { recursive: true });
  if (!existsSync(join(live, sharedSha))) writeFileSync(join(live, sharedSha), shared);
  for (const [sha, bytes] of [
    [sharedSha, shared],
    [freshSha, fresh],
  ] as const) {
    mkdirSync(join(dir, 'files', sha.slice(0, 2)), { recursive: true });
    writeFileSync(join(dir, 'files', sha.slice(0, 2), sha), bytes);
  }

  const keys = {
    'rampart-secret.key': Buffer.from(randomBytes(32).toString('hex')),
    'backup-lock.json': Buffer.from(`{"schema":1,"staged":"${randomUUID()}"}\n`),
    'backup-password': Buffer.from('ABCDEFGHJKMNPQRSTVWXYZ0123456789'),
  };
  for (const [name, bytes] of Object.entries(keys)) writeFileSync(join(dir, 'key', name), bytes);

  const staged: Staged = {
    dir,
    keys,
    newFile: { sha: freshSha, bytes: fresh },
    sharedFile: { sha: sharedSha, bytes: shared },
    record: {
      backupId: randomUUID(),
      createdAt: '2026-12-02T03:00:00.000Z',
      rampartVersion: '1.0.0',
      schema: { applied: buildMigrations(), hash: 'a'.repeat(64) },
      tables,
      files: [
        { sha256: sharedSha, bytes: shared.length },
        { sha256: freshSha, bytes: fresh.length },
      ],
      stagedAt: '2026-12-03T10:00:00.000Z',
      unlockedWith: 'sheet',
    },
  };
  writeStagedRecord(staged);
  return staged;
}

function dump(inst: Install, database: string, file: string): void {
  const made = spawnSync(
    pg('pg_dump'),
    ['-Fc', '-h', '127.0.0.1', '-p', String(PG_PORT), '-U', 'postgres', '-d', database, '-f', file],
    { env: { ...baseEnv(), PGPASSWORD: inst.admin }, encoding: 'utf8', timeout: 120_000 },
  );
  expect(made.status, made.stderr).toBe(0);
}

// ---------- running apply ----------

interface Run {
  code: number;
  lines: string[];
  /** The stderr lines alone, in order. */
  errLines: string[];
  events: string[];
  calls: { file: string; args: readonly string[]; env: NodeJS.ProcessEnv }[];
  healthUrls: string[];
  /** Each journal step written, in order. */
  steps: string[];
  /** The run was cut short by `checkpoint` (a power cut): it never returned. */
  cut: boolean;
}

/** What a test's `checkpoint` throws to cut the run there. */
class PowerCut extends Error {}

/** Cuts the run right after the journal names `at`, after `first` (half the step) if given. */
function cutAt(at: string, first?: () => void): (step: string) => void {
  return (step) => {
    if (step !== at) return;
    first?.();
    throw new PowerCut(`power cut at ${step}`);
  };
}

/**
 * `apply` in this process with the real tools, fake service control and health. `onEvent` sees
 * each stop and start as it happens (to look at the data at that moment); `checkpoint` sees each
 * journal write, and cuts the run by throwing a PowerCut. `start` is the fake clock's first time.
 */
async function apply(
  inst: Install,
  options: {
    health?: () => number;
    onEvent?: (event: string) => void;
    checkpoint?: (step: string) => void;
    start?: string;
    /** A tool's answer in place of running it (a failure that can't be made for real); null runs it. */
    tool?: (file: string, args: readonly string[], input: string) => ToolResult | null;
  } = {},
): Promise<Run> {
  const run: Run = {
    code: -1,
    lines: [],
    errLines: [],
    events: [],
    calls: [],
    healthUrls: [],
    steps: [],
    cut: false,
  };
  const recording: RunTool = (file, args, opts) => {
    run.calls.push({ file, args: [...args], env: opts?.env ?? {} });
    return options.tool?.(file, args, opts?.input ?? '') ?? runTool(file, args, opts);
  };
  let clock = Date.parse(options.start ?? '2026-12-03T10:05:00.000Z');
  const deps: RestoreDeps = {
    run: recording,
    services: {
      stop: (name) => {
        run.events.push(`stop ${name}`);
        options.onEvent?.(`stop ${name}`);
        return Promise.resolve();
      },
      start: (name) => {
        run.events.push(`start ${name}`);
        options.onEvent?.(`start ${name}`);
        return Promise.resolve();
      },
    },
    health: (url) => {
      run.healthUrls.push(url);
      return Promise.resolve(options.health?.() ?? 200);
    },
    out: (line) => run.lines.push(line),
    err: (line) => {
      run.lines.push(line);
      run.errLines.push(line);
    },
    now: () => new Date(clock),
    sleep: (ms) => {
      clock += ms;
      return Promise.resolve();
    },
    checkpoint: (step) => {
      run.steps.push(step);
      options.checkpoint?.(step);
    },
  };
  try {
    run.code = await runRestore(
      ['apply', '--data-dir', inst.dataDir, '--app-dir', packageDir, ...standIns],
      deps,
    );
  } catch (error) {
    // A failed expect inside `checkpoint` comes back as the cut's cause: show that instead.
    if (!(error instanceof Error) || error.cause === undefined) throw error;
    if (!(error.cause instanceof PowerCut))
      throw error.cause instanceof Error ? error.cause : error;
    run.cut = true;
  }
  return run;
}

function result(inst: Install): Record<string, unknown> {
  const path = join(inst.dataDir, 'restore', 'result.json');
  expect(existsSync(path), 'result.json is written').toBe(true);
  return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
}

const KEY_NAMES = ['rampart-secret.key', 'backup-lock.json', 'backup-password'];

// ---------- the journal ----------

const journalDir = (inst: Install) => join(inst.dataDir, 'restore-journal');
const journalFile = (inst: Install) => join(journalDir(inst), 'journal.json');

function readJournal(inst: Install): Record<string, unknown> {
  return JSON.parse(readFileSync(journalFile(inst), 'utf8')) as Record<string, unknown>;
}

/** The recovery sentences, as the contract words them. */
const SENTENCES = {
  putBack:
    'A restore was cut short before it finished, so Rampart put your data back as it was before the restore.',
  nothingChanged: 'A restore was cut short before it changed anything, so your data is as it was.',
  finished:
    "A restore was cut short after the backup's data was in place, so Rampart finished it: you're using the backup made 2026-12-02.",
  couldntTell:
    "A restore was cut short, and Rampart couldn't tell how far it got, so it changed nothing more. Ask your IT helper before using Rampart.",
  notPutBack:
    "Rampart couldn't restore this backup, and couldn't put everything back as it was. Ask your IT helper before using Rampart.",
};

/** The path of a staged file in the data folder's own files\. */
function storePath(inst: Install, sha: string): string {
  return join(inst.dataDir, 'files', sha.slice(0, 2), sha);
}

/** Does by hand what step 8 does for the new file, and leaves a copy's temp file beside it. */
function halfAddFiles(inst: Install, staged: Staged): void {
  const target = storePath(inst, staged.newFile.sha);
  mkdirSync(join(target, '..'), { recursive: true });
  writeFileSync(target, staged.newFile.bytes);
  writeFileSync(join(target, '..', `.${staged.newFile.sha}.999.0123456789ab.tmp`), 'half');
}

/** Does by hand what step 9 does for the secret key, and leaves the lock's temp file. */
function halfReplaceKeys(inst: Install, staged: Staged): void {
  const key = join(inst.dataDir, 'key', 'rampart-secret.key');
  renameSync(key, `${key}.before-restore`);
  writeFileSync(key, staged.keys['rampart-secret.key'] ?? '');
  writeFileSync(join(inst.dataDir, 'key', '.backup-lock.json.999.0123456789ab.tmp'), 'half');
}

/** What a recovery leaves: no journal, no staged\, and result.json as said. */
function expectRecovered(
  inst: Install,
  staged: Staged,
  label: string,
  outcome: string,
  message: string,
): void {
  expect(existsSync(journalFile(inst)), `${label}: the journal is gone`).toBe(false);
  expect(existsSync(staged.dir), `${label}: staged is gone`).toBe(false);
  expect(result(inst), label).toEqual({
    schema: 1,
    outcome,
    backupId: staged.record.backupId,
    at: expect.any(String) as unknown,
    message,
    cutShort: true,
  });
}

/** What a failed or refused restore must leave exactly as it was. */
function snapshot(inst: Install) {
  return {
    databases: databases(inst),
    rows: rowsOf(inst),
    keys: tree(join(inst.dataDir, 'key')),
    files: tree(join(inst.dataDir, 'files')),
    roles: inst.ask(
      "select string_agg(rolname || ' ' || rolsuper || rolcreaterole, ',' order by rolname) from pg_roles where rolname like 'rampart%'",
      'postgres',
    ),
  };
}

function expectPlain(message: unknown): void {
  expect(typeof message).toBe('string');
  expect(String(message)).not.toBe('');
  expect(bannedWordsIn(String(message)), String(message)).toEqual([]);
}

// ---------- the tests ----------

describe.runIf(withPackage)("restore.ts apply on the folder's Postgres", () => {
  it('apply swaps in the staged backup and keeps what it replaced', SPAWNED, async () => {
    const inst = install('apply');
    const live = ['live-1', 'live-2'];
    const backup = ['backup-1', 'backup-2', 'backup-3'];
    const staged = stage(inst, backup, live);
    // Q2's provision makes backup-password at install, so it is kept like the others when present.
    const oldKeys = Object.fromEntries(
      ['rampart-secret.key', 'backup-lock.json', 'backup-password']
        .filter((name) => existsSync(join(inst.dataDir, 'key', name)))
        .map((name) => [name, readFileSync(join(inst.dataDir, 'key', name))]),
    );
    const sharedPath = join(
      inst.dataDir,
      'files',
      staged.sharedFile.sha.slice(0, 2),
      staged.sharedFile.sha,
    );
    const sharedTime = statSync(sharedPath).mtimeMs;

    // At each stop and start, what the data looks like.
    const seen: Record<string, { databases: string; rows: string; key: string }> = {};
    const run = await apply(inst, {
      onEvent: (event) => {
        seen[event] = {
          databases: databases(inst),
          rows: rowsOf(inst),
          key: readFileSync(join(inst.dataDir, 'key', 'rampart-secret.key'), 'utf8'),
        };
      },
    });
    expect(run.code, run.lines.join('\n')).toBe(0);

    // 3: only Rampart stops, before anything changes; 10: it starts on the restored data, and
    // its loopback health is asked.
    expect(run.events).toEqual(['stop Rampart', 'start Rampart']);
    expect(seen['stop Rampart']).toEqual({
      databases: 'rampart',
      rows: live.join(','),
      key: oldKeys['rampart-secret.key']?.toString(),
    });
    expect(seen['start Rampart']).toEqual({
      databases: 'rampart,rampart_before_restore',
      rows: backup.join(','),
      key: staged.keys['rampart-secret.key']?.toString(),
    });
    expect(run.healthUrls[0]).toBe(`http://127.0.0.1:${String(APP_PORT)}/api/health`);

    // 4: the old data is kept as rampart_before_restore, with its rows.
    expect(databases(inst)).toBe('rampart,rampart_before_restore');
    expect(rowsOf(inst, 'rampart_before_restore')).toBe(live.join(','));
    // 5: the new one is the owner's, from template0, UTF8 and C, with CONNECT for the app and
    // the backup role only.
    expect(
      inst.ask(
        "select pg_get_userbyid(datdba) || ' ' || pg_encoding_to_char(encoding) || ' ' || datcollate || ' ' || datctype from pg_database where datname = 'rampart'",
        'postgres',
      ),
    ).toBe('rampart_owner UTF8 C C');
    expect(
      inst.ask(
        "select has_database_privilege('rampart_app', 'rampart', 'CONNECT'), has_database_privilege('rampart_backup', 'rampart', 'CONNECT'), (select count(*) from pg_database, aclexplode(datacl) a where datname = 'rampart' and a.grantee = 0)",
        'postgres',
      ),
    ).toBe('t|t|0');
    // 6, 7: the rows match staged.json, every table is the owner's, and migrate.js gave the app
    // role its rights (it reads with its own password).
    expect(rowsOf(inst)).toBe(backup.join(','));
    expect(tableCounts(inst, 'rampart')).toEqual(staged.record.tables);
    expect(
      inst.ask(
        "select count(*) from pg_tables where schemaname = 'public' and tableowner <> 'rampart_owner'",
      ),
    ).toBe('0');
    expect(psql('rampart_app', inst.app, 'rampart', 'select count(*) from ops_settings').out).toBe(
      String(backup.length),
    );
    const restoreCall = run.calls.find(({ file }) => win32.basename(file) === 'pg_restore.exe');
    expect(restoreCall?.args).toEqual(
      expect.arrayContaining([
        '--no-owner',
        '--no-privileges',
        '--exit-on-error',
        '--single-transaction',
      ]),
    );
    expect(restoreCall?.args[restoreCall.args.indexOf('-U') + 1]).toBe('rampart_owner');
    expect(
      run.calls.some(
        ({ file, args }) =>
          win32.basename(file) === 'node.exe' &&
          win32.basename(args[0] ?? '') === 'migrate.js' &&
          args.includes('--app-role') &&
          args.includes('rampart_app'),
      ),
    ).toBe(true);

    // 8: the new file is added; the one already there is kept as it was.
    const added = join(inst.dataDir, 'files', staged.newFile.sha.slice(0, 2), staged.newFile.sha);
    expect(readFileSync(added)).toEqual(staged.newFile.bytes);
    expect(readFileSync(sharedPath)).toEqual(staged.sharedFile.bytes);
    expect(statSync(sharedPath).mtimeMs).toBe(sharedTime);

    // 9: each key file is the staged one, locked to Rampart's account and Administrators, and
    // the replaced ones are kept beside them.
    for (const name of KEY_NAMES) {
      const path = join(inst.dataDir, 'key', name);
      expect(readFileSync(path), name).toEqual(staged.keys[name]);
      expect(checkKeyFileLocked(path), name).toEqual({ ok: true });
    }
    for (const [name, bytes] of Object.entries(oldKeys)) {
      expect(readFileSync(join(inst.dataDir, 'key', `${name}.before-restore`)), name).toEqual(
        bytes,
      );
    }
    // With no backup-password before, there's nothing to keep.
    if (!('backup-password' in oldKeys)) {
      expect(existsSync(join(inst.dataDir, 'key', 'backup-password.before-restore'))).toBe(false);
    }

    // Afterwards: restored, in plain words, and staged\ is gone.
    const done = result(inst);
    expect(done).toMatchObject({
      schema: 1,
      outcome: 'restored',
      backupId: staged.record.backupId,
      at: '2026-12-03T10:05:00.000Z',
    });
    expect(new Date(String(done.at)).toISOString()).toBe(done.at);
    expectPlain(done.message);
    expect(existsSync(staged.dir)).toBe(false);

    // No password reached an argument or a line of output.
    for (const secret of [inst.admin, inst.owner, inst.app]) {
      for (const text of [...run.calls.flatMap(({ args }) => args), ...run.lines]) {
        expect(text.includes(secret), text.slice(0, 80)).toBe(false);
      }
    }

    // A second restore replaces the kept copy with the data it replaces now.
    const again = stage(inst, ['backup-4'], backup);
    const second = await apply(inst);
    expect(second.code, second.lines.join('\n')).toBe(0);
    expect(rowsOf(inst)).toBe('backup-4');
    expect(rowsOf(inst, 'rampart_before_restore')).toBe(backup.join(','));
    expect(readFileSync(join(inst.dataDir, 'key', 'rampart-secret.key.before-restore'))).toEqual(
      staged.keys['rampart-secret.key'],
    );
    expect(result(inst)).toMatchObject({ outcome: 'restored', backupId: again.record.backupId });
  });

  it("apply refuses a staged restore it can't trust", SPAWNED, async () => {
    const inst = install('refuse');
    const live = ['live-1'];
    const refused = async (label: string, spoil: (staged: Staged) => void) => {
      const staged = stage(inst, ['backup-1', 'backup-2'], live);
      spoil(staged);
      const before = snapshot(inst);
      const run = await apply(inst);
      expect(run.code, label).toBe(1);
      expect(run.lines[0] ?? '(no line)', label).toMatch(/^rampart-setup restore\.ts apply: /);
      // Nothing changes: Rampart never stops, and the data, keys and files are as they were.
      expect(run.events, label).toEqual([]);
      expect(snapshot(inst), label).toEqual(before);
      const answer = result(inst);
      expect(answer, label).toMatchObject({ schema: 1, outcome: 'refused' });
      expectPlain(answer.message);
      expect(existsSync(staged.dir), label).toBe(false);
      return answer;
    };

    // A staged file whose bytes aren't its name.
    await refused('a changed file', (staged) => {
      writeFileSync(
        join(staged.dir, 'files', staged.newFile.sha.slice(0, 2), staged.newFile.sha),
        'not the file',
      );
    });
    // A file staged.json doesn't list, and one it lists that isn't there.
    await refused('an extra file', (staged) => {
      const sha = sha256('extra');
      mkdirSync(join(staged.dir, 'files', sha.slice(0, 2)), { recursive: true });
      writeFileSync(join(staged.dir, 'files', sha.slice(0, 2), sha), 'extra');
    });
    await refused('a missing file', (staged) => {
      rmSync(join(staged.dir, 'files', staged.newFile.sha.slice(0, 2), staged.newFile.sha));
    });
    // No dump, an empty one, or one that isn't a pg_dump archive.
    await refused('a missing dump', (staged) => {
      rmSync(join(staged.dir, 'database.dump'));
    });
    await refused('an empty dump', (staged) => {
      writeFileSync(join(staged.dir, 'database.dump'), '');
    });
    // staged.json missing, not JSON, or with a table name that isn't one.
    await refused('no staged.json', (staged) => {
      rmSync(join(staged.dir, 'staged.json'));
    });
    await refused('a garbled staged.json', (staged) => {
      writeFileSync(join(staged.dir, 'staged.json'), '{ not json');
    });
    await refused('a table name that is SQL', (staged) => {
      staged.record.tables = { 'ops_settings"; drop table "user': 1 };
      writeStagedRecord(staged);
    });
    // A key file Rampart doesn't keep, or no secret key.
    await refused('an unknown key file', (staged) => {
      writeFileSync(join(staged.dir, 'key', 'database-password'), 'x');
    });
    await refused('no secret key', (staged) => {
      rmSync(join(staged.dir, 'key', 'rampart-secret.key'));
    });
    // A backup password with no lock beside it: the computer's old lock would outlive the restore,
    // and its backups would need a password that is no longer here.
    await refused('a password without its lock', (staged) => {
      rmSync(join(staged.dir, 'key', 'backup-lock.json'));
    });
    // A link in the staged folder: SYSTEM must never follow one out of it.
    const outside = tempDir('outside');
    writeFileSync(join(outside, 'target'), 'outside');
    await refused('a junction in staged', (staged) => {
      const sub = join(staged.dir, 'files', staged.newFile.sha.slice(0, 2));
      rmSync(sub, { recursive: true });
      symlinkSync(outside, sub, 'junction');
    });
    expect(readFileSync(join(outside, 'target'), 'utf8')).toBe('outside');
    // A newer schema than this build's migrations.
    const newer = await refused('a newer schema', (staged) => {
      staged.record.schema = { applied: buildMigrations() + 1, hash: 'b'.repeat(64) };
      writeStagedRecord(staged);
    });
    expect(String(newer.message)).toMatch(/newer/i);
    // Nothing staged at all.
    await refused('nothing staged', (staged) => {
      rmSync(staged.dir, { recursive: true });
    });

    // The live data missing (a restore that stopped halfway): the kept copy is never dropped.
    const staged = stage(inst, ['backup-1'], live);
    inst.ask('ALTER DATABASE rampart RENAME TO rampart_before_restore', 'postgres');
    const run = await apply(inst);
    expect(run.code).toBe(1);
    expect(databases(inst)).toBe('rampart_before_restore');
    expect(rowsOf(inst, 'rampart_before_restore')).toBe(live.join(','));
    expect(result(inst)).toMatchObject({ outcome: 'refused' });
    expect(existsSync(staged.dir)).toBe(false);
    // Rampart was never stopped.
    expect(run.events).toEqual([]);
    inst.ask('ALTER DATABASE rampart_before_restore RENAME TO rampart', 'postgres');
  });

  it('a failed restore puts everything back', SPAWNED, async () => {
    const inst = install('rollback');
    const live = ['live-1', 'live-2'];
    const rolledBack = async (
      label: string,
      spoil: (staged: Staged) => void,
      health?: () => number,
    ) => {
      const staged = stage(inst, ['backup-1', 'backup-2', 'backup-3'], live);
      spoil(staged);
      const before = snapshot(inst);
      const run = await apply(inst, health === undefined ? {} : { health });
      expect(run.code, label).toBe(1);
      // The data, the keys and the files are as they were, with no copy and no kept key left.
      expect(snapshot(inst), label).toEqual(before);
      for (const name of KEY_NAMES) {
        expect(existsSync(join(inst.dataDir, 'key', `${name}.before-restore`)), name).toBe(false);
      }
      // Rampart is started again, last.
      expect(run.events.at(-1), label).toBe('start Rampart');
      expect(run.events[0], label).toBe('stop Rampart');
      const answer = result(inst);
      expect(answer, label).toMatchObject({
        schema: 1,
        outcome: 'rolled-back',
        backupId: staged.record.backupId,
      });
      expectPlain(answer.message);
      expect(existsSync(staged.dir), label).toBe(false);
      return run;
    };

    // pg_restore fails: half a dump.
    await rolledBack('at pg_restore', (staged) => {
      const path = join(staged.dir, 'database.dump');
      const bytes = readFileSync(path);
      writeFileSync(path, bytes.subarray(0, Math.floor(bytes.length / 2)));
    });
    // The counts don't match staged.json.
    await rolledBack('at the count check', (staged) => {
      staged.record.tables = { ...(staged.record.tables as object), ops_settings: 7 };
      writeStagedRecord(staged);
    });
    // Rampart never answers its health: after 120 s, it is stopped, put back and started.
    const run = await rolledBack(
      'at health',
      () => undefined,
      () => 503,
    );
    expect(run.events).toEqual(['stop Rampart', 'start Rampart', 'stop Rampart', 'start Rampart']);
    expect(run.healthUrls.length).toBeGreaterThanOrEqual(100);
  });

  it("a restore it can't put back is its own outcome", SPAWNED, async () => {
    const inst = install('not-put-back');
    // The put-back's rename of the old data fails (a database that won't let go), so the old
    // data can't be put back: result.json says so with an outcome of its own, which every screen
    // shows as an error, and Rampart is still started last.
    const renameFails = (file: string, _args: readonly string[], input: string) =>
      /psql\.exe$/i.test(file) && input.includes('ALTER DATABASE rampart_before_restore RENAME')
        ? { status: 1, stdout: '', stderr: 'ERROR:  the old data is in use' }
        : null;
    const expectNotPutBack = (label: string, run: Run, staged: Staged, cutShort: boolean) => {
      expect(run.code, label).toBe(1);
      expect(run.events.at(-1), label).toBe('start Rampart');
      expect(result(inst), label).toEqual({
        schema: 1,
        outcome: 'not-put-back',
        backupId: staged.record.backupId,
        at: expect.any(String) as unknown,
        message: SENTENCES.notPutBack,
        ...(cutShort ? { cutShort: true } : {}),
      });
      expect(existsSync(journalFile(inst)), label).toBe(false);
      expect(existsSync(staged.dir), label).toBe(false);
      // By hand, what the put-back couldn't do, so the next case starts from the old data.
      inst.ask('DROP DATABASE IF EXISTS rampart WITH (FORCE)', 'postgres');
      inst.ask('ALTER DATABASE rampart_before_restore RENAME TO rampart', 'postgres');
    };

    // A restore that fails (half a dump), then can't put the old data back.
    const failed = stage(inst, ['backup-1', 'backup-2'], ['live-1']);
    const dumpPath = join(failed.dir, 'database.dump');
    const bytes = readFileSync(dumpPath);
    writeFileSync(dumpPath, bytes.subarray(0, Math.floor(bytes.length / 2)));
    expectNotPutBack('failed', await apply(inst, { tool: renameFails }), failed, false);

    // A restore cut short with the new data in place, whose recovery can't put the old data back.
    const cut = stage(inst, ['backup-1', 'backup-2'], ['live-1']);
    expect((await apply(inst, { checkpoint: cutAt('files') })).cut).toBe(true);
    const journal = readFileSync(journalFile(inst), 'utf8');
    expectNotPutBack('cut short', await apply(inst, { tool: renameFails }), cut, true);

    // Cut after that result.json was written, before its journal went: the next run sees the run
    // ended, and only deletes the journal. It puts nothing back a second time.
    const ended = result(inst);
    writeFileSync(journalFile(inst), journal);
    const after = await apply(inst, { start: '2026-12-03T10:15:00.000Z' });
    expect(after.code).toBe(1);
    expect(after.events).toEqual([]);
    expect(after.steps).toEqual([]);
    expect(existsSync(journalFile(inst))).toBe(false);
    expect(result(inst)).toEqual(ended);
  });

  it('the staged dump never runs as the superuser', SPAWNED, async () => {
    const inst = install('superuser');
    const live = ['live-1'];
    const marker = join(tempDir('marker'), 'ran.txt');
    // A dump whose CHECK runs a function on each row as it is loaded: as the superuser it could
    // run a program or make a role a superuser; as rampart_owner, Postgres refuses both.
    const attempts = {
      'COPY TO PROGRAM': `COPY (SELECT 1) TO PROGRAM ${quote(`cmd /c echo ran> "${marker}"`)}`,
      'ALTER ROLE': 'ALTER ROLE rampart_app SUPERUSER',
    };
    for (const [label, statement] of Object.entries(attempts)) {
      const staged = stage(inst, ['backup-1'], live);
      inst.ask('DROP DATABASE IF EXISTS rampart_evil', 'postgres');
      inst.ask('CREATE DATABASE rampart_evil', 'postgres');
      inst.ask(
        [
          "SET rampart.making_dump = 'yes';",
          'CREATE FUNCTION public.boom(x text) RETURNS text LANGUAGE plpgsql VOLATILE AS $f$',
          'BEGIN',
          "  IF current_setting('rampart.making_dump', true) = 'yes' THEN RETURN x; END IF;",
          `  EXECUTE ${quote(statement)};`,
          '  RETURN x;',
          'END $f$;',
          'CREATE TABLE public.t (x text CHECK (public.boom(x) IS NOT NULL));',
          "INSERT INTO public.t VALUES ('a');",
        ].join(' '),
        'rampart_evil',
      );
      dump(inst, 'rampart_evil', join(staged.dir, 'database.dump'));
      inst.ask('DROP DATABASE rampart_evil', 'postgres');
      staged.record.tables = { t: 1 };
      writeStagedRecord(staged);

      const before = snapshot(inst);
      const run = await apply(inst);
      expect(run.code, label).toBe(1);
      expect(result(inst), label).toMatchObject({ outcome: 'rolled-back' });
      expect(snapshot(inst), label).toEqual(before);
      // It failed as not permitted, said in pg_restore's own words in the log.
      expect(run.lines.join('\n'), label).toMatch(/permission denied|must be superuser/i);
      expect(existsSync(marker), label).toBe(false);
      expect(
        inst.ask("select rolsuper from pg_roles where rolname = 'rampart_app'", 'postgres'),
      ).toBe('f');
    }
  });
});

// ---------- the restore journal (sprint beta-safety) ----------

/** The journal's steps, in the order a restore writes them. */
const STEPS = ['stopping', 'renaming', 'creating', 'restoring', 'files', 'keys', 'starting'];

describe.runIf(withPackage)('the restore journal', () => {
  it('apply journals each step before it runs it', SPAWNED, async () => {
    const inst = install('journal');
    const live = ['live-1'];
    const staged = stage(inst, ['backup-1', 'backup-2'], live);
    // An earlier restore's kept key, which step 9 must delete before it writes `keys`.
    const keyDir = join(inst.dataDir, 'key');
    writeFileSync(join(keyDir, 'rampart-secret.key.before-restore'), 'an earlier restore');
    const oldKey = readFileSync(join(keyDir, 'rampart-secret.key'));
    const hadPassword = existsSync(join(keyDir, 'backup-password'));

    const seen: Record<string, { journal: Record<string, unknown>; events: string[] }> = {};
    const events: string[] = [];
    const run = await apply(inst, {
      onEvent: (event) => events.push(event),
      checkpoint: (step) => {
        // The journal names this step, and no temp file is left beside it.
        seen[step] = { journal: readJournal(inst), events: [...events] };
        expect(
          readdirSync(journalDir(inst)).filter((name) => name.endsWith('.tmp')),
          step,
        ).toEqual([]);
        // ...and the step itself hasn't run yet.
        if (step === 'stopping') expect(events, step).toEqual([]);
        if (step === 'renaming') expect(databases(inst), step).toBe('rampart');
        if (step === 'creating') expect(databases(inst), step).toBe('rampart_before_restore');
        if (step === 'restoring') {
          expect(databases(inst), step).toBe('rampart,rampart_before_restore');
          expect(inst.ask("select count(*) from pg_tables where schemaname = 'public'")).toBe('0');
        }
        if (step === 'files') {
          expect(existsSync(storePath(inst, staged.newFile.sha)), step).toBe(false);
        }
        if (step === 'keys') {
          expect(readFileSync(join(keyDir, 'rampart-secret.key')), step).toEqual(oldKey);
          for (const name of KEY_NAMES) {
            expect(existsSync(join(keyDir, `${name}.before-restore`)), `${step} ${name}`).toBe(
              false,
            );
          }
        }
        if (step === 'starting') {
          expect(events, step).toEqual(['stop Rampart']);
          expect(readFileSync(join(keyDir, 'rampart-secret.key')), step).toEqual(
            staged.keys['rampart-secret.key'],
          );
          expect(existsSync(storePath(inst, staged.newFile.sha)), step).toBe(true);
        }
      },
    });
    expect(run.code, run.lines.join('\n')).toBe(0);
    expect(run.steps).toEqual(STEPS);

    // Every record has the contract's shape; the files and keys it will change are listed first.
    const startedAt = seen.stopping?.journal.startedAt;
    expect(new Date(String(startedAt)).toISOString()).toBe(startedAt);
    for (const step of STEPS) {
      const journal = seen[step]?.journal ?? {};
      expect(Object.keys(journal).sort(), step).toEqual(
        ['added', 'at', 'backupId', 'keys', 'schema', 'startedAt', 'step'].sort(),
      );
      expect(journal, step).toMatchObject({
        schema: 1,
        backupId: staged.record.backupId,
        startedAt,
        step,
      });
      expect(new Date(String(journal.at)).toISOString(), step).toBe(journal.at);
    }
    expect(seen.stopping?.journal).toMatchObject({ added: [], keys: [] });
    // Only the file the data folder doesn't hold yet; never the one it already has.
    expect(seen.files?.journal.added).toEqual([staged.newFile.sha]);
    expect(seen.keys?.journal.keys).toEqual([
      { name: 'rampart-secret.key', kept: true },
      { name: 'backup-lock.json', kept: true },
      { name: 'backup-password', kept: hadPassword },
    ]);
    expect(seen.starting?.journal).toMatchObject({
      added: [staged.newFile.sha],
      keys: seen.keys?.journal.keys,
    });
    expect(existsSync(journalFile(inst))).toBe(false);
  });

  it('a restore cut short at any step recovers to the old data or the new', SPAWNED, async () => {
    const inst = install('cut');
    const live = ['live-1', 'live-2'];
    const backup = ['backup-1', 'backup-2', 'backup-3'];
    const keyDir = join(inst.dataDir, 'key');

    /** Stages, cuts at `step` (after `half`), then runs apply again. */
    const cutThenRecover = async (step: string, half?: (staged: Staged) => void) => {
      const staged = stage(inst, backup, live);
      const before = snapshot(inst);
      const cut = await apply(inst, { checkpoint: cutAt(step, () => half?.(staged)) });
      expect(cut.cut, `${step}: the cut`).toBe(true);
      expect(readJournal(inst).step, step).toBe(step);
      const again = await apply(inst);
      expect(again.cut, step).toBe(false);
      return { staged, before, again };
    };
    const expectOld = (label: string, before: ReturnType<typeof snapshot>) => {
      expect(snapshot(inst), label).toEqual(before);
      for (const name of KEY_NAMES) {
        expect(existsSync(join(keyDir, `${name}.before-restore`)), `${label} ${name}`).toBe(false);
      }
    };

    // Before Rampart stopped: nothing changed, Rampart is started again.
    {
      const { staged, before, again } = await cutThenRecover('stopping');
      expect(again.code).toBe(1);
      expect(again.events).toEqual(['start Rampart']);
      expectOld('stopping', before);
      expectRecovered(inst, staged, 'stopping', 'rolled-back', SENTENCES.nothingChanged);
    }

    // At the rename, before anything: an older kept copy and the live data are both left.
    {
      inst.ask('CREATE DATABASE rampart_before_restore', 'postgres');
      const { staged, before, again } = await cutThenRecover('renaming');
      expect(before.databases).toBe('rampart,rampart_before_restore');
      expect(again.events).toEqual(['start Rampart']);
      expectOld('renaming, before the drop', before);
      expectRecovered(inst, staged, 'renaming', 'rolled-back', SENTENCES.nothingChanged);
    }
    // ...after the older copy was dropped, before the rename: the live data is left as it is.
    {
      const { staged, again } = await cutThenRecover('renaming', () => {
        inst.ask('DROP DATABASE rampart_before_restore', 'postgres');
      });
      expect(again.events).toEqual(['start Rampart']);
      expect(databases(inst)).toBe('rampart');
      expect(rowsOf(inst)).toBe(live.join(','));
      expectRecovered(inst, staged, 'renaming', 'rolled-back', SENTENCES.nothingChanged);
    }
    // ...after the rename: the live data is renamed back.
    {
      const { staged, before, again } = await cutThenRecover('renaming', () => {
        inst.ask('ALTER DATABASE rampart RENAME TO rampart_before_restore', 'postgres');
      });
      expect(again.events).toEqual(['stop Rampart', 'start Rampart']);
      expectOld('renaming, after the rename', before);
      expectRecovered(inst, staged, 'renaming', 'rolled-back', SENTENCES.putBack);
    }

    // After the rename: the new database (made, or half made) goes and the old one comes back.
    for (const [step, half] of [
      [
        'creating',
        () => {
          inst.ask('CREATE DATABASE rampart OWNER rampart_owner TEMPLATE template0', 'postgres');
        },
      ],
      ['restoring', undefined],
      [
        'files',
        (staged: Staged) => {
          halfAddFiles(inst, staged);
        },
      ],
      [
        'keys',
        (staged: Staged) => {
          halfAddFiles(inst, staged);
          halfReplaceKeys(inst, staged);
        },
      ],
    ] as const) {
      const { staged, before, again } = await cutThenRecover(step, half);
      expect(again.code, step).toBe(1);
      expect(again.events, step).toEqual(['stop Rampart', 'start Rampart']);
      expectOld(step, before);
      expect(rowsOf(inst), step).toBe(live.join(','));
      expect(databases(inst), step).toBe('rampart');
      expectRecovered(inst, staged, step, 'rolled-back', SENTENCES.putBack);
    }
    // Nothing a copy left behind stays: no temp file in key\ or files\.
    expect(Object.keys(tree(keyDir)).filter((path) => path.endsWith('.tmp'))).toEqual([]);

    // With all the backup's data in place: it is finished, on the new data, healthy.
    {
      const { staged, again } = await cutThenRecover('starting');
      expect(again.code, again.lines.join('\n')).toBe(0);
      expect(again.events).toEqual(['start Rampart']);
      expect(again.healthUrls.length).toBeGreaterThan(0);
      expect(rowsOf(inst)).toBe(backup.join(','));
      expect(rowsOf(inst, 'rampart_before_restore')).toBe(live.join(','));
      for (const name of KEY_NAMES) {
        expect(readFileSync(join(keyDir, name)), name).toEqual(staged.keys[name]);
      }
      expect(readFileSync(storePath(inst, staged.newFile.sha))).toEqual(staged.newFile.bytes);
      expectRecovered(inst, staged, 'starting', 'restored', SENTENCES.finished);
    }
  });

  it("a cut restore whose new data won't start is put back", SPAWNED, async () => {
    const inst = install('cut-health');
    const staged = stage(inst, ['backup-1'], ['live-1']);
    const before = snapshot(inst);
    const cut = await apply(inst, { checkpoint: cutAt('starting') });
    expect(cut.cut).toBe(true);
    const again = await apply(inst, { health: () => 503 });
    expect(again.code).toBe(1);
    // Started, never healthy in 120 s, then stopped, put back and started on the old data.
    expect(again.events).toEqual(['start Rampart', 'stop Rampart', 'start Rampart']);
    expect(again.healthUrls.length).toBeGreaterThanOrEqual(100);
    expect(again.steps).toEqual(['rolling-back']);
    expect(snapshot(inst)).toEqual(before);
    expectRecovered(inst, staged, 'starting', 'rolled-back', SENTENCES.putBack);
  });

  it('a recovery cut short itself finishes on the next run', SPAWNED, async () => {
    const inst = install('cut-twice');
    const live = ['live-1', 'live-2'];
    const keyDir = join(inst.dataDir, 'key');
    /** The recovery's own halfway points, after it wrote `rolling-back`. */
    const halfway: Record<string, (staged: Staged, journal: Record<string, unknown>) => void> = {
      'right after rolling-back': () => undefined,
      'after the data was put back': () => {
        inst.ask('DROP DATABASE rampart WITH (FORCE)', 'postgres');
        inst.ask('ALTER DATABASE rampart_before_restore RENAME TO rampart', 'postgres');
      },
      'after the data, keys and files were put back': (staged) => {
        inst.ask('DROP DATABASE rampart WITH (FORCE)', 'postgres');
        inst.ask('ALTER DATABASE rampart_before_restore RENAME TO rampart', 'postgres');
        const key = join(keyDir, 'rampart-secret.key');
        rmSync(key);
        renameSync(`${key}.before-restore`, key);
        rmSync(storePath(inst, staged.newFile.sha));
      },
      'after result.json was written': (staged, journal) => {
        inst.ask('DROP DATABASE rampart WITH (FORCE)', 'postgres');
        inst.ask('ALTER DATABASE rampart_before_restore RENAME TO rampart', 'postgres');
        const key = join(keyDir, 'rampart-secret.key');
        rmSync(key);
        renameSync(`${key}.before-restore`, key);
        rmSync(storePath(inst, staged.newFile.sha));
        rmSync(
          join(
            storePath(inst, staged.newFile.sha),
            '..',
            `.${staged.newFile.sha}.999.0123456789ab.tmp`,
          ),
        );
        rmSync(join(keyDir, '.backup-lock.json.999.0123456789ab.tmp'));
        writeFileSync(
          join(inst.dataDir, 'restore', 'result.json'),
          JSON.stringify({
            schema: 1,
            outcome: 'rolled-back',
            backupId: staged.record.backupId,
            at: journal.at,
            message: SENTENCES.putBack,
            cutShort: true,
          }),
        );
      },
    };
    for (const [label, half] of Object.entries(halfway)) {
      const staged = stage(inst, ['backup-1', 'backup-2'], live);
      const before = snapshot(inst);
      const first = await apply(inst, {
        checkpoint: cutAt('keys', () => {
          halfAddFiles(inst, staged);
          halfReplaceKeys(inst, staged);
        }),
      });
      expect(first.cut, label).toBe(true);
      const second = await apply(inst, {
        start: '2026-12-03T10:10:00.000Z',
        checkpoint: cutAt('rolling-back', () => {
          half(staged, readJournal(inst));
        }),
      });
      expect(second.cut, label).toBe(true);
      expect(readJournal(inst).step, label).toBe('rolling-back');
      const third = await apply(inst, { start: '2026-12-03T10:15:00.000Z' });
      expect(third.cut, label).toBe(false);
      // The same end state as a recovery that was never cut.
      expect(snapshot(inst), label).toEqual(before);
      for (const name of KEY_NAMES) {
        expect(existsSync(join(keyDir, `${name}.before-restore`)), `${label} ${name}`).toBe(false);
      }
      expectRecovered(inst, staged, label, 'rolled-back', SENTENCES.putBack);
      if (label === 'after result.json was written') {
        // The run had ended: the next one only deletes the journal.
        expect(third.events, label).toEqual([]);
        expect(third.steps, label).toEqual([]);
      } else expect(third.events, label).toEqual(['stop Rampart', 'start Rampart']);
    }

    // A recovery that can't reach the data (its Postgres not answering yet) changes nothing and
    // keeps the journal, so the next run recovers.
    const staged = stage(inst, ['backup-1'], live);
    const before = snapshot(inst);
    const cut = await apply(inst, { checkpoint: cutAt('restoring') });
    expect(cut.cut).toBe(true);
    const installFile = join(inst.dataDir, 'config', 'install.json');
    const recorded = readFileSync(installFile, 'utf8');
    expect(recorded).toContain(`"postgres": ${String(PG_PORT)}`);
    // A loopback port nothing listens on: one Windows just gave out and took back.
    const nobody = await new Promise<number>((done, fail) => {
      const server = createServer();
      server.once('error', fail);
      server.listen(0, '127.0.0.1', () => {
        const address = server.address();
        server.close(() => {
          done(typeof address === 'object' && address !== null ? address.port : 0);
        });
      });
    });
    expect(nobody).toBeGreaterThan(0);
    writeFileSync(
      installFile,
      recorded.replace(`"postgres": ${String(PG_PORT)}`, `"postgres": ${String(nobody)}`),
    );
    const unreachable = await apply(inst, { start: '2026-12-03T10:20:00.000Z' });
    writeFileSync(installFile, recorded);
    expect(unreachable.code).toBe(1);
    expect(unreachable.events).toEqual([]);
    expect(unreachable.steps).toEqual([]);
    expect(readJournal(inst).step).toBe('restoring');
    expect(databases(inst)).toBe('rampart,rampart_before_restore');
    expect(result(inst)).toEqual({
      schema: 1,
      outcome: 'refused',
      backupId: null,
      at: expect.any(String) as unknown,
      message:
        "Rampart's restore couldn't start, so nothing changed. Run Setup again and choose Repair, then try the restore again.",
      cutShort: true,
    });
    const reached = await apply(inst, { start: '2026-12-03T10:30:00.000Z' });
    expect(reached.events).toEqual(['stop Rampart', 'start Rampart']);
    expect(snapshot(inst)).toEqual(before);
    expectRecovered(inst, staged, 'reached', 'rolled-back', SENTENCES.putBack);
  });

  it("a journal it can't read changes nothing and is moved aside", SPAWNED, async () => {
    const inst = install('untrusted');
    const live = ['live-1'];
    const outside = tempDir('untrusted-outside');
    const good = {
      schema: 1,
      backupId: randomUUID(),
      startedAt: '2026-12-03T09:00:00.000Z',
      at: '2026-12-03T09:00:01.000Z',
      step: 'files',
      added: [],
      keys: [],
    };
    // A journal that would be trusted on its own: only its second name makes it untrustworthy.
    const target = JSON.stringify(good);
    writeFileSync(join(outside, 'target.json'), target);
    const kinds: Record<string, () => void> = {
      'a junction': () => {
        symlinkSync(outside, journalFile(inst), 'junction');
      },
      'a hard link': () => {
        linkSync(join(outside, 'target.json'), journalFile(inst));
      },
      'a folder': () => {
        mkdirSync(journalFile(inst));
      },
      'bad JSON': () => {
        writeFileSync(journalFile(inst), '{ "schema": 1, "step": "fil');
      },
      'schema 2': () => {
        writeFileSync(journalFile(inst), JSON.stringify({ ...good, schema: 2 }));
      },
      'an unknown step': () => {
        writeFileSync(journalFile(inst), JSON.stringify({ ...good, step: 'dropping' }));
      },
      'a file outside files\\': () => {
        writeFileSync(journalFile(inst), JSON.stringify({ ...good, added: ['..\\..\\key'] }));
      },
      'a key Rampart keeps no copy of': () => {
        writeFileSync(
          journalFile(inst),
          JSON.stringify({ ...good, step: 'keys', keys: [{ name: '..\\x', kept: true }] }),
        );
      },
    };
    let minute = 0;
    for (const [label, plant] of Object.entries(kinds)) {
      const staged = stage(inst, ['backup-1'], live);
      plant();
      const before = snapshot(inst);
      const aside = readdirSync(journalDir(inst)).filter((name) => name.includes('unreadable'));
      minute += 1;
      const at = `2026-12-03T11:${String(minute).padStart(2, '0')}:07.000Z`;
      const run = await apply(inst, { start: at });
      expect(run.code, label).toBe(1);
      // No database, key or file changes, and Rampart is neither stopped nor started.
      expect(run.events, label).toEqual([]);
      expect(snapshot(inst), label).toEqual(before);
      expect(
        run.calls.some(({ file }) => file.endsWith('pg_restore.exe')),
        label,
      ).toBe(false);
      // The journal is moved aside by its time, and nothing it pointed at is touched.
      expect(existsSync(journalFile(inst)), label).toBe(false);
      const stamp = at.replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
      expect(
        readdirSync(journalDir(inst)).filter(
          (name) => name.includes('unreadable') && !aside.includes(name),
        ),
        label,
      ).toEqual([`journal.unreadable-${stamp}.json`]);
      expect(readdirSync(outside), label).toEqual(['target.json']);
      expect(readFileSync(join(outside, 'target.json'), 'utf8'), label).toBe(target);
      expect(existsSync(staged.dir), label).toBe(false);
      expect(result(inst), label).toEqual({
        schema: 1,
        outcome: 'refused',
        backupId: null,
        at,
        message: SENTENCES.couldntTell,
        cutShort: true,
      });
    }

    // Two in the same second are both kept.
    for (const content of ['first', 'second']) {
      writeFileSync(journalFile(inst), content);
      const run = await apply(inst, { start: '2026-12-03T12:00:00.000Z' });
      expect(run.code).toBe(1);
    }
    const sameSecond = readdirSync(journalDir(inst)).filter((name) =>
      name.startsWith('journal.unreadable-20261203T120000Z'),
    );
    expect(
      sameSecond.map((name) => readFileSync(join(journalDir(inst), name), 'utf8')).sort(),
    ).toEqual(['first', 'second']);
  });

  it('a leftover journal is recovered before any staged restore', SPAWNED, async () => {
    const inst = install('leftover');
    const live = ['live-1'];
    const first = stage(inst, ['backup-1'], live);
    const before = snapshot(inst);
    const cut = await apply(inst, {
      checkpoint: cutAt('creating', () => {
        inst.ask('CREATE DATABASE rampart OWNER rampart_owner TEMPLATE template0', 'postgres');
      }),
    });
    expect(cut.cut).toBe(true);
    // A new backup is staged over the old one, and a journal write's temp file is left.
    const next = { ...first.record, backupId: randomUUID() };
    writeFileSync(join(first.dir, 'staged.json'), JSON.stringify(next));
    const temp = join(journalDir(inst), '.journal.json.4242.0123456789ab.tmp');
    writeFileSync(temp, '{}');

    const run = await apply(inst);
    expect(run.code).toBe(1);
    // The cut restore is put back, and the new one isn't restored: no pg_restore, no migrate.
    expect(run.events).toEqual(['stop Rampart', 'start Rampart']);
    expect(
      run.calls.some(({ file }) => ['pg_restore.exe', 'node.exe'].includes(win32.basename(file))),
    ).toBe(false);
    expect(snapshot(inst)).toEqual(before);
    expectRecovered(inst, first, 'leftover', 'rolled-back', SENTENCES.putBack);
    expect(existsSync(temp)).toBe(false);

    // Cut at `starting`, with another backup staged since: the cut one is finished, and since
    // staged\ no longer says when the cut one was made, the sentence names no date.
    const second = stage(inst, ['backup-2'], live);
    const atStart = await apply(inst, { checkpoint: cutAt('starting') });
    expect(atStart.cut).toBe(true);
    writeFileSync(
      join(second.dir, 'staged.json'),
      JSON.stringify({ ...second.record, backupId: randomUUID() }),
    );
    const finished = await apply(inst);
    expect(finished.code, finished.lines.join('\n')).toBe(0);
    expect(finished.events).toEqual(['start Rampart']);
    expect(rowsOf(inst)).toBe('backup-2');
    expectRecovered(inst, second, 'undated', 'restored', RECOVERY_SENTENCES.finishedUndated);
  });

  it("an earlier restore's kept keys never come back", SPAWNED, async () => {
    const inst = install('kept-keys');
    const keyDir = join(inst.dataDir, 'key');
    // A first restore that finished: it kept each key it replaced as `.before-restore`.
    const one = stage(inst, ['backup-1'], ['live-1']);
    const done = await apply(inst);
    expect(done.code, done.lines.join('\n')).toBe(0);
    expect(existsSync(join(keyDir, 'rampart-secret.key.before-restore'))).toBe(true);

    for (const [label, half] of [
      ['before any key moved', undefined],
      [
        'halfway through the keys',
        (staged: Staged) => {
          halfReplaceKeys(inst, staged);
        },
      ],
    ] as const) {
      const staged = stage(inst, ['backup-2'], ['backup-1']);
      const cut = await apply(inst, { checkpoint: cutAt('keys', () => half?.(staged)) });
      expect(cut.cut, label).toBe(true);
      const again = await apply(inst);
      expect(again.code, label).toBe(1);
      // The keys are the first restore's, and no kept key is left to come back later.
      for (const name of KEY_NAMES) {
        expect(readFileSync(join(keyDir, name)), `${label} ${name}`).toEqual(one.keys[name]);
        expect(existsSync(join(keyDir, `${name}.before-restore`)), `${label} ${name}`).toBe(false);
      }
      expectRecovered(inst, staged, label, 'rolled-back', SENTENCES.putBack);
    }
  });

  it('apply refuses when the journal folder is missing', SPAWNED, async () => {
    const inst = install('no-journal');
    const outside = tempDir('no-journal-outside');
    const shapes: Record<string, () => void> = {
      missing: () => undefined,
      'a file': () => {
        writeFileSync(journalDir(inst), 'not a folder');
      },
      'a junction': () => {
        symlinkSync(outside, journalDir(inst), 'junction');
      },
    };
    for (const [label, make] of Object.entries(shapes)) {
      rmSync(journalDir(inst), { recursive: true, force: true });
      make();
      const staged = stage(inst, ['backup-1'], ['live-1']);
      const before = snapshot(inst);
      const run = await apply(inst);
      expect(run.code, label).toBe(1);
      expect(run.events, label).toEqual([]);
      expect(run.steps, label).toEqual([]);
      expect(snapshot(inst), label).toEqual(before);
      expect(readdirSync(outside), label).toEqual([]);
      expect(result(inst), label).toEqual({
        schema: 1,
        outcome: 'refused',
        backupId: staged.record.backupId,
        at: '2026-12-03T10:05:00.000Z',
        message:
          "Rampart's restore couldn't start, so nothing changed. Run Setup again and choose Repair, then try the restore again.",
      });
      expect(existsSync(staged.dir), label).toBe(false);
      if (label === 'a junction') rmSync(journalDir(inst));
    }
  });

  it('a restore that ends leaves no journal', SPAWNED, async () => {
    const inst = install('ends');
    const live = ['live-1'];
    stage(inst, ['backup-1'], live);
    const restored = await apply(inst);
    expect(restored.code, restored.lines.join('\n')).toBe(0);
    expect(restored.steps).toEqual(STEPS);
    expect(existsSync(journalFile(inst))).toBe(false);
    expect(result(inst)).toMatchObject({ outcome: 'restored' });
    expect('cutShort' in result(inst)).toBe(false);

    const failed = stage(inst, ['backup-2'], live);
    writeFileSync(join(failed.dir, 'database.dump'), 'PGDMP and not much else');
    const rolledBack = await apply(inst);
    expect(rolledBack.code).toBe(1);
    expect(rolledBack.steps).toEqual([
      'stopping',
      'renaming',
      'creating',
      'restoring',
      'rolling-back',
    ]);
    expect(existsSync(journalFile(inst))).toBe(false);
    expect(result(inst)).toMatchObject({ outcome: 'rolled-back' });
    expect('cutShort' in result(inst)).toBe(false);
    expect(readdirSync(journalDir(inst)).filter((name) => name.startsWith('journal'))).toEqual([]);

    // A failure at the rename itself: the live data was never renamed, so nothing is put back.
    const renameFails = stage(inst, ['backup-3'], live);
    const beforeRename = snapshot(inst);
    const notRenamed = await apply(inst, {
      tool: (file, _args, input) =>
        win32.basename(file) === 'psql.exe' && input.includes('RENAME TO rampart_before_restore')
          ? { status: 2, stdout: '', stderr: 'psql: error: the rename failed here' }
          : null,
    });
    expect(notRenamed.code).toBe(1);
    expect(notRenamed.steps).toEqual(['stopping', 'renaming']);
    expect(notRenamed.events).toEqual(['stop Rampart', 'start Rampart']);
    expect(snapshot(inst)).toEqual(beforeRename);
    expect(existsSync(journalFile(inst))).toBe(false);
    expect(result(inst)).toMatchObject({
      outcome: 'rolled-back',
      backupId: renameFails.record.backupId,
    });
    expect('cutShort' in result(inst)).toBe(false);

    // The live data gone by the time Rampart stopped: the kept copy is never renamed over it.
    inst.ask('DROP DATABASE IF EXISTS rampart_before_restore', 'postgres');
    const gone = stage(inst, ['backup-4'], live);
    const vanished = await apply(inst, {
      onEvent: (event) => {
        if (event === 'stop Rampart') {
          inst.ask('ALTER DATABASE rampart RENAME TO rampart_before_restore', 'postgres');
        }
      },
    });
    expect(vanished.code).toBe(1);
    expect(vanished.steps).toEqual(['stopping', 'renaming']);
    expect(databases(inst)).toBe('rampart_before_restore');
    expect(rowsOf(inst, 'rampart_before_restore')).toBe(live.join(','));
    expect(existsSync(journalFile(inst))).toBe(false);
    expect(result(inst)).toMatchObject({ outcome: 'rolled-back', backupId: gone.record.backupId });
    inst.ask('ALTER DATABASE rampart_before_restore RENAME TO rampart', 'postgres');
  });

  it('apply writes its words and details to restore.log, never a password', SPAWNED, async () => {
    const inst = install('log');
    const log = join(journalDir(inst), 'restore.log');
    const failing = () => {
      const staged = stage(inst, ['backup-1'], ['live-1']);
      const dump = join(staged.dir, 'database.dump');
      const bytes = readFileSync(dump);
      writeFileSync(dump, bytes.subarray(0, Math.floor(bytes.length / 2)));
      return staged;
    };
    const staged = failing();
    const run = await apply(inst);
    expect(run.code).toBe(1);
    expect(run.errLines.length).toBeGreaterThan(1);
    expect(run.errLines.some((line) => line.startsWith('Details: '))).toBe(true);
    // Each stderr line, in order, after its UTC time.
    expect(existsSync(log), 'restore.log is written').toBe(true);
    const written = readFileSync(log, 'utf8').split('\n').filter(Boolean);
    const stamped = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z) (.*)$/;
    for (const line of written) expect(line, line).toMatch(stamped);
    const words = written.map((line) => stamped.exec(line)?.[2] ?? '');
    expect(words.filter((line) => run.errLines.includes(line))).toEqual(run.errLines);
    // No password, key or backup password reaches it.
    const text = readFileSync(log, 'utf8');
    for (const secret of [
      inst.admin,
      inst.owner,
      inst.app,
      staged.keys['backup-password']?.toString() ?? '',
      staged.keys['rampart-secret.key']?.toString() ?? '',
    ]) {
      expect(secret.length).toBeGreaterThan(15);
      expect(text.includes(secret)).toBe(false);
    }

    // At 1 MiB it is moved to restore.log.1 (replacing an older one), and a new one begins.
    for (const fill of ['a', 'b']) {
      const old = `${fill.repeat(99)}\n`.repeat(Math.floor((1024 * 1024 - 60) / 100));
      writeFileSync(log, old);
      failing();
      const next = await apply(inst);
      expect(next.code).toBe(1);
      expect(readFileSync(`${log}.1`, 'utf8')).toBe(old);
      const fresh = readFileSync(log, 'utf8');
      expect(fresh.length).toBeLessThan(64 * 1024);
      expect(fresh.split('\n').filter(Boolean).length).toBeGreaterThanOrEqual(next.errLines.length);
      expect(statSync(log).size).toBeLessThanOrEqual(1024 * 1024);
    }

    // A restore that finishes writes its sentence there too.
    stage(inst, ['backup-2'], ['live-1']);
    const restored = await apply(inst);
    expect(restored.code, restored.lines.join('\n')).toBe(0);
    const said = restored.lines.at(-1) ?? '';
    expect(said).toMatch(/^rampart-setup restore\.ts apply: Rampart was restored/);
    const last = readFileSync(log, 'utf8').trimEnd().split('\n').at(-1) ?? '';
    expect(stamped.exec(last)?.[2]).toBe(said);
  });
});

describe('the restore journal, in words', () => {
  it('every recovery sentence uses plain words', () => {
    expect(RECOVERY_SENTENCES).toEqual({
      ...SENTENCES,
      finished: expect.any(Function) as unknown,
      finishedUndated: expect.any(String) as unknown,
    });
    const all = [
      SENTENCES.putBack,
      SENTENCES.nothingChanged,
      RECOVERY_SENTENCES.finished('2026-12-02'),
      RECOVERY_SENTENCES.finishedUndated,
      SENTENCES.couldntTell,
      SENTENCES.notPutBack,
    ];
    expect(all[2]).toBe(SENTENCES.finished);
    for (const sentence of all) {
      expectPlain(sentence);
      expect(sentence.length, sentence).toBeLessThan(200);
    }
  });
});

function quote(text: string): string {
  return `'${text.replace(/'/g, "''")}'`;
}

// ---------- service control, against sc.exe as Windows answers ----------

describe.runIf(onWindows)('restore.ts service control', () => {
  it('Rampart is stopped and started by sc.exe, and waited for', async () => {
    const sc = sys('sc.exe');
    const make = (states: string[], first: { status: number; stdout?: string }) => {
      const calls: string[][] = [];
      let at = 0;
      const run: RunTool = (file, args) => {
        expect(file).toBe(sc);
        calls.push([...args]);
        if (args[0] === 'stop' || args[0] === 'start') {
          return { status: first.status, stdout: first.stdout ?? '', stderr: '' };
        }
        const state = states[Math.min(at, states.length - 1)] ?? '';
        at += 1;
        return {
          status: 0,
          stdout: `SERVICE_NAME: Rampart\r\n        STATE              : ${state}\r\n`,
          stderr: '',
        };
      };
      let clock = 0;
      const control = serviceControl({
        run,
        now: () => new Date(clock),
        sleep: (ms) => {
          clock += ms;
          return Promise.resolve();
        },
      });
      return { calls, control, waited: () => clock };
    };

    // A stop waits for STOPPED; one already stopped (1062) is fine.
    const stopping = make(['3  STOP_PENDING', '3  STOP_PENDING', '1  STOPPED'], { status: 0 });
    await stopping.control.stop('Rampart');
    expect(stopping.calls).toEqual([
      ['stop', 'Rampart'],
      ['query', 'Rampart'],
      ['query', 'Rampart'],
      ['query', 'Rampart'],
    ]);
    const stopped = make(['1  STOPPED'], { status: 1062 });
    await stopped.control.stop('Rampart');

    // A start waits for RUNNING; one already running (1056) is fine.
    const starting = make(['2  START_PENDING', '4  RUNNING'], { status: 0 });
    await starting.control.start('Rampart');
    expect(starting.calls[0]).toEqual(['start', 'Rampart']);
    await make(['4  RUNNING'], { status: 1056 }).control.start('Rampart');

    // Not installed, or never stopping: a refusal, after 120 s at most.
    await expect(make(['1  STOPPED'], { status: 1060 }).control.stop('Rampart')).rejects.toThrow();
    const stuck = make(['3  STOP_PENDING'], { status: 0 });
    await expect(stuck.control.stop('Rampart')).rejects.toThrow();
    expect(stuck.waited()).toBe(120_000);
  });
});
