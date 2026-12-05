import { randomBytes } from 'node:crypto';
import { mkdir, open, readFile, rm, rmdir, stat, type FileHandle } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { listBackups } from '../../ops/backup';
import { recordAudit } from '../audit/record';
import {
  BACKUP_PLACE_MAX_LENGTH,
  engineStateSchema,
  type BackupListEntry,
  type BackupPlace,
  type BackupPlaceRefusal,
  type BackupPlacesResponse,
  type BackupsResponse,
  type EngineCommand,
  type EngineState,
  type SaveBackupPlaceRequest,
} from '../contract';
import { writeTx, type AppDb, type AppTx } from '../db';
import { AppError } from '../errors';
import { listDrives } from './places-probe';
import { driveLetterOf } from './probes';
import { readLock } from './recovery-sheet';
import type { EngineAnswer, EngineRequest, EngineRunner } from './runners';
import type { ScheduleView, SchedulerJobs } from './scheduler';
import { markWizardStep, readOpsSetting, writeOpsSetting, type WriteContext } from './settings';

// Where backups go, the Backups page's view and Back up now (contract "Ops api" › Routes, The
// place). The place is checked here, by its rules and then by a write test as the account Rampart
// runs as, before it is saved. Backups, tests and re-locks run in the engine (`deps.ops.engine`),
// one at a time; the page reads backup headers in this process (E1's `listBackups`), never while
// a re-lock rewrites them: `createBackupGate` keeps the two apart.

// ---------- the place ----------

/** The write test's file name starts with this; it is deleted at once. */
export const PLACE_WRITE_TEST_PREFIX = 'rampart-write-test-';

/** How long the write test may take (a network folder can hang) before it counts as not found. */
export const PLACE_WRITE_TEST_MS = 20_000;

/** A place by its rules: one spelling of it, or why it can't be used. */
export type PlaceShape = { ok: true; path: string } | { ok: false; reason: BackupPlaceRefusal };

/** Windows' device names, as a whole name or before an extension (`NUL.txt`). */
const DEVICE = /^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(?:\..*)?$/i;

/** Characters no folder name may hold. */
// eslint-disable-next-line no-control-regex
const NAME_BAD = /[<>:"/\\|?*\u0000-\u001f]/;

/** A folder name Windows keeps as written: no `.` or `..`, no device, no trailing dot or space. */
function nameOk(name: string): boolean {
  return (
    name !== '' &&
    name !== '.' &&
    name !== '..' &&
    !NAME_BAD.test(name) &&
    !/[ .]$/.test(name) &&
    !DEVICE.test(name)
  );
}

const refuse = (reason: BackupPlaceRefusal): PlaceShape => ({ ok: false, reason });

/** `path` with one trailing backslash dropped, unless it is a drive's root (`E:\`). */
const withoutTrailing = (path: string) =>
  path.endsWith('\\') && !/^[A-Za-z]:\\$/.test(path) ? path.slice(0, -1) : path;

/**
 * A backup place by its rules, before anything on disk is looked at: `X:\…` or
 * `\\server\share\…`, at most `BACKUP_PLACE_MAX_LENGTH` characters, every folder name one Windows
 * keeps as written (no `..`, device name, `\\?\` or `\\.\`), not in the data folder
 * (`inside_rampart`) and not on its drive (`same_disk`). A usable place comes back in one
 * spelling: the drive letter upper-case, with no trailing backslash but a root's.
 */
export function placeShape(path: string, dataDir: string): PlaceShape {
  const trimmed = withoutTrailing(path);
  if (trimmed.length > BACKUP_PLACE_MAX_LENGTH) return refuse('too_long');
  let place: string;
  const drive = /^([A-Za-z]):\\(.*)$/s.exec(trimmed);
  if (drive !== null) {
    const rest = drive[2] ?? '';
    const names = rest === '' ? [] : rest.split('\\');
    if (!names.every(nameOk)) return refuse('invalid');
    place = `${(drive[1] ?? '').toUpperCase()}:\\${names.join('\\')}`;
  } else if (trimmed.startsWith('\\\\')) {
    // `\\?\` and `\\.\` fail here: `?` isn't a name, and `.` is no server.
    const names = trimmed.slice(2).split('\\');
    if (names.length < 2 || !names.every(nameOk)) return refuse('invalid');
    place = `\\\\${names.join('\\')}`;
  } else {
    return refuse('invalid');
  }
  const data = dataDir.replace(/[\\/]+$/, '').toLowerCase();
  const lower = place.toLowerCase();
  if (lower === data || lower.startsWith(`${data}\\`)) return refuse('inside_rampart');
  const dataDrive = driveLetterOf(dataDir);
  if (drive !== null && dataDrive !== null && place[0] === dataDrive) return refuse('same_disk');
  return { ok: true, path: place };
}

function errorCode(error: unknown): string | undefined {
  return error instanceof Error && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined;
}

/** `promise`'s value, or `fallback` once `ms` pass first (the promise runs on, unheard). */
async function withTimeout<T, F>(promise: Promise<T>, ms: number, fallback: F): Promise<T | F> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<F>((resolve) => {
    timer = setTimeout(() => {
      resolve(fallback);
    }, ms);
  });
  try {
    return await Promise.race([promise, late]);
  } finally {
    clearTimeout(timer);
  }
}

type WriteTestResult = 'ok' | 'not_found' | 'not_writable';

async function writeTestNow(folder: string): Promise<WriteTestResult> {
  let made = false;
  let result: WriteTestResult = 'not_writable';
  const file = join(folder, `${PLACE_WRITE_TEST_PREFIX}${randomBytes(8).toString('hex')}.tmp`);
  let handle: FileHandle | null = null;
  try {
    const found = await stat(folder).then(
      (info) => (info.isDirectory() ? 'folder' : 'other'),
      (error: unknown) => errorCode(error) ?? 'unknown',
    );
    if (found === 'other') return (result = 'not_found');
    if (found !== 'folder') {
      if (found !== 'ENOENT') return (result = found === 'EACCES' ? 'not_writable' : 'not_found');
      // The folder is made only when its parent is there: a typo never builds a tree.
      const parent = await stat(dirname(folder)).then(
        (info) => info.isDirectory(),
        () => false,
      );
      if (!parent) return (result = 'not_found');
      try {
        await mkdir(folder);
        made = true;
      } catch {
        return (result = 'not_writable');
      }
    }
    handle = await open(file, 'wx');
    await handle.write('Rampart checks it can save backups here. This file is deleted at once.\n');
    await handle.sync();
    await handle.close();
    handle = null;
    await rm(file);
    return (result = 'ok');
  } catch {
    return (result = 'not_writable');
  } finally {
    if (handle !== null) await handle.close().catch(() => undefined);
    if (result !== 'ok') {
      await rm(file, { force: true }).catch(() => undefined);
      if (made) await rmdir(folder).catch(() => undefined);
    }
  }
}

/**
 * The write test, as the account Rampart runs as: make the folder if its parent exists, write and
 * fsync a `rampart-write-test-<hex>.tmp`, then delete it. Nothing is left behind, a folder it made
 * included, unless it passed. A missing folder (or a file in its place) is `not_found`; one this
 * account can't write in is `not_writable`; past `timeoutMs` (a network folder that hangs) it is
 * `not_found`.
 */
export function placeWriteTest(
  folder: string,
  { timeoutMs = PLACE_WRITE_TEST_MS }: { timeoutMs?: number } = {},
): Promise<WriteTestResult> {
  return withTimeout(writeTestNow(folder), timeoutMs, 'not_found' as const);
}

/** The place's rules, then the write test: the place in its one spelling, or 400 with the reason. */
export async function usablePlace(path: string, dataDir: string): Promise<string> {
  const shape = placeShape(path, dataDir);
  if (!shape.ok) throw unusable(shape.reason);
  const tested = await placeWriteTest(shape.path);
  if (tested !== 'ok') throw unusable(tested);
  return shape.path;
}

const unusable = (reason: BackupPlaceRefusal) =>
  new AppError('backup_place_unusable', PLACE_WORDS[reason], { details: { reason } });

/** What each refusal says to the shop (the screens have their own words per reason too). */
const PLACE_WORDS: Readonly<Record<BackupPlaceRefusal, string>> = {
  invalid: 'Type a folder like E:\\Rampart backups or \\\\server\\share\\Rampart.',
  too_long: `Use a folder name of at most ${String(BACKUP_PLACE_MAX_LENGTH)} characters.`,
  inside_rampart: 'Backups can’t go inside Rampart’s own folder. Choose another drive.',
  same_disk: 'Backups must go on another drive than Rampart’s, so one broken disk can’t lose both.',
  not_found: 'Rampart can’t find that folder. Check the drive is plugged in, or the name.',
  not_writable: 'Rampart can’t save files in that folder. Choose another, or ask your helper.',
};

/**
 * Saves the place, audited `ops.backup_place_changed` only when it changed (the same kind and
 * folder again keeps the first save), and marks the wizard's `backup-place` step.
 */
export async function storePlace(
  tx: AppTx,
  request: SaveBackupPlaceRequest,
  path: string,
  context: WriteContext,
): Promise<BackupPlace> {
  const before = await readOpsSetting(tx, 'backupPlace', context.log);
  const place =
    before?.kind === request.kind && before.path === path
      ? before
      : { kind: request.kind, path, savedAt: context.at.toISOString() };
  await writeOpsSetting(tx, 'backupPlace', place, 'ops.backup_place_changed', context);
  await markWizardStep(tx, 'backup-place', context);
  return place;
}

// ---------- the engine's state ----------

/** `<dataDir>\backup\state.json`, written only by the engine. */
export const engineStatePath = (dataDir: string): string => join(dataDir, 'backup', 'state.json');

export interface BackupsLog {
  info(fields: Record<string, unknown>, message: string): void;
  warn(fields: Record<string, unknown>, message: string): void;
}

/**
 * The engine's state, or null when there is none yet. A file that can't be read or isn't
 * `engineStateSchema` reads as none, logged by its name.
 */
export async function readEngineState(
  dataDir: string,
  log: Pick<BackupsLog, 'warn'>,
): Promise<EngineState | null> {
  const file = engineStatePath(dataDir);
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') {
      log.warn({ file, reason: errorCode(error) ?? 'unknown' }, 'backup state file unreadable');
    }
    return null;
  }
  let json: unknown;
  try {
    json = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    json = undefined;
  }
  const parsed = engineStateSchema.safeParse(json);
  if (!parsed.success) {
    log.warn({ file, reason: 'not the engine’s state' }, 'backup state file unreadable');
    return null;
  }
  return parsed.data;
}

// ---------- one engine command at a time, and never a header read during a re-lock ----------

/** How long a re-lock waits for header reads in progress before it answers busy. */
export const RELOCK_WAIT_MS = 120_000;

const BUSY = 'Rampart is already working on a backup. Try again when it’s done.';

/**
 * The app's way to the engine. A re-lock rewrites backup headers, and a header read finishes any
 * re-lock journal it finds (E1), so the two never overlap in this app: a re-lock waits for the
 * reads in progress, and no read starts while one waits or runs (the page shows its last list).
 */
export interface BackupGate {
  /** The command the engine is running, or null. */
  running(): EngineCommand | null;
  /** `read()` when no re-lock runs or waits; null (and `read` not called) when one does. */
  readHeaders<T>(read: () => Promise<T>): Promise<T | null>;
  /** `relock`, once the header reads in progress are done; never rejects. */
  relock(): Promise<EngineAnswer<'relock'>>;
  /** Runs `request` now and waits for it; `busy` when another runs. Never rejects. */
  run<R extends EngineRequest>(request: R): Promise<EngineAnswer<R['command']>>;
  /**
   * Claims the engine for `request` at once and gives its answer to come, or null (nothing
   * started) when the engine is busy or a re-lock waits.
   */
  start<R extends EngineRequest>(request: R): Promise<EngineAnswer<R['command']>> | null;
}

export function createBackupGate(
  engine: EngineRunner,
  { relockWaitMs = RELOCK_WAIT_MS }: { relockWaitMs?: number } = {},
): BackupGate {
  let readers = 0;
  let relocksWaiting = 0;
  let drained: (() => void)[] = [];

  const relockAhead = () => relocksWaiting > 0 || engine.running() === 'relock';

  /** Resolves true once no read is in progress, or false after `relockWaitMs`. */
  function readsDone(): Promise<boolean> {
    if (readers === 0) return Promise.resolve(true);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        drained = drained.filter((wake) => wake !== done);
        resolve(false);
      }, relockWaitMs);
      const done = () => {
        clearTimeout(timer);
        resolve(true);
      };
      drained.push(done);
    });
  }

  return {
    running: () => engine.running(),
    async readHeaders(read) {
      if (relockAhead()) return null;
      readers += 1;
      try {
        return await read();
      } finally {
        readers -= 1;
        if (readers === 0) {
          const wake = drained;
          drained = [];
          for (const done of wake) done();
        }
      }
    },
    async relock() {
      relocksWaiting += 1;
      try {
        if (!(await readsDone())) {
          return { ok: false, command: 'relock', code: 'busy', message: BUSY };
        }
        return await engine.run({ command: 'relock' });
      } finally {
        relocksWaiting -= 1;
      }
    },
    run: (request) => engine.run(request),
    start(request) {
      // Both checks and the claim are synchronous: nothing can start in between.
      if (relocksWaiting > 0 || engine.running() !== null) return null;
      return engine.run(request);
    },
  };
}

/**
 * After a new sheet is confirmed: re-lock the backups to it, then back up with it. That backup is
 * `daily`: it starts the daily schedule, and nobody clicked Back up now (`manual`). The engine's
 * code is logged as `engineCode`: the logger redacts every `code` (a TOTP code is one).
 */
export async function relockThenBackUp(gate: BackupGate, log: BackupsLog): Promise<void> {
  const relocked = await gate.relock();
  if (relocked.ok) log.info({ result: relocked.result }, 'backups re-locked to the new sheet');
  else log.warn({ engineCode: relocked.code }, 'backups not re-locked to the new sheet yet');
  const ran = await gate.run({ command: 'run', reason: 'daily' });
  if (ran.ok) log.info({ file: ran.result.file }, 'backup made with the new sheet');
  else log.warn({ engineCode: ran.code }, 'backup with the new sheet not made');
}

/** The scheduler's jobs, through the gate. */
export function scheduledJobs(gate: BackupGate): SchedulerJobs {
  return {
    relock: () => gate.relock(),
    backUp: () => gate.run({ command: 'run', reason: 'daily' }),
    test: () => gate.run({ command: 'test' }),
  };
}

// ---------- the Backups page ----------

/** How long the page waits to see the place, and to read its backups' headers. */
export const PLACE_REACH_MS = 5_000;
export const LIST_MS = 15_000;

const NOT_INSTALLED = 'Backups work only on Rampart installed by Setup.';
const NO_PLACE = 'Choose where backups go first.';
const NO_SHEET = 'Make your Recovery Sheet first.';

export interface BackupsDeps {
  db: AppDb;
  /** The data folder; null outside an installed Rampart, where backups don't run. */
  dataDir: string | null;
  gate: BackupGate;
  /** The PC's OS (`deps.machine.platform`), for the drive list. */
  platform: string;
}

export interface Backups {
  /** `GET /api/ops/backups`. */
  view(log: BackupsLog): Promise<BackupsResponse>;
  /** `GET /api/ops/backups/places`: empty outside an installed Rampart and off Windows. */
  places(log: BackupsLog): Promise<BackupPlacesResponse>;
  /** `PUT /api/ops/backups/place`. */
  savePlace(request: SaveBackupPlaceRequest, context: WriteContext): Promise<BackupPlace>;
  /** `POST /api/ops/backups/run`: starts `run --reason manual`, audited. */
  backUpNow(context: WriteContext, log: BackupsLog): Promise<{ running: 'run' }>;
  /** What the schedule decides from. */
  scheduleView(log: BackupsLog): Promise<ScheduleView>;
}

/** A place there now: a folder that answers within `PLACE_REACH_MS`. */
const isFolder = (path: string) =>
  withTimeout(
    stat(path).then(
      (info) => info.isDirectory(),
      () => false,
    ),
    PLACE_REACH_MS,
    false,
  );

export function createBackups({ db, dataDir, gate, platform }: BackupsDeps): Backups {
  /** The last list read, by place: shown while a re-lock keeps headers from being read. */
  let last: { path: string; backups: BackupListEntry[] } | null = null;

  async function listPlace(path: string, log: BackupsLog, dir: string): Promise<BackupListEntry[]> {
    const lock = await readLock(dir, log);
    const timedOut = Symbol('timed out');
    let read: BackupListEntry[] | null | typeof timedOut;
    try {
      read = await withTimeout(
        gate.readHeaders(() => listBackups(path, lock)),
        LIST_MS,
        timedOut,
      );
    } catch (error) {
      log.warn({ reason: errorCode(error) ?? 'unknown' }, 'backup place could not be listed');
      return [];
    }
    if (read === null || read === timedOut) return last?.path === path ? last.backups : [];
    last = { path, backups: read };
    return read;
  }

  /** The place and an active sheet (the lock file's, which the engine locks with), or 409. */
  async function ready(dir: string, log: Pick<BackupsLog, 'warn'>) {
    const place = await readOpsSetting(db, 'backupPlace', log);
    if (place === null) throw new AppError('backups_not_ready', NO_PLACE);
    const lock = await readLock(dir, log);
    if (lock?.sheet == null) throw new AppError('backups_not_ready', NO_SHEET);
    return place;
  }

  return {
    async view(log) {
      if (dataDir === null) return { available: false };
      const place = await readOpsSetting(db, 'backupPlace', log);
      const state = await readEngineState(dataDir, log);
      const placeReachable = place === null ? null : await isFolder(place.path);
      const backups =
        place !== null && placeReachable === true ? await listPlace(place.path, log, dataDir) : [];
      return {
        available: true,
        place,
        placeReachable,
        running: gate.running(),
        lastBackup: state?.lastBackup ?? null,
        lastGood: state?.lastGood ?? null,
        lastTest: state?.lastTest ?? null,
        backups,
      };
    },

    async places(log) {
      if (dataDir === null) return { drives: [] };
      return { drives: await listDrives({ platform, log }) };
    },

    async savePlace(request, context) {
      if (dataDir === null) throw new AppError('backups_not_ready', NOT_INSTALLED);
      const path = await usablePlace(request.path, dataDir);
      return writeTx(db, (tx) => storePlace(tx, request, path, context));
    },

    async backUpNow(context, log) {
      if (dataDir === null) throw new AppError('backups_not_ready', NOT_INSTALLED);
      const place = await ready(dataDir, context.log);
      // The engine is claimed first, so a refusal never leaves a "Backup started" behind.
      const started = gate.start({ command: 'run', reason: 'manual' });
      if (started === null) throw new AppError('backup_busy', BUSY);
      void started.then((answer) => {
        if (answer.ok) log.info({ file: answer.result.file }, 'manual backup made');
        else log.warn({ engineCode: answer.code }, 'manual backup failed');
      });
      await writeTx(db, (tx) =>
        recordAudit(tx, {
          at: context.at,
          actorUserId: context.actorUserId,
          action: 'ops.backup_started',
          entityType: 'ops_settings',
          entityId: 'backupPlace',
          before: null,
          after: { reason: 'manual', place: place.path },
          requestId: context.requestId,
        }),
      );
      return { running: 'run' };
    },

    async scheduleView(log) {
      if (dataDir === null) return { state: null, ready: false, sheetConfirmedAt: null };
      const state = await readEngineState(dataDir, log);
      const place = await readOpsSetting(db, 'backupPlace', log);
      const sheet = await readOpsSetting(db, 'recoverySheet', log);
      const active = (await readLock(dataDir, log))?.sheet ?? null;
      if (place === null || active === null) {
        return { state, ready: false, sheetConfirmedAt: null };
      }
      // When the sheet became active: its confirmation here, else when it was made.
      const confirmedAt = sheet?.sheetId === active.id ? sheet.confirmedAt : active.createdAt;
      return { state, ready: true, sheetConfirmedAt: confirmedAt };
    },
  };
}
