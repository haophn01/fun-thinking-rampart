import { getSealed, StorageError, type FileStore } from '../../storage';
import { recordAudit } from '../audit/record';
import type { FileCheckLastPass, FileCheckState } from '../contract';
import { writeTx, type AppDb, type AppTx } from '../db';
import type { DerivedKeys } from '../security/secrets';
import type { AntivirusFacts, AntivirusInfo, ScanResult, Scanner } from '../uploads/scan';
import { recordScan, scanStates, storedFiles, type StoredFile } from '../uploads/scan-store';
import { antivirusName, noneOn } from './antivirus-probe';
import { readOpsSetting, writeOpsSetting, type WriteContext } from './settings';

// The re-check of stored files (sprint scan): "Check all files now" and the monthly night pass.
// A pass asks the PC's antivirus about each distinct stored file once, reading a sealed CUI file
// as its plaintext, and records each real answer beside its audit event in a short `writeTx` of
// its own: no transaction is open while the antivirus reads a file, so uploads and every other
// write go on meanwhile. A pass deletes nothing and writes no file; a missing or changed file is
// counted and logged by its SHA-256, and an unanswered file changes nothing. One pass at a time.
//
// A pass is bounded: a PC whose antivirus doesn't answer costs up to ~0.5 s a file (the scanner
// asks a not-ready antivirus twice more, 250 ms apart), so after `UNANSWERED_LIMIT` unanswered
// files in a row the pass stops asking and counts every file left as not checked. It still
// reads each one, so a missing file is still counted.
//
// The night pass runs only in an installed Rampart, on an unref'd timer: every 10 minutes a
// round starts a pass when the local hour is 1–4 and the last pass (either kind) started at least
// 30 days ago, or none ever ran. Rampart never registers a Windows task for it.

/** How often a night round looks whether a pass is due. */
export const RECHECK_ROUND_EVERY_MS = 10 * 60_000;
/** A night pass is due this long after the last pass started. */
export const RECHECK_EVERY_MS = 30 * 24 * 3_600_000;
/** The local hours (inclusive) a night pass may start in. */
export const NIGHT_FIRST_HOUR = 1;
export const NIGHT_LAST_HOUR = 4;
/** After a night pass that failed, the next night try waits this long. */
export const NIGHT_RETRY_MS = 24 * 3_600_000;
/** Unanswered files in a row after which a pass stops asking the antivirus. */
export const UNANSWERED_LIMIT = 3;
/** How long `stop` waits for the file in hand before it lets the app close anyway. */
export const STOP_WAIT_MS = 5_000;
/** The answer that counts a clean scan as unanswered (as uploads do). */
export const NONE_ON_REASON = 'Windows reports no antivirus turned on';

export interface RecheckLog {
  info(fields: Record<string, unknown>, message: string): void;
  warn(fields: Record<string, unknown>, message: string): void;
}

export interface RecheckOptions {
  db: AppDb;
  store: FileStore;
  /** `cuiFile` opens sealed CUI files. */
  keys: Pick<DerivedKeys, 'cuiFile'>;
  scanner: Scanner;
  antivirus: AntivirusInfo;
  /** Only an installed Rampart runs the night pass. */
  installed: boolean;
  /** The app clock. Rounds run on real timers. */
  now: () => Date;
  /** The hour (0–23) the night is read in: this PC's local time by default. */
  hourOf?: (at: Date) => number;
  log: RecheckLog;
  /** How long `stop` waits for a pass in flight. Default `STOP_WAIT_MS`. */
  stopWaitMs?: number;
}

export interface Recheck {
  /** Starts the night rounds on an installed Rampart (once); elsewhere does nothing. */
  start(): void;
  /**
   * Stops the rounds and any pass after the file in hand (that pass records no `lastPass`),
   * waiting for it at most `stopWaitMs`.
   */
  stop(): Promise<void>;
  /** One night round now: a pass when one is due. Does nothing when not installed or stopped. */
  round(): Promise<void>;
  /**
   * Starts a pass by `by` (an admin's id), unless one runs: then it starts nothing and answers
   * the running pass. Answers the pass's record when it ends, or null when it was cut short or
   * failed. Never rejects.
   */
  runNow(by: string, requestId?: string | null): Promise<FileCheckLastPass | null>;
  /** Whether a pass runs, and the last one recorded. */
  state(): Promise<FileCheckState>;
}

/** What one file's answer does: recorded with its event, or counted. */
type Outcome = 'clean' | 'threat' | 'notChecked' | 'missing';

/** Who a pass is by: an admin and their request, or nobody (the night pass). */
interface Starter {
  by: string | null;
  requestId: string | null;
}

/** Whether `at` (ms) is less than `span` before `now`; a time ahead of the clock is not recent. */
const within = (at: number | null, span: number, now: number): boolean =>
  at !== null && now - at >= 0 && now - at < span;

const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** Whether a night pass is due at `now`, in local hour `hour`, after a pass started at `last`. */
export function nightPassDue(last: string | null, now: Date, hour: number): boolean {
  if (hour < NIGHT_FIRST_HOUR || hour > NIGHT_LAST_HOUR) return false;
  if (last === null) return true;
  const at = Date.parse(last);
  return Number.isNaN(at) || !within(at, RECHECK_EVERY_MS, now.getTime());
}

/** The re-check for one app. Nothing runs until `runNow`, or `start` on an installed Rampart. */
export function createRecheck({
  db,
  store,
  keys,
  scanner,
  antivirus,
  installed,
  now,
  hourOf = (at) => at.getHours(),
  log,
  stopWaitMs = STOP_WAIT_MS,
}: RecheckOptions): Recheck {
  let timer: ReturnType<typeof setInterval> | null = null;
  let started = false;
  let stopped = false;
  let running: Promise<FileCheckLastPass | null> | null = null;
  /** When a night pass that failed started (ms), so the next try waits for the next night. */
  let nightFailedAt: number | null = null;

  /** Read afresh after each await: `stop` may have run meanwhile. */
  const isStopped = () => stopped;

  // `AntivirusInfo`'s one method, bound: src/db/seam.test.ts reads any empty-argument call of a
  // method by that name as a SQLite call.
  const readFacts: () => Promise<AntivirusFacts> = antivirus.get.bind(antivirus);

  const lastPass = async (): Promise<FileCheckLastPass | null> =>
    (await readOpsSetting(db, 'fileCheck', log))?.lastPass ?? null;

  /** The file's bytes (a sealed one opened), or null when it is missing or changed. */
  async function bytesOf(file: StoredFile): Promise<Uint8Array | null> {
    try {
      return file.sealed
        ? await getSealed(store, keys.cuiFile, file.storageKey, file.sha256)
        : await store.get(file.storageKey, file.sha256);
    } catch (error) {
      if (!(error instanceof StorageError)) throw error;
      log.warn(
        { sha256: file.sha256, kind: error.kind },
        'a stored file is missing or changed; the re-check left it as it is',
      );
      return null;
    }
  }

  /** Records a real answer for `file`, with its event when it newly is or no longer is a threat. */
  async function record(
    tx: AppTx,
    file: StoredFile,
    answer: Extract<ScanResult, { kind: 'clean' | 'threat' }>,
    name: string | null,
    starter: Starter,
  ): Promise<void> {
    const at = now();
    const before = (await scanStates(tx, [file.sha256])).get(file.sha256) ?? null;
    const threat = answer.kind === 'threat' ? answer.threat : null;
    const previous = await recordScan(tx, {
      sha256: file.sha256,
      state: answer.kind,
      antivirus: name,
      threat,
      at,
    });
    const event = {
      at,
      actorUserId: starter.by,
      entityType: 'stored_file',
      entityId: file.sha256,
      requestId: starter.requestId,
    };
    if (answer.kind === 'threat' && previous !== 'threat') {
      await recordAudit(tx, {
        ...event,
        action: 'file.threat_found',
        before: previous === null ? null : { state: previous },
        after: { threat, antivirus: name, uses: file.uses },
      });
    } else if (answer.kind === 'clean' && previous === 'threat') {
      await recordAudit(tx, {
        ...event,
        action: 'file.threat_cleared',
        before: {
          state: 'threat',
          threat: before?.threat ?? null,
          antivirus: before?.antivirus ?? null,
        },
        after: { state: 'clean', antivirus: name, uses: file.uses },
      });
    }
  }

  /** One pass over every stored file; null when `stop` cut it short. */
  async function pass(starter: Starter): Promise<FileCheckLastPass | null> {
    const startedAt = now();
    const files = await storedFiles(db);
    const facts = await readFacts();
    const name = antivirusName(facts);
    const nobodyOn = noneOn(facts);
    const counts: Record<Outcome, number> = { clean: 0, threat: 0, notChecked: 0, missing: 0 };
    let unanswered = 0;
    log.info({ files: files.length, by: starter.by }, 'stored files re-check starting');

    for (const file of files) {
      if (isStopped()) {
        log.info({}, 'stored files re-check stopped with the app; no pass recorded');
        return null;
      }
      const bytes = await bytesOf(file);
      if (bytes === null) {
        counts.missing += 1;
        continue;
      }
      if (unanswered >= UNANSWERED_LIMIT) {
        counts.notChecked += 1;
        continue;
      }
      let answer = await scanner.scan(bytes, file.uses[0]?.fileName ?? file.sha256);
      // As on upload: a clean answer while Windows says no antivirus is on checked nothing.
      if (answer.kind === 'clean' && nobodyOn)
        answer = { kind: 'unavailable', reason: NONE_ON_REASON };
      if (answer.kind === 'unavailable') {
        counts.notChecked += 1;
        unanswered += 1;
        if (unanswered === UNANSWERED_LIMIT) {
          log.warn(
            { reason: answer.reason, unanswered },
            'the antivirus is not answering; the re-check stops asking and counts the rest not checked',
          );
        }
        continue;
      }
      unanswered = 0;
      const known = answer;
      await writeTx(db, (tx) => record(tx, file, known, name, starter));
      counts[known.kind] += 1;
    }
    if (isStopped()) return null;

    const done: FileCheckLastPass = {
      startedAt: startedAt.toISOString(),
      finishedAt: now().toISOString(),
      checked: files.length,
      clean: counts.clean,
      threats: counts.threat,
      notChecked: counts.notChecked,
      missing: counts.missing,
      by: starter.by,
    };
    // The night pass is by nobody: no user and no request, as the audit log records the system.
    const context = {
      actorUserId: starter.by,
      requestId: starter.requestId,
      at: now(),
      log,
    } as unknown as WriteContext;
    await writeTx(db, (tx) =>
      writeOpsSetting(tx, 'fileCheck', { lastPass: done }, 'ops.files_checked', context),
    );
    log.info({ ...done }, 'stored files re-check done');
    return done;
  }

  /** Starts a pass unless one runs (then answers that one). Never rejects. */
  function begin(starter: Starter): Promise<FileCheckLastPass | null> {
    if (running !== null) return running;
    if (stopped) return Promise.resolve(null);
    const current = pass(starter)
      .catch((error: unknown) => {
        log.warn({ reason: reasonOf(error) }, 'stored files re-check failed');
        return null;
      })
      .finally(() => {
        running = null;
      });
    running = current;
    return current;
  }

  async function round(): Promise<void> {
    if (!installed || stopped || running !== null) return;
    try {
      const at = now();
      if (within(nightFailedAt, NIGHT_RETRY_MS, at.getTime())) return;
      const last = await lastPass();
      if (!nightPassDue(last?.startedAt ?? null, at, hourOf(at))) return;
      const done = await begin({ by: null, requestId: null });
      if (done === null && !isStopped()) nightFailedAt = at.getTime();
    } catch (error) {
      log.warn({ reason: reasonOf(error) }, 'stored files re-check round failed');
    }
  }

  return {
    start() {
      if (!installed || started || stopped) return;
      started = true;
      timer = setInterval(() => void round(), RECHECK_ROUND_EVERY_MS);
      timer.unref();
    },
    async stop() {
      stopped = true;
      if (timer !== null) clearInterval(timer);
      timer = null;
      if (running === null) return;
      let wait: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        running,
        new Promise<void>((resolve) => {
          wait = setTimeout(resolve, stopWaitMs);
          wait.unref();
        }),
      ]);
      clearTimeout(wait);
    },
    round,
    runNow(by, requestId = null) {
      return begin({ by, requestId });
    },
    async state() {
      return { running: running !== null, lastPass: await lastPass() };
    },
  };
}
