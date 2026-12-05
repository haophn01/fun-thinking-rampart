import { lstatSync, readFileSync } from 'node:fs';
import { join, posix, win32 } from 'node:path';
import { describeFileStore, openFileStore, type FileStore } from '../../storage';
import { checkAppRole, readSchemaLevel, type SchemaLevel } from '../../db/pg/roles';
import type { Config } from '../config';
import { openPgDb, ping, type AppDb, type PgHandle } from '../db';
import { RESTORE_TASK_NAME, createRestoreTask, type RestoreTaskStart } from '../ops/runners';
import { readDatabaseUrl } from './database-url';
import { checkKeyFileLocked, type KeyLockCheck } from './key-acl';
import { loadSecretKey, SecretKeyFileError } from './secret-key';

// The installed start: what an installed Rampart checks before it listens, in this order, after
// the static rules (`startup.ts`) have passed. Each check that fails stops the start with one
// `InstalledStartError` naming its rule and what to do. Installed mode never migrates or
// backfills at start: the installer and the update runner run `db:migrate --app-role` as the
// owner, so here the database is only checked.
//
//  1. installed-data-dir            <dataDir>/config/install.json names this data folder
//  2. installed-restore-unfinished  no restore journal, or one at its last step (`starting`):
//                                   either way a journal starts the restore task, which puts a
//                                   cut-short restore right; before the key, which a restore cut
//                                   at `keys` can leave missing
//  3. installed-key-unreadable      the key is read, or created locked (`loadSecretKey`)
//  4. installed-key-not-locked      only this account and Administrators can open it
//  5. installed-file-store          the folder under <dataDir>/files opens; `file store opened`
//  6. installed-database-password   <dataDir>/key/database-password is locked and well formed
//  7. installed-database-unreachable  the pool opens on DATABASE_URL with that password and
//                                   answers; a database still starting is waited for, up to 60 s
//  8. installed-limited-role        DATABASE_URL is the app's limited role (`checkAppRole`)
//  9. installed-schema-not-current  the database holds exactly this build's migrations
//
// DATABASE_URL names the app role with no password (the static rule
// installed-database-url-no-password): the service's settings are readable beside it, so the
// password lives only in its locked file, and only the pool's URL carries it, never a log line.

/** The installed start's rules, in the order they are checked. */
export const INSTALLED_START_RULE_IDS = [
  'installed-data-dir',
  'installed-restore-unfinished',
  'installed-key-unreadable',
  'installed-key-not-locked',
  'installed-file-store',
  'installed-database-password',
  'installed-database-unreachable',
  'installed-limited-role',
  'installed-schema-not-current',
] as const;
export type InstalledStartRule = (typeof INSTALLED_START_RULE_IDS)[number];

/**
 * What a shop does about a refused start, the last words of each refusal: a restart brings up
 * whatever wasn't ready, and Repair puts the install back as Setup made it.
 */
export const INSTALLED_START_ADVICE =
  "restart the computer; if that doesn't fix it, run Setup again and choose Repair";
const ADVICE = INSTALLED_START_ADVICE;

/**
 * An installed start refused by one of its rules. The message starts with the rule id, then says
 * what is wrong and what to do; it holds no password, key or URL.
 */
export class InstalledStartError extends Error {
  constructor(
    readonly rule: InstalledStartRule,
    detail: string,
  ) {
    super(`${rule}: ${detail}`);
    this.name = 'InstalledStartError';
  }
}

/** Which of the three modes a config starts in, for the `database ready` line. */
export type StartMode = 'local' | 'hosted' | 'installed';

export function startMode(config: Pick<Config, 'hosted' | 'installed'>): StartMode {
  if (config.installed) return 'installed';
  return config.hosted ? 'hosted' : 'local';
}

/** Where the installer records the data folder it installed into. */
export function installFilePath(dataDir: string): string {
  return join(dataDir, 'config', 'install.json');
}

/** Where Setup keeps the app role's database password, locked to the account Rampart runs as. */
export function databasePasswordPath(dataDir: string): string {
  return join(dataDir, 'key', 'database-password');
}

/** A database password as Setup makes one (48), within what Rampart takes, and one newline. */
const PASSWORD_FILE = /^([A-Za-z0-9]{32,128})(?:\r?\n)?$/;

/**
 * Whether two absolute paths name one folder: resolved (separators, `.` and `..`, a trailing
 * separator), and on Windows compared without case, as NTFS does.
 */
export function sameFolder(a: string, b: string, platform: NodeJS.Platform): boolean {
  if (platform === 'win32') {
    return win32.resolve(a).toLowerCase() === win32.resolve(b).toLowerCase();
  }
  return posix.resolve(a) === posix.resolve(b);
}

/** The log calls the installed start makes itself, besides the key's: a pino logger fits. */
export interface StartLog {
  info(fields: Record<string, unknown>, message: string): void;
  warn(fields: Record<string, unknown>, message: string): void;
}

/** Where the restore task journals a restore while it runs (J1's `installer/setup/restore.ts`). */
export function restoreJournalPath(dataDir: string): string {
  return join(dataDir, 'restore-journal', 'journal.json');
}

/** What the start says while a cut-short restore is being put right (contract wording). */
export const RESTORE_UNFINISHED =
  'a restore was cut short and Rampart is putting your data right; it will start by itself in ' +
  "a few minutes. If it hasn't started in 10 minutes, ask your IT helper";

/** What the installed start runs at each step; tests swap in their own to see the order. */
export interface InstalledStartSteps {
  /** The text of install.json; throws as `readFileSync` does. */
  readInstallFile: (path: string) => string;
  /**
   * The text of the restore journal; throws as `readFileSync` does, and also when the path is
   * not one plain file (a folder, a link, or a file with a second name).
   */
  readRestoreJournal: (path: string) => string;
  /** Starts the restore task (`schtasks /run`); answers whether Windows started it. */
  startRestoreTask: () => Promise<RestoreTaskStart>;
  loadSecretKey: (config: Config, log: StartLog) => Buffer;
  checkKeyFileLocked: (path: string) => KeyLockCheck;
  openFileStore: (config: Config) => Promise<FileStore>;
  checkPasswordFileLocked: (path: string) => KeyLockCheck;
  /** The text of the password file; throws as `readFileSync` does. */
  readPasswordFile: (path: string) => string;
  /** A pool on the URL that has answered once; rejects, leaving nothing open, when it can't. */
  openPool: (url: string) => Promise<PgHandle>;
  checkAppRole: (db: AppDb) => Promise<string[]>;
  readSchemaLevel: (db: AppDb, migrationsFolder: string) => Promise<SchemaLevel>;
}

const REAL_STEPS: InstalledStartSteps = {
  readInstallFile: (path) => readFileSync(path, 'utf8'),
  readRestoreJournal: (path) => {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.nlink !== 1) {
      throw Object.assign(new Error(`${path} is not one plain file`), { code: 'NOT_PLAIN_FILE' });
    }
    return readFileSync(path, 'utf8');
  },
  // `%SystemRoot%` is read when the task is started, never at import.
  startRestoreTask: () => createRestoreTask({ systemRoot: process.env.SystemRoot }).start(),
  loadSecretKey: (config, log) => loadSecretKey(config, log),
  checkKeyFileLocked: (path) => checkKeyFileLocked(path),
  openFileStore: (config) => openFileStore(config),
  checkPasswordFileLocked: (path) => checkKeyFileLocked(path),
  readPasswordFile: (path) => readFileSync(path, 'latin1'),
  openPool: async (url) => {
    const handle = openPgDb(url);
    try {
      await ping(handle.db);
    } catch (error) {
      await handle.close();
      throw error;
    }
    return handle;
  },
  checkAppRole: (db) => checkAppRole(db),
  readSchemaLevel: (db, folder) => readSchemaLevel(db, folder),
};

/** What an installed start hands the server once every check has passed. */
export interface InstalledStart {
  secretKey: Buffer;
  store: FileStore;
  /** The pool on the app role; the server closes it when it closes. */
  handle: PgHandle;
}

/** The time the installed start waits on: tests pass one that moves only when it sleeps. */
export interface StartClock {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}

const REAL_CLOCK: StartClock = {
  now: () => Date.now(),
  sleep: (ms) =>
    new Promise((done) => {
      setTimeout(done, ms);
    }),
};

/** How long the start waits for a database that is still starting, and how often it tries. */
const DATABASE_WAIT_MS = 60_000;
const DATABASE_RETRY_MS = 1_000;

/**
 * What a database that isn't up yet answers: the connection refused, reset or timed out (Node's
 * codes and postgres.js's own), or the server's 57P03, "the database system is starting up".
 */
const NOT_UP_YET = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'CONNECT_TIMEOUT',
  'CONNECTION_CLOSED',
  '57P03',
]);

/** The server's answer to a wrong password (invalid_password): Repair, not waiting, fixes it. */
const WRONG_PASSWORD = '28P01';

export interface InstalledStartOptions {
  /** The build's migrations, which the database must match exactly. */
  migrationsFolder: string;
  steps?: Partial<InstalledStartSteps>;
  /** Decides whether folders compare without case; the running platform by default. */
  platform?: NodeJS.Platform;
  /** What the wait for the database runs on; the real clock by default. */
  clock?: StartClock;
}

function errorCode(error: unknown): string | undefined {
  return error instanceof Error && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined;
}

/** An error's code for a refusal, never its text: the text could hold what a file holds. */
function codeOf(error: unknown): string {
  return errorCode(error) ?? 'unknown error';
}

/**
 * A lock check's answer, with a check that couldn't run (`icacls /save` writes to the temp
 * folder, so a service account needs a writable TEMP) as a file not shown to be locked.
 */
function lockCheck(check: () => KeyLockCheck): KeyLockCheck {
  try {
    return check();
  } catch (error) {
    return { ok: false, problems: [`can't be checked (${codeOf(error)})`] };
  }
}

/** What is wrong with install.json for `dataDir`, or null when it names that folder. */
function installFileProblem(
  read: () => string,
  dataDir: string,
  platform: NodeJS.Platform,
): string | null {
  let text: string;
  try {
    text = read();
  } catch (error) {
    const code = errorCode(error);
    return code === 'ENOENT' ? 'is missing' : `can't be read (${code ?? 'unknown error'})`;
  }
  let parsed: unknown;
  try {
    // A UTF-8 BOM, as some Windows tools write one, is not part of the JSON.
    parsed = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch {
    return 'is not JSON';
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return 'is not a JSON object';
  }
  const record = parsed as Record<string, unknown>;
  if (record.schema !== 1) {
    const found =
      record.schema === undefined
        ? 'has no schema'
        : typeof record.schema === 'number'
          ? `has schema ${String(record.schema)}`
          : 'has a schema that is not a number';
    return `${found}, and this version of Rampart reads only schema 1`;
  }
  const recorded = record.dataDir;
  const pathApi = platform === 'win32' ? win32 : posix;
  if (typeof recorded !== 'string' || !pathApi.isAbsolute(recorded)) {
    return 'has no absolute dataDir';
  }
  if (!sameFolder(recorded, dataDir, platform)) {
    return `names another folder (${recorded}), not RAMPART_DATA_DIR (${dataDir})`;
  }
  return null;
}

/**
 * The app role's password from its file, or `installed-database-password` when the file is
 * missing, can't be read, isn't locked to this account, or isn't 32 to 128 letters and digits.
 * The refusal says which, and never what the file holds.
 */
function databasePassword(
  steps: Pick<InstalledStartSteps, 'checkPasswordFileLocked' | 'readPasswordFile'>,
  path: string,
): string {
  const refuse = (problem: string) =>
    new InstalledStartError(
      'installed-database-password',
      `the database password file ${path} ${problem}; ${ADVICE}`,
    );
  const lock = lockCheck(() => steps.checkPasswordFileLocked(path));
  if (!lock.ok) {
    throw refuse(
      `${lock.problems.join('; ')}; only the account Rampart runs as and Administrators may ` +
        `open it`,
    );
  }
  let text: string;
  try {
    text = steps.readPasswordFile(path);
  } catch (error) {
    throw refuse(`can't be read (${codeOf(error)})`);
  }
  if (text.trim() === '') throw refuse('is empty');
  const password = PASSWORD_FILE.exec(text)?.[1];
  if (password === undefined) {
    throw refuse('must hold 32 to 128 letters and digits, and at most one newline after them');
  }
  return password;
}

/**
 * DATABASE_URL with the password file's password: only the pool gets it. The static rule
 * installed-database-url-no-password refused a URL that held one, and the password is letters
 * and digits only, so it needs no escaping.
 */
function withPassword(databaseUrl: string, password: string): string {
  const url = new URL(databaseUrl);
  url.password = password;
  return url.toString();
}

/**
 * The error code a failed connection carries: its own, or the first of its causes' (drizzle's
 * error holds postgres.js's as its cause), or an AggregateError's first error's.
 */
function connectionCode(error: unknown, seen = new Set<unknown>()): string | undefined {
  if (!(error instanceof Error) || seen.has(error)) return undefined;
  seen.add(error);
  const own = errorCode(error);
  if (own !== undefined) return own;
  const inner = connectionCode(error.cause, seen);
  if (inner !== undefined) return inner;
  return error instanceof AggregateError ? connectionCode(error.errors[0], seen) : undefined;
}

/** `host:port` as a shop's helper types it, an IPv6 host in brackets. */
function hostPort(databaseUrl: string): string {
  const target = readDatabaseUrl(databaseUrl).target;
  if (target === null) return 'an unreadable DATABASE_URL';
  const host = target.host.includes(':') ? `[${target.host}]` : target.host;
  return `${host}:${String(target.port)}`;
}

/**
 * The pool on DATABASE_URL with the file's password, once the database answers. A database that
 * isn't up yet (`NOT_UP_YET`) is tried again every second for up to 60 s, with one `waiting for
 * the database` line; past that, `installed-database-unreachable` names its host and port. A
 * wrong password (28P01) is `installed-database-password` at once, and any other failure is
 * `installed-database-unreachable` at once, naming its code. Neither the line nor a refusal
 * holds the password or the URL.
 */
async function openDatabase(
  openPool: InstalledStartSteps['openPool'],
  databaseUrl: string,
  password: string,
  passwordPath: string,
  { log, clock }: { log: StartLog; clock: StartClock },
): Promise<PgHandle> {
  const url = withPassword(databaseUrl, password);
  const where = hostPort(databaseUrl);
  const startedAt = clock.now();
  let waiting = false;
  for (;;) {
    let code: string;
    try {
      return await openPool(url);
    } catch (error) {
      code = connectionCode(error) ?? 'unknown error';
    }
    if (code === WRONG_PASSWORD) {
      throw new InstalledStartError(
        'installed-database-password',
        `the database at ${where} refused the password in ${passwordPath} (${code}); ${ADVICE}`,
      );
    }
    if (!NOT_UP_YET.has(code)) {
      throw new InstalledStartError(
        'installed-database-unreachable',
        `the database at ${where} refused the connection (${code}); ${ADVICE}`,
      );
    }
    if (clock.now() - startedAt + DATABASE_RETRY_MS > DATABASE_WAIT_MS) {
      throw new InstalledStartError(
        'installed-database-unreachable',
        `the database at ${where} didn't answer within ${String(DATABASE_WAIT_MS / 1000)} s ` +
          `(${code}); ${ADVICE}`,
      );
    }
    if (!waiting) {
      waiting = true;
      log.info({ database: where, errorCode: code }, 'waiting for the database');
    }
    await clock.sleep(DATABASE_RETRY_MS);
  }
}

/** The fewest owned objects the limited-role refusal lists before it counts the rest. */
const OWNED_LISTED = 3;

/**
 * checkAppRole's problems for one line: the owner's URL owns every table, so after the first
 * few the owned objects are counted, not listed.
 */
function roleSummary(problems: readonly string[]): string {
  const owns = problems.filter((problem) => / owns /.test(problem));
  if (owns.length <= OWNED_LISTED) return problems.join('; ');
  const hidden = new Set(owns.slice(OWNED_LISTED));
  const shown = problems.filter((problem) => !hidden.has(problem));
  const at = shown.indexOf(owns[OWNED_LISTED - 1] ?? '') + 1;
  shown.splice(at, 0, `and ${String(hidden.size)} more objects it owns`);
  return shown.join('; ');
}

/** What the schema refusal says for each state but `current`. */
function schemaDetail({ state, applied, expected }: SchemaLevel): string {
  switch (state) {
    case 'behind':
      return (
        `the database is behind this version of Rampart (${String(applied)} of ` +
        `${String(expected)} migrations applied), and Setup brings it up to date; ${ADVICE}`
      );
    case 'ahead':
      return (
        `the database is ahead of this version of Rampart (${String(applied)} migrations ` +
        `applied, this version has ${String(expected)}): a newer Rampart updated it; install ` +
        `that version again`
      );
    default:
      return (
        `a migration the database applied differs from this version's (${String(applied)} ` +
        `applied, ${String(expected)} in this version); install the version that made the ` +
        `database, or restore a backup`
      );
  }
}

/** The steps the restore task writes, in order; `starting` is its last (all data in place). */
const JOURNAL_STEPS: ReadonlySet<unknown> = new Set([
  'stopping',
  'renaming',
  'creating',
  'restoring',
  'files',
  'keys',
  'starting',
  'rolling-back',
]);

/**
 * What the journal at `path` says: none (no file there), the last step, or a restore that isn't
 * finished. A journal that can't be read or trusted counts as unfinished: only the restore task
 * may decide what it means.
 */
function journalState(
  read: InstalledStartSteps['readRestoreJournal'],
  path: string,
): 'none' | 'last-step' | 'unfinished' {
  let text: string;
  try {
    text = read(path);
  } catch (error) {
    // No file there: none at the path, or a file where its folder goes (Windows says ENOENT for
    // that, POSIX ENOTDIR), where no journal can be written. Anything else can't be read.
    const code = errorCode(error);
    return code === 'ENOENT' || code === 'ENOTDIR' ? 'none' : 'unfinished';
  }
  let parsed: unknown;
  try {
    // A UTF-8 BOM, as some Windows tools write one, is not part of the JSON.
    parsed = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch {
    return 'unfinished';
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return 'unfinished';
  const { schema, step } = parsed as Record<string, unknown>;
  if (schema !== 1 || !JOURNAL_STEPS.has(step)) return 'unfinished';
  return step === 'starting' ? 'last-step' : 'unfinished';
}

/** The restore task's answer, with a starter that throws read as one that failed. */
async function startTask(start: InstalledStartSteps['startRestoreTask']): Promise<boolean> {
  try {
    return (await start()).ok;
  } catch {
    return false;
  }
}

/**
 * installed-restore-unfinished: a restore journal at `<dataDir>/restore-journal/journal.json`
 * means the restore task was cut short (a power cut, a crash). Only the task, as SYSTEM, can put
 * the data right, so any journal starts it once. At its last step (`starting`, every part of the
 * backup in place) the start goes on, with one warning line if the task won't start; at any other
 * step, or when the journal can't be read or trusted, the start is refused, before the key, the
 * file store or the database are touched. Only an installed Rampart looks.
 */
export async function checkUnfinishedRestore(
  config: Config,
  log: StartLog,
  steps: Partial<Pick<InstalledStartSteps, 'readRestoreJournal' | 'startRestoreTask'>> = {},
): Promise<void> {
  if (!config.installed || config.dataDir === null) return;
  const { readRestoreJournal, startRestoreTask } = { ...REAL_STEPS, ...steps };
  const path = restoreJournalPath(config.dataDir);
  const state = journalState(readRestoreJournal, path);
  if (state === 'none') return;
  const started = await startTask(startRestoreTask);
  if (state === 'last-step') {
    if (!started) {
      log.warn(
        { task: RESTORE_TASK_NAME, journal: path },
        "a restore was cut short at its last step, and the restore task that finishes it won't start",
      );
    }
    return;
  }
  throw new InstalledStartError(
    'installed-restore-unfinished',
    started
      ? RESTORE_UNFINISHED
      : `a restore was cut short, and Rampart couldn't start the task that puts your data right ` +
          `(${RESTORE_TASK_NAME}); ask your IT helper to run Setup again and choose Repair`,
  );
}

/**
 * Runs the installed checks in order, stopping at the first failure: an `InstalledStartError`
 * for a broken rule, or the database's own error from a check after the pool opened. Nothing
 * after a failed step runs, and a pool opened before it is closed again. Writes nothing but a
 * new key file (locked as it is made) and changes no database.
 */
export async function startInstalled(
  config: Config,
  log: StartLog,
  options: InstalledStartOptions,
): Promise<InstalledStart> {
  const steps = { ...REAL_STEPS, ...options.steps };
  const platform = options.platform ?? process.platform;
  // The static rule installed-needs-data-dir refused an installed config without one.
  const dataDir = config.dataDir ?? '';

  const installFile = installFilePath(dataDir);
  const fileProblem = installFileProblem(
    () => steps.readInstallFile(installFile),
    dataDir,
    platform,
  );
  if (fileProblem !== null) {
    throw new InstalledStartError(
      'installed-data-dir',
      `${installFile} ${fileProblem}, so this isn't the folder Rampart was installed in; ${ADVICE}`,
    );
  }

  await checkUnfinishedRestore(config, log, steps);

  let secretKey: Buffer;
  try {
    secretKey = steps.loadSecretKey(config, log);
  } catch (error) {
    // SecretKeyFileError names the file and what is wrong with it, never what it holds.
    const detail =
      error instanceof SecretKeyFileError
        ? error.message.replace(/\.$/, '')
        : `the key file ${config.secretKeyPath} can't be read or made (${codeOf(error)})`;
    throw new InstalledStartError('installed-key-unreadable', `${detail}; ${ADVICE}`);
  }
  const lock = lockCheck(() => steps.checkKeyFileLocked(config.secretKeyPath));
  if (!lock.ok) {
    throw new InstalledStartError(
      'installed-key-not-locked',
      `the key file ${config.secretKeyPath} ${lock.problems.join('; ')}; only the account ` +
        `Rampart runs as and Administrators may open it; ${ADVICE}`,
    );
  }

  let store: FileStore;
  try {
    store = await steps.openFileStore(config);
  } catch (error) {
    throw new InstalledStartError(
      'installed-file-store',
      `the file folder ${config.storagePath} won't open (${codeOf(error)}); ${ADVICE}`,
    );
  }
  log.info({ ...describeFileStore(config) }, 'file store opened');

  const password = databasePassword(steps, databasePasswordPath(dataDir));
  // The static rule database-url-required refused a config without one.
  const handle = await openDatabase(
    steps.openPool,
    config.databaseUrl ?? '',
    password,
    databasePasswordPath(dataDir),
    { log, clock: options.clock ?? REAL_CLOCK },
  );
  try {
    const role = await steps.checkAppRole(handle.db);
    if (role.length > 0) {
      throw new InstalledStartError(
        'installed-limited-role',
        `DATABASE_URL must sign in as Rampart's limited app role, which owns nothing and can't ` +
          `change the audit log: ${roleSummary(role)}; ${ADVICE}`,
      );
    }
    const level = await steps.readSchemaLevel(handle.db, options.migrationsFolder);
    if (level.state !== 'current') {
      throw new InstalledStartError('installed-schema-not-current', schemaDetail(level));
    }
  } catch (error) {
    await handle.close();
    throw error;
  }
  return { secretKey, store, handle };
}
