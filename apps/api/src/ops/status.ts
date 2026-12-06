import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { z } from 'zod';
import { lockFileSchema } from '../../ops/backup';
import type { Config } from '../config';
import {
  STATUS_CHECKS,
  engineStateSchema,
  restoreResultFileSchema,
  updateResultFileSchema,
  type EngineState,
  type OpsSettingValue,
  type StatusAnswer,
  type StatusCheck,
  type StatusCheckId,
  type StatusResponse,
  type UpdateResultFile,
} from '../contract';
import type { AppDb } from '../db';
import { startMode } from '../security/installed-start';
import { readInstallInfo } from './install-file';
import { RESTORE_NOTICE_FILE, restoreNoticeFor } from './restore-notice';
import { readOpsSetting } from './settings';
import {
  couldntCheck,
  plainDetail,
  probeChecks,
  probePc,
  type PcCheckId,
  type PcChecks,
} from './probes';

// The status page's checks (contract "Ops api" › Status): `running`, the backup, the backup test
// and the Recovery Sheet, the two the PC probe answers, and updates; and the one answer on top.
// Only an installed Rampart on Windows probes its PC; the probe's result is cached, and a probe
// that runs too long is killed, so it never holds the page. The backup and update checks read the
// engine's state file, the update result and the shop's settings on every request (they are
// small), and only on an installed Rampart.

/** How long a probe's result is used before the next request runs it again. */
export const STATUS_CACHE_MS = 5 * 60_000;
/** `fresh=true` runs the probe again only once the last run is at least this old. */
export const FRESH_EVERY_MS = 10_000;
/** A probe still running after this is killed, and its checks are —. */
export const PROBE_TIMEOUT_MS = 15_000;

/** The PC Rampart runs on, as the status checks see it; tests pass a fake one. */
export interface OpsMachine {
  /** The OS: only Windows is probed. */
  platform: NodeJS.Platform;
  /**
   * Runs the PC probe for the data folder `dataDir` and resolves with what it printed (see
   * `probes.ts`); rejects when it can't run. `signal` aborts it: the run must then stop.
   */
  runProbe: (dataDir: string, signal: AbortSignal) => Promise<string>;
}

/** This PC, probed for real. */
export const REAL_MACHINE: OpsMachine = { platform: process.platform, runProbe: probePc };

/** The one log call the checks make: a pino logger fits. */
export interface StatusLog {
  warn(fields: Record<string, unknown>, message: string): void;
}

/** What a todo says: its title, its words, and what its button does. */
export type Todo = Omit<Extract<StatusAnswer, { kind: 'todo' }>, 'kind' | 'check'>;

const SHOW_ME = 'Show me how';
const OPEN_BACKUPS = { kind: 'link', to: '/backups', label: 'Open Backups' } as const;

/**
 * What each todo says. A check with more than one way to be NO GO gives its own todo with its
 * state (`Evaluated`); these are the ones `answerFor` falls back to.
 */
const TODOS = {
  backupNotSetUp: {
    title: 'Set up backups',
    text: 'Rampart isn’t saving backups yet. Choose where they go and make your Recovery Sheet.',
    action: { kind: 'link', to: '/backups', label: 'Set up backups' },
  },
  backupDrive: {
    title: 'Plug in your backup drive',
    text: 'Rampart couldn’t reach the place your backups go, so the last backup wasn’t made.',
    action: { kind: 'steps', steps: 'backup-drive', label: SHOW_ME },
  },
  backupFull: {
    title: 'Make room for backups',
    text: 'The place your backups go is full, so the last backup wasn’t made.',
    action: { kind: 'steps', steps: 'backup-drive', label: SHOW_ME },
  },
  backupFailed: {
    title: 'Backups aren’t working',
    text: 'The last backup didn’t work. Open Backups to see why, or ask the person who helps you.',
    action: OPEN_BACKUPS,
  },
  backupOld: {
    title: 'Backups have stopped',
    text: 'The last good backup is more than 2 days old. Open Backups to make one now.',
    action: OPEN_BACKUPS,
  },
  backupNone: {
    title: 'No backup yet',
    text: 'Backups were set up more than 2 days ago, but Rampart hasn’t made one. Open Backups to make one now.',
    action: OPEN_BACKUPS,
  },
  testFailed: {
    title: 'A backup test didn’t work',
    text: 'Each week Rampart opens a backup to be sure it can be put back. The last test didn’t work. Open Backups to see why, or ask the person who helps you.',
    action: OPEN_BACKUPS,
  },
  testOld: {
    title: 'Backups haven’t been tested lately',
    text: 'Each week Rampart opens a backup to be sure it can be put back. The last good test is more than 8 days old.',
    action: OPEN_BACKUPS,
  },
  sheetNone: {
    title: 'Make your Recovery Sheet',
    text: 'Without it, nobody can open your backups if this computer is lost.',
    action: { kind: 'link', to: '/backups/recovery-sheet', label: 'Make the sheet' },
  },
  sheetDue: {
    title: 'Check your Recovery Sheet',
    text: 'Once a year, Rampart asks for one word from the sheet, to be sure it’s still where you keep it.',
    action: { kind: 'link', to: '/backups/check', label: 'Check the sheet' },
  },
  network: {
    title: 'Set this network to Private',
    text: 'Windows treats the network this computer is on as public, so the other computers in the shop can’t reach Rampart.',
    action: { kind: 'steps', steps: 'network-private', label: SHOW_ME },
  },
  disk: {
    title: 'Turn on BitLocker',
    text: 'The drive Rampart keeps its data on isn’t encrypted. Turn on BitLocker, so a stolen computer doesn’t give your data away.',
    action: { kind: 'steps', steps: 'bitlocker-on', label: SHOW_ME },
  },
  updateFailed: {
    title: 'An update didn’t work',
    text: 'Rampart tried to update and went back to the version it had before, so everything works as it did. Ask the person who helps you before trying again.',
    action: { kind: 'steps', steps: 'update-failed', label: SHOW_ME },
  },
  updateAvailable: {
    title: 'A newer Rampart is ready',
    text: 'A newer version of Rampart is out. Install it to get its fixes.',
    action: { kind: 'steps', steps: 'update-install', label: SHOW_ME },
  },
} as const satisfies Record<string, Todo>;

/** The todo for each check that can be NO GO, when its check gave none of its own. */
const DEFAULT_TODOS: Record<Exclude<StatusCheckId, 'running'>, Todo> = {
  backup: TODOS.backupFailed,
  'backup-test': TODOS.testFailed,
  'recovery-sheet': TODOS.sheetNone,
  network: TODOS.network,
  'disk-encrypted': TODOS.disk,
  updates: TODOS.updateFailed,
};

/**
 * The first NO GO in `STATUS_CHECKS` order as the one thing to do, or All OK. Never an —. `todos`
 * holds what each check's own state says to do; a check without one gets its default.
 */
export function answerFor(
  checks: readonly StatusCheck[],
  todos: Partial<Record<StatusCheckId, Todo>> = {},
): StatusAnswer {
  for (const id of STATUS_CHECKS) {
    // `running` is never NO GO: the page answering is the proof.
    if (id === 'running') continue;
    if (checks.some((check) => check.id === id && check.state === 'nogo')) {
      return { kind: 'todo', check: id, ...(todos[id] ?? DEFAULT_TODOS[id]) };
    }
  }
  return { kind: 'ok' };
}

/** Why a Rampart that isn't installed on Windows doesn't check its PC, as its two checks. */
const NOT_CHECKED_LINES: Record<PcCheckId, string> = {
  network: 'Not checked: only Rampart installed on a Windows computer checks this',
  'disk-encrypted': 'Not checked: only Rampart installed on a Windows computer checks this',
};

// ---------- the backup and update checks ----------

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** A good backup this old or newer is GO. */
export const BACKUP_FRESH_MS = 48 * HOUR_MS;
/** A good backup test this old or newer is GO. */
export const BACKUP_TEST_FRESH_MS = 8 * DAY_MS;
/** A Recovery Sheet checked this long ago or less is GO; after that its yearly check is due. */
export const SHEET_CHECK_MS = 365 * DAY_MS;
/** How long after backups are set up the first one may still be on its way (—). */
export const FIRST_BACKUP_GRACE_MS = 48 * HOUR_MS;

/** The backup and update checks, by id. */
export type BackupCheckId = Exclude<StatusCheckId, 'running' | PcCheckId>;
const BACKUP_CHECK_IDS = [
  'backup',
  'backup-test',
  'recovery-sheet',
  'updates',
] as const satisfies readonly BackupCheckId[];

/** One check with what its own state says to do, when it is NO GO. */
export interface Evaluated {
  check: StatusCheck;
  todo: Todo | null;
}

/** Everything the backup and update checks read, already read. */
export interface BackupFacts {
  now: Date;
  place: OpsSettingValue<'backupPlace'> | null;
  sheet: OpsSettingValue<'recoverySheet'> | null;
  /**
   * The sheet `key\backup-lock.json` locks backups to: its id, null when the lock names none (as
   * after a restore opened with the backup password), or undefined when there is no lock file or
   * it can't be read, and the setting alone speaks.
   */
  lockSheetId?: string | null | undefined;
  /** The engine's state file, or null when there is none (or it can't be read). */
  state: EngineState | null;
  updateCheck: OpsSettingValue<'updateCheck'> | null;
  updateDismissed: OpsSettingValue<'updateDismissed'> | null;
  /** The last update's result file, or null when there is none (or it can't be read). */
  updateResult: UpdateResultFile | null;
  /** The installed version (install.json), or null when not recorded. */
  installed: string | null;
}

/** How long ago `at` was, in words: "3 hours ago". A time ahead of the clock is "just now". */
export function agoInWords(at: string, now: Date): string {
  const ms = now.getTime() - new Date(at).getTime();
  if (ms < HOUR_MS) return ms < 60_000 ? 'just now' : 'less than an hour ago';
  if (ms < 2 * DAY_MS) {
    const hours = Math.floor(ms / HOUR_MS);
    return `${String(hours)} ${hours === 1 ? 'hour' : 'hours'} ago`;
  }
  return `${String(Math.floor(ms / DAY_MS))} days ago`;
}

/** Whether `at` is at most `ms` before `now`; a time ahead of the clock counts as fresh. */
const within = (at: string, ms: number, now: Date) => now.getTime() - new Date(at).getTime() <= ms;

/** A version's three numbers (missing parts are 0), or null when it isn't `1`, `1.2` or `1.2.3`. */
function versionParts(version: string): number[] | null {
  const match = /^v?(\d+(?:\.\d+){0,2})$/.exec(version);
  if (match?.[1] === undefined) return null;
  const parts = match[1].split('.').map(Number);
  while (parts.length < 3) parts.push(0);
  return parts;
}

/**
 * Whether `latest` is newer than `installed`. When either can't be compared (no installed
 * version recorded, or an odd one), a version the feed called newer is taken as newer.
 */
export function isNewerVersion(latest: string, installed: string | null): boolean {
  const a = versionParts(latest);
  const b = installed === null ? null : versionParts(installed);
  if (a === null || b === null) return true;
  for (let i = 0; i < 3; i += 1) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  }
  return false;
}

const go = (id: BackupCheckId, line: string, details: string[]): Evaluated => ({
  check: { id, state: 'go', line, details },
  todo: null,
});
const na = (id: BackupCheckId, line: string, details: string[]): Evaluated => ({
  check: { id, state: 'na', line, details },
  todo: null,
});
const nogo = (id: BackupCheckId, line: string, todo: Todo, details: string[]): Evaluated => ({
  check: { id, state: 'nogo', line, details },
  todo,
});

/** The backup check (contract "Status checks" › backup). */
export function backupCheck(facts: BackupFacts): Evaluated {
  const { now, place, sheet, state } = facts;
  const lastGood = state?.lastGood ?? null;
  const lastBackup = state?.lastBackup ?? null;
  const details = [
    `Backup place: ${place?.path ?? 'not chosen'}`,
    `Recovery Sheet: ${sheet === null ? 'none confirmed' : `confirmed ${sheet.confirmedAt}`}`,
    `Last good backup: ${lastGood === null ? 'none' : `${lastGood.file} at ${lastGood.at}`}`,
    ...(lastBackup?.outcome === 'failed'
      ? [
          `Last attempt failed at ${lastBackup.at} (${lastBackup.code ?? 'unknown'}): ${lastBackup.message ?? ''}`,
        ]
      : []),
  ];
  if (place === null || sheet === null) {
    return nogo('backup', 'Backups aren’t set up yet', TODOS.backupNotSetUp, details);
  }
  if (lastGood !== null && within(lastGood.at, BACKUP_FRESH_MS, now)) {
    return go('backup', `The last backup was ${agoInWords(lastGood.at, now)}`, details);
  }
  if (lastBackup?.outcome === 'failed') {
    if (lastBackup.code === 'place_unreachable') {
      return nogo(
        'backup',
        'The last backup couldn’t reach the backup drive',
        TODOS.backupDrive,
        details,
      );
    }
    if (lastBackup.code === 'place_full') {
      return nogo('backup', 'The backup drive is full', TODOS.backupFull, details);
    }
    return nogo('backup', 'The last backup didn’t work', TODOS.backupFailed, details);
  }
  if (lastGood !== null) {
    return nogo(
      'backup',
      `The last backup was ${agoInWords(lastGood.at, now)}`,
      TODOS.backupOld,
      details,
    );
  }
  // Set up once both the place and the sheet are: the first backup follows right after.
  const setUpAt = place.savedAt > sheet.confirmedAt ? place.savedAt : sheet.confirmedAt;
  if (within(setUpAt, FIRST_BACKUP_GRACE_MS, now)) {
    return na('backup', 'The first backup is on its way', details);
  }
  return nogo('backup', 'No backup has been made yet', TODOS.backupNone, details);
}

/** The weekly backup test's check (contract "Status checks" › backup-test). */
export function backupTestCheck(facts: BackupFacts): Evaluated {
  const { now, state } = facts;
  const lastTest = state?.lastTest ?? null;
  const lastGoodTest = state?.lastGoodTest ?? null;
  const details = [
    `Last good test: ${lastGoodTest === null ? 'none' : `backup ${lastGoodTest.backupId} at ${lastGoodTest.at}`}`,
    ...(lastTest?.outcome === 'failed'
      ? [
          `Last test failed at ${lastTest.at} (${lastTest.code ?? 'unknown'}): ${lastTest.message ?? ''}`,
        ]
      : []),
  ];
  if (lastTest?.outcome === 'failed') {
    return nogo('backup-test', 'The last backup test didn’t work', TODOS.testFailed, details);
  }
  if (lastGoodTest === null) return na('backup-test', 'No backup test yet', details);
  const ago = agoInWords(lastGoodTest.at, now);
  if (within(lastGoodTest.at, BACKUP_TEST_FRESH_MS, now)) {
    return go('backup-test', `The last backup test worked ${ago}`, details);
  }
  return nogo('backup-test', `The last good backup test was ${ago}`, TODOS.testOld, details);
}

/** The Recovery Sheet's check (contract "Status checks" › recovery-sheet). */
export function sheetCheck(facts: BackupFacts): Evaluated {
  const { now, lockSheetId } = facts;
  // The lock on disk says which sheet backups are locked to, and the setting describes that sheet
  // only when it names it (as `sheetState` reads them). After a restore opened with the backup
  // password the lock names no sheet, and backups wait for a new one, while the restored
  // database still holds the old sheet's setting.
  if (lockSheetId === null) {
    return nogo('recovery-sheet', 'Backups are waiting for a new Recovery Sheet', TODOS.sheetNone, [
      'The backup lock names no Recovery Sheet (as after a restore opened with the backup password)',
    ]);
  }
  const sheet =
    lockSheetId === undefined || facts.sheet?.sheetId === lockSheetId ? facts.sheet : null;
  if (sheet === null && lockSheetId !== undefined) {
    return nogo(
      'recovery-sheet',
      'Your Recovery Sheet is due for its yearly check',
      TODOS.sheetDue,
      [`Sheet ${lockSheetId} has not been checked on this computer`],
    );
  }
  if (sheet === null) {
    return nogo('recovery-sheet', 'There is no Recovery Sheet yet', TODOS.sheetNone, [
      'No Recovery Sheet has been confirmed',
    ]);
  }
  const details = [
    `Sheet ${sheet.sheetId}, confirmed ${sheet.confirmedAt}, last checked ${sheet.checkedAt}`,
    `Helper's copy: ${sheet.helperCopyAt ?? 'not printed'}`,
  ];
  if (within(sheet.checkedAt, SHEET_CHECK_MS, now)) {
    return go(
      'recovery-sheet',
      `Your Recovery Sheet was checked ${agoInWords(sheet.checkedAt, now)}`,
      details,
    );
  }
  return nogo(
    'recovery-sheet',
    'Your Recovery Sheet is due for its yearly check',
    TODOS.sheetDue,
    details,
  );
}

/** The line an update check that found nothing usable leaves. */
export const UPDATE_LINES = {
  never: 'Not checked for updates yet',
  offline: 'Rampart couldn’t reach the internet to check for updates. Everything else works.',
  unavailable: 'Rampart can’t check for updates yet. Ask the person who helps you.',
} as const;

/**
 * Whether the last update's result is a rollback the shop hasn't dismissed: a dismissal covers
 * the result it was made for (its `at`), so a newer failure shows again.
 */
export function undismissedRollback(
  result: UpdateResultFile | null,
  dismissed: OpsSettingValue<'updateDismissed'> | null,
): boolean {
  return result?.outcome === 'rolled-back' && dismissed?.resultAt !== result.at;
}

/** The updates check (contract "Status checks" › updates). */
export function updatesCheck(facts: BackupFacts): Evaluated {
  const { updateCheck: check, updateResult: result, installed } = facts;
  const details = [
    `Installed version: ${installed ?? 'not recorded'}`,
    `Last check: ${check === null ? 'never' : `${check.state} at ${check.checkedAt}${check.latest === null ? '' : `, latest ${check.latest}`}`}`,
    ...(result === null
      ? []
      : [
          `Last update: ${result.outcome} from ${result.from} to ${result.to} at ${result.at}`,
          ...(result.reason === null ? [] : [`Why: ${result.reason}`]),
          `Backup made before it: ${result.backup ?? 'none'}`,
        ]),
  ];
  if (result !== null && undismissedRollback(result, facts.updateDismissed)) {
    return nogo(
      'updates',
      `The update to ${result.to} didn’t work, so Rampart went back to ${result.from}`,
      TODOS.updateFailed,
      details,
    );
  }
  if (check === null) return na('updates', UPDATE_LINES.never, details);
  if (
    check.state === 'available' &&
    check.latest !== null &&
    isNewerVersion(check.latest, installed)
  ) {
    return nogo(
      'updates',
      `Rampart ${check.latest} is ready to install`,
      TODOS.updateAvailable,
      details,
    );
  }
  if (check.state === 'up-to-date' || check.state === 'available') {
    const version = installed ?? check.latest;
    return go(
      'updates',
      version === null ? 'Rampart is up to date' : `Rampart ${version} is up to date`,
      details,
    );
  }
  return na('updates', UPDATE_LINES[check.state], details);
}

/** The four backup and update checks, in `STATUS_CHECKS` order. */
export function backupChecks(facts: BackupFacts): Record<BackupCheckId, Evaluated> {
  return {
    backup: backupCheck(facts),
    'backup-test': backupTestCheck(facts),
    'recovery-sheet': sheetCheck(facts),
    updates: updatesCheck(facts),
  };
}

/** The four checks as — with `line`, when they can't be read here. */
function backupChecksNa(line: string, why: string): Record<BackupCheckId, Evaluated> {
  const one = (id: BackupCheckId) => na(id, line, [why]);
  return {
    backup: one('backup'),
    'backup-test': one('backup-test'),
    'recovery-sheet': one('recovery-sheet'),
    updates: one('updates'),
  };
}

// ---------- the files under the data folder ----------

/** The engine's state file, under the data folder. */
export const ENGINE_STATE_FILE = ['backup', 'state.json'] as const;
/** The last update's result, under the data folder. */
export const UPDATE_RESULT_FILE = ['config', 'update-result.json'] as const;

export const UNREADABLE_FILE_MESSAGE = 'status file unreadable, read as nothing yet';

/**
 * A JSON file under the data folder, checked against `schema`: null when it isn't there, and null
 * when it can't be read or doesn't fit, logged by its name (never with what it holds).
 */
export function readDataFile<T>(
  dataDir: string,
  parts: readonly string[],
  schema: z.ZodType<T>,
  log: StatusLog,
): T | null {
  const file = parts[parts.length - 1] ?? '';
  let text: string;
  try {
    text = readFileSync(join(dataDir, ...parts), 'utf8');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return null;
    log.warn({ file, reason: code ?? 'unknown' }, UNREADABLE_FILE_MESSAGE);
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch {
    log.warn({ file, reason: 'not JSON' }, UNREADABLE_FILE_MESSAGE);
    return null;
  }
  const result = schema.safeParse(parsed);
  if (!result.success) {
    log.warn({ file, reason: 'unexpected shape' }, UNREADABLE_FILE_MESSAGE);
    return null;
  }
  return result.data;
}

/** The app's database, for reading the shop's settings. */
export type SettingsReader = Pick<AppDb, 'select'>;

/** `<dataDir>\key\backup-lock.json`, as `readDataFile` takes it. */
const BACKUP_LOCK_FILE = ['key', 'backup-lock.json'] as const;

/** The lock's sheet id for `BackupFacts.lockSheetId`: undefined when there is no readable lock. */
function lockSheetOf(lock: { sheet: { id: string } | null } | null): string | null | undefined {
  return lock === null ? undefined : (lock.sheet?.id ?? null);
}

/** Reads every fact the backup and update checks need, for the data folder `dataDir`. */
async function readBackupFacts(
  db: SettingsReader,
  dataDir: string,
  now: Date,
  log: StatusLog,
): Promise<BackupFacts> {
  const install = readInstallInfo(dataDir);
  return {
    now,
    place: await readOpsSetting(db, 'backupPlace', log),
    sheet: await readOpsSetting(db, 'recoverySheet', log),
    lockSheetId: lockSheetOf(readDataFile(dataDir, BACKUP_LOCK_FILE, lockFileSchema, log)),
    updateCheck: await readOpsSetting(db, 'updateCheck', log),
    updateDismissed: await readOpsSetting(db, 'updateDismissed', log),
    state: readDataFile(dataDir, ENGINE_STATE_FILE, engineStateSchema, log),
    updateResult: readDataFile(dataDir, UPDATE_RESULT_FILE, updateResultFileSchema, log),
    installed: install.ok ? install.info.version : null,
  };
}

function notChecked(why: string): PcChecks {
  const one = (id: PcCheckId): StatusCheck => ({
    id,
    state: 'na',
    line: NOT_CHECKED_LINES[id],
    details: [why],
  });
  return { network: one('network'), 'disk-encrypted': one('disk-encrypted') };
}

/** One run of the probe: when it started on the app clock, and its result once it has one. */
interface Run {
  startedAt: number;
  done: boolean;
  result: Promise<PcChecks>;
}

export interface StatusChecks {
  /** The status answer; `fresh` asks for a new probe run (at most every 10 s). */
  read(options: { fresh: boolean; log: StatusLog }): Promise<StatusResponse>;
}

export interface StatusOptions {
  config: Config;
  machine: OpsMachine;
  /** The app clock: the cache's ages come from it. The 15 s kill runs on real timers. */
  now: () => Date;
  /** Where the shop's settings are read; omitted, the backup and update checks read —. */
  db?: SettingsReader;
}

/** The status checks of one app: its probe cache lives as long as the app. */
export function createStatusChecks({ config, machine, now, db }: StatusOptions): StatusChecks {
  const since = now().toISOString();
  let last: Run | null = null;

  /** Runs the probe with its 15 s limit: a run past it is aborted (killed) and answers —. */
  async function probe(dataDir: string, log: StatusLog): Promise<PcChecks> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = couldntCheck(
      `The check took longer than ${String(PROBE_TIMEOUT_MS / 1000)} s and was stopped`,
    );
    const deadline = new Promise<PcChecks>((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        log.warn({ timeoutMs: PROBE_TIMEOUT_MS }, 'status probe timed out');
        resolve(timedOut);
      }, PROBE_TIMEOUT_MS);
    });
    // A probe that throws instead of rejecting is caught the same way.
    const ran = new Promise<string>((resolve) => {
      resolve(machine.runProbe(dataDir, controller.signal));
    }).then(
      (stdout) => probeChecks(stdout),
      (error: unknown) => {
        if (controller.signal.aborted) return timedOut;
        const reason = plainDetail(error instanceof Error ? error.message : String(error));
        log.warn({ reason }, 'status probe failed');
        return couldntCheck(`The check couldn’t run: ${reason}`);
      },
    );
    try {
      return await Promise.race([ran, deadline]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** The cached result, or a new run when it is too old; a run in flight is shared. */
  function pcChecks(dataDir: string, fresh: boolean, log: StatusLog): Promise<PcChecks> {
    const at = now().getTime();
    if (last !== null) {
      const age = at - last.startedAt;
      const fresher = fresh ? FRESH_EVERY_MS : STATUS_CACHE_MS;
      // A clock moved back makes the age negative: that reads as stale, so it never sticks.
      if (!last.done || (age >= 0 && age < fresher)) return last.result;
    }
    const run: Run = { startedAt: at, done: false, result: probe(dataDir, log) };
    void run.result.then(() => {
      run.done = true;
    });
    last = run;
    return run.result;
  }

  /** The backup and update checks: read on an installed Rampart only, never cached. */
  async function backupChecksFor(log: StatusLog): Promise<Record<BackupCheckId, Evaluated>> {
    if (!config.installed || config.dataDir === null) {
      return backupChecksNa(
        'Not checked: only Rampart installed by Setup makes backups and updates',
        `Rampart runs in ${startMode(config)} mode here, not installed by Setup`,
      );
    }
    if (db === undefined) {
      return backupChecksNa('Couldn’t check: Rampart couldn’t read its settings', 'No database');
    }
    return backupChecks(await readBackupFacts(db, config.dataDir, now(), log));
  }

  /** How a cut-short restore ended, for 7 days after: read on an installed Rampart only. */
  function restoreNotice(log: StatusLog): StatusResponse['restoreNotice'] {
    if (!config.installed || config.dataDir === null) return null;
    const result = readDataFile(config.dataDir, RESTORE_NOTICE_FILE, restoreResultFileSchema, log);
    return restoreNoticeFor(result, now());
  }

  return {
    async read({ fresh, log }) {
      const dataDir = config.installed && machine.platform === 'win32' ? config.dataDir : null;
      const probed = dataDir !== null;
      const pc =
        dataDir !== null
          ? await pcChecks(dataDir, fresh, log)
          : notChecked(
              !config.installed
                ? `Rampart runs in ${startMode(config)} mode here, not installed by Setup`
                : machine.platform !== 'win32'
                  ? `This computer runs ${machine.platform}, not Windows`
                  : 'No data folder is set',
            );
      const running: StatusCheck = {
        id: 'running',
        state: 'go',
        line: 'Rampart is running',
        details: [`Answering since ${since}`],
      };
      const backups = await backupChecksFor(log);
      // In STATUS_CHECKS order.
      const checks = [
        running,
        backups.backup.check,
        backups['backup-test'].check,
        backups['recovery-sheet'].check,
        pc.network,
        pc['disk-encrypted'],
        backups.updates.check,
      ];
      const todos: Partial<Record<StatusCheckId, Todo>> = {};
      for (const id of BACKUP_CHECK_IDS) {
        const { todo } = backups[id];
        if (todo !== null) todos[id] = todo;
      }
      const checkedAt = probed && last !== null ? new Date(last.startedAt).toISOString() : null;
      return {
        answer: answerFor(checks, todos),
        checks,
        details: statusDetails(config, checkedAt, log),
        restoreNotice: restoreNotice(log),
      };
    },
  };
}

/**
 * "Details for your IT helper": the version, the mode, the ports, the server names and the data
 * folder, from install.json when installed. Never the database URL, a password or a key.
 */
export function statusDetails(config: Config, checkedAt: string | null, log: StatusLog): string[] {
  const mode = startMode(config);
  if (!config.installed || config.dataDir === null) {
    return [
      'Version: not recorded (not installed by Setup)',
      `Mode: ${mode}`,
      `Ports: app ${String(config.port)}`,
      'Server names: none recorded',
      'Data folder: none (not installed)',
    ];
  }
  const read = readInstallInfo(config.dataDir);
  if (!read.ok) {
    log.warn({ problem: read.problem }, 'install.json unreadable for the status page');
    return [
      'Version: not recorded',
      `Mode: ${mode}`,
      `Ports: app ${String(config.port)}`,
      `install.json ${read.problem}`,
      `Data folder: ${config.dataDir}`,
      ...(checkedAt === null ? [] : [`Computer checked: ${checkedAt}`]),
    ];
  }
  const { info } = read;
  if (info.badKeys.length > 0) {
    log.warn({ keys: info.badKeys }, 'install.json keys unreadable for the status page');
  }
  const portText = (port: number | null) => (port === null ? 'not recorded' : String(port));
  // The recorded app port, and the one this process listens on when they differ.
  const appPort =
    info.ports.app === null || info.ports.app === config.port
      ? String(config.port)
      : `${String(info.ports.app)} (listening on ${String(config.port)})`;
  return [
    `Version: ${info.version ?? 'not recorded'}`,
    `Mode: ${mode}`,
    `Ports: HTTPS ${portText(info.ports.https)}, app ${appPort}, Postgres ${portText(info.ports.postgres)}`,
    `Server names: ${info.serverNames.length === 0 ? 'none recorded' : info.serverNames.join(', ')}`,
    `Data folder: ${config.dataDir}`,
    ...(checkedAt === null ? [] : [`Computer checked: ${checkedAt}`]),
  ];
}
