import { spawn, type ChildProcess } from 'node:child_process';
import { isAbsolute, join, resolve, win32 } from 'node:path';
import { PassThrough, type Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { openPgDb, type PgHandle } from '../../db/pg/client';

/**
 * How the engine reaches Postgres (contract "The engine" › What it reads): as `rampart_backup`,
 * with its password from `key\backup-database-password`, on the port and database
 * `install.json` names; or, for tests and source runs, as `RAMPART_BACKUP_DATABASE_URL` says.
 * pg_dump and pg_restore come from `<app>\pgsql\bin` beside the engine's own app folder, or
 * `--pg-bin` / `RAMPART_PG_BIN`. Every tool runs by absolute path with an argument array and no
 * shell, and the password reaches it only through PGPASSWORD, never an argument or a line it
 * prints.
 */

/** The login and where it goes. The password is only ever held here, never printed. */
export interface PgLogin {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
  /** `sslmode` from an override URL, or null. */
  sslmode: string | null;
}

export const BACKUP_ROLE = 'rampart_backup';

/** A login as a URL, for postgres.js. Only in memory. */
export function loginUrl(login: PgLogin, database: string = login.database): string {
  const url = new URL('postgres://placeholder');
  url.hostname = login.host;
  url.port = String(login.port);
  url.username = login.user;
  url.password = login.password;
  url.pathname = `/${database}`;
  if (login.sslmode !== null) url.searchParams.set('sslmode', login.sslmode);
  return url.toString();
}

/** `RAMPART_BACKUP_DATABASE_URL` read as a login; null when it isn't a postgres URL with one. */
export function loginFromUrl(text: string): PgLogin | null {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') return null;
  const database = decodeURIComponent(url.pathname.replace(/^\//, ''));
  if (url.username === '' || database === '' || url.hostname === '') return null;
  return {
    host: url.hostname.replace(/^\[|\]$/g, ''),
    port: url.port === '' ? 5432 : Number(url.port),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database,
    sslmode: url.searchParams.get('sslmode'),
  };
}

/**
 * A pool on `database` (the login's own by default), with no statement or idle-in-transaction
 * limit: the backup's snapshot stays open while pg_dump reads it, for as long as that takes.
 */
export function openPool(login: PgLogin, database?: string): PgHandle {
  return openPgDb(loginUrl(login, database), {
    max: 1,
    connectTimeoutSeconds: 10,
    statementTimeoutMs: 0,
    idleInTransactionTimeoutMs: 0,
  });
}

/** `<app>` for an engine at `<app>\app\api\dist\backup.js`. */
function appDirOf(script: string): string {
  return resolve(script, '..', '..', '..', '..');
}

/** Where pg_dump and pg_restore are: `--pg-bin`, else `RAMPART_PG_BIN`, else the app's own. */
export function pgBinDir(options: { pgBin?: string; env: NodeJS.ProcessEnv }): string {
  const given = options.pgBin ?? options.env.RAMPART_PG_BIN;
  if (given !== undefined && given !== '') return given;
  const script = fileURLToPath(import.meta.url);
  return join(appDirOf(script), 'pgsql', 'bin');
}

/** A tool's absolute path; a relative folder is refused (it would be looked up on PATH). */
export function pgTool(bin: string, name: 'pg_dump' | 'pg_restore'): string {
  const absolute = process.platform === 'win32' ? win32.isAbsolute(bin) : isAbsolute(bin);
  if (!absolute) throw new Error(`The Postgres tools folder ${bin} is not an absolute path`);
  return join(bin, process.platform === 'win32' ? `${name}.exe` : name);
}

/**
 * A tool's environment: Windows' own folders and the temp folder, the password, and nothing else
 * (no PG* setting of the caller's can redirect it).
 */
export function toolEnv(login: PgLogin, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { PGPASSWORD: login.password, PGCONNECT_TIMEOUT: '10' };
  if (login.sslmode !== null) out.PGSSLMODE = login.sslmode;
  for (const key of ['SystemRoot', 'TEMP', 'TMP'] as const) {
    const value = env[key];
    if (value !== undefined) out[key] = value;
  }
  if (out.SystemRoot !== undefined) out.PATH = win32.join(out.SystemRoot, 'System32');
  return out;
}

/** The connection arguments; the password is never one of them. */
export function loginArgs(login: PgLogin, database: string): string[] {
  return ['-h', login.host, '-p', String(login.port), '-U', login.user, '-d', database, '-w'];
}

/** A tool's run: the child, its output, and how it ended. */
export interface ToolRun {
  child: ChildProcess;
  /**
   * What it writes to stdout, held from the start: read this, never `child.stdout`. Node throws
   * away a child's unread output when it exits, so a small dump that finished before its reader
   * started was lost. A caller that won't read it all destroys it (or `resume()`s it to drop it),
   * so the run can close.
   */
  stdout: Readable;
  /** Its exit code (null when killed), and its last error lines, made safe to log. */
  exited: Promise<{ code: number | null; said: string[] }>;
}

/** The longest stderr kept for the log. */
const MAX_STDERR = 64 * 1024;

/**
 * What a tool said on stderr, safe for the engine's log: its error lines only, each with any
 * quoted text taken out (pg_restore quotes the values it couldn't load), at most 300 characters.
 */
export function safeToolLines(stderr: string): string[] {
  return stderr
    .split(/\r?\n/)
    .filter((line) => /^(pg_dump|pg_restore): error: /i.test(line))
    .map((line) =>
      line
        .replace(/"(?:[^"\\]|\\.)*"/g, '"…"')
        .replace(/'(?:[^'\\]|\\.)*'/g, "'…'")
        .slice(0, 300),
    )
    .slice(-5);
}

/**
 * Starts `file` with `args`: no shell, no window, stdout and stdin as piped. `signal` kills it.
 */
export function startTool(
  file: string,
  args: readonly string[],
  options: { env: NodeJS.ProcessEnv; stdin: boolean; signal?: AbortSignal },
): ToolRun {
  const child = spawn(file, [...args], {
    shell: false,
    windowsHide: true,
    env: options.env,
    stdio: [options.stdin ? 'pipe' : 'ignore', 'pipe', 'pipe'],
  });
  // Read at once, into a stream that keeps what it is given until its reader comes.
  const stdout = new PassThrough();
  if (child.stdout === null) stdout.end();
  else child.stdout.pipe(stdout);
  // A reader that gives up lets the pipe go too, so the child's own close still comes.
  stdout.once('close', () => child.stdout?.destroy());
  let stderr = '';
  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (chunk: string) => {
    stderr = (stderr + chunk).slice(-MAX_STDERR);
  });
  const kill = () => {
    child.kill();
  };
  options.signal?.addEventListener('abort', kill, { once: true });
  const exited = new Promise<{ code: number | null; said: string[] }>((done) => {
    let settled = false;
    let startError: string | null = null;
    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      options.signal?.removeEventListener('abort', kill);
      const said = safeToolLines(stderr);
      done({ code, said: startError === null ? said : [startError, ...said] });
    };
    child.once('error', (error: NodeJS.ErrnoException) => {
      startError = `${file} could not start (${error.code ?? 'unknown'})`;
      finish(null);
    });
    child.once('close', (code) => {
      finish(code);
    });
  });
  return { child, stdout, exited };
}
