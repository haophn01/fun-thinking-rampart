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
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { bannedWordsIn } from '../../apps/api/src/contract/ops.ts';
import { checkKeyFileLocked } from '../../apps/api/src/security/key-acl.ts';
import { runTool, type RunTool } from '../../installer/setup/data-folder.ts';
import { serviceControl, runRestore, type RestoreDeps } from '../../installer/setup/restore.ts';

const root = join(import.meta.dirname, '..', '..');
const onWindows = process.platform === 'win32';
const packageDir = process.env.RAMPART_PACKAGE_DIR ?? '';
const withPackage = onWindows && packageDir !== '';
/** R1's scratch Postgres port (the sprint's port table). */
const PG_PORT = 5464;
const APP_PORT = 3240;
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
  const dir = mkdtempSync(join(tmpdir(), `rampart-r1-${label}-`));
  cleanups.push(() => {
    rmSync(dir, { recursive: true, force: true });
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
  events: string[];
  calls: { file: string; args: readonly string[]; env: NodeJS.ProcessEnv }[];
  healthUrls: string[];
}

/**
 * `apply` in this process with the real tools, fake service control and health. `onEvent` sees
 * each stop and start as it happens (to look at the data at that moment).
 */
async function apply(
  inst: Install,
  options: { health?: () => number; onEvent?: (event: string) => void } = {},
): Promise<Run> {
  const run: Run = { code: -1, lines: [], events: [], calls: [], healthUrls: [] };
  const recording: RunTool = (file, args, opts) => {
    run.calls.push({ file, args: [...args], env: opts?.env ?? {} });
    return runTool(file, args, opts);
  };
  let clock = Date.parse('2026-12-03T10:05:00.000Z');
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
    err: (line) => run.lines.push(line),
    now: () => new Date(clock),
    sleep: (ms) => {
      clock += ms;
      return Promise.resolve();
    },
  };
  run.code = await runRestore(
    ['apply', '--data-dir', inst.dataDir, '--app-dir', packageDir, ...standIns],
    deps,
  );
  return run;
}

function result(inst: Install): Record<string, unknown> {
  const path = join(inst.dataDir, 'restore', 'result.json');
  expect(existsSync(path), 'result.json is written').toBe(true);
  return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
}

const KEY_NAMES = ['rampart-secret.key', 'backup-lock.json', 'backup-password'];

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
