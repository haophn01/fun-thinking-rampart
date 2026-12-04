// Setup's update runner (sprint backup-update, contract "Updates"), run as administrator:
//
//   node update.ts prepare --to <version> --data-dir <dir> --app-dir <app>
//     The installed version's script, before Setup replaces anything. It refuses while an earlier
//     update is unfinished, then stops RampartCaddy and Rampart, runs the installed engine's
//     `backup.js run --reason update` (Backups not set up yet goes on with no backup; any other
//     failure starts Rampart again and stops the update), copies the database to
//     `rampart_before_update` as the admin, copies `<dataDir>\config` to `update\config-before\`
//     and mirrors `<app>` to `Rampart-previous` beside it, then stops RampartPostgres and records
//     `prepared`. A failure at any step undoes what it did and exits 1 in plain words.
//   node update.ts recover --data-dir <dir> --app-dir <app>
//     Run from the kept copy (`<previousDir>\setup\update.ts`) after a failed update, for any
//     state but `done`: stops the services, mirrors the previous folder back over `<app>` (never
//     trusting Inno's own rollback), starts Postgres, puts the copy back as `rampart` with
//     CONNECT for the app and backup roles and nothing for PUBLIC, puts `config\` back, starts
//     Rampart and Caddy, waits for Rampart's health, and records `rolled-back`. Each step can run
//     again, so a rerun goes on from where the last one stopped; a finished one changes nothing.
//   node update.ts finish --data-dir <dir> --app-dir <app>
//     The new version's script, last of Setup's steps: drops the copy, records `done`, and writes
//     `config\update-result.json`. `Rampart-previous` is kept until the next update.
//
// `<dataDir>\update\update.json` is where an update stands, and each version reads the one its
// predecessor wrote: { schema: 1, from, to, startedAt, state, previousDir, dbCopy, backup }.
// `previousDir` and `dbCopy` are null until their copies are complete, so recover never puts back
// a half-made copy; `backup` is the backup's file name, or null when backups aren't set up.
//
// Setup's steps' rules: `node:` imports and the data steps beside it only (it uses their no-shell
// runner), tools by absolute path with argument arrays, and the database admin's password only in
// psql's PGPASSWORD. The services, the engine call and the health wait are injectable: tests on a
// developer's PC never stop or start a real service. Exit 0 is done; exit 1 prints
// `rampart-setup update.ts <command>: <plain words>` on stderr, then `Details:` lines.
import { randomBytes } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { request } from 'node:http';
import { resolve, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  StepError,
  codeOf,
  dataDirProblem,
  readInstallFile,
  runTool,
  systemTool,
  toolFailure,
  type RunTool,
  type ToolResult,
} from './data-folder.ts';
import { ADMIN_PASSWORD_FILE, APP, DATABASE, OWNER, readPasswordFile } from './database.ts';

export const FILE = 'update.ts';
/** The copy of the database an update keeps until it is finished or rolled back. */
export const COPY_DATABASE = 'rampart_before_update';
/** The program folder an update keeps, beside `<app>`, until the next update. */
export const PREVIOUS_FOLDER = 'Rampart-previous';
/** The failed version's database, for the moment between the two renames of a recover. */
const FAILED_DATABASE = 'rampart_failed_update';
/** Q2's backup login, given CONNECT back when it exists. */
const BACKUP_ROLE = 'rampart_backup';
const SUPERUSER = 'postgres';

export const SERVICE_IDS = ['RampartPostgres', 'Rampart', 'RampartCaddy'] as const;
export type ServiceId = (typeof SERVICE_IDS)[number];
export type ServiceState = 'running' | 'stopped' | 'missing' | 'pending';

const STATES = ['preparing', 'prepared', 'done', 'rolled-back'] as const;
type State = (typeof STATES)[number];
const VERSION = /^[0-9]+(\.[0-9]+){0,3}$/;

/** How long each wait lasts. */
const STOP_MS = 90_000;
const START_MS = 60_000;
const POSTGRES_MS = 60_000;
/** The engine's own limit for `run` is 6 h (contract "The app's runner"). */
const ENGINE_MS = 6 * 60 * 60_000;
/** A copy of a large database takes a while; a statement may take this long. */
const COPY_MS = 60 * 60_000;
const STATEMENT_MS = 120_000;

const ASK_HELPER = 'ask your IT helper';
const WRONG = `Setup ran this step the wrong way; ${ASK_HELPER}`;
const PLAIN_PART: Record<ServiceId, string> = {
  RampartPostgres: 'The part of Rampart that keeps its data',
  Rampart: 'Rampart',
  RampartCaddy: 'The part of Rampart that other computers connect to',
};

// ---------- the injected parts ----------

/** Rampart's three Windows services. stop and start wait, and throw in plain words. */
export interface ServiceControl {
  state: (id: ServiceId) => Promise<ServiceState>;
  /** Stops it and waits until Windows says it stopped; a service that isn't installed is fine. */
  stop: (id: ServiceId) => Promise<void>;
  /** Starts it and waits past START_PENDING until it runs. */
  start: (id: ServiceId) => Promise<void>;
}

export interface UpdateDeps {
  /** psql, by its absolute path in the program folder. */
  run: RunTool;
  /** The installed engine, `<app>\node\node.exe <app>\app\api\dist\backup.js …`. */
  engine: RunTool;
  services: ServiceControl;
  /** Waits for Rampart's loopback health to answer 200; rejects when it doesn't. */
  health: (url: string) => Promise<void>;
  out: (line: string) => void;
  err: (line: string) => void;
  now: () => Date;
  sleep: (ms: number) => Promise<void>;
}

/** sc.exe's exit code for a service that doesn't exist (ERROR_SERVICE_DOES_NOT_EXIST). */
const NO_SUCH_SERVICE = 1060;

/** The services through System32's sc.exe, waiting as Setup's Inno code does. */
export function scServices(
  run: RunTool,
  clock: { now: () => number; sleep: (ms: number) => Promise<void> },
): ServiceControl {
  const sc = systemTool('sc.exe');
  const query = (id: ServiceId): ServiceState => {
    const result = run(sc, ['query', id]);
    if (result.status === NO_SUCH_SERVICE) return 'missing';
    const state = result.status === 0 ? /STATE\s*:\s*(\d+)/.exec(result.stdout)?.[1] : undefined;
    if (state === undefined) {
      throw new StepError(`Setup couldn't read how ${PLAIN_PART[id]} is doing; ${ASK_HELPER}`, [
        `sc.exe query ${id}: ${toolFailure('sc.exe', result)}`,
      ]);
    }
    if (state === '4') return 'running';
    if (state === '1') return 'stopped';
    return 'pending';
  };
  return {
    state: (id) => Promise.resolve(query(id)),
    stop: async (id) => {
      let state = query(id);
      if (state === 'stopped' || state === 'missing') return;
      const start = clock.now();
      let sent = 0;
      for (let tries = 0; ; tries += 1) {
        // A service still starting takes the stop once it runs, so it is sent again then.
        if (state === 'running' && (sent === 0 || tries % 10 === 0)) {
          run(sc, ['stop', id]);
          sent += 1;
        }
        await clock.sleep(1_000);
        state = query(id);
        if (state === 'stopped' || state === 'missing') return;
        if (clock.now() - start >= STOP_MS) {
          throw new StepError(
            `${PLAIN_PART[id]} didn't stop. Restart the computer, then run Setup again`,
            [`${id} was still ${state} after ${String(STOP_MS / 1000)} s`],
          );
        }
      }
    },
    start: async (id) => {
      let state = query(id);
      if (state === 'running') return;
      if (state === 'missing') {
        throw new StepError(`Rampart isn't fully installed; ${ASK_HELPER}`, [
          `${id} is not installed`,
        ]);
      }
      const start = clock.now();
      for (let tries = 0; ; tries += 1) {
        if (state === 'stopped' && tries % 10 === 0) run(sc, ['start', id]);
        await clock.sleep(1_000);
        state = query(id);
        if (state === 'running') return;
        if (clock.now() - start >= START_MS) {
          throw new StepError(
            `${PLAIN_PART[id]} didn't start. Restart the computer, then run Setup again`,
            [`${id} was ${state} after ${String(START_MS / 1000)} s`],
          );
        }
      }
    },
  };
}

/** One GET of Rampart's loopback health, every second for up to 120 s, until it answers 200. */
export async function waitForHealth(
  url: string,
  clock: { now: () => number; sleep: (ms: number) => Promise<void> },
): Promise<void> {
  const start = clock.now();
  for (;;) {
    const status = await new Promise<number>((done) => {
      const asked = request(url, { method: 'GET', timeout: 10_000, agent: false }, (answer) => {
        answer.resume();
        done(answer.statusCode ?? 0);
      });
      asked.once('timeout', () => asked.destroy());
      asked.once('error', () => {
        done(0);
      });
      asked.end();
    });
    if (status === 200) return;
    if (clock.now() - start >= 120_000) {
      throw new Error(`${url} answered ${status === 0 ? 'nothing' : String(status)} for 120 s`);
    }
    await clock.sleep(1_000);
  }
}

// ---------- paths ----------

export function previousDirOf(appDir: string): string {
  return win32.join(win32.dirname(appDir), PREVIOUS_FOLDER);
}

export function updateFilePath(dataDir: string): string {
  return win32.join(dataDir, 'update', 'update.json');
}

export function resultFilePath(dataDir: string): string {
  return win32.join(dataDir, 'config', 'update-result.json');
}

const configBeforeOf = (dataDir: string) => win32.join(dataDir, 'update', 'config-before');

// ---------- update.json and update-result.json ----------

interface UpdateRecord {
  schema: 1;
  from: string;
  to: string;
  startedAt: string;
  state: State;
  previousDir: string | null;
  dbCopy: string | null;
  backup: string | null;
}

const UNREADABLE = `Setup can't read where Rampart's last update stopped; ${ASK_HELPER}`;

/** The record, or null when there is none. A file that isn't one is refused, never ignored. */
function readRecord(dataDir: string): UpdateRecord | null {
  const path = updateFilePath(dataDir);
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return null;
    throw new StepError(UNREADABLE, [`${path} can't be read (${codeOf(error)})`]);
  }
  let value: unknown;
  try {
    value = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    throw new StepError(UNREADABLE, [`${path} is not JSON`]);
  }
  const record = (typeof value === 'object' && value !== null ? value : {}) as Record<
    string,
    unknown
  >;
  const isText = (key: string) => typeof record[key] === 'string';
  const textOrNull = (key: string) => record[key] === null || isText(key);
  const ok =
    record.schema === 1 &&
    isText('from') &&
    isText('to') &&
    isText('startedAt') &&
    (STATES as readonly unknown[]).includes(record.state) &&
    textOrNull('previousDir') &&
    textOrNull('dbCopy') &&
    textOrNull('backup');
  if (!ok) throw new StepError(UNREADABLE, [`${path} is not an update record of schema 1`]);
  return record as unknown as UpdateRecord;
}

/** Writes `value` as JSON through a temp file and a rename, so no reader sees half a file. */
function writeJson(path: string, value: unknown, plain: string): void {
  const temp = `${path}.${String(process.pid)}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    mkdirSync(win32.dirname(path), { recursive: true });
    writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
    renameSync(temp, path);
  } catch (error) {
    rmSync(temp, { force: true });
    throw new StepError(plain, [`${path} can't be written (${codeOf(error)})`]);
  }
}

const SAVE_RECORD = `Setup couldn't record where the update stands; ${ASK_HELPER}`;

function writeRecord(dataDir: string, record: UpdateRecord): void {
  writeJson(updateFilePath(dataDir), record, SAVE_RECORD);
}

function writeResult(
  dataDir: string,
  record: UpdateRecord,
  outcome: 'updated' | 'rolled-back',
  reason: string | null,
  at: Date,
): void {
  writeJson(
    resultFilePath(dataDir),
    {
      schema: 1,
      outcome,
      from: record.from,
      to: record.to,
      at: at.toISOString(),
      reason,
      backup: record.backup,
    },
    `Setup couldn't record how the update went; ${ASK_HELPER}`,
  );
}

// ---------- folders ----------

/** True when two Windows names are the same file: Windows doesn't tell case apart. */
const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * Makes `to` an exact copy of `from`: every file copied over (never trusted to be the same),
 * every file and folder `from` doesn't have removed. Folders both have are kept, with their
 * ACLs; new files take their folder's. A link in `from` is refused: it would carry the copy
 * somewhere else.
 */
function mirror(from: string, to: string): void {
  mkdirSync(to, { recursive: true });
  const wanted = readdirSync(from, { withFileTypes: true });
  for (const entry of readdirSync(to)) {
    if (!wanted.some((want) => sameName(want.name, entry))) {
      rmSync(win32.join(to, entry), { recursive: true, force: true });
    }
  }
  for (const entry of wanted) {
    const source = win32.join(from, entry.name);
    const target = win32.join(to, entry.name);
    const stat = lstatSync(source);
    if (stat.isSymbolicLink()) throw new Error(`${source} is a link`);
    const there = existsSync(target) ? lstatSync(target) : null;
    if (stat.isDirectory()) {
      if (there !== null && (!there.isDirectory() || there.isSymbolicLink())) {
        rmSync(target, { recursive: true, force: true });
      }
      mirror(source, target);
    } else {
      if (there !== null && (there.isDirectory() || there.isSymbolicLink())) {
        rmSync(target, { recursive: true, force: true });
      }
      copyFileSync(source, target);
    }
  }
}

function mirrorOrStop(from: string, to: string, plain: string): void {
  try {
    mirror(from, to);
  } catch (error) {
    throw new StepError(plain, [
      `mirroring ${from} to ${to}: ${error instanceof Error ? error.message : String(error)}`,
    ]);
  }
}

// ---------- the database, as the admin ----------

interface Database {
  psql: string;
  port: number;
  admin: string;
}

/** Windows' own folders on PATH and the temp folder, plus `extra`: never a PG* setting of ours. */
function childEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const windows = process.env.SystemRoot ?? process.env.windir ?? 'C:\\Windows';
  const env: NodeJS.ProcessEnv = {
    SystemRoot: windows,
    windir: windows,
    PATH: `${win32.join(windows, 'System32')};${windows}`,
  };
  for (const key of ['TEMP', 'TMP'] as const) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  return { ...env, ...extra };
}

/** `toolFailure` with the admin's password replaced: details go to Setup's log. */
function failure(tool: string, result: ToolResult, secret: string): string {
  return toolFailure(tool, result).split(secret).join('***');
}

function database(dataDir: string, appDir: string): Database {
  const record = readInstallFile(dataDir);
  const ports = record.ports;
  const port =
    typeof ports === 'object' && ports !== null
      ? (ports as Record<string, unknown>).postgres
      : null;
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new StepError("Setup couldn't find what it recorded about Rampart; run Setup again", [
      'install.json has no ports.postgres',
    ]);
  }
  const adminPath = win32.join(dataDir, ADMIN_PASSWORD_FILE);
  const admin = readPasswordFile(adminPath);
  if (admin === null) {
    throw new StepError(`Rampart's admin password file is missing; ${ASK_HELPER}`, [
      `${adminPath} is missing`,
    ]);
  }
  return { psql: win32.join(appDir, 'pgsql', 'bin', 'psql.exe'), port, admin };
}

/** One statement as the superuser on the `postgres` database; its rows as text. */
function sql(db: Database, deps: UpdateDeps, command: string, timeoutMs = STATEMENT_MS): string {
  const args = ['-X', '-w', '-h', '127.0.0.1', '-p', String(db.port), '-U', SUPERUSER];
  args.push('-d', 'postgres', '-At', '-v', 'ON_ERROR_STOP=1', '-c', command);
  const result = deps.run(db.psql, args, {
    env: childEnv({ PGPASSWORD: db.admin, PGCONNECT_TIMEOUT: '5' }),
    timeoutMs,
  });
  if (result.status !== 0) {
    throw new StepError(`Setup couldn't work on Rampart's data; ${ASK_HELPER}`, [
      `${command.split(' ').slice(0, 4).join(' ')}: ${failure('psql', result, db.admin)}`,
    ]);
  }
  return result.stdout.trim();
}

/** Up to 60 s for Postgres to answer the admin. */
async function waitForPostgres(db: Database, deps: UpdateDeps): Promise<void> {
  const start = deps.now().getTime();
  for (;;) {
    try {
      sql(db, deps, 'select 1', 10_000);
      return;
    } catch (error) {
      if (deps.now().getTime() - start >= POSTGRES_MS) {
        throw new StepError(
          "Rampart's data store didn't start. Restart the computer, then run Setup again",
          error instanceof StepError ? [...error.details] : [],
        );
      }
    }
    await deps.sleep(1_000);
  }
}

const exists = (db: Database, deps: UpdateDeps, name: string) =>
  sql(db, deps, `SELECT count(*) FROM pg_database WHERE datname = '${name}'`) === '1';

/** Ends every other session on the named databases, so they can be copied or renamed. */
function endSessions(db: Database, deps: UpdateDeps, names: readonly string[]): void {
  const list = names.map((name) => `'${name}'`).join(', ');
  sql(
    db,
    deps,
    `SELECT count(pg_terminate_backend(pid)) FROM pg_stat_activity WHERE datname IN (${list}) AND pid <> pg_backend_pid()`,
  );
}

/** A statement that needs the named databases to themselves: their sessions ended, three tries. */
async function alone(
  db: Database,
  deps: UpdateDeps,
  names: readonly string[],
  command: string,
  timeoutMs = STATEMENT_MS,
): Promise<void> {
  for (let tries = 1; ; tries += 1) {
    endSessions(db, deps, names);
    try {
      sql(db, deps, command, timeoutMs);
      return;
    } catch (error) {
      const busy =
        error instanceof StepError && /being accessed by other users/.test(String(error.details));
      if (!busy || tries >= 3) throw error;
    }
    await deps.sleep(1_000);
  }
}

/** The database's rights as provision made them: CONNECT for the app and backup roles only. */
function grantConnect(db: Database, deps: UpdateDeps): void {
  sql(db, deps, `REVOKE ALL ON DATABASE "${DATABASE}" FROM PUBLIC`);
  sql(db, deps, `GRANT CONNECT ON DATABASE "${DATABASE}" TO "${APP}"`);
  if (sql(db, deps, `SELECT count(*) FROM pg_roles WHERE rolname = '${BACKUP_ROLE}'`) === '1') {
    sql(db, deps, `GRANT CONNECT ON DATABASE "${DATABASE}" TO "${BACKUP_ROLE}"`);
  }
}

// ---------- the engine ----------

/** Text the engine said, as one plain line: no control characters, at most 300 characters. */
function oneLine(text: string): string {
  let line = '';
  for (const char of text) {
    const code = char.charCodeAt(0);
    line += code < 0x20 || code === 0x7f ? ' ' : char;
  }
  line = line.replace(/\s+/g, ' ').trim();
  return line.length > 300 ? `${line.slice(0, 299)}…` : line;
}

/** The backup before an update: its file name, or null when backups aren't set up yet. */
function backUp(dataDir: string, appDir: string, deps: UpdateDeps): string | null {
  const node = win32.join(appDir, 'node', 'node.exe');
  const script = win32.join(appDir, 'app', 'api', 'dist', 'backup.js');
  const args = [script, 'run', '--reason', 'update', '--data-dir', dataDir];
  args.push('--parent-pid', String(process.pid));
  const result = deps.engine(node, args, {
    env: childEnv(),
    cwd: win32.dirname(script),
    timeoutMs: ENGINE_MS,
  });
  // The runner reads bytes as latin1; the engine writes UTF-8.
  const said = Buffer.from(result.stdout, 'latin1').toString('utf8');
  const last = said
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .at(-1);
  let answer: Record<string, unknown> | null = null;
  try {
    const parsed: unknown = JSON.parse(last ?? '');
    if (typeof parsed === 'object' && parsed !== null) answer = parsed as Record<string, unknown>;
  } catch {
    answer = null;
  }
  const didnt = "Setup didn't update Rampart, because the backup before the update didn't work";
  if (answer?.ok === true && result.status === 0) {
    const found = (answer.result ?? {}) as Record<string, unknown>;
    const name = [found.file, found.fileName].find((value) => typeof value === 'string');
    return typeof name === 'string' ? win32.basename(name) : null;
  }
  if (answer?.ok === false && typeof answer.code === 'string') {
    if (answer.code === 'not_set_up') return null;
    const message = typeof answer.message === 'string' ? oneLine(answer.message) : '';
    throw new StepError(message === '' ? `${didnt}; ${ASK_HELPER}` : `${didnt}: ${message}`, [
      `backup.js run --reason update answered ${answer.code}`,
    ]);
  }
  throw new StepError(`${didnt}; ${ASK_HELPER}`, [
    `backup.js run --reason update gave no answer: ${toolFailure('backup.js', result)}`,
  ]);
}

// ---------- prepare ----------

interface Folders {
  dataDir: string;
  appDir: string;
}

const UNFINISHED =
  "An earlier update of Rampart didn't finish, so Setup changed nothing. Run Setup again; if this comes back, ask your IT helper";

async function prepare(to: string, folders: Folders, deps: UpdateDeps): Promise<string[]> {
  const { dataDir, appDir } = folders;
  const earlier = readRecordOr(dataDir, UNFINISHED);
  if (earlier !== null && earlier.state !== 'done' && earlier.state !== 'rolled-back') {
    throw new StepError(UNFINISHED, [`update.json says ${earlier.state}`]);
  }
  const node = win32.join(appDir, 'node', 'node.exe');
  if (!existsSync(node)) throw new StepError(WRONG, [`${node} is missing`]);
  const install = readInstallFile(dataDir);
  const from = typeof install.version === 'string' ? install.version : '';
  if (!VERSION.test(from)) {
    throw new StepError("Setup couldn't find what it recorded about Rampart; run Setup again", [
      'install.json has no version',
    ]);
  }
  const db = database(dataDir, appDir);
  const previousDir = previousDirOf(appDir);
  const configBefore = configBeforeOf(dataDir);

  const record: UpdateRecord = {
    schema: 1,
    from,
    to,
    startedAt: deps.now().toISOString(),
    state: 'preparing',
    previousDir: null,
    dbCopy: null,
    backup: null,
  };
  writeRecord(dataDir, record);

  // What prepare did, so a failure undoes exactly that.
  const stopped: ServiceId[] = [];
  let copied = false;
  let configCopied = false;
  let mirrored = false;
  try {
    for (const id of ['RampartCaddy', 'Rampart'] as const) {
      if ((await deps.services.state(id)) === 'running') stopped.push(id);
      await stopService(deps, id);
    }
    // The backup and the copy need the data store running.
    if ((await deps.services.state('RampartPostgres')) !== 'running') {
      await startService(deps, 'RampartPostgres');
    }
    await waitForPostgres(db, deps);

    record.backup = backUp(dataDir, appDir, deps);
    writeRecord(dataDir, record);

    copied = true;
    await alone(db, deps, [DATABASE, COPY_DATABASE], `DROP DATABASE IF EXISTS "${COPY_DATABASE}"`);
    await alone(
      db,
      deps,
      [DATABASE],
      `CREATE DATABASE "${COPY_DATABASE}" TEMPLATE "${DATABASE}" OWNER "${OWNER}"`,
      COPY_MS,
    );
    record.dbCopy = COPY_DATABASE;
    writeRecord(dataDir, record);

    const keep = `Setup couldn't keep a copy of Rampart before the update, so it changed nothing; ${ASK_HELPER}`;
    configCopied = true;
    rmSync(configBefore, { recursive: true, force: true });
    mirrorOrStop(win32.join(dataDir, 'config'), configBefore, keep);
    mirrored = true;
    mirrorOrStop(appDir, previousDir, keep);
    record.previousDir = previousDir;
    writeRecord(dataDir, record);

    stopped.push('RampartPostgres');
    await stopService(deps, 'RampartPostgres');
    record.state = 'prepared';
    writeRecord(dataDir, record);
  } catch (error) {
    const undone = await undoPrepare(dataDir, db, deps, {
      stopped,
      copied,
      configCopied,
      mirrored,
      previousDir,
      configBefore,
    });
    if (error instanceof StepError) {
      throw new StepError(error.message, [...error.details, ...undone]);
    }
    throw new StepError(
      `Setup couldn't get Rampart ready to update, so it changed nothing; ${ASK_HELPER}`,
      [error instanceof Error ? error.message : String(error), ...undone],
    );
  }
  return [
    `rampart-setup ${FILE} prepare: ready to update Rampart ${from} to ${to}` +
      (record.backup === null
        ? ', with no backup (backups are not set up yet)'
        : `, backed up to ${record.backup}`),
  ];
}

/** update.json, or `plain` when it can't be read: an unreadable one counts as unfinished. */
function readRecordOr(dataDir: string, plain: string): UpdateRecord | null {
  try {
    return readRecord(dataDir);
  } catch (error) {
    throw new StepError(plain, error instanceof StepError ? [...error.details] : []);
  }
}

interface Made {
  stopped: ServiceId[];
  copied: boolean;
  configCopied: boolean;
  mirrored: boolean;
  previousDir: string;
  configBefore: string;
}

/**
 * Undoes a failed prepare: the copy dropped, the half-made folders removed, the services it
 * stopped started again, and update.json removed. When part of that fails, update.json stays,
 * so the next Setup runs recover first. The details for the log.
 */
async function undoPrepare(
  dataDir: string,
  db: Database,
  deps: UpdateDeps,
  made: Made,
): Promise<string[]> {
  const problems: string[] = [];
  const attempt = async (what: string, work: () => void | Promise<void>) => {
    try {
      await work();
    } catch (error) {
      const said =
        error instanceof StepError
          ? [error.message, ...error.details].join(' | ')
          : error instanceof Error
            ? error.message
            : String(error);
      problems.push(`undoing the update: ${what}: ${said}`);
    }
  };
  if (made.stopped.includes('RampartPostgres')) {
    await attempt('starting RampartPostgres', () => startService(deps, 'RampartPostgres'));
  }
  if (made.copied) {
    await attempt(`dropping ${COPY_DATABASE}`, async () => {
      await waitForPostgres(db, deps);
      await alone(db, deps, [COPY_DATABASE], `DROP DATABASE IF EXISTS "${COPY_DATABASE}"`);
    });
  }
  if (made.mirrored) {
    await attempt(`removing ${made.previousDir}`, () => {
      rmSync(made.previousDir, { recursive: true, force: true });
    });
  }
  if (made.configCopied) {
    await attempt(`removing ${made.configBefore}`, () => {
      rmSync(made.configBefore, { recursive: true, force: true });
    });
  }
  for (const id of ['Rampart', 'RampartCaddy'] as const) {
    if (made.stopped.includes(id)) await attempt(`starting ${id}`, () => startService(deps, id));
  }
  if (problems.length === 0) {
    await attempt('removing update.json', () => {
      rmSync(updateFilePath(dataDir), { force: true });
    });
  }
  if (problems.length > 0) {
    problems.push('update.json is kept, so the next Setup puts Rampart back first');
  }
  return problems;
}

async function stopService(deps: UpdateDeps, id: ServiceId): Promise<void> {
  try {
    await deps.services.stop(id);
  } catch (error) {
    if (error instanceof StepError) throw error;
    throw new StepError(
      `${PLAIN_PART[id]} didn't stop, so Setup changed nothing. Restart the computer, then run Setup again`,
      [error instanceof Error ? error.message : String(error)],
    );
  }
}

async function startService(deps: UpdateDeps, id: ServiceId): Promise<void> {
  try {
    await deps.services.start(id);
  } catch (error) {
    if (error instanceof StepError) throw error;
    throw new StepError(
      `${PLAIN_PART[id]} didn't start. Restart the computer, then run Setup again`,
      [error instanceof Error ? error.message : String(error)],
    );
  }
}

// ---------- recover ----------

const RECOVER_FAILED = `Setup couldn't put the earlier version of Rampart back; ${ASK_HELPER}`;

async function recover(folders: Folders, deps: UpdateDeps): Promise<string[]> {
  const { dataDir, appDir } = folders;
  const record = readRecordOr(dataDir, RECOVER_FAILED);
  if (record === null) return [`rampart-setup ${FILE} recover: no update to recover`];
  if (record.state === 'done' || record.state === 'rolled-back') {
    return [`rampart-setup ${FILE} recover: the last update already ended (${record.state})`];
  }
  const previousDir = record.previousDir;
  if (previousDir !== null) {
    // Only the folder beside this program folder, and only a whole copy, is mirrored back.
    if (!sameName(previousDir, previousDirOf(appDir))) {
      throw new StepError(RECOVER_FAILED, [
        `update.json keeps ${previousDir}, which isn't beside ${appDir}`,
      ]);
    }
    const node = win32.join(previousDir, 'node', 'node.exe');
    if (!existsSync(node)) throw new StepError(RECOVER_FAILED, [`${node} is missing`]);
  }

  for (const id of ['RampartCaddy', 'Rampart', 'RampartPostgres'] as const) {
    await stopService(deps, id);
  }
  if (previousDir !== null) {
    mirrorOrStop(previousDir, appDir, RECOVER_FAILED);
  }
  await startService(deps, 'RampartPostgres');
  const db = database(dataDir, appDir);
  await waitForPostgres(db, deps);
  if (record.dbCopy !== null) {
    if (exists(db, deps, COPY_DATABASE)) {
      // Two renames, never a drop first: at every moment one of them holds the data.
      if (exists(db, deps, DATABASE)) {
        await alone(db, deps, [FAILED_DATABASE], `DROP DATABASE IF EXISTS "${FAILED_DATABASE}"`);
        await alone(
          db,
          deps,
          [DATABASE],
          `ALTER DATABASE "${DATABASE}" RENAME TO "${FAILED_DATABASE}"`,
        );
      }
      await alone(
        db,
        deps,
        [COPY_DATABASE],
        `ALTER DATABASE "${COPY_DATABASE}" RENAME TO "${DATABASE}"`,
      );
    } else if (!exists(db, deps, DATABASE)) {
      throw new StepError(RECOVER_FAILED, [
        `neither ${DATABASE} nor ${COPY_DATABASE} exists; the data is in ${FAILED_DATABASE} if anywhere`,
      ]);
    }
    grantConnect(db, deps);
    await alone(db, deps, [FAILED_DATABASE], `DROP DATABASE IF EXISTS "${FAILED_DATABASE}"`);
  }
  if (previousDir !== null) {
    mirrorOrStop(configBeforeOf(dataDir), win32.join(dataDir, 'config'), RECOVER_FAILED);
  }
  await startService(deps, 'Rampart');
  await startService(deps, 'RampartCaddy');
  const app = appPort(dataDir);
  try {
    await deps.health(`http://127.0.0.1:${String(app)}/api/health`);
  } catch (error) {
    throw new StepError(
      "The earlier version of Rampart is back, but it didn't answer. Restart the computer, then run Setup again",
      [error instanceof Error ? error.message : String(error)],
    );
  }
  const reason =
    `The update to Rampart ${record.to} didn't finish, so Setup put Rampart ${record.from} ` +
    'and its data back as they were before the update.';
  writeResult(dataDir, record, 'rolled-back', reason, deps.now());
  record.state = 'rolled-back';
  writeRecord(dataDir, record);
  return [`rampart-setup ${FILE} recover: Rampart ${record.from} is back, with its data`];
}

function appPort(dataDir: string): number {
  const ports = readInstallFile(dataDir).ports;
  const port =
    typeof ports === 'object' && ports !== null ? (ports as Record<string, unknown>).app : null;
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new StepError("Setup couldn't find what it recorded about Rampart; run Setup again", [
      'install.json has no ports.app',
    ]);
  }
  return port;
}

// ---------- finish ----------

const NOTHING_TO_FINISH = `Setup found no update to finish; ${ASK_HELPER}`;

async function finish(folders: Folders, deps: UpdateDeps): Promise<string[]> {
  const { dataDir, appDir } = folders;
  const record = readRecordOr(dataDir, NOTHING_TO_FINISH);
  if (record === null) throw new StepError(NOTHING_TO_FINISH, ['update.json is missing']);
  if (record.state === 'done') {
    return [`rampart-setup ${FILE} finish: the update to ${record.to} was already finished`];
  }
  if (record.state !== 'prepared') {
    throw new StepError(NOTHING_TO_FINISH, [`update.json says ${record.state}`]);
  }
  const db = database(dataDir, appDir);
  await waitForPostgres(db, deps);
  await alone(db, deps, [COPY_DATABASE], `DROP DATABASE IF EXISTS "${COPY_DATABASE}"`);
  record.state = 'done';
  writeRecord(dataDir, record);
  writeResult(dataDir, record, 'updated', null, deps.now());
  return [`rampart-setup ${FILE} finish: Rampart ${record.from} is now ${record.to}`];
}

// ---------- the command ----------

const COMMANDS = ['prepare', 'recover', 'finish'] as const;
export const USAGE =
  'usage: node update.ts prepare --to <version> --data-dir <dir> --app-dir <app> | ' +
  'recover --data-dir <dir> --app-dir <app> | finish --data-dir <dir> --app-dir <app>';

function options(argv: readonly string[]): { command: string; to: string; folders: Folders } {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      allowPositionals: true,
      strict: true,
      options: {
        'data-dir': { type: 'string' },
        'app-dir': { type: 'string' },
        to: { type: 'string' },
      },
    });
  } catch {
    throw new StepError(WRONG, [USAGE]);
  }
  const [command = '', ...rest] = parsed.positionals;
  if (!(COMMANDS as readonly string[]).includes(command) || rest.length > 0) {
    throw new StepError(WRONG, [USAGE]);
  }
  const { values } = parsed;
  const to = values.to ?? '';
  if (command === 'prepare' ? !VERSION.test(to) : values.to !== undefined) {
    throw new StepError(WRONG, [`--to: ${USAGE}`]);
  }
  const folders: string[] = [];
  for (const flag of ['data-dir', 'app-dir'] as const) {
    const dir = values[flag] ?? '';
    const problem = dataDirProblem(dir);
    if (problem !== null) throw new StepError(WRONG, [`--${flag}: ${problem}`]);
    folders.push(dir);
  }
  const [dataDir = '', appDir = ''] = folders;
  if (sameName(win32.basename(appDir), PREVIOUS_FOLDER)) {
    throw new StepError(WRONG, [`--app-dir is ${PREVIOUS_FOLDER} itself`]);
  }
  return { command, to, folders: { dataDir, appDir } };
}

/** Runs one command; returns the exit code. */
export async function runUpdate(argv: readonly string[], deps: UpdateDeps): Promise<number> {
  let command = argv.find((arg) => (COMMANDS as readonly string[]).includes(arg)) ?? 'command';
  try {
    const parsed = options(argv);
    command = parsed.command;
    if (process.platform !== 'win32') throw new StepError('This step runs only on Windows');
    let lines: string[];
    if (command === 'prepare') lines = await prepare(parsed.to, parsed.folders, deps);
    else if (command === 'recover') lines = await recover(parsed.folders, deps);
    else lines = await finish(parsed.folders, deps);
    for (const line of lines) deps.out(line);
    return 0;
  } catch (error) {
    if (error instanceof StepError) {
      deps.err(`rampart-setup ${FILE} ${command}: ${error.message}`);
      for (const detail of error.details) deps.err(`Details: ${detail}`);
    } else {
      deps.err(
        `rampart-setup ${FILE} ${command}: Setup hit a problem it didn't expect; ${ASK_HELPER}`,
      );
      deps.err(`Details: ${error instanceof Error ? `${error.name} ${codeOf(error)}` : 'unknown'}`);
    }
    return 1;
  }
}

const isMain =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const clock = {
    now: () => Date.now(),
    sleep: (ms: number) => new Promise<void>((done) => setTimeout(done, ms)),
  };
  void runUpdate(process.argv.slice(2), {
    run: runTool,
    engine: runTool,
    services: scServices(runTool, clock),
    health: (url) => waitForHealth(url, clock),
    out: (line) => {
      process.stdout.write(`${line}\n`);
    },
    err: (line) => {
      process.stderr.write(`${line}\n`);
    },
    now: () => new Date(),
    sleep: clock.sleep,
  }).then((code) => {
    process.exitCode = code;
  });
}
