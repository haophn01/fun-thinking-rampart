import type { EngineState } from '../contract';
import type { EngineAnswer } from './runners';

// The backup schedule (contract "Ops api" › The schedule): an installed Rampart backs itself up,
// not Windows Task Scheduler, so backups run as the Rampart account and a PC that was off at
// night catches up once it's back. A round runs 60 s after start and every 15 min after that.
// Each round, in this order: a pending re-lock; a backup when the last good one is 24 h old (or
// there is none), at least an hour after a failed attempt; a test when the last good test is 7
// days old (or there is none) and a good backup exists, also at least an hour after a failure.
// One round at a time, and one engine command at a time: when the engine is busy with something
// else (Back up now), the round ends and the next one tries again. Rounds stop when the app closes.

/** The first round, after the app starts. */
export const SCHEDULE_FIRST_MS = 60_000;
/** Every round after the first. */
export const SCHEDULE_EVERY_MS = 15 * 60_000;
/** A backup is due when the last good one is this old. */
export const BACKUP_EVERY_MS = 24 * 3_600_000;
/** A job that failed waits this long before it is tried again. */
export const RETRY_AFTER_FAILURE_MS = 3_600_000;
/** A test restore is due when the last good test is this old. */
export const TEST_EVERY_MS = 7 * 24 * 3_600_000;

/** What a round decides from: the engine's state file and the shop's settings. */
export interface ScheduleView {
  /** `<dataDir>\backup\state.json`; null when there is none yet (or it can't be read). */
  state: EngineState | null;
  /** A backup place and an active Recovery Sheet are set: without them nothing is due. */
  ready: boolean;
  /** When the active sheet was confirmed: a re-lock older than that is due. */
  sheetConfirmedAt: string | null;
}

/** The engine commands a round runs (through the app's gate, so a re-lock never meets a listing). */
export interface SchedulerJobs {
  relock(): Promise<EngineAnswer<'relock'>>;
  /** `run --reason daily`. */
  backUp(): Promise<EngineAnswer<'run'>>;
  test(): Promise<EngineAnswer<'test'>>;
}

export interface SchedulerLog {
  info(fields: Record<string, unknown>, message: string): void;
  warn(fields: Record<string, unknown>, message: string): void;
}

export interface SchedulerOptions {
  /** Only an installed Rampart runs the schedule; anywhere else start does nothing. */
  installed: boolean;
  jobs: SchedulerJobs;
  read: () => Promise<ScheduleView>;
  /** The app clock. Rounds run on real timers. */
  now: () => Date;
  log: SchedulerLog;
}

export interface BackupScheduler {
  /** Starts the rounds (once; again does nothing). */
  start(): void;
  /** Stops the rounds; a round in flight starts no further job. */
  stop(): void;
}

export type ScheduledJob = 'relock' | 'backup' | 'test';
const ORDER: readonly ScheduledJob[] = ['relock', 'backup', 'test'];

/** When each job last failed in this app (a failure the state file may not hold). */
export type FailedAt = Partial<Record<ScheduledJob, number>>;

const ms = (iso: string | null | undefined): number | null => {
  if (iso === null || iso === undefined) return null;
  const at = Date.parse(iso);
  return Number.isNaN(at) ? null : at;
};

/**
 * Whether `at` (ms) is less than `span` before `now`. A time ahead of the clock (the clock was
 * moved back) is not recent: otherwise a wrong date once would hold backups off until it came.
 */
const within = (at: number | null, span: number, now: number): boolean =>
  at !== null && now - at >= 0 && now - at < span;

/** Whether `job` is due now. */
export function isDue(
  job: ScheduledJob,
  view: ScheduleView,
  now: number,
  failed: FailedAt,
): boolean {
  if (!view.ready || within(failed[job] ?? null, RETRY_AFTER_FAILURE_MS, now)) return false;
  const { state } = view;
  if (job === 'relock') {
    const confirmed = ms(view.sheetConfirmedAt);
    if (confirmed === null) return false;
    const last = state?.relock ?? null;
    if (last === null) return true;
    const lastAt = ms(last.at);
    if (last.outcome === 'failed' || last.pending > 0) {
      return !within(lastAt, RETRY_AFTER_FAILURE_MS, now);
    }
    return lastAt === null || lastAt < confirmed;
  }
  if (job === 'backup') {
    const last = state?.lastBackup ?? null;
    if (last?.outcome === 'failed' && within(ms(last.at), RETRY_AFTER_FAILURE_MS, now)) {
      return false;
    }
    const good = ms(state?.lastGood?.at);
    return good === null || !within(good, BACKUP_EVERY_MS, now);
  }
  if (state?.lastGood === null || state === null) return false;
  const last = state.lastTest;
  if (last?.outcome === 'failed' && within(ms(last.at), RETRY_AFTER_FAILURE_MS, now)) return false;
  const good = ms(state.lastGoodTest?.at);
  return good === null || !within(good, TEST_EVERY_MS, now);
}

/** The schedule for one app. Nothing runs until `start`, and only on an installed Rampart. */
export function createBackupScheduler({
  installed,
  jobs,
  read,
  now,
  log,
}: SchedulerOptions): BackupScheduler {
  let first: ReturnType<typeof setTimeout> | null = null;
  let every: ReturnType<typeof setInterval> | null = null;
  let started = false;
  let stopped = false;
  let inRound = false;
  const failed: FailedAt = {};

  const runJob = (job: ScheduledJob): Promise<EngineAnswer> =>
    job === 'relock' ? jobs.relock() : job === 'backup' ? jobs.backUp() : jobs.test();

  /** Read afresh after each await: `stop` may have run meanwhile. */
  const isStopped = () => stopped;

  /** One round: each due job in order; a busy engine ends it. */
  async function round(): Promise<void> {
    if (inRound || stopped) return;
    inRound = true;
    try {
      for (const job of ORDER) {
        if (isStopped()) return;
        const view = await read();
        if (isStopped() || !isDue(job, view, now().getTime(), failed)) continue;
        log.info({ job }, 'scheduled backup job starting');
        const answer = await runJob(job);
        if (answer.ok) {
          Reflect.deleteProperty(failed, job);
          log.info({ job }, 'scheduled backup job done');
          continue;
        }
        if (answer.code === 'busy') {
          log.info({ job }, 'scheduled backup job waits: another is running');
          return;
        }
        failed[job] = now().getTime();
        log.warn({ job, engineCode: answer.code }, 'scheduled backup job failed');
      }
    } catch (error) {
      log.warn(
        { reason: error instanceof Error ? error.message : String(error) },
        'backup round failed',
      );
    } finally {
      inRound = false;
    }
  }

  return {
    start() {
      if (!installed || started || stopped) return;
      started = true;
      first = setTimeout(() => {
        first = null;
        every = setInterval(() => void round(), SCHEDULE_EVERY_MS);
        every.unref();
        void round();
      }, SCHEDULE_FIRST_MS);
      first.unref();
    },
    stop() {
      stopped = true;
      if (first !== null) clearTimeout(first);
      if (every !== null) clearInterval(every);
      first = null;
      every = null;
    },
  };
}
