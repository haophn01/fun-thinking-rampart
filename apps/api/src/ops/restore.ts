import { existsSync, rmSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { listBackups, type BackupListing } from '../../ops/backup/folder';
import { readLockFile, type BackupLock } from '../../ops/backup/lock-file';
import {
  BACKUP_PLACE_MAX_LENGTH,
  restoreResultFileSchema,
  type BackupDrive,
  type BackupPlaceRefusal,
  type EngineErrorCode,
  type EngineSecret,
  type RestoreStateResponse,
} from '../contract';
import { AppError } from '../errors';
import type { EngineRunner, RestoreTask } from './runners';
import { readDataFile, type StatusLog } from './status';

// Restore (contract "Ops api" › Restore, "The staged restore and the restore task"): listing the
// backups in a place, staging one through the engine with the secret on stdin, then handing it to
// the Windows task that swaps it in as SYSTEM. The api answers once the backup is unlocked; the
// rest goes on after the answer, and `GET /api/ops/restore/result` says where it is.

// ---------- the place ----------

/** A Windows device name as a path part (`CON`, `nul.txt`, `COM1`), which opens no file. */
const DEVICE_NAME = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\..*)?$/i;
/** Characters a Windows folder name can't hold (control characters, `<>:"|?*`). */
// eslint-disable-next-line no-control-regex
const BAD_CHARACTER = /[\u0000-\u001f<>:"|?*]/;

/**
 * Why `path` can't be a backup place to read from, or null when it can. On Windows (an installed
 * Rampart) it must be `X:\…` or `\\server\share\…`, at most `BACKUP_PLACE_MAX_LENGTH`
 * characters, with no `..`, no device name and no `\\?\` or `\\.\`. Elsewhere (a source run) any
 * absolute path without `..`.
 */
export function restorePlaceProblem(
  path: string,
  platform: NodeJS.Platform,
): Extract<BackupPlaceRefusal, 'invalid' | 'too_long'> | null {
  if (platform !== 'win32') {
    if (!isAbsolute(path) || path.split(/[\\/]/).includes('..')) return 'invalid';
    return path.length > BACKUP_PLACE_MAX_LENGTH ? 'too_long' : null;
  }
  let parts: string[];
  if (/^[A-Za-z]:\\/.test(path)) {
    parts = path.slice(3).split('\\');
  } else if (path.startsWith('\\\\')) {
    parts = path.slice(2).split('\\');
    const [server, share] = parts;
    // `\\?\` and `\\.\` name devices and raw paths, never a share.
    if (server === undefined || share === undefined || server === '' || share === '')
      return 'invalid';
    if (server === '?' || server === '.') return 'invalid';
  } else {
    return 'invalid';
  }
  for (const part of parts) {
    if (part === '..' || DEVICE_NAME.test(part) || BAD_CHARACTER.test(part)) return 'invalid';
  }
  return path.length > BACKUP_PLACE_MAX_LENGTH ? 'too_long' : null;
}

/** `path` as a place to read from, or 400 `backup_place_unusable` with its reason. */
export function checkedPlace(path: string, platform: NodeJS.Platform): string {
  const problem = restorePlaceProblem(path, platform);
  if (problem !== null) {
    throw new AppError(
      'backup_place_unusable',
      problem === 'too_long'
        ? 'That folder’s name is too long. Choose a folder with a shorter name.'
        : 'That isn’t a folder Rampart can read backups from. Choose a drive or a shared folder.',
      { details: { reason: problem } },
    );
  }
  return path;
}

/**
 * Whether `path` is on a drive in this computer or plugged into it: a lettered `X:\…` path whose
 * drive `drives` (this PC's drive list) reports as a USB drive or a disk. A shared folder
 * (`\\server\share`), a `\\?\` or `\\.\` path, a network drive and a letter the list doesn't
 * name are not. Off Windows the list is empty, so nothing is.
 */
export function onLocalDrive(path: string, drives: readonly BackupDrive[]): boolean {
  const letter = /^([A-Za-z]):\\/.exec(path)?.[1]?.toUpperCase();
  if (letter === undefined) return false;
  return drives.some(
    (drive) => drive.root === `${letter}:\\` && (drive.kind === 'usb' || drive.kind === 'disk'),
  );
}

export const LOCAL_DRIVES_ONLY =
  'Before the first admin exists, Rampart restores only from a drive in this computer or plugged into it.';

/**
 * `path` as a place to restore from before the first admin exists: 404 `restore_unavailable`
 * unless it is on one of this computer's own drives (`onLocalDrive`), then Windows' rules for a
 * folder (`checkedPlace`), since a lettered path is a Windows one. Nothing reads it first.
 */
export function checkedLocalPlace(path: string, drives: readonly BackupDrive[]): string {
  if (!onLocalDrive(path, drives)) throw new AppError('restore_unavailable', LOCAL_DRIVES_ONLY);
  return checkedPlace(path, 'win32');
}

/** The lock file under the data folder (this computer's keys), or null when there is none. */
export function lockFilePath(dataDir: string): string {
  return join(dataDir, 'key', 'backup-lock.json');
}

/**
 * The backups in `place`, newest first, read from their headers alone (E1's `listBackups`), with
 * whether this computer's keys open each. A lock file that can't be read lists them as not
 * opening here (logged); a folder that can't be read is 404 `backup_not_found`.
 */
export async function listPlace(
  dataDir: string,
  place: string,
  log: StatusLog,
): Promise<BackupListing[]> {
  let lock: BackupLock | null = null;
  try {
    lock = await readLockFile(lockFilePath(dataDir));
  } catch {
    log.warn({ file: 'backup-lock.json' }, 'backup lock file unreadable, listing without it');
  }
  try {
    return await listBackups(place, lock);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    log.warn({ reason: code ?? 'unknown' }, 'backup place unreadable');
    throw new AppError(
      'backup_not_found',
      code === 'EACCES' || code === 'EPERM'
        ? 'Rampart isn’t allowed to read that folder.'
        : 'Rampart can’t find that folder. Check the drive is plugged in, or the folder’s name.',
    );
  }
}

// ---------- the restore itself ----------

/** Where the engine stages a restore, and where the restore task writes its result. */
export const stagedFolder = (dataDir: string) => join(dataDir, 'restore', 'staged');
export const RESTORE_RESULT_FILE = ['restore', 'result.json'] as const;

const MESSAGES = {
  unlockFailed: 'Those words or that password don’t open this backup. Check them and try again.',
  newerVersion: 'This backup comes from a newer Rampart. Update Rampart first, then restore it.',
  busy: 'Rampart is already working on a backup or a restore. Try again when it’s done.',
  notFound: 'Rampart can’t find that backup. Check the drive is plugged in, and choose it again.',
  damaged: 'This backup is damaged, so Rampart can’t use it. Choose another backup.',
  notInstalled: 'Restoring works only on Rampart installed by Setup.',
  noAudit: 'Rampart couldn’t record the restore, so it stopped. Nothing was changed.',
  stagingFailed: 'Rampart couldn’t unpack the backup. Nothing was changed.',
} as const;

/** The api's answer to an engine refusal while staging. */
export function stagingRefusal(code: EngineErrorCode, message: string): AppError {
  switch (code) {
    case 'unlock_failed':
      return new AppError('restore_unlock_failed', MESSAGES.unlockFailed);
    case 'newer_version':
      return new AppError('restore_newer_version', MESSAGES.newerVersion);
    case 'busy':
      return new AppError('backup_busy', MESSAGES.busy);
    case 'not_found':
    case 'place_unreachable':
      return new AppError('backup_not_found', MESSAGES.notFound);
    case 'backup_damaged':
      return new AppError('backup_not_found', MESSAGES.damaged, { details: { reason: 'damaged' } });
    case 'not_set_up':
      return new AppError('restore_unavailable', MESSAGES.notInstalled);
    default:
      // The engine's own plain words: the shop sees them as they are.
      return new AppError('internal_error', message);
  }
}

/** One restore this app started, as far as it has gone. */
type Started =
  | { state: 'staging'; at: string }
  | { state: 'applying'; at: string }
  | { state: 'failed'; at: string; message: string };

export interface RestoreRunnerOptions {
  /** The data folder, or null outside an installed Rampart (every restore is refused). */
  dataDir: string | null;
  engine: EngineRunner;
  restoreTask: RestoreTask;
  now: () => Date;
  /** Where what happens after the answer is logged. */
  log: RestoreLog;
}

/** The two log calls a restore makes: a pino logger fits. */
export interface RestoreLog extends StatusLog {
  info(fields: Record<string, unknown>, message: string): void;
}

export interface RestoreRequestOf {
  /** The backup's file, its full path in the place. */
  file: string;
  secret: EngineSecret;
  /**
   * Records the restore (its audit event) once the backup is unlocked, before the answer. When
   * it throws, the restore stops: staging finishes, but nothing is handed over.
   */
  record: () => Promise<void>;
}

export interface RestoreRunner {
  /**
   * Stages one backup and hands it to the restore task. Resolves once the backup is unlocked (or
   * staged and handed over, if the engine never said `unlocked`); throws the contract's refusals.
   */
  start(request: RestoreRequestOf): Promise<void>;
  /** Where the last restore is, for `GET /api/ops/restore/result`. */
  state(log: StatusLog): RestoreStateResponse;
}

/** The restore of one app: one at a time, staged by the engine and applied by the task. */
export function createRestoreRunner(options: RestoreRunnerOptions): RestoreRunner {
  const { dataDir, engine, restoreTask, now, log } = options;
  let started: Started | null = null;

  /** Removes a staged restore that won't be applied. */
  function unstage(folder: string): void {
    try {
      rmSync(folder, { recursive: true, force: true });
    } catch (error) {
      log.warn(
        { reason: (error as NodeJS.ErrnoException).code ?? 'unknown' },
        'staged restore not removed',
      );
    }
  }

  function fail(folder: string, message: string): void {
    unstage(folder);
    started = { state: 'failed', at: now().toISOString(), message };
  }

  /** Starts the restore task for what is staged; on failure the staged files go. */
  async function handOver(folder: string): Promise<{ ok: true } | { ok: false; message: string }> {
    const answer = await restoreTask.start();
    if (answer.ok) {
      started = { state: 'applying', at: now().toISOString() };
      log.info({ phase: 'applying' }, 'restore handed to the restore task');
      return { ok: true };
    }
    fail(folder, answer.message);
    // Not `code`: the log guard hides every `code` (a TOTP code is one), and the IT helper needs it.
    log.warn({ taskCode: answer.code }, 'restore task did not start');
    return { ok: false, message: answer.message };
  }

  /** Whether a restore is staging, or staged and waiting for (or being applied by) the task. */
  function inProgress(folder: string): boolean {
    return started?.state === 'staging' || existsSync(folder);
  }

  return {
    async start({ file, secret, record }) {
      if (dataDir === null) throw new AppError('restore_unavailable', MESSAGES.notInstalled);
      const folder = stagedFolder(dataDir);
      if (inProgress(folder)) throw new AppError('backup_busy', MESSAGES.busy);

      let unlocked: () => void = () => undefined;
      const unlockedSaid = new Promise<'unlocked'>((resolve) => {
        unlocked = () => {
          resolve('unlocked');
        };
      });
      const staging = engine.run(
        { command: 'stage-restore', file, secret },
        {
          onLine: (progress) => {
            if (progress.phase === 'unlocked') unlocked();
          },
        },
      );
      const first = await Promise.race([unlockedSaid, staging]);

      if (first !== 'unlocked') {
        // The engine finished before saying it unlocked: a refusal, or (unusually) all staged.
        if (!first.ok) throw stagingRefusal(first.code, first.message);
        try {
          await record();
        } catch (error) {
          fail(folder, MESSAGES.noAudit);
          throw error;
        }
        const handed = await handOver(folder);
        if (!handed.ok) throw new AppError('restore_task_failed', handed.message);
        return;
      }

      started = { state: 'staging', at: now().toISOString() };
      try {
        await record();
      } catch (error) {
        started = { state: 'failed', at: now().toISOString(), message: MESSAGES.noAudit };
        // The answer is the record's own failure; staging is stopped below once it ends.
        void staging.then(() => {
          fail(folder, MESSAGES.noAudit);
        });
        throw error;
      }
      // The rest happens after the 202: the result route says how it went.
      void staging.then(async (answer) => {
        if (!answer.ok) {
          log.warn({ engineCode: answer.code }, 'restore staging failed after unlocking');
          fail(folder, answer.code === 'internal' ? MESSAGES.stagingFailed : answer.message);
          return;
        }
        await handOver(folder);
      });
    },

    state(stateLog) {
      if (dataDir === null) return { state: 'idle', at: null, message: null };
      if (started?.state === 'staging') return { state: 'staging', at: started.at, message: null };
      if (started?.state === 'failed') {
        return { state: 'failed', at: started.at, message: started.message };
      }
      const result = readDataFile(dataDir, RESTORE_RESULT_FILE, restoreResultFileSchema, stateLog);
      const applyingSince = started?.state === 'applying' ? started.at : null;
      // The task's result, once it is newer than the restore this app handed over.
      const fresh = result !== null && (applyingSince === null || result.at >= applyingSince);
      if (existsSync(stagedFolder(dataDir)) || (applyingSince !== null && !fresh)) {
        return { state: 'applying', at: applyingSince, message: null };
      }
      if (result === null) return { state: 'idle', at: null, message: null };
      return { state: result.outcome, at: result.at, message: result.message };
    },
  };
}

/** The drives this computer sees, for choosing where the backups are. */
export type DriveLister = () => Promise<BackupDrive[]>;

/** No drive list yet: the drive probe is A3's (`places-probe.ts`), wired in when both merge. */
export const NO_DRIVES: DriveLister = () => Promise.resolve([]);
