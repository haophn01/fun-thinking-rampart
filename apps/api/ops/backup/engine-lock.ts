import { mkdir, open, readFile, rm, stat } from 'node:fs/promises';
import { dirname } from 'node:path';

/**
 * One engine command at a time (contract "The engine" › One at a time): `<dataDir>\backup\
 * engine.lock`, made with `wx` and holding the holder's pid and start time. A live holder means
 * `busy`; a dead one's lock is taken over. And `--parent-pid`: a command whose parent (the app,
 * or Setup's update step) is gone stops within 5 s.
 */

/** A lock older than this is taken over even if its pid is alive: the pid was reused. The
 * longest command (`run`) is stopped by its runner at 6 h. */
export const LOCK_STALE_MS = 7 * 3_600_000;
/** A lock that can't be read (its holder died between making and writing it) is left this long. */
const UNREADABLE_GRACE_MS = 10_000;
/** How often the parent is looked for. */
export const PARENT_POLL_MS = 1000;

export class EngineBusyError extends Error {
  constructor(readonly holder: number | null) {
    super('Another engine command is running');
    this.name = 'EngineBusyError';
  }
}

/** Whether a process with `pid` is running: one we may not signal is running too. */
export function processAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export interface EngineLockOptions {
  pid?: number;
  now?: () => Date;
  alive?: (pid: number) => boolean;
}

export interface EngineLock {
  /** Removes the lock; a second call does nothing. */
  release(): Promise<void>;
}

interface Holder {
  pid: number;
  startedAt: string;
}

function readHolder(text: string): Holder | null {
  try {
    const parsed = JSON.parse(text) as Partial<Holder>;
    return typeof parsed.pid === 'number' && typeof parsed.startedAt === 'string'
      ? { pid: parsed.pid, startedAt: parsed.startedAt }
      : null;
  } catch {
    return null;
  }
}

/** Whether the lock at `path` may be taken over, and who holds it. */
async function staleLock(
  path: string,
  now: Date,
  alive: (pid: number) => boolean,
): Promise<{ stale: boolean; pid: number | null }> {
  let text: string;
  let modified: Date;
  try {
    [text, modified] = await Promise.all([
      readFile(path, 'utf8'),
      stat(path).then(({ mtime }) => mtime),
    ]);
  } catch (error) {
    // Gone between the two looks: free.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { stale: true, pid: null };
    throw error;
  }
  const holder = readHolder(text);
  if (holder === null) {
    return { stale: now.getTime() - modified.getTime() > UNREADABLE_GRACE_MS, pid: null };
  }
  const started = Date.parse(holder.startedAt);
  const tooOld = Number.isFinite(started) && now.getTime() - started > LOCK_STALE_MS;
  return { stale: tooOld || !alive(holder.pid), pid: holder.pid };
}

/**
 * Takes `path` for this process, or throws `EngineBusyError` while a live process holds it. A
 * lock whose holder has exited (or that is older than `LOCK_STALE_MS`) is taken over.
 */
export async function takeEngineLock(
  path: string,
  options: EngineLockOptions = {},
): Promise<EngineLock> {
  const pid = options.pid ?? process.pid;
  const now = options.now ?? (() => new Date());
  const alive = options.alive ?? processAlive;
  await mkdir(dirname(path), { recursive: true });
  for (let attempt = 0; ; attempt++) {
    try {
      const handle = await open(path, 'wx');
      try {
        await handle.write(JSON.stringify({ pid, startedAt: now().toISOString() }));
        await handle.sync();
      } finally {
        await handle.close();
      }
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const { stale, pid: holder } = await staleLock(path, now(), alive);
      if (!stale || attempt >= 2) throw new EngineBusyError(holder);
      await rm(path, { force: true });
    }
  }
  let released = false;
  return {
    release: async () => {
      if (released) return;
      released = true;
      await rm(path, { force: true });
    },
  };
}

export interface ParentWatch {
  /** Aborted once the parent is gone. */
  signal: AbortSignal;
  stop(): void;
}

/**
 * Watches the process `pid` (the engine's parent): the signal aborts as soon as it is gone, at
 * once if it already is, and otherwise within `PARENT_POLL_MS`. The timer never keeps the
 * engine running on its own.
 */
export function watchParent(
  pid: number,
  options: { alive?: (pid: number) => boolean; intervalMs?: number } = {},
): ParentWatch {
  const alive = options.alive ?? processAlive;
  const controller = new AbortController();
  const check = () => {
    if (!alive(pid)) {
      controller.abort(new Error(`The engine's parent (${String(pid)}) is gone`));
      clearInterval(timer);
    }
  };
  const timer = setInterval(check, options.intervalMs ?? PARENT_POLL_MS);
  timer.unref();
  check();
  return {
    signal: controller.signal,
    stop: () => {
      clearInterval(timer);
    },
  };
}
