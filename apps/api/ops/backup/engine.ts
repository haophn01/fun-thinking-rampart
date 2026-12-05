import { appendFile, mkdir, readFile, rename, stat } from 'node:fs/promises';
import { isAbsolute, join, win32 } from 'node:path';
import { parseArgs } from 'node:util';
import {
  BACKUP_KINDS,
  ENGINE_COMMANDS,
  backupPlaceSchema,
  engineSecretSchema,
  type BackupKind,
  type BackupPlace,
  type EngineCommand,
  type EngineErrorCode,
  type EngineResult,
  type EngineSecret,
} from '../../src/contract';
import type { PgHandle } from '../../db/pg/client';
import { describeDatabaseError } from '../../src/logger';
import { redactSecrets, rememberSecret } from '../../src/security/secret-values';
import { EngineBusyError, takeEngineLock, watchParent } from './engine-lock';
import { listBackups, relockAll } from './folder';
import { BackupError } from './format';
import { readLockFile, type BackupLock, type KeyCost } from './lock-file';
import { BACKUP_ROLE, loginFromUrl, openPool, type PgLogin } from './pg-tools';
import { runBackup } from './run';
import { formatBackupPassword, normalizeBackupPassword } from './sheet';
import { stageRestore } from './stage';
import { updateEngineState } from './state';
import { testNewest } from './test-restore';

/**
 * The backup engine (contract "The engine"): `node backup.js <command> --data-dir <dir>
 * [--parent-pid <pid>] [args]`. One command at a time; each ends with one JSON line, `{ ok: true,
 * command, result }` (exit 0) or `{ ok: false, command, code, message }` (exit 1), the message in
 * plain words for the shop. Earlier lines are progress (`{"phase":"…"}`). What went wrong for an
 * IT helper goes on stderr as `Details:` lines and into `<dataDir>\backup\engine.log`, since the
 * app's runner keeps no stderr. No line and no log ever holds a Recovery Sheet word, a password,
 * a key or a database password: each such line goes through the log guard (`secret-values.ts`),
 * and the job's own secrets are blanked from its details (`blank`).
 *
 * The commands: `run` (back up, then keep 14: `run.ts`, `retention.ts`), `test` (the weekly test
 * restore: `test-restore.ts`), `relock`, `list` and `stage-restore` (`stage.ts`).
 */

// ---------- plain words ----------

/** What each code says to the shop when nothing more fitting is known. */
export const MESSAGES: Readonly<Record<EngineErrorCode, string>> = {
  not_set_up: "Backups aren't set up yet. Choose where backups go and make your Recovery Sheet.",
  place_unreachable:
    "Rampart can't reach the place backups go. Check that the drive is plugged in, or that the other computer is on.",
  place_full: "There isn't enough room where backups go. Make room there, or choose another place.",
  database_unreachable:
    "Rampart couldn't reach its own data. Restart the computer and try again. If it keeps happening, ask your IT helper.",
  busy: 'Rampart is already working on a backup. Try again when it’s done.',
  unlock_failed: "That doesn't open this backup. Check the words or the password and try again.",
  lock_unreadable: "Rampart can't read its backup keys. Ask your IT helper.",
  backup_damaged: 'The backup file is damaged or was changed, so it can’t be used.',
  newer_version:
    'This backup was made by a newer version of Rampart. Install that version first, then try again.',
  not_found: 'That backup can’t be found.',
  internal: 'Something went wrong with the backup task. Ask your IT helper.',
};

/** Plainer words for particular cases. */
export const WORDS = {
  notInstalled: 'Backups work only on Rampart installed by Setup.',
  noPlace: 'Choose where Rampart saves backups first.',
  noSheet: 'Make your Recovery Sheet first.',
  noPassword:
    "This computer's backup password is missing. Run Setup again and choose Repair, then try again.",
  nothingToTest: 'There’s no backup to test yet.',
  testFailed:
    'The weekly test found a problem with the newest backup. Rampart will make a new one; if this keeps happening, ask your IT helper.',
  notKept:
    "The new backup didn't read back correctly, so it wasn't kept. Check the drive backups go to.",
  stopped: 'The backup task stopped because Rampart closed while it ran.',
  wrongWay: 'The backup task was started the wrong way. Ask your IT helper.',
  thisComputer:
    "This computer's keys don't open that backup. Use the Recovery Sheet's words instead.",
} as const;

/** A command that can't go on: its code, its plain words, and details for the log. */
export class EngineError extends Error {
  readonly details: readonly string[];

  constructor(
    readonly code: EngineErrorCode,
    message: string = MESSAGES[code],
    details: readonly string[] = [],
  ) {
    super(message);
    this.name = 'EngineError';
    this.details = details;
  }
}

/** One line about `error` for the log: a database error by its code, never its values. */
export function detailOf(error: unknown): string {
  const database = describeDatabaseError(error);
  if (database !== null) {
    return `database error ${database.errorCode ?? 'with no code'} (${database.type ?? 'unknown'})`;
  }
  if (error instanceof BackupError) return `${error.code}: ${error.detail}`;
  if (error instanceof Error) {
    const code = (error as NodeJS.ErrnoException).code;
    return `${error.name}${typeof code === 'string' ? ` ${code}` : ''}: ${error.message}`.slice(
      0,
      300,
    );
  }
  return 'unknown error';
}

// ---------- what a command works with ----------

/** The files the engine reads and writes under the data folder. */
export interface EnginePaths {
  dataDir: string;
  backupDir: string;
  state: string;
  engineLock: string;
  log: string;
  installFile: string;
  lockFile: string;
  secretKey: string;
  backupPassword: string;
  databasePassword: string;
  files: string;
  restore: string;
  staged: string;
}

export function enginePaths(dataDir: string): EnginePaths {
  const backupDir = join(dataDir, 'backup');
  const key = join(dataDir, 'key');
  return {
    dataDir,
    backupDir,
    state: join(backupDir, 'state.json'),
    engineLock: join(backupDir, 'engine.lock'),
    log: join(backupDir, 'engine.log'),
    installFile: join(dataDir, 'config', 'install.json'),
    lockFile: join(key, 'backup-lock.json'),
    secretKey: join(key, 'rampart-secret.key'),
    backupPassword: join(key, 'backup-password'),
    databasePassword: join(key, 'backup-database-password'),
    files: join(dataDir, 'files'),
    restore: join(dataDir, 'restore'),
    staged: join(dataDir, 'restore', 'staged'),
  };
}

export interface EngineContext {
  /** The data folder (`--data-dir`), absolute. */
  dataDir: string;
  /** Where `RAMPART_BACKUP_DATABASE_URL` and `RAMPART_PG_BIN` are read; `process.env` if omitted. */
  env?: NodeJS.ProcessEnv;
  /** `--pg-bin`. */
  pgBin?: string;
  now?: () => Date;
  /** Aborts a command part way: the parent is gone. */
  signal?: AbortSignal;
  /** Each progress phase, awaited: `snapshot`, `writing`, `verifying`, `restoring`, `checking`, `unlocked`. */
  onPhase?: (phase: string) => void | Promise<void>;
  /** Free bytes in a folder; `statfs` when omitted. */
  freeBytes?: (folder: string) => Promise<number>;
  /** Runs once the backup's snapshot is taken and counted, before pg_dump: a test's write. */
  afterSnapshot?: () => Promise<void>;
  /** scrypt's cost for a key the engine makes (the password slot `stage-restore` adopts). */
  keyCost?: KeyCost;
}

/** One running command's view of its context. */
export interface EngineJob {
  ctx: EngineContext;
  paths: EnginePaths;
  env: NodeJS.ProcessEnv;
  now: () => Date;
  signal: AbortSignal;
  phase(name: string): Promise<void>;
  /** Lines for the log, added as the command goes. */
  details: string[];
  /** Text no output may hold (the database password, typed secrets): blanked from details. */
  secrets: string[];
  /** The backup the test is restoring, once chosen. */
  testing: string | null;
}

function makeJob(ctx: EngineContext): EngineJob {
  const signal = ctx.signal ?? new AbortController().signal;
  return {
    ctx,
    paths: enginePaths(ctx.dataDir),
    env: ctx.env ?? process.env,
    now: ctx.now ?? (() => new Date()),
    signal,
    phase: async (name) => {
      await ctx.onPhase?.(name);
    },
    details: [],
    secrets: [],
    testing: null,
  };
}

/**
 * Remembers `value` for the log guard. A backup password is remembered in every form a line could
 * hold it: as typed, normalized, and grouped with dashes.
 */
function rememberForms(value: string): void {
  rememberSecret(value);
  const password = normalizeBackupPassword(value);
  if (password !== null) {
    rememberSecret(password);
    rememberSecret(formatBackupPassword(password));
  }
}

/** Throws the parent-gone error once the signal has aborted. */
export function stopIfAborted(job: EngineJob): void {
  if (job.signal.aborted) throw new EngineError('internal', WORDS.stopped, ['the parent is gone']);
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | null)?.code;
}

/** install.json, or null when there is none (not an installed Rampart). */
export async function readInstall(paths: EnginePaths): Promise<Record<string, unknown> | null> {
  let text: string;
  try {
    text = await readFile(paths.installFile, 'utf8');
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return null;
    throw new EngineError('internal', MESSAGES.internal, [`install.json: ${detailOf(error)}`]);
  }
  try {
    const parsed: unknown = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Not JSON: told below.
  }
  throw new EngineError('internal', MESSAGES.internal, ['install.json is not a JSON object']);
}

const VERSION = /^\d{1,9}(?:\.\d{1,9}){0,2}$/;

/** Rampart's version as install.json records it; `0.0.0` in a source run without one. */
export async function rampartVersion(paths: EnginePaths): Promise<string> {
  const version = (await readInstall(paths))?.version;
  return typeof version === 'string' && VERSION.test(version) ? version : '0.0.0';
}

/**
 * The backup role's login: `RAMPART_BACKUP_DATABASE_URL`, or `rampart_backup` on install.json's
 * port and database with its password file. Nothing to sign in with is `not_set_up`.
 */
export async function backupLogin(job: EngineJob): Promise<PgLogin> {
  const override = job.env.RAMPART_BACKUP_DATABASE_URL;
  if (override !== undefined && override !== '') {
    const login = loginFromUrl(override);
    if (login === null) {
      throw new EngineError('internal', WORDS.wrongWay, [
        'RAMPART_BACKUP_DATABASE_URL is not a postgres URL with a user and a database',
      ]);
    }
    if (login.password !== '') job.secrets.push(login.password);
    return login;
  }
  const install = await readInstall(job.paths);
  if (install === null) {
    throw new EngineError('not_set_up', WORDS.notInstalled, ['config\\install.json is missing']);
  }
  const ports = install.ports as Record<string, unknown> | undefined;
  const database = install.database as Record<string, unknown> | undefined;
  const port = ports?.postgres;
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new EngineError('not_set_up', WORDS.notInstalled, ['install.json has no ports.postgres']);
  }
  let password: string;
  try {
    password = (await readFile(job.paths.databasePassword, 'utf8')).trim();
  } catch (error) {
    throw new EngineError('not_set_up', WORDS.notInstalled, [
      `key\\backup-database-password: ${detailOf(error)}`,
    ]);
  }
  if (password === '') {
    throw new EngineError('not_set_up', WORDS.notInstalled, [
      'key\\backup-database-password is empty',
    ]);
  }
  job.secrets.push(password);
  return {
    host: '127.0.0.1',
    port,
    user: BACKUP_ROLE,
    password,
    database: typeof database?.name === 'string' ? database.name : 'rampart',
    sslmode: null,
  };
}

/** A pool that has answered once; one that can't is `database_unreachable`. */
export async function connect(login: PgLogin, database?: string): Promise<PgHandle> {
  const handle = openPool(login, database);
  try {
    await handle.sql`select 1`;
  } catch (error) {
    await handle.close().catch(() => undefined);
    throw new EngineError('database_unreachable', MESSAGES.database_unreachable, [
      `signing in as ${login.user} on ${login.host}:${String(login.port)}: ${detailOf(error)}`,
    ]);
  }
  return handle;
}

/** The place `ops_settings.backupPlace` names; none (or one that isn't the contract's) is `not_set_up`. */
export async function placeFrom(handle: PgHandle): Promise<BackupPlace> {
  const rows = await handle.sql<{ value: string }[]>`
    select value from ops_settings where key = 'backupPlace'`;
  const text = rows[0]?.value;
  let parsed: unknown;
  try {
    parsed = text === undefined ? null : JSON.parse(text);
  } catch {
    parsed = null;
  }
  const place = backupPlaceSchema.safeParse(parsed);
  if (!place.success) {
    throw new EngineError('not_set_up', WORDS.noPlace, [
      text === undefined ? 'no backupPlace is saved' : 'the saved backupPlace is unreadable',
    ]);
  }
  return place.data;
}

/** The folder must be there; anything else is `place_unreachable`. */
export async function reachable(folder: string): Promise<void> {
  try {
    if ((await stat(folder)).isDirectory()) return;
  } catch (error) {
    throw new EngineError('place_unreachable', MESSAGES.place_unreachable, [
      `${folder}: ${detailOf(error)}`,
    ]);
  }
  throw new EngineError('place_unreachable', MESSAGES.place_unreachable, [
    `${folder} is not a folder`,
  ]);
}

/** This computer's lock file; a missing one is null, an unusable one `lock_unreadable`. */
export async function readLock(paths: EnginePaths): Promise<BackupLock | null> {
  try {
    return await readLockFile(paths.lockFile);
  } catch (error) {
    if (error instanceof BackupError) {
      throw new EngineError('lock_unreadable', MESSAGES.lock_unreadable, [
        `key\\backup-lock.json: ${error.detail}`,
      ]);
    }
    throw error;
  }
}

/** The lock, which must exist, and hold an active sheet when `sheet` is asked for. */
export async function requireLock(paths: EnginePaths, sheet: boolean): Promise<BackupLock> {
  const lock = await readLock(paths);
  if (lock === null) {
    throw new EngineError('not_set_up', WORDS.noSheet, ['key\\backup-lock.json is missing']);
  }
  if (sheet && lock.sheet === null) {
    throw new EngineError('not_set_up', WORDS.noSheet, ['the lock has no active Recovery Sheet']);
  }
  return lock;
}

// ---------- relock and list ----------

async function relock(job: EngineJob): Promise<EngineResult<'relock'>> {
  const lock = await requireLock(job.paths, false);
  const handle = await connect(await backupLogin(job));
  let place: BackupPlace;
  try {
    place = await placeFrom(handle);
  } finally {
    await handle.close();
  }
  await reachable(place.path);
  const done = await relockAll(place.path, lock);
  if (done.damaged.length > 0) job.details.push(`left damaged: ${done.damaged.join(', ')}`);
  const at = job.now().toISOString();
  await updateEngineState(job.paths.state, (state) => ({
    ...state,
    relock: { at, outcome: 'ok', pending: done.pending.length },
  }));
  return {
    relocked: done.relocked.length,
    current: done.current.length,
    pending: done.pending.length,
  };
}

async function list(job: EngineJob, folder: string | undefined): Promise<EngineResult<'list'>> {
  let path = folder;
  if (path === undefined) {
    const handle = await connect(await backupLogin(job));
    try {
      path = (await placeFrom(handle)).path;
    } finally {
      await handle.close();
    }
  }
  await reachable(path);
  return { backups: await listBackups(path, await readLock(job.paths)) };
}

// ---------- one command ----------

/** One engine command, with its own arguments; the secret came on stdin. */
export type EngineRequest =
  | { command: 'run'; reason: BackupKind }
  | { command: 'test' }
  | { command: 'relock' }
  | { command: 'list'; place?: string }
  | { command: 'stage-restore'; file: string; secret: EngineSecret };

export type EngineOutcome =
  | { ok: true; command: EngineCommand; result: unknown; details: string[] }
  | {
      ok: false;
      command: EngineCommand;
      code: EngineErrorCode;
      message: string;
      details: string[];
    };

function dispatch(request: EngineRequest, job: EngineJob): Promise<unknown> {
  switch (request.command) {
    case 'run':
      return runBackup(job, request.reason);
    case 'test':
      return testNewest(job);
    case 'relock':
      return relock(job);
    case 'list':
      return list(job, request.place);
    case 'stage-restore':
      return stageRestore(job, request.file, request.secret);
  }
}

/** Any failure as the engine's error: its own, E1's backup errors by code, the rest `internal`. */
function asEngineError(error: unknown, job: EngineJob): EngineError {
  if (error instanceof EngineError) return error;
  if (job.signal.aborted) return new EngineError('internal', WORDS.stopped, [detailOf(error)]);
  if (error instanceof BackupError) {
    return new EngineError(error.code, MESSAGES[error.code], [`${error.code}: ${error.detail}`]);
  }
  return new EngineError('internal', MESSAGES.internal, [detailOf(error)]);
}

/** Records a failed `run`, `test` or `relock` in the state file. */
async function recordFailure(
  request: EngineRequest,
  failure: EngineError,
  job: EngineJob,
): Promise<void> {
  const at = job.now().toISOString();
  const { code, message } = failure;
  if (request.command === 'run') {
    await updateEngineState(job.paths.state, (state) => ({
      ...state,
      lastBackup: {
        at,
        outcome: 'failed',
        kind: request.reason,
        file: null,
        bytes: null,
        code,
        message,
      },
    }));
  } else if (request.command === 'test') {
    await updateEngineState(job.paths.state, (state) => ({
      ...state,
      lastTest: { at, outcome: 'failed', backupId: job.testing, code, message },
    }));
  } else if (request.command === 'relock') {
    await updateEngineState(job.paths.state, (state) => ({
      ...state,
      relock: { at, outcome: 'failed', pending: state.relock?.pending ?? 0 },
    }));
  }
}

/**
 * `text` with every secret the job knows of blanked out: each is remembered for the log guard
 * (a backup password in each of its forms: a line may hold it as typed, normalized or grouped),
 * which replaces it, and one too short to remember (a typed word) is blanked here. The job's
 * pools remembered their passwords as they opened (`openPgDb`).
 */
function blank(text: string, job: EngineJob): string {
  for (const secret of job.secrets) rememberForms(secret);
  let out = redactSecrets(text);
  for (const secret of job.secrets) {
    if (secret.length >= 4) out = out.split(secret).join('***');
  }
  return out;
}

/**
 * Runs one command under the engine lock: a live holder is `busy`, and nothing is recorded. A
 * failed `run`, `test` or `relock` is recorded in the state file; every answer's details are
 * blanked of any secret the command held.
 */
export async function runEngine(
  request: EngineRequest,
  ctx: EngineContext,
): Promise<EngineOutcome> {
  const { command } = request;
  const job = makeJob(ctx);
  if (request.command === 'stage-restore') {
    const { secret } = request;
    if (secret.method === 'sheet') job.secrets.push(...secret.words.map((word) => word.trim()));
    if (secret.method === 'password') job.secrets.push(secret.password);
  }
  const fail = (failure: EngineError): EngineOutcome => ({
    ok: false,
    command,
    code: failure.code,
    message: failure.message,
    details: [...failure.details, ...job.details].map((line) => blank(line, job)),
  });
  if (job.signal.aborted) return fail(new EngineError('internal', WORDS.stopped));

  let held;
  try {
    held = await takeEngineLock(job.paths.engineLock);
  } catch (error) {
    if (error instanceof EngineBusyError) {
      return fail(
        new EngineError('busy', MESSAGES.busy, [
          `engine.lock is held by ${error.holder === null ? 'another command' : `pid ${String(error.holder)}`}`,
        ]),
      );
    }
    return fail(
      new EngineError('internal', MESSAGES.internal, [`engine.lock: ${detailOf(error)}`]),
    );
  }
  try {
    const result = await dispatch(request, job);
    return { ok: true, command, result, details: job.details.map((line) => blank(line, job)) };
  } catch (error) {
    const failure = asEngineError(error, job);
    try {
      await recordFailure(request, failure, job);
    } catch (recording) {
      job.details.push(`state.json: ${detailOf(recording)}`);
    }
    return fail(failure);
  } finally {
    await held.release();
  }
}

// ---------- the command line ----------

export const USAGE =
  'usage: backup.js <run --reason daily|manual|update | test | relock | list [--place <folder>] | ' +
  'stage-restore --file <path>> --data-dir <dir> [--parent-pid <pid>] [--pg-bin <folder>]';

/** The most stdin a secret may take. */
const MAX_STDIN_BYTES = 64 * 1024;

export interface CliIo {
  env: NodeJS.ProcessEnv;
  /** All of stdin, as text; rejects past `MAX_STDIN_BYTES`. */
  readStdin(): Promise<string>;
  out(line: string): void;
  err(line: string): void;
}

/** Reads `stream` to its end as UTF-8, refusing more than `max` bytes. */
export async function readAll(
  stream: NodeJS.ReadableStream,
  max = MAX_STDIN_BYTES,
): Promise<string> {
  const parts: Buffer[] = [];
  let total = 0;
  for await (const part of stream) {
    const bytes = typeof part === 'string' ? Buffer.from(part) : part;
    total += bytes.length;
    if (total > max) throw new Error('stdin is too long');
    parts.push(bytes);
  }
  return Buffer.concat(parts).toString('utf8');
}

function absolute(path: string): boolean {
  return process.platform === 'win32'
    ? win32.isAbsolute(path) && /^([A-Za-z]:|\\\\)/.test(path)
    : isAbsolute(path);
}

interface Parsed {
  request: EngineRequest | null;
  dataDir: string | null;
  parentPid: number | null;
  pgBin: string | undefined;
  problem: string | null;
}

/** The command's flags; `problem` says what was wrong with them. */
async function parseCommand(command: EngineCommand, rest: string[], io: CliIo): Promise<Parsed> {
  const parsed: Parsed = {
    request: null,
    dataDir: null,
    parentPid: null,
    pgBin: undefined,
    problem: null,
  };
  let values: Record<string, string | undefined>;
  try {
    values = parseArgs({
      args: rest,
      strict: true,
      allowPositionals: false,
      options: {
        'data-dir': { type: 'string' },
        'parent-pid': { type: 'string' },
        'pg-bin': { type: 'string' },
        reason: { type: 'string' },
        place: { type: 'string' },
        file: { type: 'string' },
      },
    }).values;
  } catch (error) {
    parsed.problem = detailOf(error);
    return parsed;
  }
  const dataDir = values['data-dir'];
  if (dataDir === undefined || !absolute(dataDir)) {
    parsed.problem = '--data-dir must be an absolute folder';
    return parsed;
  }
  parsed.dataDir = dataDir;
  if (values['parent-pid'] !== undefined) {
    const pid = Number(values['parent-pid']);
    if (!/^\d{1,10}$/.test(values['parent-pid']) || pid <= 0) {
      parsed.problem = '--parent-pid must be a process id';
      return parsed;
    }
    parsed.parentPid = pid;
  }
  if (values['pg-bin'] !== undefined) {
    if (!absolute(values['pg-bin'])) {
      parsed.problem = '--pg-bin must be an absolute folder';
      return parsed;
    }
    parsed.pgBin = values['pg-bin'];
  }
  const allowed: Record<EngineCommand, string[]> = {
    run: ['reason'],
    test: [],
    relock: [],
    list: ['place'],
    'stage-restore': ['file'],
  };
  const extra = ['reason', 'place', 'file'].filter(
    (flag) => values[flag] !== undefined && !allowed[command].includes(flag),
  );
  if (extra.length > 0) {
    parsed.problem = `${command} takes no --${extra.join(', --')}`;
    return parsed;
  }
  switch (command) {
    case 'run': {
      const reason = BACKUP_KINDS.find((kind) => kind === values.reason);
      if (reason === undefined) parsed.problem = '--reason must be daily, manual or update';
      else parsed.request = { command, reason };
      break;
    }
    case 'test':
    case 'relock':
      parsed.request = { command };
      break;
    case 'list': {
      const place = values.place;
      if (place !== undefined && !absolute(place))
        parsed.problem = '--place must be an absolute folder';
      else parsed.request = place === undefined ? { command } : { command, place };
      break;
    }
    case 'stage-restore': {
      const file = values.file;
      if (file === undefined || file === '') {
        parsed.problem = '--file is missing';
        break;
      }
      let secret: EngineSecret | null;
      try {
        const given = engineSecretSchema.safeParse(JSON.parse(await io.readStdin()));
        secret = given.success ? given.data : null;
      } catch {
        secret = null;
      }
      if (secret === null) parsed.problem = 'stdin did not hold the way to open the backup';
      else parsed.request = { command, file, secret };
      break;
    }
  }
  return parsed;
}

/** The engine's log beside its state: one line per command, then its details. */
const MAX_LOG_BYTES = 1024 * 1024;

async function appendLog(dataDir: string, lines: string[]): Promise<void> {
  const { backupDir, log } = enginePaths(dataDir);
  await stat(dataDir);
  await mkdir(backupDir, { recursive: true });
  try {
    if ((await stat(log)).size > MAX_LOG_BYTES) await rename(log, `${log}.1`);
  } catch {
    // No log yet.
  }
  await appendFile(log, `${lines.join('\n')}\n`);
}

/**
 * The command line: parses `argv`, runs the command, prints its progress and its one last JSON
 * line, writes `Details:` to stderr and the engine's log, and returns the exit code. Not a
 * command at all: the usage on stderr and exit 1, with no JSON line (no command to answer for).
 */
export async function runCli(argv: readonly string[], io: CliIo): Promise<number> {
  const [first, ...rest] = argv;
  const command = ENGINE_COMMANDS.find((known) => known === first);
  if (command === undefined) {
    io.err(USAGE);
    return 1;
  }
  const parsed = await parseCommand(command, rest, io);
  let outcome: EngineOutcome;
  let watch: ReturnType<typeof watchParent> | null = null;
  if (parsed.request === null || parsed.dataDir === null) {
    outcome = {
      ok: false,
      command,
      code: 'internal',
      message: WORDS.wrongWay,
      details: [parsed.problem ?? 'the command is incomplete'],
    };
  } else {
    if (parsed.parentPid !== null) watch = watchParent(parsed.parentPid);
    try {
      outcome = await runEngine(parsed.request, {
        dataDir: parsed.dataDir,
        env: io.env,
        ...(parsed.pgBin === undefined ? {} : { pgBin: parsed.pgBin }),
        ...(watch === null ? {} : { signal: watch.signal }),
        onPhase: (phase) => {
          io.out(JSON.stringify({ phase }));
        },
      });
    } finally {
      watch?.stop();
    }
  }

  const { details } = outcome;
  for (const detail of details) io.err(`Details: ${detail}`);
  if (parsed.dataDir !== null) {
    const head = `${new Date().toISOString()} ${command} ${outcome.ok ? 'ok' : outcome.code}`;
    await appendLog(parsed.dataDir, [head, ...details.map((detail) => `Details: ${detail}`)]).catch(
      () => undefined,
    );
  }
  io.out(
    JSON.stringify(
      outcome.ok
        ? { ok: true, command, result: outcome.result }
        : { ok: false, command, code: outcome.code, message: outcome.message },
    ),
  );
  return outcome.ok ? 0 : 1;
}
