import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { dirname, join, win32 } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';
import {
  UPDATE_FEED_URL,
  engineProgressSchema,
  engineResultLineSchema,
  engineResultSchemas,
  type BackupKind,
  type EngineCommand,
  type EngineErrorCode,
  type EngineProgress,
  type EngineResult,
  type EngineSecret,
  type UpdateCheckState,
} from '../contract';

// What the ops api runs outside itself (contract "The engine" › The app's runner, "The staged
// restore and the restore task", "Check for updates"): the backup engine as a child process, the
// Windows task that applies a staged restore, and the one outbound request, the update feed.
// `buildApp` takes them as `deps.ops`; the harness gives fakes that record their calls.

// ---------- the backup engine ----------

/** How long each command may run before the child is killed and the answer is `internal`. */
export const ENGINE_LIMITS_MS: Readonly<Record<EngineCommand, number>> = {
  run: 6 * 3_600_000,
  test: 2 * 3_600_000,
  'stage-restore': 2 * 3_600_000,
  relock: 5 * 60_000,
  list: 60_000,
};

/** The longest stdout line read before the child is killed: a `list` of a big folder fits. */
export const ENGINE_MAX_LINE_BYTES = 4 * 1024 * 1024;

/** One engine command, with its own arguments. The secret goes only to stdin. */
export type EngineRequest =
  | { command: 'run'; reason: BackupKind }
  | { command: 'test' }
  | { command: 'relock' }
  | { command: 'list'; place?: string }
  | { command: 'stage-restore'; file: string; secret: EngineSecret };

/** The engine's answer to one command: its result, or a code and plain words for the shop. */
export type EngineAnswer<C extends EngineCommand = EngineCommand> =
  | { ok: true; command: C; result: EngineResult<C> }
  | { ok: false; command: C; code: EngineErrorCode; message: string };

export interface EngineRunOptions {
  /** Each progress line the engine prints before its last (`{"phase":"unlocked"}`). */
  onLine?: (progress: EngineProgress) => void;
}

export interface EngineRunner {
  /** Runs one command; a second while one runs is `busy` and starts nothing. Never rejects. */
  run<R extends EngineRequest>(
    request: R,
    options?: EngineRunOptions,
  ): Promise<EngineAnswer<R['command']>>;
  /** The command running now, or null. */
  running(): EngineCommand | null;
}

/** `child_process.spawn`'s shape, as the runner calls it; tests record the call. */
export type SpawnFn = (
  file: string,
  args: readonly string[],
  options: SpawnOptions,
) => ChildProcess;

export interface EngineRunnerOptions {
  /** The data folder (`--data-dir`); null outside an installed Rampart: every command is `not_set_up`. */
  dataDir: string | null;
  /** The engine's entry; `backup.js` beside the running `server.js` when omitted. */
  script?: string;
  /** Where the child's environment is picked from (`engineEnv`); `process.env` when omitted. */
  env?: NodeJS.ProcessEnv;
  spawn?: SpawnFn;
  /** Overrides of `ENGINE_LIMITS_MS`, for tests. */
  limitsMs?: Partial<Record<EngineCommand, number>>;
  /** Overrides `ENGINE_MAX_LINE_BYTES`, for tests. */
  maxLineBytes?: number;
}

/** `backup.js` beside this file: in the package, `server.js`'s folder (`dist`). */
const BESIDE_SERVER = join(dirname(fileURLToPath(import.meta.url)), 'backup.js');

/** The variables the engine may see, besides PATH. */
const PASSED_ENV = [
  'SystemRoot',
  'TEMP',
  'TMP',
  'RAMPART_PG_BIN',
  'RAMPART_BACKUP_DATABASE_URL',
] as const;

/**
 * The engine's environment: `SystemRoot`, `TEMP`, `TMP`, the two overrides when set, and `PATH`
 * as System32 only. Nothing else, so no secret of the app's (its database URL, its key) and no
 * `NODE_OPTIONS` reaches it. With no `SystemRoot` (not Windows) there is no PATH.
 */
export function engineEnv(source: NodeJS.ProcessEnv): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of PASSED_ENV) {
    const value = source[name];
    if (value !== undefined && value !== '') env[name] = value;
  }
  if (env.SystemRoot !== undefined) env.PATH = win32.join(env.SystemRoot, 'System32');
  return env;
}

/** A value the engine takes after a flag: never empty, a flag itself, or holding a control character. */
// eslint-disable-next-line no-control-regex
const UNSAFE_VALUE = /^$|^-|[\u0000-\u001f\u007f]/;

/** The command's own arguments, or null when one of its values can't be passed safely. */
function commandArgs(request: EngineRequest): string[] | null {
  const pairs: [string, string][] = [];
  if (request.command === 'run') pairs.push(['--reason', request.reason]);
  if (request.command === 'list' && request.place !== undefined) {
    pairs.push(['--place', request.place]);
  }
  if (request.command === 'stage-restore') pairs.push(['--file', request.file]);
  if (pairs.some(([, value]) => UNSAFE_VALUE.test(value))) return null;
  return pairs.flat();
}

const MESSAGES = {
  notInstalled: 'Backups work only on Rampart installed by Setup.',
  busy: 'Rampart is already working on a backup. Try again when it’s done.',
  badValue: 'That backup or folder name can’t be used.',
  noStart: 'The backup task couldn’t start.',
  noAnswer: 'The backup task stopped without saying how it went.',
  tooLong: (ms: number) =>
    `The backup task took longer than ${ms >= 3_600_000 ? `${String(ms / 3_600_000)} hours` : `${String(Math.round(ms / 1000))} seconds`} and was stopped.`,
};

/** A refusal for `command`. */
const refusal = <C extends EngineCommand>(
  command: C,
  code: EngineErrorCode,
  message: string,
): EngineAnswer<C> => ({ ok: false, command, code, message });

/**
 * Reads the engine's last line (`line`) as its answer to `command`, given how it exited. Anything
 * that isn't the contract's answer, or disagrees with the exit code, is `internal`.
 */
function answerFrom(
  command: EngineCommand,
  line: string | null,
  exitCode: number | null,
): EngineAnswer {
  const internal = refusal(command, 'internal', MESSAGES.noAnswer);
  if (line === null) return internal;
  let json: unknown;
  try {
    json = JSON.parse(line);
  } catch {
    return internal;
  }
  const parsed = engineResultLineSchema.safeParse(json);
  if (!parsed.success || parsed.data.command !== command) return internal;
  if (!parsed.data.ok) {
    return exitCode === 1 ? refusal(command, parsed.data.code, parsed.data.message) : internal;
  }
  if (exitCode !== 0) return internal;
  const result = engineResultSchemas[command].safeParse(parsed.data.result);
  if (!result.success) return internal;
  return { ok: true, command, result: result.data };
}

/**
 * The app's runner for the backup engine: `node backup.js <command> --data-dir <dir>
 * --parent-pid <pid> [args]` by `process.execPath`, with an argument array, no shell, the
 * contract's environment and the secret on stdin. One command at a time.
 */
export function createEngineRunner(options: EngineRunnerOptions): EngineRunner {
  const {
    dataDir,
    script = BESIDE_SERVER,
    env = process.env,
    spawn = nodeSpawn,
    maxLineBytes = ENGINE_MAX_LINE_BYTES,
  } = options;
  const limits = { ...ENGINE_LIMITS_MS, ...options.limitsMs };
  let current: EngineCommand | null = null;

  function start(
    request: EngineRequest,
    args: string[],
    onLine: EngineRunOptions['onLine'],
  ): Promise<EngineAnswer> {
    const { command } = request;
    return new Promise((resolve) => {
      let child: ChildProcess;
      try {
        child = spawn(process.execPath, args, {
          shell: false,
          windowsHide: true,
          env: engineEnv(env),
          stdio: ['pipe', 'pipe', 'ignore'],
        });
      } catch {
        resolve(refusal(command, 'internal', MESSAGES.noStart));
        return;
      }

      let stopped: string | null = null;
      let settled = false;
      const finish = (answer: EngineAnswer) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(answer);
      };
      const stop = (why: string) => {
        if (stopped !== null) return;
        stopped = why;
        child.kill();
      };
      const timer = setTimeout(() => {
        stop(MESSAGES.tooLong(limits[command]));
      }, limits[command]);

      // Each progress line goes to onLine as soon as it is printed (a restore answers at
      // `unlocked`, long before the engine ends); the last line is the answer.
      const decoder = new StringDecoder('utf8');
      let partial = '';
      let last: string | null = null;
      const progress = (line: string) => {
        let json: unknown;
        try {
          json = JSON.parse(line);
        } catch {
          return; // Not a progress line: only the last line has to be JSON.
        }
        if (typeof json !== 'object' || json === null || 'ok' in json) return;
        const parsed = engineProgressSchema.safeParse(json);
        if (!parsed.success) return;
        try {
          onLine?.(parsed.data);
        } catch {
          // The listener's own failure never stops the engine or its answer.
        }
      };
      const take = (line: string) => {
        const text = line.endsWith('\r') ? line.slice(0, -1) : line;
        if (text.trim() === '') return;
        last = text;
        progress(text);
      };
      child.stdout?.on('data', (chunk: Buffer) => {
        if (stopped !== null) return;
        const lines = (partial + decoder.write(chunk)).split('\n');
        partial = lines.pop() ?? '';
        for (const line of lines) take(line);
        if (Buffer.byteLength(partial) > maxLineBytes) stop(MESSAGES.noAnswer);
      });

      child.on('error', () => {
        finish(refusal(command, 'internal', MESSAGES.noStart));
      });
      child.on('close', (exitCode) => {
        if (stopped !== null) {
          finish(refusal(command, 'internal', stopped));
          return;
        }
        take(partial + decoder.end());
        finish(answerFrom(command, last, exitCode));
      });

      // The secret, as one JSON line, and then end of input; nothing at all without one.
      child.stdin?.on('error', () => {
        // The engine ended without reading it: its answer (or its silence) says why.
      });
      child.stdin?.end(
        request.command === 'stage-restore' ? `${JSON.stringify(request.secret)}\n` : undefined,
      );
    });
  }

  /** Runs `request` unless one is running or it can't be passed safely. */
  async function runOne(request: EngineRequest, onLine: EngineRunOptions['onLine']) {
    const { command } = request;
    if (current !== null) return refusal(command, 'busy', MESSAGES.busy);
    const own = commandArgs(request);
    if (own === null) return refusal(command, 'internal', MESSAGES.badValue);
    if (dataDir === null) return refusal(command, 'not_set_up', MESSAGES.notInstalled);
    current = command;
    try {
      const args = [script, command, '--data-dir', dataDir, '--parent-pid', String(process.pid)];
      return await start(request, [...args, ...own], onLine);
    } finally {
      current = null;
    }
  }

  return {
    running: () => current,
    async run<R extends EngineRequest>(request: R, runOptions: EngineRunOptions = {}) {
      // The answer is checked against `request.command`'s own result schema.
      return (await runOne(request, runOptions.onLine)) as EngineAnswer<R['command']>;
    },
  };
}

// ---------- running one fixed program ----------

export interface RunFileOptions {
  /** Past this the program is killed, and its exit code is null. */
  timeoutMs: number;
}

/**
 * Runs `file` (an absolute path) with `args`: no shell, no window, no input or output kept.
 * Resolves with its exit code (null when it was killed at the limit); rejects when it can't start.
 */
export function runFile(
  file: string,
  args: readonly string[],
  { timeoutMs }: RunFileOptions,
): Promise<{ exitCode: number | null }> {
  return new Promise((resolve, reject) => {
    const child = nodeSpawn(file, args, { shell: false, windowsHide: true, stdio: 'ignore' });
    let killed = false;
    const timer = setTimeout(() => {
      killed = true;
      child.kill();
    }, timeoutMs);
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (exitCode) => {
      clearTimeout(timer);
      resolve({ exitCode: killed ? null : exitCode });
    });
  });
}

// ---------- the restore task ----------

/** The Windows task that applies a staged restore (R1's `tasks.ts` registers it). */
export const RESTORE_TASK_NAME = '\\Rampart\\Rampart restore';

/** How long `schtasks /run` may take to start the task. */
export const RESTORE_TASK_START_MS = 30_000;

export type RestoreTaskStart =
  { ok: true } | { ok: false; code: 'restore_task_failed'; message: string };

export interface RestoreTask {
  /** Starts the restore task (it runs on as SYSTEM). Never rejects. */
  start(): Promise<RestoreTaskStart>;
}

export interface RestoreTaskOptions {
  /** `%SystemRoot%`; undefined off Windows, where there is no task to start. */
  systemRoot: string | undefined;
  run?: (
    file: string,
    args: readonly string[],
    options: RunFileOptions,
  ) => Promise<{ exitCode: number | null }>;
}

const TASK_FAILED = 'Rampart couldn’t start the restore. Nothing was changed.';

/** Starts the restore task by its fixed name, with System32's `schtasks.exe` by absolute path. */
export function createRestoreTask({ systemRoot, run = runFile }: RestoreTaskOptions): RestoreTask {
  const failed: RestoreTaskStart = { ok: false, code: 'restore_task_failed', message: TASK_FAILED };
  return {
    async start() {
      if (systemRoot === undefined || systemRoot === '') return failed;
      const schtasks = win32.join(systemRoot, 'System32', 'schtasks.exe');
      try {
        const { exitCode } = await run(schtasks, ['/run', '/tn', RESTORE_TASK_NAME], {
          timeoutMs: RESTORE_TASK_START_MS,
        });
        return exitCode === 0 ? { ok: true } : failed;
      } catch {
        return failed;
      }
    },
  };
}

// ---------- Check for updates ----------

/** The feed's limits: 10 s for the whole request, 1 MiB of body. */
export const UPDATE_FEED_TIMEOUT_MS = 10_000;
export const UPDATE_FEED_MAX_BYTES = 1024 * 1024;

/** A release tag: `v1`, `1.2` or `v1.2.3`. */
const RELEASE_TAG = /^v?(\d+(?:\.\d+){0,2})$/;

/** What the feed found, for the installed version. */
export interface UpdateFeedAnswer {
  state: UpdateCheckState;
  latest: string | null;
  url: string | null;
}

export interface UpdateFeed {
  /** Asks the feed once, comparing its latest release with `installed`. Never rejects. */
  check(installed: string | null): Promise<UpdateFeedAnswer>;
}

export interface UpdateFeedOptions {
  /** The feed (`UPDATE_FEED_URL`); null or anything but https answers `unavailable`. */
  url: string | null;
  fetch?: typeof globalThis.fetch;
  timeoutMs?: number;
  maxBytes?: number;
}

const UNAVAILABLE: UpdateFeedAnswer = { state: 'unavailable', latest: null, url: null };
const OFFLINE: UpdateFeedAnswer = { state: 'offline', latest: null, url: null };

/** A version's numbers, or null when it isn't one; missing parts count as 0. */
function versionParts(text: string): number[] | null {
  const match = RELEASE_TAG.exec(text);
  if (match?.[1] === undefined) return null;
  const parts = match[1].split('.').map(Number);
  while (parts.length < 3) parts.push(0);
  return parts;
}

/** Whether `latest` is newer than `installed`. */
function isNewer(latest: number[], installed: number[]): boolean {
  for (let i = 0; i < 3; i += 1) {
    const a = latest[i] ?? 0;
    const b = installed[i] ?? 0;
    if (a !== b) return a > b;
  }
  return false;
}

/** An https address, or null. */
function httpsOnly(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    return new URL(value).protocol === 'https:' ? value : null;
  } catch {
    return null;
  }
}

/** Reads at most `maxBytes` of `response`'s body as text, or null past it. */
async function boundedText(response: Response, maxBytes: number): Promise<string | null> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel();
    return null;
  }
  if (response.body === null) return '';
  const chunks: Uint8Array[] = [];
  let total = 0;
  // Leaving the loop early cancels the stream, so the rest is never read.
  for await (const chunk of response.body as AsyncIterable<Uint8Array>) {
    total += chunk.byteLength;
    if (total > maxBytes) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * The update check: one GET of the feed, only when called. https only, 10 s, at most 1 MiB,
 * redirects not followed, User-Agent `Rampart` and nothing about the shop sent. A network failure
 * or the limit is `offline`; any other problem is `unavailable`.
 */
export function createUpdateFeed({
  url,
  fetch = globalThis.fetch,
  timeoutMs = UPDATE_FEED_TIMEOUT_MS,
  maxBytes = UPDATE_FEED_MAX_BYTES,
}: UpdateFeedOptions): UpdateFeed {
  const feed = httpsOnly(url);
  return {
    async check(installed) {
      const installedParts = installed === null ? null : versionParts(installed);
      if (feed === null || installedParts === null) return UNAVAILABLE;
      const controller = new AbortController();
      const timer = setTimeout(() => {
        controller.abort();
      }, timeoutMs);
      let text: string | null;
      try {
        const response = await fetch(feed, {
          method: 'GET',
          redirect: 'manual',
          headers: { 'user-agent': 'Rampart', accept: 'application/vnd.github+json' },
          signal: controller.signal,
        });
        if (response.status !== 200) {
          await response.body?.cancel();
          return UNAVAILABLE;
        }
        text = await boundedText(response, maxBytes);
      } catch {
        return OFFLINE;
      } finally {
        clearTimeout(timer);
      }
      if (text === null) return UNAVAILABLE;
      let release: unknown;
      try {
        release = JSON.parse(text);
      } catch {
        return UNAVAILABLE;
      }
      const fields = (typeof release === 'object' && release !== null ? release : {}) as Record<
        string,
        unknown
      >;
      const tag = typeof fields.tag_name === 'string' ? fields.tag_name : '';
      const latestParts = versionParts(tag);
      if (latestParts === null) return UNAVAILABLE;
      return {
        state: isNewer(latestParts, installedParts) ? 'available' : 'up-to-date',
        latest: tag.replace(/^v/, ''),
        url: httpsOnly(fields.html_url),
      };
    },
  };
}

// ---------- all three, for buildApp ----------

/** What the ops api runs outside itself (`deps.ops`). */
export interface OpsRunners {
  engine: EngineRunner;
  restoreTask: RestoreTask;
  updateFeed: UpdateFeed;
  /** Whether the app runs the backup schedule itself (an installed Rampart; never in tests). */
  scheduler: boolean;
}

/** The real runners for an app on `dataDir` (null when not installed). Nothing runs until called. */
export function realOpsRunners(dataDir: string | null, installed: boolean): OpsRunners {
  return {
    engine: createEngineRunner({ dataDir }),
    restoreTask: createRestoreTask({ systemRoot: process.env.SystemRoot }),
    updateFeed: createUpdateFeed({ url: UPDATE_FEED_URL }),
    scheduler: installed,
  };
}
