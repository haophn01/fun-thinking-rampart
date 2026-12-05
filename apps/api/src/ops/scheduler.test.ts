import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EngineState } from '../contract';
import type { EngineAnswer } from './runners';
import {
  BACKUP_EVERY_MS,
  RETRY_AFTER_FAILURE_MS,
  SCHEDULE_EVERY_MS,
  SCHEDULE_FIRST_MS,
  TEST_EVERY_MS,
  createBackupScheduler,
  type BackupScheduler,
  type ScheduleView,
  type SchedulerJobs,
} from './scheduler';

const START = new Date('2026-12-01T08:00:00.000Z');
const HOUR = 3_600_000;
const MINUTE = 60_000;
const BACKUP_ID = '11111111-1111-4111-8111-111111111111';
const FILE = 'Rampart-backup-20261201T080000Z.rampart';

const silentLog = { info: () => undefined, warn: () => undefined };

const emptyState = (): EngineState => ({
  schema: 1,
  lastBackup: null,
  lastGood: null,
  lastTest: null,
  lastGoodTest: null,
  relock: null,
});

type Job = 'relock' | 'run' | 'test';

/**
 * A stand-in for the engine behind the jobs: each call is recorded with the clock's time, and
 * by default works and writes the state the real engine would. `hold` makes the next call wait
 * until released; `fail` makes a kind fail as the engine does, recording the failure.
 */
function fakeEngine() {
  const state = emptyState();
  const calls: { job: Job; at: string }[] = [];
  const failing = new Set<Job>();
  let held: (() => void) | null = null;
  let holdNext = false;
  let running = false;
  const at = () => new Date().toISOString();

  async function call(job: Job): Promise<EngineAnswer> {
    if (running) {
      return { ok: false, command: job, code: 'busy', message: 'busy' };
    }
    running = true;
    calls.push({ job, at: at() });
    try {
      if (holdNext) {
        holdNext = false;
        await new Promise<void>((resolve) => {
          held = resolve;
        });
      }
      const failed = failing.has(job);
      if (job === 'relock') {
        state.relock = { at: at(), outcome: failed ? 'failed' : 'ok', pending: failed ? 2 : 0 };
        return failed
          ? { ok: false, command: 'relock', code: 'place_unreachable', message: 'gone' }
          : { ok: true, command: 'relock', result: { relocked: 1, current: 0, pending: 0 } };
      }
      if (job === 'run') {
        if (failed) {
          state.lastBackup = {
            at: at(),
            outcome: 'failed',
            kind: 'daily',
            file: null,
            bytes: null,
            code: 'place_unreachable',
            message: 'gone',
          };
          return { ok: false, command: 'run', code: 'place_unreachable', message: 'gone' };
        }
        state.lastBackup = {
          at: at(),
          outcome: 'ok',
          kind: 'daily',
          file: FILE,
          bytes: 10,
          code: null,
          message: null,
        };
        state.lastGood = { at: at(), file: FILE, backupId: BACKUP_ID };
        return { ok: true, command: 'run', result: { file: FILE, backupId: BACKUP_ID, bytes: 10 } };
      }
      if (failed) {
        state.lastTest = {
          at: at(),
          outcome: 'failed',
          backupId: BACKUP_ID,
          code: 'backup_damaged',
          message: 'bad',
        };
        return { ok: false, command: 'test', code: 'backup_damaged', message: 'bad' };
      }
      state.lastTest = { at: at(), outcome: 'ok', backupId: BACKUP_ID, code: null, message: null };
      state.lastGoodTest = { at: at(), backupId: BACKUP_ID };
      return { ok: true, command: 'test', result: { backupId: BACKUP_ID, tables: 3, files: 1 } };
    } finally {
      running = false;
    }
  }

  const jobs: SchedulerJobs = {
    relock: () => call('relock') as Promise<EngineAnswer<'relock'>>,
    backUp: () => call('run') as Promise<EngineAnswer<'run'>>,
    test: () => call('test') as Promise<EngineAnswer<'test'>>,
  };
  return {
    state,
    calls,
    jobs,
    jobsCalled: () => calls.map((one) => one.job),
    fail: (job: Job) => failing.add(job),
    heal: (job: Job) => failing.delete(job),
    holdNext: () => {
      holdNext = true;
    },
    release: () => {
      held?.();
      held = null;
    },
    /** The engine is busy with something the scheduler didn't start (Back up now). */
    occupy: () => {
      running = true;
      return () => {
        running = false;
      };
    },
  };
}

const schedulers: BackupScheduler[] = [];

function scheduler(
  engine: ReturnType<typeof fakeEngine>,
  view: Partial<Omit<ScheduleView, 'state'>> = {},
  installed = true,
): BackupScheduler {
  const made = createBackupScheduler({
    installed,
    jobs: engine.jobs,
    read: () =>
      Promise.resolve({
        state: structuredClone(engine.state),
        ready: view.ready ?? true,
        sheetConfirmedAt: view.sheetConfirmedAt ?? START.toISOString(),
      }),
    now: () => new Date(),
    log: silentLog,
  });
  schedulers.push(made);
  return made;
}

beforeEach(() => {
  vi.useFakeTimers({ now: START });
});

afterEach(() => {
  for (const made of schedulers.splice(0)) made.stop();
  vi.useRealTimers();
});

describe('backups run every day, the test every week, one at a time', () => {
  it('keeps the contract’s timings', () => {
    expect(SCHEDULE_FIRST_MS).toBe(60_000);
    expect(SCHEDULE_EVERY_MS).toBe(15 * MINUTE);
    expect(BACKUP_EVERY_MS).toBe(24 * HOUR);
    expect(RETRY_AFTER_FAILURE_MS).toBe(HOUR);
    expect(TEST_EVERY_MS).toBe(7 * 24 * HOUR);
  });

  it('starts 60 s after start: a pending re-lock first, then a backup, then a test', async () => {
    const engine = fakeEngine();
    scheduler(engine).start();
    await vi.advanceTimersByTimeAsync(SCHEDULE_FIRST_MS - 1);
    expect(engine.calls).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(engine.jobsCalled()).toEqual(['relock', 'run', 'test']);
    // Every 15 min after that, nothing more is due.
    await vi.advanceTimersByTimeAsync(4 * SCHEDULE_EVERY_MS);
    expect(engine.jobsCalled()).toEqual(['relock', 'run', 'test']);
  });

  it('re-locks once a new sheet is confirmed, and again while files are still pending', async () => {
    const engine = fakeEngine();
    engine.state.relock = { at: START.toISOString(), outcome: 'ok', pending: 0 };
    engine.state.lastGood = { at: START.toISOString(), file: FILE, backupId: BACKUP_ID };
    engine.state.lastGoodTest = { at: START.toISOString(), backupId: BACKUP_ID };
    // The sheet was confirmed after the last re-lock.
    const confirmed = new Date(START.getTime() + MINUTE).toISOString();
    scheduler(engine, { sheetConfirmedAt: confirmed }).start();
    engine.fail('relock');
    await vi.advanceTimersByTimeAsync(SCHEDULE_FIRST_MS);
    expect(engine.jobsCalled()).toEqual(['relock']);
    // The failed re-lock left files pending: it is tried again after an hour, not before.
    await vi.advanceTimersByTimeAsync(HOUR - SCHEDULE_EVERY_MS);
    expect(engine.jobsCalled()).toEqual(['relock']);
    engine.heal('relock');
    await vi.advanceTimersByTimeAsync(SCHEDULE_EVERY_MS);
    expect(engine.jobsCalled()).toEqual(['relock', 'relock']);
    await vi.advanceTimersByTimeAsync(2 * HOUR);
    expect(engine.jobsCalled()).toEqual(['relock', 'relock']);
  });

  it('backs up when the last good backup is 24 h old, and hourly after a failure', async () => {
    const engine = fakeEngine();
    scheduler(engine).start();
    await vi.advanceTimersByTimeAsync(SCHEDULE_FIRST_MS);
    expect(engine.jobsCalled()).toEqual(['relock', 'run', 'test']);
    const firstBackup = Date.parse(engine.calls[1]?.at ?? '');

    // Not before 24 h.
    await vi.advanceTimersByTimeAsync(firstBackup + BACKUP_EVERY_MS - Date.now() - 1);
    expect(engine.jobsCalled()).toEqual(['relock', 'run', 'test']);
    // The first tick at or after 24 h backs up; it fails.
    engine.fail('run');
    await vi.advanceTimersByTimeAsync(SCHEDULE_EVERY_MS);
    expect(engine.jobsCalled()).toEqual(['relock', 'run', 'test', 'run']);
    const failedAt = Date.parse(engine.calls[3]?.at ?? '');
    expect(failedAt - firstBackup).toBeGreaterThanOrEqual(BACKUP_EVERY_MS);
    expect(failedAt - firstBackup).toBeLessThan(BACKUP_EVERY_MS + SCHEDULE_EVERY_MS);

    // Within the hour after a failure, nothing; at the hour, again.
    await vi.advanceTimersByTimeAsync(HOUR - SCHEDULE_EVERY_MS);
    expect(engine.jobsCalled()).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(SCHEDULE_EVERY_MS);
    expect(engine.jobsCalled()).toEqual(['relock', 'run', 'test', 'run', 'run']);
    expect(Date.parse(engine.calls[4]?.at ?? '') - failedAt).toBe(HOUR);
    // It works now: the next is a day later.
    engine.heal('run');
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(engine.jobsCalled()).toEqual(['relock', 'run', 'test', 'run', 'run', 'run']);
    await vi.advanceTimersByTimeAsync(BACKUP_EVERY_MS - 2 * SCHEDULE_EVERY_MS);
    expect(engine.jobsCalled()).toHaveLength(6);
  });

  it('tests a good backup when the last good test is 7 days old', async () => {
    const engine = fakeEngine();
    scheduler(engine).start();
    await vi.advanceTimersByTimeAsync(SCHEDULE_FIRST_MS);
    const firstTest = Date.parse(engine.calls[2]?.at ?? '');
    const tests = () => engine.calls.filter((one) => one.job === 'test');

    await vi.advanceTimersByTimeAsync(firstTest + TEST_EVERY_MS - Date.now() - 1);
    expect(tests()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(SCHEDULE_EVERY_MS);
    expect(tests()).toHaveLength(2);
    const second = Date.parse(tests()[1]?.at ?? '');
    expect(second - firstTest).toBeGreaterThanOrEqual(TEST_EVERY_MS);
    expect(second - firstTest).toBeLessThan(TEST_EVERY_MS + SCHEDULE_EVERY_MS);
    // A test always comes after the day's backup in the same round.
    const round = engine.calls.filter((one) => Math.abs(Date.parse(one.at) - second) < MINUTE);
    expect(round.map((one) => one.job)).toEqual(['run', 'test']);
  });

  it('retries a failed test after an hour, not every round', async () => {
    const engine = fakeEngine();
    engine.fail('test');
    scheduler(engine).start();
    await vi.advanceTimersByTimeAsync(SCHEDULE_FIRST_MS);
    const tests = () => engine.calls.filter((one) => one.job === 'test');
    expect(tests()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(HOUR - SCHEDULE_EVERY_MS);
    expect(tests()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(SCHEDULE_EVERY_MS);
    expect(tests()).toHaveLength(2);
  });

  it('never tests without a good backup, and does nothing until backups are set up', async () => {
    const engine = fakeEngine();
    engine.fail('run');
    scheduler(engine).start();
    await vi.advanceTimersByTimeAsync(SCHEDULE_FIRST_MS);
    expect(engine.jobsCalled()).toEqual(['relock', 'run']);

    const idle = fakeEngine();
    scheduler(idle, { ready: false, sheetConfirmedAt: null }).start();
    await vi.advanceTimersByTimeAsync(2 * BACKUP_EVERY_MS);
    expect(idle.calls).toEqual([]);
  });

  it('never runs two at once: a long backup holds the next rounds', async () => {
    const engine = fakeEngine();
    engine.state.relock = { at: START.toISOString(), outcome: 'ok', pending: 0 };
    engine.holdNext();
    scheduler(engine).start();
    await vi.advanceTimersByTimeAsync(SCHEDULE_FIRST_MS);
    expect(engine.jobsCalled()).toEqual(['run']);
    // Six hours of rounds while the backup runs: none starts anything.
    await vi.advanceTimersByTimeAsync(6 * HOUR);
    expect(engine.jobsCalled()).toEqual(['run']);
    engine.release();
    await vi.advanceTimersByTimeAsync(0);
    // The round that waited goes on to its test once the backup is done.
    expect(engine.jobsCalled()).toEqual(['run', 'test']);
  });

  it('leaves the engine to a command it didn’t start, and comes back next round', async () => {
    const engine = fakeEngine();
    const free = engine.occupy();
    scheduler(engine).start();
    await vi.advanceTimersByTimeAsync(SCHEDULE_FIRST_MS);
    expect(engine.calls).toEqual([]);
    free();
    // Busy isn't a failure: the next round, 15 min later, runs everything.
    await vi.advanceTimersByTimeAsync(SCHEDULE_EVERY_MS);
    expect(engine.jobsCalled()).toEqual(['relock', 'run', 'test']);
  });

  it('backs up when the last good backup is dated ahead of the clock (the clock was moved back)', async () => {
    const engine = fakeEngine();
    const ahead = new Date(START.getTime() + 30 * BACKUP_EVERY_MS).toISOString();
    engine.state.relock = { at: START.toISOString(), outcome: 'ok', pending: 0 };
    engine.state.lastGood = { at: ahead, file: FILE, backupId: BACKUP_ID };
    engine.state.lastGoodTest = { at: ahead, backupId: BACKUP_ID };
    scheduler(engine).start();
    await vi.advanceTimersByTimeAsync(SCHEDULE_FIRST_MS);
    expect(engine.jobsCalled()).toEqual(['run', 'test']);
  });

  it('never runs outside installed mode', async () => {
    const engine = fakeEngine();
    scheduler(engine, {}, false).start();
    await vi.advanceTimersByTimeAsync(2 * BACKUP_EVERY_MS);
    expect(engine.calls).toEqual([]);
  });

  it('stops on close, and a round in flight starts nothing more', async () => {
    const engine = fakeEngine();
    engine.holdNext();
    const made = scheduler(engine);
    made.start();
    await vi.advanceTimersByTimeAsync(SCHEDULE_FIRST_MS);
    expect(engine.jobsCalled()).toEqual(['relock']);
    made.stop();
    engine.release();
    await vi.advanceTimersByTimeAsync(2 * BACKUP_EVERY_MS);
    expect(engine.jobsCalled()).toEqual(['relock']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('starts once, however often start is called', async () => {
    const engine = fakeEngine();
    const made = scheduler(engine);
    made.start();
    made.start();
    await vi.advanceTimersByTimeAsync(SCHEDULE_FIRST_MS);
    expect(engine.jobsCalled()).toEqual(['relock', 'run', 'test']);
  });
});
