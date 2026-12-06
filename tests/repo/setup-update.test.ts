// Setup's update runner (installer/setup/update.ts, sprint backup-update, contract "Updates"):
// prepare, recover and finish, run as Setup runs them but with the services, the backup engine
// and the health wait injected, because this machine must never stop or start a real service.
//
// The database is real: a cluster made by database.ts from the assembled app folder
// (RAMPART_PACKAGE_DIR, from `node installer/assemble.ts`) on 127.0.0.1:5463, provisioned and
// migrated as Setup does. The stand-in for the RampartPostgres service starts and stops that
// cluster with pg_ctl; Rampart and RampartCaddy are only states. Each test gets its own program
// folder (`<temp>\…\Rampart`, with the folder's psql and stand-ins for the rest), so
// `Rampart-previous` lands beside it in the temp folder, never in Program Files.
//
// Who stands in for whom: this account plays every service account, and Administrators too when
// the run isn't elevated (as in tests/repo/setup-data.test.ts).
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runTool, type RunTool, type ToolResult } from '../../installer/setup/data-folder.ts';
import {
  COPY_DATABASE,
  previousDirOf,
  resultFilePath,
  runUpdate,
  scServices,
  updateFilePath,
  waitForHealth,
  type ServiceId,
  type ServiceState,
  type UpdateDeps,
} from '../../installer/setup/update.ts';

const root = join(import.meta.dirname, '..', '..');
const onWindows = process.platform === 'win32';
const packageDir = process.env.RAMPART_PACKAGE_DIR ?? '';
const withPackage = onWindows && packageDir !== '';
/** N3's scratch Postgres port (the sprint's port table). */
const PG_PORT = 5463;
/** Rampart's own port in install.json: only ever a string here, as the health wait is a fake. */
const APP_PORT = 3231;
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

/** Windows' own folders on PATH and the temp folder, never a PG* or DATABASE_* variable. */
function baseEnv(): NodeJS.ProcessEnv {
  const windows = process.env.SystemRoot ?? 'C:\\Windows';
  return {
    SystemRoot: windows,
    PATH: `${join(windows, 'System32')};${windows}`,
    TEMP: tmpdir(),
    TMP: tmpdir(),
  };
}

/** `node <file> …` as Setup runs it: the folder's node.exe when there is one. */
function step(file: string, args: string[]) {
  const node = withPackage ? join(packageDir, 'node', 'node.exe') : process.execPath;
  const result = spawnSync(node, [join(root, 'installer', 'setup', file), ...args], {
    env: baseEnv(),
    encoding: 'utf8',
    timeout: 170_000,
    windowsHide: true,
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function sha256(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

/** Every file under `dir` and its SHA-256. */
function tree(dir: string, at = ''): Record<string, string> {
  const found: Record<string, string> = {};
  for (const entry of readdirSync(join(dir, at), { withFileTypes: true })) {
    const path = at === '' ? entry.name : `${at}/${entry.name}`;
    if (entry.isDirectory()) Object.assign(found, tree(dir, path));
    else found[path] = sha256(join(dir, path));
  }
  return found;
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8')) as unknown;
}

// ---------- the scratch install: one data folder and cluster for the whole file ----------

let base = '';
let dataDir = '';
let cluster = '';
let pgLog = '';
let admin = '';

function pgRunning(): boolean {
  return existsSync(join(cluster, 'postmaster.pid'));
}

function pgStart(): void {
  if (pgRunning()) return;
  const start = spawnSync(
    pg('pg_ctl'),
    ['-D', cluster, '-l', pgLog, '-w', '-t', '60', 'start'],
    // pg_ctl leaves the server running: it gets no pipe of this process to hold open.
    { env: baseEnv(), stdio: 'ignore', timeout: 90_000 },
  );
  expect(start.status, existsSync(pgLog) ? readFileSync(pgLog, 'utf8').slice(-2_000) : '').toBe(0);
}

function pgStop(): void {
  if (!pgRunning()) return;
  spawnSync(pg('pg_ctl'), ['-D', cluster, '-m', 'fast', '-w', 'stop'], {
    env: baseEnv(),
    stdio: 'ignore',
    timeout: 90_000,
  });
}

/** One statement as the superuser; the password only through PGPASSWORD. */
function ask(sql: string, database = 'rampart'): string {
  const result = spawnSync(
    pg('psql'),
    ['-X', '-q', '-w', '-At', '-h', '127.0.0.1', '-p', String(PG_PORT), '-U', 'postgres'].concat([
      '-d',
      database,
      '-v',
      'ON_ERROR_STOP=1',
    ]),
    {
      env: { ...baseEnv(), PGPASSWORD: admin },
      encoding: 'utf8',
      timeout: 60_000,
      input: `${sql}\n`,
    },
  );
  expect(result.status, `${sql}\n${result.stderr}`).toBe(0);
  return result.stdout.trim();
}

function databaseExists(name: string): boolean {
  return ask(`select count(*) from pg_database where datname = '${name}'`, 'postgres') === '1';
}

/** Every public table and its row count, as `table=rows` lines. */
function rows(database = 'rampart'): string {
  return ask(
    `select string_agg(table_name || '=' || (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from public.%I', table_name), false, true, '')))[1]::text, ' ' order by table_name)
     from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`,
    database,
  );
}

const auditHead = (database = 'rampart') =>
  ask("select coalesce(max(id), 0) || ':' || count(*) from audit_event", database);
// The database's rights, sorted: who holds what matters, not the order the grants were made in.
const databaseAcl = () =>
  ask(
    `select array_to_string(array(select a::text from unnest(datacl) a order by 1), ',') from pg_database where datname = 'rampart'`,
  );

function writeInstall(version: string): void {
  mkdirSync(join(dataDir, 'config'), { recursive: true });
  writeFileSync(
    join(dataDir, 'config', 'install.json'),
    `${JSON.stringify(
      { schema: 1, dataDir, version, ports: { https: 443, app: APP_PORT, postgres: PG_PORT } },
      null,
      2,
    )}\n`,
  );
}

beforeAll(() => {
  if (!withPackage) return;
  base = mkdtempSync(join(tmpdir(), 'rampart-n3-'));
  dataDir = join(base, 'data');
  cluster = join(dataDir, 'data');
  pgLog = join(base, 'pg.log');
  writeInstall('1.0.0');
  const accounts = ['--rampart', me, '--postgres', me, '--caddy', me];
  const acl = step('data-folder.ts', ['acl', '--data-dir', dataDir, ...accounts, ...adminArgs]);
  expect(acl.status, acl.stderr).toBe(0);
  const init = step('database.ts', [
    'init',
    '--data-dir',
    dataDir,
    '--pgsql',
    join(packageDir, 'pgsql'),
    ...adminArgs,
  ]);
  expect(init.status, init.stderr).toBe(0);
  pgStart();
  const pkg = ['--data-dir', dataDir, '--app-dir', packageDir];
  const provision = step('database.ts', ['provision', ...pkg, '--rampart', me, ...adminArgs]);
  expect(provision.status, provision.stderr).toBe(0);
  const migrate = step('database.ts', ['migrate', ...pkg]);
  expect(migrate.status, migrate.stderr).toBe(0);
  admin = readFileSync(join(dataDir, 'key', 'setup', 'database-admin-password'), 'utf8').trim();
  // A shop's data: settings and an audit trail.
  ask(
    `insert into ops_settings (key, value, updated_at) values ('wizard', '{"done":[]}', '2026-12-01T00:00:00Z');
     insert into audit_event (at, action, entity_type, entity_id)
       values ('2026-12-01T00:00:00Z', 'test.seed', 'test', '1'), ('2026-12-01T00:00:01Z', 'test.seed', 'test', '2');`,
  );
}, 300_000);

/** Each world's program folders, removed with the rest at the end. */
const programFolders: string[] = [];

afterAll(() => {
  for (const folder of programFolders.splice(0)) rmSync(folder, { recursive: true, force: true });
  if (base === '') return;
  pgStop();
  rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
}, 120_000);

// ---------- one update's world: a program folder, the stand-ins, and what they saw ----------

const BACKUP_NAME = 'Rampart-backup-20261203T101500Z.rampart';
const engineSaid = (lines: unknown[], status = 0): ToolResult => ({
  status,
  stdout: `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`,
  stderr: '',
});
const BACKED_UP = engineSaid([
  { phase: 'dump' },
  { ok: true, command: 'run', result: { file: BACKUP_NAME, bytes: 4096 } },
]);
const engineRefused = (code: string, message: string) =>
  engineSaid([{ ok: false, command: 'run', code, message }], 1);

interface Call {
  file: string;
  args: readonly string[];
  env: NodeJS.ProcessEnv | undefined;
}

interface World {
  programs: string;
  appDir: string;
  previousDir: string;
  configBefore: string;
  states: Record<ServiceId, ServiceState>;
  events: string[];
  calls: Call[];
  engineCalls: Call[];
  health: string[];
  out: string[];
  err: string[];
  engineAnswer: ToolResult;
  /** A service whose stop fails, as a stand-in for one Windows can't stop. */
  failStop: ServiceId | null;
  /** How many health waits fail before one answers. */
  healthFailures: number;
  /** What was true when RampartPostgres was asked to stop. */
  atPostgresStop: Record<string, unknown> | null;
  deps: UpdateDeps;
  update: (...argv: string[]) => Promise<number>;
}

function world(): World {
  pgStart();
  if (databaseExists(COPY_DATABASE)) ask(`drop database ${COPY_DATABASE}`, 'postgres');
  rmSync(join(dataDir, 'update'), { recursive: true, force: true });
  mkdirSync(join(dataDir, 'update'));
  // config\: install.json, and a file and a folder of Setup's.
  for (const name of readdirSync(join(dataDir, 'config'))) {
    if (name !== 'trust') rmSync(join(dataDir, 'config', name), { recursive: true, force: true });
  }
  writeInstall('1.0.0');
  writeFileSync(join(dataDir, 'config', 'Caddyfile'), '# version 1\n');
  mkdirSync(join(dataDir, 'config', 'trust'), { recursive: true });
  writeFileSync(join(dataDir, 'config', 'trust', 'root.crt'), 'version 1 root\n');

  const programs = mkdtempSync(join(tmpdir(), 'rampart-n3-programs-'));
  programFolders.push(programs);
  const appDir = join(programs, 'Rampart');
  cpSync(join(packageDir, 'pgsql', 'bin'), join(appDir, 'pgsql', 'bin'), { recursive: true });
  const files: Record<string, string> = {
    'node/node.exe': 'a stand-in for node.exe',
    'app/api/dist/backup.js': 'a stand-in for the backup engine, version 1',
    'app/web/dist/index.html': '<!doctype html><title>Rampart 1</title>',
    'setup/update.ts': '// version 1',
    VERSION: 'rampart 1.0.0\n',
  };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(appDir, ...path.split('/').slice(0, -1)), { recursive: true });
    writeFileSync(join(appDir, ...path.split('/')), text);
  }

  const w: World = {
    programs,
    appDir,
    previousDir: join(programs, 'Rampart-previous'),
    configBefore: join(dataDir, 'update', 'config-before'),
    states: { RampartPostgres: 'running', Rampart: 'running', RampartCaddy: 'running' },
    events: [],
    calls: [],
    engineCalls: [],
    health: [],
    out: [],
    err: [],
    engineAnswer: BACKED_UP,
    failStop: null,
    healthFailures: 0,
    atPostgresStop: null,
    deps: undefined as unknown as UpdateDeps,
    update: (...argv) => runUpdate(argv, w.deps),
  };
  const run: RunTool = (file, args, options) => {
    w.calls.push({ file, args: [...args], env: options?.env });
    return runTool(file, args, options);
  };
  w.deps = {
    run,
    engine: (file, args, options) => {
      w.engineCalls.push({ file, args: [...args], env: options?.env });
      w.events.push(`engine ${args.slice(1, 4).join(' ')}`);
      return w.engineAnswer;
    },
    services: {
      state: (id) => Promise.resolve(w.states[id]),
      stop: (id) => {
        w.events.push(`stop ${id}`);
        if (w.failStop === id) return Promise.reject(new Error(`${id} would not stop`));
        if (id === 'RampartPostgres') {
          w.atPostgresStop = {
            copy: pgRunning() ? databaseExists(COPY_DATABASE) : null,
            previous: existsSync(w.previousDir) ? tree(w.previousDir) : null,
            configBefore: existsSync(w.configBefore) ? tree(w.configBefore) : null,
            state: (readJson(updateFilePath(dataDir)) as { state: string }).state,
          };
          pgStop();
        }
        w.states[id] = 'stopped';
        return Promise.resolve();
      },
      start: (id) => {
        w.events.push(`start ${id}`);
        if (id === 'RampartPostgres') pgStart();
        w.states[id] = 'running';
        return Promise.resolve();
      },
    },
    health: (url) => {
      w.health.push(url);
      if (w.healthFailures > 0) {
        w.healthFailures -= 1;
        return Promise.reject(new Error('no answer'));
      }
      return Promise.resolve();
    },
    out: (line) => w.out.push(line),
    err: (line) => w.err.push(line),
    now: () => new Date(),
    sleep: () => Promise.resolve(),
  };
  return w;
}

const dirs = (w: World) => ['--data-dir', dataDir, '--app-dir', w.appDir];
const prepare = (w: World, to = '2.0.0') => w.update('prepare', '--to', to, ...dirs(w));

/** What the shop's PC holds before an update: the program, its settings and its data. */
function snapshot(w: World) {
  return {
    app: tree(w.appDir),
    config: tree(join(dataDir, 'config')),
    rows: rows(),
    audit: auditHead(),
    acl: databaseAcl(),
  };
}

function withoutResult(found: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(found).filter(([path]) => path !== 'update-result.json'),
  );
}

// ---------- prepare ----------

describe.runIf(withPackage)('update.ts prepare', () => {
  it('prepare backs up, copies and stops in order', SPAWNED, async () => {
    const w = world();
    const before = snapshot(w);

    expect(await prepare(w), w.err.join('\n')).toBe(0);
    expect(w.err).toEqual([]);

    // Caddy, then Rampart, then the backup; Postgres is stopped last of all.
    expect(w.events).toEqual([
      'stop RampartCaddy',
      'stop Rampart',
      'engine run --reason update',
      'stop RampartPostgres',
    ]);
    // By then the copy exists, the previous folder and config-before match, and the state is
    // still preparing: only a finished prepare says prepared.
    expect(w.atPostgresStop).toEqual({
      copy: true,
      previous: before.app,
      configBefore: before.config,
      state: 'preparing',
    });
    expect(readJson(updateFilePath(dataDir))).toEqual({
      schema: 1,
      from: '1.0.0',
      to: '2.0.0',
      startedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/) as string,
      state: 'prepared',
      previousDir: w.previousDir,
      dbCopy: COPY_DATABASE,
      backup: BACKUP_NAME,
    });
    expect(previousDirOf(w.appDir)).toBe(w.previousDir);
    expect(w.states).toEqual({
      RampartPostgres: 'stopped',
      Rampart: 'stopped',
      RampartCaddy: 'stopped',
    });

    // The engine is the installed version's, run by its own node, for this data folder.
    expect(w.engineCalls).toHaveLength(1);
    const [engine] = w.engineCalls;
    expect(engine?.file).toBe(win32.join(w.appDir, 'node', 'node.exe'));
    expect(engine?.args.slice(0, 6)).toEqual([
      win32.join(w.appDir, 'app', 'api', 'dist', 'backup.js'),
      'run',
      '--reason',
      'update',
      '--data-dir',
      dataDir,
    ]);

    // The copy holds the same data, and the two folders are exact copies.
    pgStart();
    expect(rows(COPY_DATABASE)).toBe(before.rows);
    expect(auditHead(COPY_DATABASE)).toBe(before.audit);
    expect(tree(w.previousDir)).toEqual(before.app);
    expect(tree(w.configBefore)).toEqual(before.config);
  });

  it('an update never starts without its backup', SPAWNED, async () => {
    // Backups not set up yet: the update goes on, with no backup recorded.
    const notSetUp = world();
    notSetUp.engineAnswer = engineRefused('not_set_up', 'Backups are not set up yet.');
    expect(await prepare(notSetUp), notSetUp.err.join('\n')).toBe(0);
    expect(readJson(updateFilePath(dataDir))).toMatchObject({ state: 'prepared', backup: null });

    // The backup place can't be reached: everything stopped is started again, and nothing is
    // left behind, not even an older Rampart-previous's replacement.
    const unreachable = world();
    mkdirSync(unreachable.previousDir);
    writeFileSync(join(unreachable.previousDir, 'from-the-last-update.txt'), 'kept');
    unreachable.engineAnswer = engineRefused(
      'place_unreachable',
      "Rampart can't reach the backup drive E:\\Backups.",
    );
    expect(await prepare(unreachable)).toBe(1);
    expect(unreachable.err[0]).toBe(
      "rampart-setup update.ts prepare: Setup didn't update Rampart, because the backup before the update didn't work: Rampart can't reach the backup drive E:\\Backups.",
    );
    expect(unreachable.events).toEqual([
      'stop RampartCaddy',
      'stop Rampart',
      'engine run --reason update',
      'start Rampart',
      'start RampartCaddy',
    ]);
    expect(Object.values(unreachable.states)).toEqual(['running', 'running', 'running']);
    expect(existsSync(updateFilePath(dataDir))).toBe(false);
    expect(databaseExists(COPY_DATABASE)).toBe(false);
    expect(existsSync(unreachable.configBefore)).toBe(false);
    expect(tree(unreachable.previousDir)).toEqual({
      'from-the-last-update.txt': sha256(join(unreachable.previousDir, 'from-the-last-update.txt')),
    });

    // An answer that isn't the engine's is a failed backup too.
    const garbled = world();
    garbled.engineAnswer = { status: 3221226505, stdout: 'Segmentation fault', stderr: '' };
    expect(await prepare(garbled)).toBe(1);
    expect(garbled.err[0]).toMatch(
      /^rampart-setup update\.ts prepare: Setup didn't update Rampart, because the backup before the update didn't work/,
    );
    expect(existsSync(updateFilePath(dataDir))).toBe(false);
    expect(Object.values(garbled.states)).toEqual(['running', 'running', 'running']);

    // A failure after the copy was made: the copy is dropped, the half-made folders go, and
    // Rampart runs again.
    const late = world();
    late.failStop = 'RampartPostgres';
    expect(await prepare(late)).toBe(1);
    expect(late.err[0]).toMatch(/^rampart-setup update\.ts prepare: /);
    expect(late.events.slice(-2)).toEqual(['start Rampart', 'start RampartCaddy']);
    expect(Object.values(late.states)).toEqual(['running', 'running', 'running']);
    expect(databaseExists(COPY_DATABASE)).toBe(false);
    expect(existsSync(updateFilePath(dataDir))).toBe(false);
    expect(existsSync(late.configBefore)).toBe(false);
    expect(existsSync(late.previousDir)).toBe(false);
  });

  it('an unfinished update must be recovered first', SPAWNED, async () => {
    for (const state of ['preparing', 'prepared', 'garbled']) {
      const w = world();
      const text =
        state === 'garbled'
          ? '{"schema":1,"state":'
          : `${JSON.stringify({
              schema: 1,
              from: '1.0.0',
              to: '2.0.0',
              startedAt: '2026-12-01T00:00:00.000Z',
              state,
              previousDir: w.previousDir,
              dbCopy: COPY_DATABASE,
              backup: null,
            })}\n`;
      writeFileSync(updateFilePath(dataDir), text);
      expect(await prepare(w), state).toBe(1);
      expect(w.err[0], state).toMatch(/^rampart-setup update\.ts prepare: .*didn't finish/);
      expect(w.events, state).toEqual([]);
      expect(w.engineCalls, state).toEqual([]);
      expect(readFileSync(updateFilePath(dataDir), 'utf8'), state).toBe(text);
    }
    // An update that ended, either way, lets the next one start.
    for (const state of ['done', 'rolled-back']) {
      const w = world();
      writeFileSync(
        updateFilePath(dataDir),
        JSON.stringify({
          schema: 1,
          from: '0.9.0',
          to: '1.0.0',
          startedAt: '2026-11-01T00:00:00.000Z',
          state,
          previousDir: w.previousDir,
          dbCopy: COPY_DATABASE,
          backup: null,
        }),
      );
      expect(await prepare(w), `${state}: ${w.err.join('\n')}`).toBe(0);
      expect(readJson(updateFilePath(dataDir)), state).toMatchObject({
        from: '1.0.0',
        state: 'prepared',
      });
    }
  });

  it('a prepare that cannot undo itself leaves the update for recover', SPAWNED, async () => {
    const w = world();
    const before = snapshot(w);
    w.engineAnswer = engineRefused('place_full', 'The backup drive is full.');
    const start = w.deps.services.start;
    w.deps.services.start = (id) =>
      id === 'Rampart' ? Promise.reject(new Error('Rampart would not start')) : start(id);
    expect(await prepare(w)).toBe(1);
    // The shop sees why the update stopped; the log says what is still to undo.
    expect(w.err[0]).toMatch(
      /the backup before the update didn't work: The backup drive is full\.$/,
    );
    expect(w.err.join('\n')).toMatch(/starting Rampart: .*Rampart would not start/);
    expect(w.err.join('\n')).toMatch(/update\.json is kept/);
    expect(readJson(updateFilePath(dataDir))).toMatchObject({ state: 'preparing', dbCopy: null });

    // The next Setup's recover finishes the job, and leaves the data as it was.
    w.deps.services.start = start;
    expect(await w.update('recover', ...dirs(w)), w.err.join('\n')).toBe(0);
    expect(Object.values(w.states)).toEqual(['running', 'running', 'running']);
    expect(rows()).toBe(before.rows);
    expect(readJson(updateFilePath(dataDir))).toMatchObject({ state: 'rolled-back' });

    // A recover that names a previous folder that isn't beside this program folder refuses,
    // however whole that folder looks.
    const elsewhere = world();
    const other = join(elsewhere.programs, 'Somewhere-else');
    mkdirSync(join(other, 'node'), { recursive: true });
    writeFileSync(join(other, 'node', 'node.exe'), 'another program');
    writeFileSync(
      updateFilePath(dataDir),
      JSON.stringify({
        schema: 1,
        from: '1.0.0',
        to: '2.0.0',
        startedAt: '2026-12-03T10:00:00.000Z',
        state: 'prepared',
        previousDir: other,
        dbCopy: COPY_DATABASE,
        backup: null,
      }),
    );
    expect(await elsewhere.update('recover', ...dirs(elsewhere))).toBe(1);
    expect(elsewhere.err[1]).toMatch(/isn't beside/);
    expect(elsewhere.events).toEqual([]);
    expect(tree(elsewhere.appDir)).toEqual(before.app);
  });
});

describe.runIf(onWindows)("update.ts recover's health wait", () => {
  it('waits for a 200 from Rampart on loopback, and gives up after 120 s', async () => {
    const answers = [503, 503, 200];
    const server = createServer((_request, response) => {
      response.statusCode = answers.shift() ?? 200;
      response.end();
    });
    // N3's range (the sprint's port table).
    const port = 3232;
    await new Promise<void>((done) => server.listen(port, '127.0.0.1', done));
    try {
      let clock = 0;
      const ticks = {
        now: () => clock,
        sleep: (ms: number) => {
          clock += ms;
          return Promise.resolve();
        },
      };
      const url = `http://127.0.0.1:${String(port)}/api/health`;
      await waitForHealth(url, ticks);
      expect(answers).toEqual([]);
      expect(clock).toBe(2_000);

      server.close();
      clock = 0;
      await expect(waitForHealth(url, ticks)).rejects.toThrow(/answered nothing for 120 s/);
      expect(clock).toBe(120_000);
    } finally {
      server.close();
    }
  });
});

// ---------- recover and finish ----------

describe.runIf(withPackage)('update.ts recover and finish', () => {
  it('recover puts the previous version and its data back', SPAWNED, async () => {
    const w = world();
    const before = snapshot(w);
    expect(await prepare(w), w.err.join('\n')).toBe(0);

    // Version 2 is put in place: new program files, new settings, and a migration of its own
    // that changes the schema and writes to the audit trail. Then it fails.
    writeFileSync(join(w.appDir, 'VERSION'), 'rampart 2.0.0\n');
    writeFileSync(join(w.appDir, 'app', 'api', 'dist', 'only-in-2.js'), '// version 2');
    rmSync(join(w.appDir, 'app', 'web', 'dist', 'index.html'));
    writeInstall('2.0.0');
    writeFileSync(join(dataDir, 'config', 'new-in-2.json'), '{}');
    await w.deps.services.start('RampartPostgres');
    ask(
      `create table update_test (id integer primary key);
       insert into update_test values (1);
       insert into audit_event (at, action, entity_type, entity_id)
         values ('2026-12-03T10:20:00Z', 'test.version-2', 'test', '3');
       insert into ops_settings (key, value, updated_at) values ('version-2', '{}', '2026-12-03T10:20:00Z');`,
    );
    await w.deps.services.start('Rampart');
    w.events.length = 0;

    expect(await w.update('recover', ...dirs(w)), w.err.join('\n')).toBe(0);
    expect(w.err).toEqual([]);
    // Everything stops, the files go back, Postgres starts for the data, then the rest.
    expect(w.events).toEqual([
      'stop RampartCaddy',
      'stop Rampart',
      'stop RampartPostgres',
      'start RampartPostgres',
      'start Rampart',
      'start RampartCaddy',
    ]);
    expect(w.health).toEqual([`http://127.0.0.1:${String(APP_PORT)}/api/health`]);

    // The program and its settings are version 1's again.
    expect(tree(w.appDir)).toEqual(before.app);
    expect(withoutResult(tree(join(dataDir, 'config')))).toEqual(before.config);
    // The data is the copy's: version 2's table and rows are gone, the audit trail ends where
    // it did, and the database's rights are as before (CONNECT for the app, nothing for PUBLIC).
    expect(ask(`select to_regclass('public.update_test') is null`)).toBe('t');
    expect(rows()).toBe(before.rows);
    expect(auditHead()).toBe(before.audit);
    expect(databaseAcl()).toBe(before.acl);
    expect(ask(`select has_database_privilege('rampart_app', 'rampart', 'CONNECT')`)).toBe('t');
    expect(databaseExists(COPY_DATABASE)).toBe(false);

    expect(readJson(updateFilePath(dataDir))).toMatchObject({ state: 'rolled-back' });
    const result = readJson(resultFilePath(dataDir));
    expect(result).toEqual({
      schema: 1,
      outcome: 'rolled-back',
      from: '1.0.0',
      to: '2.0.0',
      at: expect.stringMatching(/^\d{4}-\d\d-\d\dT/) as string,
      reason: expect.stringContaining('2.0.0') as string,
      backup: BACKUP_NAME,
    });

    // A second run changes nothing.
    w.events.length = 0;
    const resultText = readFileSync(resultFilePath(dataDir), 'utf8');
    expect(await w.update('recover', ...dirs(w))).toBe(0);
    expect(w.events).toEqual([]);
    expect(tree(w.appDir)).toEqual(before.app);
    expect(readFileSync(resultFilePath(dataDir), 'utf8')).toBe(resultText);
    expect(rows()).toBe(before.rows);
  });

  it('a recover that stops partway goes on from there when run again', SPAWNED, async () => {
    const w = world();
    const before = snapshot(w);
    expect(await prepare(w), w.err.join('\n')).toBe(0);
    writeFileSync(join(w.appDir, 'VERSION'), 'rampart 2.0.0\n');
    await w.deps.services.start('RampartPostgres');
    ask('create table update_test (id integer primary key)');

    // Rampart doesn't answer: the update stays unfinished, for the next run.
    w.healthFailures = 1;
    expect(await w.update('recover', ...dirs(w))).toBe(1);
    expect(w.err[0]).toMatch(/^rampart-setup update\.ts recover: /);
    expect(readJson(updateFilePath(dataDir))).toMatchObject({ state: 'prepared' });
    expect(existsSync(resultFilePath(dataDir))).toBe(false);

    expect(await w.update('recover', ...dirs(w)), w.err.join('\n')).toBe(0);
    expect(readJson(updateFilePath(dataDir))).toMatchObject({ state: 'rolled-back' });
    expect(tree(w.appDir)).toEqual(before.app);
    expect(rows()).toBe(before.rows);
    expect(ask(`select to_regclass('public.update_test') is null`)).toBe('t');
  });

  it('recover leaves the data alone when prepare never copied it', SPAWNED, async () => {
    // A prepare that stopped after the services, before the copy: the data was never touched.
    const w = world();
    const before = snapshot(w);
    writeFileSync(
      updateFilePath(dataDir),
      JSON.stringify({
        schema: 1,
        from: '1.0.0',
        to: '2.0.0',
        startedAt: '2026-12-03T10:00:00.000Z',
        state: 'preparing',
        previousDir: null,
        dbCopy: null,
        backup: null,
      }),
    );
    w.states.Rampart = 'stopped';
    w.states.RampartCaddy = 'stopped';
    expect(await w.update('recover', ...dirs(w)), w.err.join('\n')).toBe(0);
    expect(rows()).toBe(before.rows);
    expect(tree(w.appDir)).toEqual(before.app);
    expect(existsSync(w.previousDir)).toBe(false);
    expect(Object.values(w.states)).toEqual(['running', 'running', 'running']);
    expect(readJson(resultFilePath(dataDir))).toMatchObject({ outcome: 'rolled-back' });
  });

  it('finish records the update', SPAWNED, async () => {
    const w = world();
    const before = snapshot(w);
    expect(await prepare(w), w.err.join('\n')).toBe(0);
    // Version 2's Setup steps start its services, then finish comes last.
    for (const id of ['RampartPostgres', 'Rampart', 'RampartCaddy'] as const) {
      await w.deps.services.start(id);
    }
    w.events.length = 0;
    expect(await w.update('finish', ...dirs(w)), w.err.join('\n')).toBe(0);
    expect(w.events).toEqual([]);
    expect(databaseExists(COPY_DATABASE)).toBe(false);
    expect(readJson(updateFilePath(dataDir))).toMatchObject({ state: 'done' });
    expect(readJson(resultFilePath(dataDir))).toEqual({
      schema: 1,
      outcome: 'updated',
      from: '1.0.0',
      to: '2.0.0',
      at: expect.stringMatching(/^\d{4}-\d\d-\d\dT/) as string,
      reason: null,
      backup: BACKUP_NAME,
    });
    // The previous version is kept until the next update.
    expect(tree(w.previousDir)).toEqual(before.app);

    // Again: nothing changes. With no update to finish, finish refuses.
    const text = readFileSync(resultFilePath(dataDir), 'utf8');
    expect(await w.update('finish', ...dirs(w))).toBe(0);
    expect(readFileSync(resultFilePath(dataDir), 'utf8')).toBe(text);
    rmSync(updateFilePath(dataDir));
    const errors = w.err.length;
    expect(await w.update('finish', ...dirs(w))).toBe(1);
    expect(w.err[errors]).toMatch(/^rampart-setup update\.ts finish: /);
  });

  it('a finish that cannot reach the data leaves the update for recover', SPAWNED, async () => {
    const w = world();
    expect(await prepare(w), w.err.join('\n')).toBe(0);
    // Postgres is still stopped: finish waits its 60 s on a clock of its own, then refuses.
    // Each refused try takes Windows about 2 s, so each wait here counts as 10 s.
    let clock = Date.now();
    w.deps.now = () => new Date(clock);
    w.deps.sleep = () => {
      clock += 10_000;
      return Promise.resolve();
    };
    expect(await w.update('finish', ...dirs(w))).toBe(1);
    expect(w.err[0]).toMatch(/^rampart-setup update\.ts finish: /);
    expect(readJson(updateFilePath(dataDir))).toMatchObject({
      state: 'prepared',
      dbCopy: COPY_DATABASE,
    });
    expect(existsSync(resultFilePath(dataDir))).toBe(false);

    // Setup then rolls back, as for any failed update.
    expect(await w.update('recover', ...dirs(w)), w.err.join('\n')).toBe(0);
    expect(readJson(resultFilePath(dataDir))).toMatchObject({ outcome: 'rolled-back' });
  });
});

// ---------- Setup's rules ----------

describe.runIf(withPackage)("update.ts keeps Setup's rules on the folder's tools", () => {
  it("update steps keep Setup's rules", SPAWNED, async () => {
    const w = world();
    expect(await prepare(w), w.err.join('\n')).toBe(0);
    for (const id of ['RampartPostgres', 'Rampart'] as const) await w.deps.services.start(id);
    writeFileSync(join(w.appDir, 'VERSION'), 'rampart 2.0.0\n');
    expect(await w.update('recover', ...dirs(w)), w.err.join('\n')).toBe(0);
    const again = world();
    expect(await prepare(again), again.err.join('\n')).toBe(0);
    await again.deps.services.start('RampartPostgres');
    expect(await again.update('finish', ...dirs(again)), again.err.join('\n')).toBe(0);

    for (const each of [w, again]) {
      const psql = win32.join(each.appDir, 'pgsql', 'bin', 'psql.exe');
      const node = win32.join(each.appDir, 'node', 'node.exe');
      expect(each.calls.length).toBeGreaterThan(0);
      for (const call of [...each.calls, ...each.engineCalls]) {
        // Every tool by its absolute path in the program folder, with an argument array.
        expect([psql, node]).toContain(call.file);
        expect(Array.isArray(call.args)).toBe(true);
        // The admin's password is only ever psql's PGPASSWORD.
        for (const arg of call.args) expect(arg).not.toContain(admin);
        for (const [key, value] of Object.entries(call.env ?? {})) {
          if (key === 'PGPASSWORD' && call.file === psql) expect(value).toBe(admin);
          else expect(`${key}=${String(value)}`).not.toContain(admin);
        }
        expect(call.env?.PATH).toBe(
          `${win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')};${process.env.SystemRoot ?? 'C:\\Windows'}`,
        );
      }
      // Nothing it prints or writes holds the password.
      for (const line of [...each.out, ...each.err]) expect(line).not.toContain(admin);
    }
    for (const path of [updateFilePath(dataDir), resultFilePath(dataDir)]) {
      expect(readFileSync(path, 'utf8')).not.toContain(admin);
    }
  });
});

describe.runIf(onWindows)("update.ts keeps Setup's rules", () => {
  it('Windows services are controlled by System32 sc.exe, waiting past the pending states', async () => {
    const sc = sys('sc.exe');
    const said = (state: number, name: string) => ({
      status: 0,
      stdout: `SERVICE_NAME: Rampart\r\n        TYPE               : 10  WIN32_OWN_PROCESS\r\n        STATE              : ${String(state)}  ${name}\r\n`,
      stderr: '',
    });
    const answers: ToolResult[] = [
      said(4, 'RUNNING'), // stop: the state
      { status: 0, stdout: '', stderr: '' }, // sc stop
      said(3, 'STOP_PENDING'),
      said(1, 'STOPPED'),
      said(1, 'STOPPED'), // start: the state
      { status: 0, stdout: '', stderr: '' }, // sc start
      said(2, 'START_PENDING'),
      said(4, 'RUNNING'),
      { status: 1060, stdout: '', stderr: 'The specified service does not exist' }, // stop: missing
    ];
    const calls: { file: string; args: readonly string[] }[] = [];
    const run: RunTool = (file, args) => {
      calls.push({ file, args: [...args] });
      return answers.shift() ?? { status: 1, stdout: '', stderr: 'no answer left' };
    };
    let clock = 0;
    const services = scServices(run, {
      now: () => clock,
      sleep: (ms) => {
        clock += ms;
        return Promise.resolve();
      },
    });
    await services.stop('Rampart');
    await services.start('Rampart');
    await services.stop('RampartCaddy');
    expect(calls).toEqual([
      { file: sc, args: ['query', 'Rampart'] },
      { file: sc, args: ['stop', 'Rampart'] },
      { file: sc, args: ['query', 'Rampart'] },
      { file: sc, args: ['query', 'Rampart'] },
      { file: sc, args: ['query', 'Rampart'] },
      { file: sc, args: ['start', 'Rampart'] },
      { file: sc, args: ['query', 'Rampart'] },
      { file: sc, args: ['query', 'Rampart'] },
      { file: sc, args: ['query', 'RampartCaddy'] },
    ]);

    // A service that never stops is a failure in plain words, after 90 s.
    const stuck = scServices(() => said(3, 'STOP_PENDING'), {
      now: () => clock,
      sleep: (ms) => {
        clock += ms;
        return Promise.resolve();
      },
    });
    await expect(stuck.stop('Rampart')).rejects.toThrow(/didn't stop/);
  });

  it('the command line refuses a wrong start in plain words, and has nothing to recover', () => {
    const node = process.execPath;
    const script = join(root, 'installer', 'setup', 'update.ts');
    const folder = mkdtempSync(join(tmpdir(), 'rampart-n3-cli-'));
    try {
      const data = join(folder, 'data');
      mkdirSync(join(data, 'config'), { recursive: true });
      const app = join(folder, 'Rampart');
      const cli = (args: string[]) =>
        spawnSync(node, [script, ...args], { env: baseEnv(), encoding: 'utf8', timeout: 60_000 });

      const wrong = cli(['prepare', '--data-dir', data, '--app-dir', app]);
      expect(wrong.status).toBe(1);
      expect(wrong.stderr.split(/\r?\n/)[0]).toBe(
        'rampart-setup update.ts prepare: Setup ran this step the wrong way; ask your IT helper',
      );
      const relative = cli(['recover', '--data-dir', 'data', '--app-dir', app]);
      expect(relative.status).toBe(1);

      const nothing = cli(['recover', '--data-dir', data, '--app-dir', app]);
      expect(nothing.stderr).toBe('');
      expect(nothing.status).toBe(0);
      expect(nothing.stdout).toMatch(/^rampart-setup update\.ts recover: no update to recover/);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('update.ts imports only node: modules and the data steps it sits beside', () => {
    const source = readFileSync(join(root, 'installer', 'setup', 'update.ts'), 'utf8');
    const imports = [...source.matchAll(/^import[\s\S]*?from '([^']+)';/gm)].map((m) => m[1]);
    for (const name of imports) {
      expect(name).toMatch(/^(node:[a-z/_]+|\.\/(data-folder|database)\.ts)$/);
    }
    expect(source).not.toMatch(/node:child_process/);
  });
});
