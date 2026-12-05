// Setup's restore step (sprint backup-update, contract "The staged restore and the restore task"):
//
//   node restore.ts apply --data-dir <dir> --app-dir <app> [--rampart <account>]
//     [--administrators <SID>]
//
// The restore task (`\Rampart\Rampart restore`, tasks.ts) runs it as SYSTEM once the backup
// engine has unpacked a backup into `<dataDir>\restore\staged\`: `staged.json`, `database.dump`
// (a pg_dump custom archive), `files\<2 hex>\<sha256>` and `key\` (`rampart-secret.key`, and
// `backup-lock.json` when the backup was opened with the words, or `backup-password` with its
// `backup-lock.json` when it was opened with the password). It puts that backup in place of Rampart's data, in the contract's ten steps:
//
//   1. check staged.json, the dump and every file's name against its SHA-256, or refuse;
//   2. refuse a backup whose data is newer than this build's migrations;
//   3. stop only Rampart (Caddy keeps serving the offline page, Postgres keeps running);
//   4. as the admin, end the connections to `rampart`, drop any old `rampart_before_restore`, and
//      rename `rampart` to `rampart_before_restore`;
//   5. create `rampart` (owner rampart_owner, template0, UTF8, locale C), revoke everything from
//      PUBLIC, grant CONNECT to rampart_app and rampart_backup;
//   6. pg_restore --no-owner --no-privileges --exit-on-error --single-transaction as
//      rampart_owner, never the superuser, so a dump can't run a program or change a role;
//   7. compare every table's count with staged.json, then migrate.js --app-role as the owner;
//   8. add the staged files that are missing (one already there must hash-equal);
//   9. replace each staged key file, keeping the old one as `<name>.before-restore`, each new one
//      made empty, locked to NT SERVICE\Rampart and Administrators, then written;
//  10. start Rampart and wait up to 120 s for its loopback health.
//
// Nothing changes before step 4. A refusal (steps 1 and 2, or Rampart's data not where it should
// be) leaves Rampart running and records `refused`; a failure after step 4 drops the new
// database, renames the old one back, puts the key files back, removes the files it added,
// starts Rampart and records `rolled-back` (`not-put-back` when the put-back fails too). Either
// way it writes `<dataDir>\restore\result.json` (`{ schema: 1, outcome, backupId, at, message }`,
// the message in plain words for the shop) and
// deletes `staged\`. Rampart's own account can write `staged\`, and this runs as SYSTEM: nothing
// in it may be a link or a junction (SYSTEM would follow it out of the folder), and it is checked
// again once Rampart is stopped, since until then Rampart's account can still change it.
//
// The journal (sprint beta-safety): before steps 3 to 10 each run, `<dataDir>\restore-journal\
// journal.json` names the step (`stopping` … `starting`), with the files step 8 adds and the keys
// step 9 replaces; `rolling-back` before a put-back. Only SYSTEM and Administrators can write that
// folder. When a power cut stops a restore, the next run finds the journal before anything else
// and recovers instead of restoring: nothing changed before `renaming`; from `creating` to `keys`
// it puts the old data, keys and files back; at `starting` it finishes the restore once Rampart is
// healthy on the new data. A journal it can't trust is moved aside and nothing changes. Every
// recovery records `cutShort: true`. Every output line also goes to `restore.log` there (1 MiB,
// then `restore.log.1`), with its UTC time.
//
// Postgres's tools come from <app>\pgsql\bin and run by absolute path with argument arrays and no
// shell; passwords reach them only through PGPASSWORD or DATABASE_URL, never an argument or an
// output line. Service control and Rampart's health are injectable (the tests never touch a real
// service). Node 24 runs this file directly (type stripping): `node:` imports only. Exit 0 is
// restored; exit 1 prints `rampart-setup restore.ts apply: <plain words>` on stderr, then
// `Details:` lines.
import { createHash, randomBytes } from 'node:crypto';
import {
  appendFileSync,
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
  type Stats,
} from 'node:fs';
import { request } from 'node:http';
import { resolve, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  ADMINISTRATORS,
  StepError,
  accountSid,
  applyAcl,
  codeOf,
  currentSid,
  dataDirProblem,
  readInstallFile,
  runTool,
  systemTool,
  toolFailure,
  type Rights,
  type RunTool,
  type ToolResult,
} from './data-folder.ts';
import {
  ADMIN_PASSWORD_FILE,
  APP,
  DATABASE,
  OWNER,
  OWNER_PASSWORD_FILE,
  readPasswordFile,
} from './database.ts';

export const FILE = 'restore.ts';

/** Where the data a restore replaced is kept, until the next restore. */
export const KEPT_DATABASE = 'rampart_before_restore';
/** The backup engine's login (sprint backup-update, Q2). */
export const BACKUP_ROLE = 'rampart_backup';
/** The only service a restore stops. */
export const SERVICE = 'Rampart';

/** The key files a backup may stage, and the rights Rampart's account gets on each. */
const KEY_FILES: readonly { name: string; rights: Rights; required: boolean }[] = [
  { name: 'rampart-secret.key', rights: 'F', required: true },
  { name: 'backup-lock.json', rights: 'F', required: false },
  { name: 'backup-password', rights: 'R', required: false },
];

const HEALTH_WAIT_MS = 120_000;
const SERVICE_WAIT_MS = 120_000;
const RESTORE_TIMEOUT_MS = 100 * 60_000;
const MIGRATE_TIMEOUT_MS = 10 * 60_000;
const PSQL_TIMEOUT_MS = 5 * 60_000;
const MAX_STAGED_JSON = 16 * 1024 * 1024;
const MAX_KEY_FILE = 64 * 1024;

const ASK_HELPER = 'ask your IT helper';
const WRONG = `Setup ran this step the wrong way; ${ASK_HELPER}`;

// ---------- plain words ----------

const DAMAGED =
  'The backup that was unpacked for restoring is damaged or incomplete, so nothing was restored. Try the restore again.';
const NOTHING_STAGED = 'There was no backup ready to restore, so nothing changed.';
const NEWER =
  'This backup was made by a newer version of Rampart. Install that version first, then restore it.';
const LIVE_MISSING =
  "Rampart's data isn't where it should be, so nothing was restored. Ask your IT helper.";
const CANT_START =
  "Rampart's restore couldn't start, so nothing changed. Run Setup again and choose Repair, then try the restore again.";
const CANT_STOP =
  "Rampart couldn't stop to restore the backup, so nothing changed. Restart the computer, then try the restore again.";
const ROLLED_BACK = "Rampart couldn't restore this backup, so it put your data back as it was.";
const NOT_PUT_BACK =
  "Rampart couldn't restore this backup, and couldn't put everything back as it was. Ask your IT helper before using Rampart.";

/** A refusal before anything changed. */
class Refusal extends StepError {}

// ---------- the tools ----------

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

/** `toolFailure` with every secret in it replaced: details go to the log. */
function failure(tool: string, result: ToolResult, secrets: readonly string[]): string {
  let text = toolFailure(tool, result);
  for (const secret of secrets) text = text.split(secret).join('***');
  return text;
}

interface AppFolder {
  node: string;
  psql: string;
  pgRestore: string;
  migrateJs: string;
  journal: string;
}

function appFolder(appDir: string): AppFolder {
  const found: AppFolder = {
    node: win32.join(appDir, 'node', 'node.exe'),
    psql: win32.join(appDir, 'pgsql', 'bin', 'psql.exe'),
    pgRestore: win32.join(appDir, 'pgsql', 'bin', 'pg_restore.exe'),
    migrateJs: win32.join(appDir, 'app', 'api', 'dist', 'migrate.js'),
    journal: win32.join(appDir, 'app', 'api', 'db', 'pg', 'migrations', 'meta', '_journal.json'),
  };
  const missing = [found.node, found.psql, found.pgRestore, found.migrateJs, found.journal].filter(
    (path) => !existsSync(path),
  );
  if (missing.length > 0) {
    throw new Refusal(
      CANT_START,
      missing.map((path) => `${path} is missing`),
    );
  }
  return found;
}

interface Pg {
  app: AppFolder;
  port: number;
  run: RunTool;
  admin: string;
  owner: string;
}

/** SQL on psql's input as `role`, one statement after another; the password only in PGPASSWORD. */
function psql(pg: Pg, role: 'postgres' | typeof OWNER, database: string, sql: string): ToolResult {
  const password = role === 'postgres' ? pg.admin : pg.owner;
  const args = ['-X', '-w', '-h', '127.0.0.1', '-p', String(pg.port), '-U', role, '-d', database];
  args.push('-At', '-v', 'ON_ERROR_STOP=1', '-f', '-');
  return pg.run(pg.app.psql, args, {
    env: childEnv({ PGPASSWORD: password, PGCONNECT_TIMEOUT: '10' }),
    input: sql,
    timeoutMs: PSQL_TIMEOUT_MS,
  });
}

/** Runs `sql` as `role`; its output, or a StepError with `plain` and pg's own words. */
function must(
  pg: Pg,
  role: 'postgres' | typeof OWNER,
  database: string,
  sql: string,
  plain: string,
): string {
  const result = psql(pg, role, database, sql);
  if (result.status !== 0) {
    throw new StepError(plain, [failure('psql', result, [pg.admin, pg.owner])]);
  }
  return result.stdout;
}

/** Which of Rampart's two database names exist now. */
function databasesNow(pg: Pg, plain: string): Set<string> {
  const out = must(
    pg,
    'postgres',
    'postgres',
    `select datname from pg_database where datname in ('${DATABASE}', '${KEPT_DATABASE}');\n`,
    plain,
  );
  return new Set(out.split(/\r?\n/).filter((line) => line !== ''));
}

// ---------- service control and health ----------

export type ServiceName = typeof SERVICE;

export interface ServiceControl {
  /** Stops the service and waits until it is stopped; rejects with a StepError. */
  stop: (name: ServiceName) => Promise<void>;
  /** Starts the service and waits until it runs; rejects with a StepError. */
  start: (name: ServiceName) => Promise<void>;
}

/** sc.exe's answers that mean "already as asked" or "not there". */
const NOT_INSTALLED = 1060;
const ALREADY_STOPPED = 1062;
const ALREADY_RUNNING = 1056;
const STOPPED = '1';
const RUNNING = '4';

/** Service control by System32's sc.exe, waiting up to 120 s for the state asked. */
export function serviceControl(deps: {
  run: RunTool;
  now: () => Date;
  sleep: (ms: number) => Promise<void>;
}): ServiceControl {
  const sc = systemTool('sc.exe');
  const waitFor = async (name: ServiceName, state: string): Promise<void> => {
    const start = deps.now().getTime();
    for (;;) {
      const result = deps.run(sc, ['query', name]);
      const now = /STATE\s*:\s*(\d+)/.exec(result.stdout)?.[1] ?? '';
      if (result.status === 0 && now === state) return;
      if (deps.now().getTime() - start >= SERVICE_WAIT_MS) {
        throw new StepError(`${name} didn't ${state === STOPPED ? 'stop' : 'start'}`, [
          `${name} was in state ${now === '' ? 'unknown' : now} after ${String(SERVICE_WAIT_MS / 1000)} s`,
          toolFailure('sc.exe', result),
        ]);
      }
      await deps.sleep(1_000);
    }
  };
  const ask = (verb: 'stop' | 'start', name: ServiceName, already: number): void => {
    const result = deps.run(sc, [verb, name]);
    if (result.status === 0 || result.status === already) return;
    throw new StepError(
      result.status === NOT_INSTALLED ? `${name} isn't installed` : `${name} didn't ${verb}`,
      [toolFailure('sc.exe', result)],
    );
  };
  return {
    stop: async (name) => {
      ask('stop', name, ALREADY_STOPPED);
      await waitFor(name, STOPPED);
    },
    start: async (name) => {
      ask('start', name, ALREADY_RUNNING);
      await waitFor(name, RUNNING);
    },
  };
}

/** One GET of Rampart's loopback health: its status code; rejects when no answer came. */
export function httpHealth(url: string): Promise<number> {
  return new Promise((done, fail) => {
    const asked = request(url, { method: 'GET', timeout: 10_000, agent: false }, (response) => {
      response.resume();
      done(response.statusCode ?? 0);
    });
    asked.once('timeout', () => asked.destroy(new Error('no answer within 10 s')));
    asked.once('error', fail);
    asked.end();
  });
}

// ---------- the staged backup ----------

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX64 = /^[0-9a-f]{64}$/;
/** A table as staged.json names it: `table` (in public) or `schema.table`, plain identifiers. */
const TABLE = /^[a-z_][a-z0-9_]{0,62}(?:\.[a-z_][a-z0-9_]{0,62})?$/i;

interface StagedRecord {
  backupId: string;
  createdAt: string;
  schema: { applied: number; hash: string };
  tables: [string, number][];
  files: { sha256: string; bytes: number }[];
}

interface Staged {
  dir: string;
  record: StagedRecord;
  dump: string;
  /** Each staged file's path in staged\, by its SHA-256. */
  files: Map<string, string>;
  /** The key files staged, by name, with their bytes. */
  keys: { name: string; rights: Rights; bytes: Buffer }[];
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** `path`'s own entry, never what a link points to; a Refusal when it's a link or missing. */
function entryOf(path: string): Stats {
  let stat: Stats;
  try {
    stat = lstatSync(path);
  } catch (error) {
    throw new Refusal(DAMAGED, [`${path} can't be read (${codeOf(error)})`]);
  }
  if (stat.isSymbolicLink()) throw new Refusal(DAMAGED, [`${path} is a link or a junction`]);
  return stat;
}

function plainFolder(path: string): void {
  if (!entryOf(path).isDirectory()) throw new Refusal(DAMAGED, [`${path} is not a folder`]);
}

/** A plain file with one name (a hard link would let a write reach another file). */
function plainFile(path: string): Stats {
  const stat = entryOf(path);
  if (!stat.isFile()) throw new Refusal(DAMAGED, [`${path} is not a file`]);
  if (stat.nlink !== 1) throw new Refusal(DAMAGED, [`${path} has another name (a hard link)`]);
  return stat;
}

function fileSha256(path: string): string {
  const hash = createHash('sha256');
  const fd = openSync(path, 'r');
  try {
    const chunk = Buffer.alloc(1024 * 1024);
    for (;;) {
      const read = readSync(fd, chunk, 0, chunk.length, null);
      if (read === 0) break;
      hash.update(chunk.subarray(0, read));
    }
  } finally {
    closeSync(fd);
  }
  return hash.digest('hex');
}

function readRecord(path: string): StagedRecord {
  if (plainFile(path).size > MAX_STAGED_JSON) throw new Refusal(DAMAGED, [`${path} is too big`]);
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    throw new Refusal(DAMAGED, [`${path} is not JSON`]);
  }
  const bad = (what: string) => new Refusal(DAMAGED, [`${path}: ${what}`]);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw bad('not a JSON object');
  }
  const record = parsed as Record<string, unknown>;
  const { backupId, createdAt, schema, tables, files } = record;
  if (typeof backupId !== 'string' || !UUID.test(backupId)) throw bad('backupId is not a uuid');
  if (typeof createdAt !== 'string' || Number.isNaN(Date.parse(createdAt))) {
    throw bad('createdAt is not a date');
  }
  const level = typeof schema === 'object' && schema !== null ? schema : {};
  const { applied, hash } = level as Record<string, unknown>;
  if (!isCount(applied) || typeof hash !== 'string' || !HEX64.test(hash)) {
    throw bad('schema is not { applied, hash }');
  }
  if (typeof tables !== 'object' || tables === null || Array.isArray(tables)) {
    throw bad('tables is not an object');
  }
  const counted = Object.entries(tables as Record<string, unknown>);
  if (counted.length === 0) throw bad('tables names no table');
  for (const [name, rows] of counted) {
    if (!TABLE.test(name)) throw bad(`the table name ${JSON.stringify(name)} is not one`);
    if (!isCount(rows)) throw bad(`the row count of ${name} is not a count`);
  }
  if (!Array.isArray(files)) throw bad('files is not a list');
  const listed: { sha256: string; bytes: number }[] = [];
  const seen = new Set<string>();
  for (const file of files as unknown[]) {
    const { sha256, bytes } = (typeof file === 'object' && file !== null ? file : {}) as Record<
      string,
      unknown
    >;
    if (typeof sha256 !== 'string' || !HEX64.test(sha256) || !isCount(bytes)) {
      throw bad('a file is not { sha256, bytes }');
    }
    if (seen.has(sha256)) throw bad(`${sha256} is listed twice`);
    seen.add(sha256);
    listed.push({ sha256, bytes });
  }
  return {
    backupId: backupId.toLowerCase(),
    createdAt,
    schema: { applied, hash },
    tables: counted as [string, number][],
    files: listed,
  };
}

/** Step 1: the staged backup, checked, or a Refusal. */
function checkStaged(dataDir: string): Staged {
  const restore = win32.join(dataDir, 'restore');
  const dir = win32.join(restore, 'staged');
  if (!existsSync(dir)) throw new Refusal(NOTHING_STAGED, [`${dir} is missing`]);
  plainFolder(restore);
  plainFolder(dir);
  const record = readRecord(win32.join(dir, 'staged.json'));

  // The dump: a pg_dump custom archive, which starts with PGDMP.
  const dump = win32.join(dir, 'database.dump');
  if (!existsSync(dump)) throw new Refusal(DAMAGED, [`${dump} is missing`]);
  plainFile(dump);
  const head = Buffer.alloc(5);
  const fd = openSync(dump, 'r');
  try {
    readSync(fd, head, 0, 5, 0);
  } finally {
    closeSync(fd);
  }
  if (head.toString('latin1') !== 'PGDMP') {
    throw new Refusal(DAMAGED, [`${dump} is not a pg_dump custom archive`]);
  }

  // The files: exactly those staged.json lists, each named by its SHA-256.
  const files = new Map<string, string>();
  const filesDir = win32.join(dir, 'files');
  if (existsSync(filesDir)) {
    plainFolder(filesDir);
    for (const prefix of readdirSync(filesDir)) {
      const sub = win32.join(filesDir, prefix);
      plainFolder(sub);
      if (!/^[0-9a-f]{2}$/.test(prefix))
        throw new Refusal(DAMAGED, [`${sub} is not a file folder`]);
      for (const name of readdirSync(sub)) {
        const path = win32.join(sub, name);
        plainFile(path);
        if (!HEX64.test(name) || !name.startsWith(prefix)) {
          throw new Refusal(DAMAGED, [`${path} is not named by a SHA-256`]);
        }
        files.set(name, path);
      }
    }
  }
  const listed = new Set(record.files.map(({ sha256 }) => sha256));
  for (const sha of files.keys()) {
    if (!listed.has(sha)) throw new Refusal(DAMAGED, [`${sha} is staged but not listed`]);
  }
  for (const { sha256, bytes } of record.files) {
    const path = files.get(sha256);
    if (path === undefined) throw new Refusal(DAMAGED, [`${sha256} is listed but not staged`]);
    if (plainFile(path).size !== bytes) {
      throw new Refusal(DAMAGED, [`${path} is not ${String(bytes)} bytes`]);
    }
    if (fileSha256(path) !== sha256) throw new Refusal(DAMAGED, [`${path} doesn't match its name`]);
  }

  // The key files: only the three Rampart keeps, and always the secret key.
  const keyDir = win32.join(dir, 'key');
  if (!existsSync(keyDir)) throw new Refusal(DAMAGED, [`${keyDir} is missing`]);
  plainFolder(keyDir);
  const names = readdirSync(keyDir);
  for (const name of names) {
    if (!KEY_FILES.some((key) => key.name === name)) {
      throw new Refusal(DAMAGED, [`${win32.join(keyDir, name)} is not a key file Rampart keeps`]);
    }
  }
  const keys: Staged['keys'] = [];
  for (const { name, rights, required } of KEY_FILES) {
    const path = win32.join(keyDir, name);
    if (!names.includes(name)) {
      if (required) throw new Refusal(DAMAGED, [`${path} is missing`]);
      continue;
    }
    const size = plainFile(path).size;
    if (size === 0 || size > MAX_KEY_FILE) {
      throw new Refusal(DAMAGED, [`${path} is empty or too big`]);
    }
    keys.push({ name, rights, bytes: readFileSync(path) });
  }
  // The engine stages a backup password with the lock it opens (the backup's install, that
  // password, no sheet). Without it, this computer's old lock would stay, locking every later
  // backup with a password that is no longer here.
  if (names.includes('backup-password') && !names.includes('backup-lock.json')) {
    throw new Refusal(DAMAGED, [`${win32.join(keyDir, 'backup-password')} has no lock beside it`]);
  }
  return { dir, record, dump, files, keys };
}

/** Step 2: how many migrations this build has; a newer backup is a Refusal. */
function checkSchema(app: AppFolder, record: StagedRecord): void {
  let expected: number;
  try {
    const journal = JSON.parse(readFileSync(app.journal, 'utf8')) as { entries?: unknown };
    if (!Array.isArray(journal.entries)) throw new Error('no entries');
    expected = journal.entries.length;
  } catch (error) {
    throw new Refusal(CANT_START, [`${app.journal} can't be read: ${codeOf(error)}`]);
  }
  if (record.schema.applied > expected) {
    throw new Refusal(NEWER, [
      `the backup's data has ${String(record.schema.applied)} migrations; this version has ${String(expected)}`,
    ]);
  }
}

// ---------- install.json ----------

function portOf(record: Record<string, unknown>, kind: 'postgres' | 'app'): number {
  const ports = record.ports;
  const port =
    typeof ports === 'object' && ports !== null ? (ports as Record<string, unknown>)[kind] : null;
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Refusal(CANT_START, [`install.json has no ports.${kind}`]);
  }
  return port;
}

// ---------- the journal (sprint beta-safety, contract "The restore journal") ----------

/** `<dataDir>\restore-journal\`: Setup makes it, SYSTEM writes it, Rampart's account only reads. */
export const JOURNAL_FOLDER = 'restore-journal';
export const JOURNAL_FILE = 'journal.json';
/** Every stderr line of `apply`, with its UTC time, beside the journal. */
export const LOG_FILE = 'restore.log';
const LOG_CAP = 1024 * 1024;
const MAX_JOURNAL = 1024 * 1024;
/** How long a recovery waits for Postgres to answer after the PC starts again. */
const PG_WAIT_MS = 120_000;

/** Each is written before the step it names runs, in this order; `rolling-back` before a put-back. */
export const JOURNAL_STEPS = [
  'stopping',
  'renaming',
  'creating',
  'restoring',
  'files',
  'keys',
  'starting',
  'rolling-back',
] as const;
export type JournalStep = (typeof JOURNAL_STEPS)[number];

interface Journal {
  schema: 1;
  backupId: string;
  startedAt: string;
  at: string;
  step: JournalStep;
  /** The staged files that weren't in files\ when step 8 began: the ones a put-back removes. */
  added: string[];
  /** The key files step 9 replaces; `kept` when one was there, to come back from `.before-restore`. */
  keys: { name: string; kept: boolean }[];
}

const CUT_PUT_BACK =
  'A restore was cut short before it finished, so Rampart put your data back as it was before the restore.';
const CUT_NOTHING_CHANGED =
  'A restore was cut short before it changed anything, so your data is as it was.';
const CUT_FINISHED_UNDATED =
  "A restore was cut short after the backup's data was in place, so Rampart finished it.";
const CUT_COULDNT_TELL =
  "A restore was cut short, and Rampart couldn't tell how far it got, so it changed nothing more. Ask your IT helper before using Rampart.";

/** The words result.json gets after a restore that was cut short (shown on the Status page). */
export const RECOVERY_SENTENCES = {
  putBack: CUT_PUT_BACK,
  nothingChanged: CUT_NOTHING_CHANGED,
  finished: (made: string) =>
    `A restore was cut short after the backup's data was in place, so Rampart finished it: you're using the backup made ${made}.`,
  /** When the staged backup no longer says when it was made. */
  finishedUndated: CUT_FINISHED_UNDATED,
  couldntTell: CUT_COULDNT_TELL,
  notPutBack: NOT_PUT_BACK,
} as const;

/** A power cut a test made through `checkpoint`: nothing after it runs, not even a put-back. */
class Cut extends Error {}

/** Rethrows a Cut, so no `catch` treats a power cut as a failure to put back. */
function passCut(error: unknown): void {
  if (error instanceof Cut) throw error;
}

/** The entry at `path` itself, never what a link points to; null when there is none. */
function entryAt(path: string): Stats | null {
  try {
    return lstatSync(path);
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return null;
    throw error;
  }
}

/** Why the journal's folder can't be used (missing, a link, not a folder); null when it can. */
function journalFolderProblem(dir: string): string | null {
  let stat: Stats | null;
  try {
    stat = entryAt(dir);
  } catch (error) {
    return `${dir} can't be read (${codeOf(error)})`;
  }
  if (stat === null) return `${dir} is missing; Setup's Repair makes it`;
  if (stat.isSymbolicLink()) return `${dir} is a link or a junction`;
  if (!stat.isDirectory()) return `${dir} is not a folder`;
  return null;
}

/** Deletes `.<name>.<pid>.<random>.tmp` beside `name` in `folder`: a copy a cut left halfway. */
function removeTemps(folder: string, name: string): void {
  let names: string[];
  try {
    names = readdirSync(folder);
  } catch {
    return;
  }
  const temp = new RegExp(`^\\.${name.replace(/\./g, '\\.')}\\.\\d+\\.[0-9a-f]{12}\\.tmp$`);
  for (const found of names.filter((each) => temp.test(each))) {
    try {
      rmSync(win32.join(folder, found), { force: true });
    } catch {
      // A folder by that name isn't ours to delete; it changes nothing Rampart reads.
    }
  }
}

/** Writes the journal through a temp file in its folder, flushed, then renamed; then the checkpoint. */
function writeJournal(dir: string, journal: Journal, deps: RestoreDeps): void {
  const path = win32.join(dir, JOURNAL_FILE);
  const temp = tempBeside(path);
  try {
    const fd = openSync(temp, 'wx');
    try {
      writeFileSync(fd, `${JSON.stringify(journal, null, 2)}\n`, 'utf8');
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
  if (deps.checkpoint === undefined) return;
  try {
    deps.checkpoint(journal.step);
  } catch (error) {
    throw new Cut(`cut short at ${journal.step}`, { cause: error });
  }
}

type Found =
  | { kind: 'none' }
  | { kind: 'trusted'; journal: Journal }
  | { kind: 'untrusted'; details: string[] };

const KEY_NAMES: readonly string[] = KEY_FILES.map(({ name }) => name);

function isTime(value: unknown): value is string {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value));
}

/** The journal, if there is one, and whether it can be trusted to say how far a restore got. */
function readJournal(path: string): Found {
  const distrust = (what: string): Found => ({ kind: 'untrusted', details: [`${path} ${what}`] });
  let stat: Stats | null;
  try {
    stat = entryAt(path);
  } catch (error) {
    return distrust(`can't be read (${codeOf(error)})`);
  }
  if (stat === null) return { kind: 'none' };
  if (stat.isSymbolicLink()) return distrust('is a link or a junction');
  if (!stat.isFile()) return distrust('is not a file');
  if (stat.nlink !== 1) return distrust('has another name (a hard link)');
  if (stat.size > MAX_JOURNAL) return distrust('is too big');
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
  } catch (error) {
    return distrust(
      error instanceof SyntaxError ? 'is not JSON' : `can't be read (${codeOf(error)})`,
    );
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return distrust('is not a JSON object');
  }
  const { schema, backupId, startedAt, at, step, added, keys } = parsed as Record<string, unknown>;
  if (schema !== 1) return distrust('is not schema 1');
  if (!JOURNAL_STEPS.some((known) => known === step))
    return distrust('names no step Rampart knows');
  if (typeof backupId !== 'string' || !UUID.test(backupId)) return distrust('names no backup');
  if (!isTime(startedAt) || !isTime(at)) return distrust('has no times');
  if (
    !Array.isArray(added) ||
    added.some((sha) => typeof sha !== 'string' || !HEX64.test(sha)) ||
    new Set(added).size !== added.length
  ) {
    return distrust("lists a file that is not one of Rampart's");
  }
  const listed: Journal['keys'] = [];
  if (!Array.isArray(keys)) return distrust('lists no keys');
  for (const key of keys as unknown[]) {
    const { name, kept } = (typeof key === 'object' && key !== null ? key : {}) as Record<
      string,
      unknown
    >;
    if (typeof name !== 'string' || !KEY_NAMES.includes(name) || typeof kept !== 'boolean') {
      return distrust("lists a key file Rampart doesn't keep");
    }
    if (listed.some((each) => each.name === name)) return distrust(`lists ${name} twice`);
    listed.push({ name, kept });
  }
  return {
    kind: 'trusted',
    journal: {
      schema: 1,
      backupId: backupId.toLowerCase(),
      startedAt,
      at,
      step: step as JournalStep,
      added: added as string[],
      keys: listed,
    },
  };
}

/** Moves an untrusted journal aside as `journal.unreadable-<UTC time>.json`, never over another. */
function moveAside(dir: string, path: string, now: Date): string {
  const stamp = now
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, 'Z');
  for (let count = 1; count <= 1000; count += 1) {
    const name = `journal.unreadable-${stamp}${count === 1 ? '' : `-${String(count)}`}.json`;
    if (entryAt(win32.join(dir, name)) !== null) continue;
    renameSync(path, win32.join(dir, name));
    return name;
  }
  throw new StepError(CUT_COULDNT_TELL, [`${dir} holds too many unreadable journals`]);
}

/**
 * One line of restore.log: its UTC time and the line (whose passwords are already masked, as on
 * stderr); at 1 MiB the file moves to restore.log.1 and a new one begins.
 */
function logLine(dir: string, line: string, now: Date): void {
  try {
    const entry = `${now.toISOString()} ${line}\n`;
    const path = win32.join(dir, LOG_FILE);
    const stat = entryAt(path);
    const plain = stat !== null && stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1;
    if (stat !== null && (!plain || stat.size + Buffer.byteLength(entry) > LOG_CAP)) {
      rmSync(`${path}.1`, { force: true });
      renameSync(path, `${path}.1`);
    }
    appendFileSync(path, entry, { encoding: 'utf8', mode: 0o600 });
  } catch {
    // A log that can't be written never stops a restore or a put-back.
  }
}

/** `deps` whose every output line also goes to restore.log. */
function logging(deps: RestoreDeps, dir: string): RestoreDeps {
  return {
    ...deps,
    out: (line) => {
      deps.out(line);
      logLine(dir, line, deps.now());
    },
    err: (line) => {
      deps.err(line);
      logLine(dir, line, deps.now());
    },
  };
}

// ---------- steps 4 to 10 ----------

/** What every run that may change the data needs: no staged backup in it. */
interface Base {
  options: Options;
  deps: RestoreDeps;
  pg: Pg;
  healthUrl: string;
  journalDir: string;
}

interface Context extends Base {
  staged: Staged;
  me: string;
}

const MAKE_ROOM = "Rampart couldn't make room for the backup's data.";

/** Before step 4 changes anything: the live data must still be there. */
function liveThere(ctx: Context): void {
  if (!databasesNow(ctx.pg, MAKE_ROOM).has(DATABASE)) {
    throw new StepError(MAKE_ROOM, [`${DATABASE} is gone; ${KEPT_DATABASE} is kept as it is`]);
  }
}

/** 4: the live data is renamed, never dropped; an older kept copy goes. */
function renameLive(ctx: Context): void {
  const { pg } = ctx;
  must(
    pg,
    'postgres',
    'postgres',
    [
      `select pg_terminate_backend(pid) from pg_stat_activity where datname in ('${DATABASE}', '${KEPT_DATABASE}') and pid <> pg_backend_pid();`,
      `DROP DATABASE IF EXISTS ${KEPT_DATABASE} WITH (FORCE);`,
      `ALTER DATABASE ${DATABASE} RENAME TO ${KEPT_DATABASE};`,
      '',
    ].join('\n'),
    MAKE_ROOM,
  );
  const now = databasesNow(pg, MAKE_ROOM);
  if (!now.has(KEPT_DATABASE) || now.has(DATABASE)) {
    throw new StepError(MAKE_ROOM, [`${DATABASE} wasn't renamed`]);
  }
}

/** 5: a new, empty database, reachable only by the app and the backup role. */
function createNew(ctx: Context): void {
  must(
    ctx.pg,
    'postgres',
    'postgres',
    [
      `CREATE DATABASE ${DATABASE} OWNER ${OWNER} TEMPLATE template0 ENCODING 'UTF8' LOCALE_PROVIDER libc LOCALE 'C';`,
      `REVOKE ALL ON DATABASE ${DATABASE} FROM PUBLIC;`,
      `GRANT CONNECT ON DATABASE ${DATABASE} TO ${APP}, ${BACKUP_ROLE};`,
      '',
    ].join('\n'),
    MAKE_ROOM,
  );
}

function restoreData(ctx: Context): void {
  const { pg, staged } = ctx;
  // 6: as the owner, never the superuser, in one transaction that stops at the first error.
  const args = ['--no-owner', '--no-privileges', '--exit-on-error', '--single-transaction'];
  args.push('-h', '127.0.0.1', '-p', String(pg.port), '-U', OWNER, '-d', DATABASE, '-w');
  args.push(staged.dump);
  const restored = pg.run(pg.app.pgRestore, args, {
    env: childEnv({ PGPASSWORD: pg.owner, PGCONNECT_TIMEOUT: '10' }),
    timeoutMs: RESTORE_TIMEOUT_MS,
  });
  if (restored.status !== 0) {
    throw new StepError("The backup's data couldn't be put in place.", [
      failure('pg_restore', restored, [pg.admin, pg.owner]),
    ]);
  }

  // 7: every table's count, then the build's migrations and the app role's rights.
  const differ = "The restored data didn't match what the backup recorded.";
  const query = staged.record.tables
    .map(([name]) => {
      const [schema, table] = name.includes('.') ? name.split('.') : ['public', name];
      return `select count(*) from "${schema ?? ''}"."${table ?? ''}";`;
    })
    .join('\n');
  const counts = must(pg, OWNER, DATABASE, `${query}\n`, differ)
    .split(/\r?\n/)
    .filter((line) => line !== '');
  const wrong = staged.record.tables
    .map(([name, rows], at) => ({ name, rows, found: counts[at] }))
    .filter(({ rows, found }) => found !== String(rows));
  if (wrong.length > 0) {
    throw new StepError(
      differ,
      wrong.map(
        ({ name, rows, found }) => `${name} has ${found ?? 'no'} rows, not ${String(rows)}`,
      ),
    );
  }
  const migrated = pg.run(pg.app.node, [pg.app.migrateJs, '--app-role', APP], {
    env: childEnv({
      DATABASE_URL: `postgres://${OWNER}:${pg.owner}@127.0.0.1:${String(pg.port)}/${DATABASE}`,
    }),
    cwd: win32.dirname(pg.app.migrateJs),
    timeoutMs: MIGRATE_TIMEOUT_MS,
  });
  if (migrated.status !== 0) {
    throw new StepError("Rampart couldn't bring the backup's data up to date.", [
      failure('migrate.js', migrated, [pg.admin, pg.owner]),
    ]);
  }
}

/** A temp name beside `path`, made with `wx` so it is never an existing file or link. */
function tempBeside(path: string): string {
  return win32.join(
    win32.dirname(path),
    `.${win32.basename(path)}.${String(process.pid)}.${randomBytes(6).toString('hex')}.tmp`,
  );
}

/** Where a stored file lives in the data folder's files\. */
function storedFile(dataDir: string, sha: string): string {
  return win32.join(dataDir, 'files', sha.slice(0, 2), sha);
}

/** Before step 8: the staged files the data folder doesn't hold, which it adds. */
function missingFiles(ctx: Context): string[] {
  return [...ctx.staged.files.keys()].filter(
    (sha) => entryAt(storedFile(ctx.options.dataDir, sha)) === null,
  );
}

function addFiles(ctx: Context): void {
  const plain = "One of Rampart's saved files didn't match the backup.";
  const store = win32.join(ctx.options.dataDir, 'files');
  const folder = (path: string) => {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new StepError(plain, [`${path} is not a plain folder`]);
    }
  };
  folder(store);
  for (const [sha, source] of ctx.staged.files) {
    const sub = win32.join(store, sha.slice(0, 2));
    if (!existsSync(sub)) mkdirSync(sub);
    folder(sub);
    const target = win32.join(sub, sha);
    if (existsSync(target)) {
      if (fileSha256(target) !== sha)
        throw new StepError(plain, [`${target} doesn't match its name`]);
      continue;
    }
    const temp = tempBeside(target);
    try {
      const fd = openSync(temp, 'wx');
      try {
        writeFileSync(fd, readFileSync(source));
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      if (fileSha256(temp) !== sha) throw new StepError(plain, [`${temp} was copied wrong`]);
      renameSync(temp, target);
    } finally {
      rmSync(temp, { force: true });
    }
  }
}

const KEYS_PLAIN = "Rampart couldn't put the backup's keys in place.";

/**
 * Before step 9: every key an earlier restore kept goes, so a `.before-restore` a put-back finds
 * is always this restore's; then each staged key, `kept` when there is one to replace.
 */
function keysToReplace(ctx: Context): Journal['keys'] {
  const keyDir = win32.join(ctx.options.dataDir, 'key');
  try {
    for (const name of KEY_NAMES)
      rmSync(win32.join(keyDir, `${name}.before-restore`), { force: true });
    return ctx.staged.keys.map(({ name }) => ({
      name,
      kept: entryAt(win32.join(keyDir, name)) !== null,
    }));
  } catch (error) {
    throw new StepError(KEYS_PLAIN, [`${keyDir}: ${codeOf(error)}`]);
  }
}

function replaceKeys(ctx: Context): void {
  const keyDir = win32.join(ctx.options.dataDir, 'key');
  for (const { name, rights, bytes } of ctx.staged.keys) {
    const target = win32.join(keyDir, name);
    const kept = `${target}.before-restore`;
    const temp = tempBeside(target);
    let fd: number | null = openSync(temp, 'wx', 0o600);
    try {
      // Locked while empty, then written through the handle it was made with.
      applyAcl(
        temp,
        [
          { sid: ctx.options.rampart, rights, inherit: false },
          { sid: ctx.options.administrators, rights: 'F', inherit: false },
        ],
        ctx.deps.run,
        ctx.me,
      );
      writeFileSync(fd, bytes);
      fsyncSync(fd);
      closeSync(fd);
      fd = null;
      if (entryAt(target) !== null) {
        rmSync(kept, { force: true });
        renameSync(target, kept);
      }
      renameSync(temp, target);
    } catch (error) {
      if (error instanceof StepError) throw new StepError(KEYS_PLAIN, error.details);
      throw new StepError(KEYS_PLAIN, [`${target}: ${codeOf(error)}`]);
    } finally {
      if (fd !== null) closeSync(fd);
      rmSync(temp, { force: true });
    }
  }
}

async function waitHealth(base: Base): Promise<void> {
  const { deps, healthUrl } = base;
  const start = deps.now().getTime();
  for (;;) {
    let last: string;
    try {
      const status = await deps.health(healthUrl);
      if (status === 200) return;
      last = `answered ${String(status)}`;
    } catch (error) {
      last = `gave no answer (${error instanceof Error ? error.message : String(error)})`;
    }
    if (deps.now().getTime() - start >= HEALTH_WAIT_MS) {
      throw new StepError("Rampart didn't start with the backup's data.", [
        `${healthUrl} ${last} after ${String(HEALTH_WAIT_MS / 1000)} s`,
      ]);
    }
    await deps.sleep(1_000);
  }
}

// ---------- putting things back ----------

/**
 * The contract's roll back, from what the journal lists: `rolling-back` is written, Rampart is
 * stopped, the old data renamed back, each listed key put back and each added file removed. Every
 * part can run twice with the same end state. The problems it couldn't fix (empty when none).
 */
async function rollBack(base: Base, journal: Journal): Promise<string[]> {
  const { pg, deps, options } = base;
  const problems: string[] = [];
  const attempt = async (what: string, fn: () => void | Promise<void>) => {
    try {
      await fn();
    } catch (error) {
      passCut(error);
      const details = error instanceof StepError ? error.details : [codeOf(error)];
      problems.push(`${what}: ${error instanceof Error ? error.message : String(error)}`);
      problems.push(...details);
    }
  };
  try {
    writeJournal(
      base.journalDir,
      { ...journal, step: 'rolling-back', at: deps.now().toISOString() },
      deps,
    );
  } catch (error) {
    passCut(error);
    // The journal as it was still says what to put back, so the put-back goes on.
    deps.err(`Details: the journal couldn't record the put-back (${codeOf(error)})`);
  }
  await attempt(`stopping ${SERVICE}`, () => deps.services.stop(SERVICE));
  await attempt('putting the data back', () => {
    const plain = "Rampart couldn't put its data back.";
    const now = databasesNow(pg, plain);
    if (now.has(KEPT_DATABASE)) {
      must(
        pg,
        'postgres',
        'postgres',
        [
          `select pg_terminate_backend(pid) from pg_stat_activity where datname = '${DATABASE}' and pid <> pg_backend_pid();`,
          `DROP DATABASE IF EXISTS ${DATABASE} WITH (FORCE);`,
          `ALTER DATABASE ${KEPT_DATABASE} RENAME TO ${DATABASE};`,
          '',
        ].join('\n'),
        plain,
      );
    } else if (!now.has(DATABASE)) {
      throw new StepError(plain, [`neither ${DATABASE} nor ${KEPT_DATABASE} exists`]);
    }
    // Only `rampart` there: the data is already back.
  });
  const keyDir = win32.join(options.dataDir, 'key');
  for (const { name, kept } of [...journal.keys].reverse()) {
    await attempt(`putting ${name} back`, () => {
      const target = win32.join(keyDir, name);
      const before = `${target}.before-restore`;
      if (!kept) rmSync(target, { force: true });
      else if (entryAt(before) !== null) {
        rmSync(target, { force: true });
        renameSync(before, target);
      }
      // A kept key with no `.before-restore` was never moved: it is still the one in place.
      removeTemps(keyDir, name);
    });
  }
  for (const sha of journal.added) {
    await attempt(`removing ${sha}`, () => {
      const path = storedFile(options.dataDir, sha);
      rmSync(path, { force: true });
      removeTemps(win32.dirname(path), sha);
    });
  }
  return problems;
}

// ---------- result.json ----------

/**
 * The contract's restore outcomes (`RESTORE_OUTCOMES`): `not-put-back` is a failure whose
 * put-back failed too, NOT_PUT_BACK's case, which every screen shows as an error.
 */
type Outcome = 'restored' | 'rolled-back' | 'not-put-back' | 'refused';
const OUTCOMES: readonly Outcome[] = ['restored', 'rolled-back', 'not-put-back', 'refused'];
const isOutcome = (value: unknown): value is Outcome =>
  (OUTCOMES as readonly unknown[]).includes(value);

function writeResult(
  dataDir: string,
  outcome: Outcome,
  backupId: string | null,
  at: Date,
  message: string,
  cutShort = false,
): void {
  const path = win32.join(dataDir, 'restore', 'result.json');
  const temp = tempBeside(path);
  const record = {
    schema: 1,
    outcome,
    backupId,
    at: at.toISOString(),
    message,
    ...(cutShort ? { cutShort: true } : {}),
  };
  try {
    writeFileSync(temp, `${JSON.stringify(record, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}

/** A result.json naming the journal's backup, dated after it began: that run ended. */
function resultEnded(dataDir: string, journal: Journal): Outcome | null {
  try {
    const path = win32.join(dataDir, 'restore', 'result.json');
    const found = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, '')) as unknown;
    if (typeof found !== 'object' || found === null) return null;
    const { outcome, backupId, at } = found as Record<string, unknown>;
    const ended =
      backupId === journal.backupId &&
      isTime(at) &&
      Date.parse(at) >= Date.parse(journal.startedAt) &&
      isOutcome(outcome);
    return ended ? outcome : null;
  } catch {
    return null;
  }
}

// ---------- apply ----------

interface Options {
  dataDir: string;
  appDir: string;
  rampart: string;
  administrators: string;
}

export interface RestoreDeps {
  run: RunTool;
  services: ServiceControl;
  /** One GET of Rampart's health address: the status code; rejects when no answer came. */
  health: (url: string) => Promise<number>;
  out: (line: string) => void;
  err: (line: string) => void;
  now: () => Date;
  sleep: (ms: number) => Promise<void>;
  /** Tests only: runs after each journal write; a test cuts the run by throwing. */
  checkpoint?: (step: JournalStep) => void;
}

function report(deps: RestoreDeps, plain: string, details: readonly string[]): void {
  deps.err(`rampart-setup ${FILE} apply: ${plain}`);
  for (const detail of details) deps.err(`Details: ${detail}`);
}

function detailsOf(error: unknown): readonly string[] {
  if (error instanceof StepError) return error.details;
  return [error instanceof Error ? `${error.name} ${codeOf(error)}` : 'unknown'];
}

/** Postgres's address and the two passwords, and Rampart's health address, from install.json. */
function connect(
  options: Options,
  record: Record<string, unknown>,
): { port: number; app: number; admin: string; owner: string } {
  const password = (file: string) => {
    const found = readPasswordFile(win32.join(options.dataDir, file));
    if (found === null) throw new Refusal(CANT_START, [`${file} is missing`]);
    return found;
  };
  return {
    port: portOf(record, 'postgres'),
    app: portOf(record, 'app'),
    admin: password(ADMIN_PASSWORD_FILE),
    owner: password(OWNER_PASSWORD_FILE),
  };
}

/** The checks before anything changes (steps 1 and 2, and the live data being there). */
function prepare(options: Options, deps: RestoreDeps, journalDir: string): Context {
  const record = readInstallFile(options.dataDir);
  const app = appFolder(options.appDir);
  const staged = checkStaged(options.dataDir);
  checkSchema(app, staged.record);
  const found = connect(options, record);
  const pg: Pg = { app, port: found.port, run: deps.run, admin: found.admin, owner: found.owner };
  if (!databasesNow(pg, CANT_START).has(DATABASE)) {
    throw new Refusal(LIVE_MISSING, [
      `${DATABASE} doesn't exist; ${KEPT_DATABASE} may hold the data`,
    ]);
  }
  return {
    options,
    deps,
    pg,
    staged,
    me: currentSid(deps.run),
    healthUrl: `http://127.0.0.1:${String(found.app)}/api/health`,
    journalDir,
  };
}

/** The staged backup's id, for a refusal's result.json; null when staged.json can't say. */
function stagedBackupId(dataDir: string): string | null {
  try {
    return readRecord(win32.join(dataDir, 'restore', 'staged', 'staged.json')).backupId;
  } catch {
    return null;
  }
}

/** When the staged backup of `backupId` was made (YYYY-MM-DD); null when staged\ can't say. */
function stagedMade(dataDir: string, backupId: string): string | null {
  try {
    const restore = win32.join(dataDir, 'restore');
    plainFolder(restore);
    plainFolder(win32.join(restore, 'staged'));
    const record = readRecord(win32.join(restore, 'staged', 'staged.json'));
    return record.backupId === backupId
      ? new Date(record.createdAt).toISOString().slice(0, 10)
      : null;
  } catch {
    return null;
  }
}

function removeStaged(dataDir: string, deps: RestoreDeps): void {
  const dir = win32.join(dataDir, 'restore', 'staged');
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch (error) {
    report(deps, "Rampart couldn't delete the unpacked backup.", [`${dir}: ${codeOf(error)}`]);
  }
}

/**
 * How a run ends once its data is where it will stay: result.json, then staged\ and the journal
 * go (staged\ first, so no later run restores it again), then Rampart is started.
 */
async function endRun(
  base: Base,
  end: { outcome: Outcome; backupId: string | null; message: string; cutShort: boolean },
  startRampart: boolean,
): Promise<void> {
  const { deps, options } = base;
  try {
    writeResult(options.dataDir, end.outcome, end.backupId, deps.now(), end.message, end.cutShort);
  } catch (error) {
    report(deps, "Rampart couldn't record how the restore went.", [codeOf(error)]);
  }
  removeStaged(options.dataDir, deps);
  try {
    rmSync(win32.join(base.journalDir, JOURNAL_FILE), { force: true });
  } catch (error) {
    report(deps, end.message, [`the journal couldn't be deleted (${codeOf(error)})`]);
  }
  if (!startRampart) return;
  try {
    await deps.services.start(SERVICE);
  } catch (error) {
    report(deps, end.message, [`${SERVICE} didn't start`, ...detailsOf(error)]);
  }
}

/** Puts back what the journal lists and ends the run: `words`, or NOT_PUT_BACK on a problem. */
async function rollBackAndEnd(
  base: Base,
  journal: Journal,
  words: string,
  details: readonly string[],
  cutShort: boolean,
): Promise<number> {
  const problems = await rollBack(base, journal);
  const putBack = problems.length === 0;
  const message = putBack ? words : NOT_PUT_BACK;
  report(base.deps, message, [...details, ...problems]);
  await endRun(
    base,
    {
      outcome: putBack ? 'rolled-back' : 'not-put-back',
      backupId: journal.backupId,
      message,
      cutShort,
    },
    true,
  );
  return 1;
}

/** Which of Rampart's two databases exist, waiting up to 120 s for Postgres to answer. */
async function reachData(base: Base): Promise<Set<string>> {
  const { deps } = base;
  const start = deps.now().getTime();
  for (;;) {
    try {
      return databasesNow(base.pg, CANT_START);
    } catch (error) {
      if (deps.now().getTime() - start >= PG_WAIT_MS) throw error;
    }
    await deps.sleep(1_000);
  }
}

/** A journal it can't trust: nothing changes, it is moved aside, and result.json says so. */
function untrusted(
  options: Options,
  deps: RestoreDeps,
  journalDir: string,
  details: string[],
): number {
  report(deps, CUT_COULDNT_TELL, details);
  try {
    writeResult(options.dataDir, 'refused', null, deps.now(), CUT_COULDNT_TELL, true);
  } catch (error) {
    report(deps, "Rampart couldn't record how the restore went.", [codeOf(error)]);
  }
  removeStaged(options.dataDir, deps);
  try {
    const name = moveAside(journalDir, win32.join(journalDir, JOURNAL_FILE), deps.now());
    deps.err(`Details: the journal was moved aside as ${name}`);
  } catch (error) {
    report(deps, CUT_COULDNT_TELL, [`the journal couldn't be moved aside (${codeOf(error)})`]);
  }
  return 1;
}

/** A journal left by a restore that was cut short: its step's recovery, then staged\ goes. */
async function recover(
  options: Options,
  deps: RestoreDeps,
  journalDir: string,
  journal: Journal,
): Promise<number> {
  const { backupId } = journal;
  const ended = resultEnded(options.dataDir, journal);
  if (ended !== null) {
    // The run wrote how it ended and was cut before it deleted the journal.
    removeStaged(options.dataDir, deps);
    rmSync(win32.join(journalDir, JOURNAL_FILE), { force: true });
    deps.err(`Details: the restore of ${backupId} had ended (${ended}); its journal is deleted`);
    return ended === 'restored' ? 0 : 1;
  }

  // Postgres and the passwords; until they answer nothing changes, and the journal stays for
  // the next run (Rampart's start runs this task again while the journal is there).
  let base: Base;
  let databases: Set<string> | null = null;
  try {
    const record = readInstallFile(options.dataDir);
    const app = appFolder(options.appDir);
    const found = connect(options, record);
    base = {
      options,
      deps,
      pg: { app, port: found.port, run: deps.run, admin: found.admin, owner: found.owner },
      healthUrl: `http://127.0.0.1:${String(found.app)}/api/health`,
      journalDir,
    };
    if (journal.step !== 'stopping') databases = await reachData(base);
  } catch (error) {
    passCut(error);
    report(deps, CANT_START, [`a restore was cut short at ${journal.step}`, ...detailsOf(error)]);
    try {
      writeResult(options.dataDir, 'refused', null, deps.now(), CANT_START, true);
    } catch (again) {
      report(deps, "Rampart couldn't record how the restore went.", [codeOf(again)]);
    }
    removeStaged(options.dataDir, deps);
    return 1;
  }

  const cut = [`a restore was cut short at ${journal.step}`];
  const nothingChanged = async () => {
    report(deps, CUT_NOTHING_CHANGED, cut);
    await endRun(
      base,
      { outcome: 'rolled-back', backupId, message: CUT_NOTHING_CHANGED, cutShort: true },
      true,
    );
    return 1;
  };
  switch (journal.step) {
    case 'stopping':
      return nothingChanged();
    case 'renaming':
      // `rampart` there is the live data (an older kept copy may be beside it): leave both.
      return databases?.has(DATABASE) === true
        ? nothingChanged()
        : rollBackAndEnd(base, journal, CUT_PUT_BACK, cut, true);
    case 'starting': {
      // All the backup's data was in place: finish it, if Rampart gets healthy on it.
      try {
        await deps.services.start(SERVICE);
        await waitHealth(base);
      } catch (error) {
        passCut(error);
        return rollBackAndEnd(base, journal, CUT_PUT_BACK, [...cut, ...detailsOf(error)], true);
      }
      const made = stagedMade(options.dataDir, backupId);
      const message = made === null ? CUT_FINISHED_UNDATED : RECOVERY_SENTENCES.finished(made);
      await endRun(base, { outcome: 'restored', backupId, message, cutShort: true }, false);
      deps.out(`rampart-setup ${FILE} apply: ${message}`);
      return 0;
    }
    default:
      return rollBackAndEnd(base, journal, CUT_PUT_BACK, cut, true);
  }
}

/** A refusal before Rampart stopped: result.json says why, and staged\ goes. */
function refuse(
  options: Options,
  deps: RestoreDeps,
  plain: string,
  details: readonly string[],
): number {
  report(deps, plain, details);
  try {
    writeResult(options.dataDir, 'refused', stagedBackupId(options.dataDir), deps.now(), plain);
  } catch (error) {
    report(deps, "Rampart couldn't record how the restore went.", [codeOf(error)]);
  }
  removeStaged(options.dataDir, deps);
  return 1;
}

/** A staged restore, journalled step by step. */
async function restore(options: Options, deps: RestoreDeps, journalDir: string): Promise<number> {
  // 1, 2, and the live data there: a refusal changes nothing and leaves Rampart running.
  let ctx: Context;
  try {
    ctx = prepare(options, deps, journalDir);
  } catch (error) {
    return refuse(
      options,
      deps,
      error instanceof Refusal ? error.message : CANT_START,
      detailsOf(error),
    );
  }
  const { backupId } = ctx.staged.record;
  const startedAt = deps.now().toISOString();
  let journal: Journal = {
    schema: 1,
    backupId,
    startedAt,
    at: startedAt,
    step: 'stopping',
    added: [],
    keys: [],
  };
  const mark = (step: JournalStep, more: Partial<Journal> = {}): void => {
    const next = { ...journal, ...more, step, at: deps.now().toISOString() };
    writeJournal(journalDir, next, deps);
    journal = next;
  };
  try {
    mark('stopping');
  } catch (error) {
    passCut(error);
    return refuse(options, deps, CANT_START, [
      `the journal couldn't be written (${codeOf(error)})`,
    ]);
  }

  // 3: only Rampart stops. Then step 1 again: Rampart's account can't change staged\ any more.
  // A refusal here changed nothing: it ends like a put-back, with Rampart started again.
  const refuseStopped = async (plain: string, details: readonly string[]): Promise<number> => {
    report(deps, plain, details);
    await endRun(ctx, { outcome: 'refused', backupId, message: plain, cutShort: false }, true);
    return 1;
  };
  try {
    await deps.services.stop(SERVICE);
  } catch (error) {
    passCut(error);
    return refuseStopped(CANT_STOP, detailsOf(error));
  }
  try {
    const again = checkStaged(options.dataDir);
    if (JSON.stringify(again.record) !== JSON.stringify(ctx.staged.record)) {
      throw new Refusal(DAMAGED, ['staged.json changed while Rampart was stopping']);
    }
    ctx.staged = again;
  } catch (error) {
    return refuseStopped(error instanceof Refusal ? error.message : DAMAGED, detailsOf(error));
  }

  // 4 to 10, each journalled before it runs; any failure puts back what the journal lists.
  let renaming = false;
  try {
    mark('renaming');
    liveThere(ctx);
    renaming = true;
    renameLive(ctx);
    mark('creating');
    createNew(ctx);
    mark('restoring');
    restoreData(ctx);
    mark('files', { added: missingFiles(ctx) });
    addFiles(ctx);
    mark('keys', { keys: keysToReplace(ctx) });
    replaceKeys(ctx);
    mark('starting');
    try {
      await deps.services.start(SERVICE);
    } catch (error) {
      throw new StepError("Rampart didn't start with the backup's data.", [...detailsOf(error)]);
    }
    await waitHealth(ctx);
  } catch (error) {
    passCut(error);
    const reason = error instanceof StepError ? error.message : 'Something went wrong.';
    const words = `${ROLLED_BACK} ${reason}`;
    // A failure at the rename itself leaves the live data in place when `rampart` is still there.
    let untouched = !renaming;
    if (renaming && journal.step === 'renaming') {
      try {
        untouched = databasesNow(ctx.pg, MAKE_ROOM).has(DATABASE);
      } catch {
        untouched = false;
      }
    }
    if (untouched) {
      report(deps, words, detailsOf(error));
      await endRun(
        ctx,
        { outcome: 'rolled-back', backupId, message: words, cutShort: false },
        true,
      );
      return 1;
    }
    return rollBackAndEnd(ctx, journal, words, detailsOf(error), false);
  }
  const made = ctx.staged.record.createdAt;
  const message = `Rampart was restored from the backup made ${new Date(made).toISOString().slice(0, 10)}.`;
  await endRun(ctx, { outcome: 'restored', backupId, message, cutShort: false }, false);
  deps.out(`rampart-setup ${FILE} apply: ${message}`);
  return 0;
}

async function apply(options: Options, given: RestoreDeps): Promise<number> {
  // The journal's folder first: without it a restore couldn't be recovered after a power cut.
  const journalDir = win32.join(options.dataDir, JOURNAL_FOLDER);
  const problem = journalFolderProblem(journalDir);
  if (problem !== null) return refuse(options, given, CANT_START, [problem]);
  const deps = logging(given, journalDir);
  removeTemps(journalDir, JOURNAL_FILE);

  // A journal there means a restore was cut short: recover it, and restore nothing new.
  const found = readJournal(win32.join(journalDir, JOURNAL_FILE));
  if (found.kind === 'untrusted') return untrusted(options, deps, journalDir, found.details);
  if (found.kind === 'trusted') {
    return recover(options, deps, journalDir, found.journal);
  }
  return restore(options, deps, journalDir);
}

// ---------- the command ----------

export const USAGE =
  'usage: node restore.ts apply --data-dir <dir> --app-dir <app> [--rampart <account>] ' +
  '[--administrators <SID>]';

function options(argv: readonly string[]): Options {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      allowPositionals: true,
      strict: true,
      options: {
        'data-dir': { type: 'string' },
        'app-dir': { type: 'string' },
        rampart: { type: 'string' },
        administrators: { type: 'string' },
      },
    });
  } catch {
    throw new StepError(WRONG, [USAGE]);
  }
  if (parsed.positionals.length !== 1 || parsed.positionals[0] !== 'apply') {
    throw new StepError(WRONG, [USAGE]);
  }
  const { values } = parsed;
  const dataDir = values['data-dir'] ?? '';
  const appDir = values['app-dir'] ?? '';
  for (const [flag, dir] of [
    ['data-dir', dataDir],
    ['app-dir', appDir],
  ] as const) {
    const problem = dataDirProblem(dir);
    if (problem !== null) throw new StepError(WRONG, [`--${flag}: ${problem}`]);
  }
  const sid = (given: string | undefined, fallback: string, flag: string): string => {
    const found = accountSid(given ?? fallback);
    if ('problem' in found) throw new StepError(WRONG, [`--${flag}: ${found.problem}`]);
    return found.sid;
  };
  const administrators = values.administrators;
  if (administrators !== undefined && !/^S-1-\d+(?:-\d+)+$/.test(administrators)) {
    throw new StepError(WRONG, ['--administrators must be a SID']);
  }
  return {
    dataDir,
    appDir,
    rampart: sid(values.rampart, `NT SERVICE\\${SERVICE}`, 'rampart'),
    administrators: sid(administrators, ADMINISTRATORS, 'administrators'),
  };
}

/** Runs one command; the exit code. */
export async function runRestore(argv: readonly string[], deps: RestoreDeps): Promise<number> {
  let parsed: Options;
  try {
    parsed = options(argv);
    if (process.platform !== 'win32') throw new StepError('This step runs only on Windows');
  } catch (error) {
    report(deps, error instanceof StepError ? error.message : WRONG, detailsOf(error));
    return 1;
  }
  return apply(parsed, deps);
}

const isMain =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const now = () => new Date();
  const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
  void runRestore(process.argv.slice(2), {
    run: runTool,
    services: serviceControl({ run: runTool, now, sleep }),
    health: httpHealth,
    out: (line) => {
      process.stdout.write(`${line}\n`);
    },
    err: (line) => {
      process.stderr.write(`${line}\n`);
    },
    now,
    sleep,
  }).then((code) => {
    process.exitCode = code;
  });
}
