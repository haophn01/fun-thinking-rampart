import { randomInt, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  BackupError,
  checkSheetWord,
  confirmSheet,
  newBackupLock,
  newSheetWords,
  readLockFile,
  startSheet,
  writeLockFile,
  type BackupLock,
} from '../../ops/backup';
import { recordAudit } from '../audit/record';
import { qrPath } from '../auth/mfa/qr';
import type {
  OpsSettingValue,
  RecoverySheetCheckRequest,
  RecoverySheetConfirmRequest,
  RecoverySheetCreated,
  RecoverySheetState,
} from '../contract';
import { writeTx, type AppDb } from '../db';
import { AppError } from '../errors';
import { markWizardStep, readOpsSetting, writeOpsSetting, type WriteContext } from './settings';

// The Recovery Sheet (contract "Ops api" › The Recovery Sheet), worked in the app's own process
// with E1's functions, on `<dataDir>\key\backup-lock.json` under the account Rampart runs as:
// - making one: six new words, shown once; the lock file keeps the pending sheet's key and a
//   check per word, never the words
// - confirming it: two of its words typed back make it the active sheet (the old one stops
//   working), set `recoverySheet` and mark the wizard step; the caller then re-locks and backs up
// - the yearly check: one word, due 365 days after the last check; and the helper's copy
// The first sheet on an install also makes the lock file, from Setup's `key\backup-password` and
// a new install id. No word is ever logged, stored, audited or repeated in an error.

/** The yearly check is due this long after the last. */
export const CHECK_EVERY_MS = 365 * 86_400_000;

/** `<dataDir>\key\backup-lock.json`. */
export const lockFilePath = (dataDir: string): string => join(dataDir, 'key', 'backup-lock.json');

/** `<dataDir>\key\backup-password`, Setup's backup password. */
export const backupPasswordPath = (dataDir: string): string =>
  join(dataDir, 'key', 'backup-password');

/** Where a lock file that can't be read is reported: its path and why, never what it holds. */
export interface SheetLog {
  warn(fields: Record<string, unknown>, message: string): void;
}

/** What the sheet routes work on. */
export interface SheetDeps {
  db: AppDb;
  /** The data folder; null outside an installed Rampart, where there is no sheet. */
  dataDir: string | null;
  /** The app's master key, whose HKDF keys the word checks. */
  masterKey: () => Buffer;
}

const NOT_INSTALLED = 'Backups work only on Rampart installed by Setup.';
const NO_PASSWORD =
  'Rampart’s backup password is missing. Run Rampart Setup again to repair it, then try again.';
const LOCK_UNREADABLE =
  'Rampart’s backup keys can’t be read. Ask the person who helps you before making a new sheet.';
const NO_SHEET = 'Make your Recovery Sheet first.';
const NOT_PENDING = 'That Recovery Sheet isn’t waiting to be confirmed. Make a new one.';
const WORDS_WRONG = 'That isn’t the word on your Recovery Sheet. Check it and try again.';

const notReady = (message: string) => new AppError('backups_not_ready', message);

/**
 * The lock file, or null when there is none, or when it can't be read (logged by path): a read
 * never treats a garbled file as missing, so nothing is written over it (`writableLock`).
 */
export async function readLock(dataDir: string, log: SheetLog): Promise<BackupLock | null> {
  try {
    return await readLockFile(lockFilePath(dataDir));
  } catch (error) {
    if (!(error instanceof BackupError)) throw error;
    log.warn({ file: lockFilePath(dataDir), reason: error.message }, 'backup lock file unreadable');
    return null;
  }
}

/**
 * The lock to change: the one on disk, or a new one for this install (its backup password from
 * `key\backup-password`, and a new install id) when there is none. An unreadable lock file is
 * never replaced: every backup made with it would stop opening here.
 */
async function writableLock(dataDir: string, log: SheetLog): Promise<BackupLock> {
  let lock: BackupLock | null;
  try {
    lock = await readLockFile(lockFilePath(dataDir));
  } catch (error) {
    if (!(error instanceof BackupError)) throw error;
    log.warn({ file: lockFilePath(dataDir), reason: error.message }, 'backup lock file unreadable');
    throw new AppError('internal_error', LOCK_UNREADABLE, { cause: error });
  }
  if (lock !== null) return lock;
  let password: string;
  try {
    password = await readFile(backupPasswordPath(dataDir), 'utf8');
  } catch {
    log.warn({ file: backupPasswordPath(dataDir) }, 'backup password file missing');
    throw notReady(NO_PASSWORD);
  }
  try {
    return await newBackupLock({ installId: randomUUID(), password });
  } catch {
    log.warn({ file: backupPasswordPath(dataDir) }, 'backup password file is not a password');
    throw notReady(NO_PASSWORD);
  }
}

/**
 * One lock-file change at a time per data folder: each reads the lock the last one wrote. Only
 * the last change's settled promise is kept, per folder (an app has one).
 */
const changing = new Map<string, Promise<unknown>>();

function oneAtATime<T>(dataDir: string, change: () => Promise<T>): Promise<T> {
  const before = changing.get(dataDir) ?? Promise.resolve();
  const next = before.then(change, change);
  changing.set(
    dataDir,
    next.then(
      () => undefined,
      () => undefined,
    ),
  );
  return next;
}

function installedDir(deps: SheetDeps): string {
  if (deps.dataDir === null) throw notReady(NOT_INSTALLED);
  return deps.dataDir;
}

type SheetSetting = OpsSettingValue<'recoverySheet'>;

/** The Recovery Sheet as the routes answer it: never a word. */
export function sheetState(
  lock: BackupLock | null,
  setting: SheetSetting | null,
  now: Date,
): RecoverySheetState {
  const active = lock?.sheet ?? null;
  if (active === null) {
    return {
      state: lock?.pending == null ? 'none' : 'pending',
      activeSince: null,
      checkedAt: null,
      checkDue: false,
      checkPosition: null,
      helperCopyAt: null,
    };
  }
  // The setting describes this sheet only when it names it (a restore may bring another lock).
  const mine = setting?.sheetId === active.id ? setting : null;
  const checkedAt = mine?.checkedAt ?? null;
  const checked = checkedAt === null ? Number.NaN : Date.parse(checkedAt);
  return {
    state: 'active',
    activeSince: mine?.confirmedAt ?? active.createdAt,
    checkedAt,
    // Never checked here, or a check dated ahead of the clock, counts as due.
    checkDue:
      Number.isNaN(checked) || now.getTime() - checked >= CHECK_EVERY_MS || checked > now.getTime(),
    checkPosition: randomInt(1, 7),
    helperCopyAt: mine?.helperCopyAt ?? null,
  };
}

/** `GET /api/ops/recovery-sheet`: none outside an installed Rampart. */
export async function readSheetState(
  deps: SheetDeps,
  now: Date,
  log: SheetLog,
): Promise<RecoverySheetState> {
  if (deps.dataDir === null) return sheetState(null, null, now);
  const lock = await readLock(deps.dataDir, log);
  return sheetState(lock, await readOpsSetting(deps.db, 'recoverySheet', log), now);
}

/**
 * `POST /api/ops/recovery-sheet`: six new words, pending until two are typed back, replacing any
 * sheet already pending (the active one keeps working until then). Audited
 * `ops.recovery_sheet_started`. The words are in the answer only.
 */
export function createSheet(deps: SheetDeps, context: WriteContext): Promise<RecoverySheetCreated> {
  const dataDir = installedDir(deps);
  return oneAtATime(dataDir, async () => {
    const lock = await writableLock(dataDir, context.log);
    const words = newSheetWords();
    const started = await startSheet(lock, deps.masterKey(), words, { now: context.at });
    await writeTx(deps.db, async (tx) => {
      await recordAudit(tx, {
        at: context.at,
        actorUserId: context.actorUserId,
        action: 'ops.recovery_sheet_started',
        entityType: 'ops_settings',
        entityId: 'recoverySheet',
        before: null,
        after: { sheetId: started.sheetId, state: 'pending' },
        requestId: context.requestId,
      });
      // Last, so a failed audit leaves the lock as it was.
      await writeLockFile(lockFilePath(dataDir), started.lock);
    });
    const qr = qrPath(words.join(' '));
    return { sheetId: started.sheetId, words, qr, confirm: started.confirm };
  });
}

/**
 * `POST /api/ops/recovery-sheet/confirm`: the right two words make the pending sheet the active
 * one, dropping the old; `recoverySheet` is set (checked now, no helper's copy yet) and audited
 * `ops.recovery_sheet_confirmed`, and the wizard step is marked. A wrong word is 400
 * `recovery_words_wrong` naming its positions; another sheet, or none pending, is 409
 * `recovery_sheet_not_pending`. Either changes nothing.
 */
export function confirmSheetWords(
  deps: SheetDeps,
  request: RecoverySheetConfirmRequest,
  context: WriteContext,
): Promise<RecoverySheetState> {
  const dataDir = installedDir(deps);
  return oneAtATime(dataDir, async () => {
    const lock = await readLock(dataDir, context.log);
    if (lock === null) throw new AppError('recovery_sheet_not_pending', NOT_PENDING);
    const result = confirmSheet(lock, deps.masterKey(), request.sheetId, request.words);
    if (!result.ok && result.reason === 'not_pending') {
      throw new AppError('recovery_sheet_not_pending', NOT_PENDING);
    }
    if (!result.ok) {
      throw new AppError('recovery_words_wrong', WORDS_WRONG, {
        details: { positions: result.positions },
      });
    }
    const at = context.at.toISOString();
    const setting: SheetSetting = {
      sheetId: request.sheetId,
      confirmedAt: at,
      checkedAt: at,
      helperCopyAt: null,
    };
    await writeTx(deps.db, async (tx) => {
      await writeOpsSetting(tx, 'recoverySheet', setting, 'ops.recovery_sheet_confirmed', context);
      await markWizardStep(tx, 'recovery-sheet', context);
      await writeLockFile(lockFilePath(dataDir), result.lock);
    });
    return sheetState(result.lock, setting, context.at);
  });
}

/**
 * The active sheet (the lock file's: it is what opens backups) and its setting, or 409
 * `backups_not_ready`. A setting that names another sheet (a restore brought this lock) is
 * started afresh from the lock: made and last checked when the sheet was made.
 */
async function activeSheet(deps: SheetDeps, log: SheetLog) {
  const dataDir = installedDir(deps);
  const lock = await readLock(dataDir, log);
  if (lock?.sheet == null) throw notReady(NO_SHEET);
  const stored = await readOpsSetting(deps.db, 'recoverySheet', log);
  const { id, createdAt } = lock.sheet;
  const setting: SheetSetting =
    stored?.sheetId === id
      ? stored
      : { sheetId: id, confirmedAt: createdAt, checkedAt: createdAt, helperCopyAt: null };
  return { lock, setting };
}

/**
 * `POST /api/ops/recovery-sheet/check`: the yearly check. The right word at its position moves
 * `checkedAt` to now, audited `ops.recovery_sheet_checked`; a wrong one is 400
 * `recovery_words_wrong` and changes nothing.
 */
export async function checkSheet(
  deps: SheetDeps,
  request: RecoverySheetCheckRequest,
  context: WriteContext,
): Promise<RecoverySheetState> {
  const { lock, setting } = await activeSheet(deps, context.log);
  if (!checkSheetWord(lock, deps.masterKey(), request.position, request.word)) {
    throw new AppError('recovery_words_wrong', WORDS_WRONG, {
      details: { positions: [request.position] },
    });
  }
  const next: SheetSetting = { ...setting, checkedAt: context.at.toISOString() };
  await writeTx(deps.db, (tx) =>
    writeOpsSetting(tx, 'recoverySheet', next, 'ops.recovery_sheet_checked', context),
  );
  return sheetState(lock, next, context.at);
}

/** `POST /api/ops/recovery-sheet/helper-copy`: the helper's copy was printed now, audited. */
export async function recordHelperCopy(
  deps: SheetDeps,
  context: WriteContext,
): Promise<RecoverySheetState> {
  const { lock, setting } = await activeSheet(deps, context.log);
  const next: SheetSetting = { ...setting, helperCopyAt: context.at.toISOString() };
  await writeTx(deps.db, (tx) =>
    writeOpsSetting(tx, 'recoverySheet', next, 'ops.recovery_sheet_helper_copy', context),
  );
  return sheetState(lock, next, context.at);
}
