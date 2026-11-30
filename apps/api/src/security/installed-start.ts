import { readFileSync } from 'node:fs';
import { join, posix, win32 } from 'node:path';
import { describeFileStore, openFileStore, type FileStore } from '../../storage';
import { checkAppRole, readSchemaLevel, type SchemaLevel } from '../../db/pg/roles';
import type { Config } from '../config';
import { openPgDb, ping, type AppDb, type PgHandle } from '../db';
import { checkKeyFileLocked, type KeyLockCheck } from './key-acl';
import { loadSecretKey, SecretKeyFileError } from './secret-key';

// The installed start: what an installed Rampart checks before it listens, in this order, after
// the static rules (`startup.ts`) have passed. Each check that fails stops the start with one
// `InstalledStartError` naming its rule and what to do. Installed mode never migrates or
// backfills at start: the installer and the update runner run `db:migrate --app-role` as the
// owner, so here the database is only checked.
//
//  1. installed-data-dir            <dataDir>/config/install.json names this data folder
//  2. installed-key-unreadable      the key is read, or created locked (`loadSecretKey`)
//  3. installed-key-not-locked      only this account and Administrators can open it
//  4. installed-file-store          the folder under <dataDir>/files opens; `file store opened`
//  5. installed-database-password   <dataDir>/key/database-password is locked and well formed
//  6. the pool                      opened on DATABASE_URL with that password, and answering
//  7. installed-limited-role        DATABASE_URL is the app's limited role (`checkAppRole`)
//  8. installed-schema-not-current  the database holds exactly this build's migrations
//
// DATABASE_URL names the app role with no password (the static rule
// installed-database-url-no-password): the service's settings are readable beside it, so the
// password lives only in its locked file, and only the pool's URL carries it, never a log line.

/** The installed start's rules, in the order they are checked. */
export const INSTALLED_START_RULE_IDS = [
  'installed-data-dir',
  'installed-key-unreadable',
  'installed-key-not-locked',
  'installed-file-store',
  'installed-database-password',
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

/** The one log call the installed start makes itself, besides the key's: a pino logger fits. */
export interface StartLog {
  info(fields: Record<string, unknown>, message: string): void;
}

/** What the installed start runs at each step; tests swap in their own to see the order. */
export interface InstalledStartSteps {
  /** The text of install.json; throws as `readFileSync` does. */
  readInstallFile: (path: string) => string;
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

export interface InstalledStartOptions {
  /** The build's migrations, which the database must match exactly. */
  migrationsFolder: string;
  steps?: Partial<InstalledStartSteps>;
  /** Decides whether folders compare without case; the running platform by default. */
  platform?: NodeJS.Platform;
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

/**
 * Runs the installed checks in order, stopping at the first failure: an `InstalledStartError`
 * for a broken rule, or the pool's own error. Nothing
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
  const handle = await steps.openPool(withPassword(config.databaseUrl ?? '', password));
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
