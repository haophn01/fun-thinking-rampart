import { getHelp } from '@rampart/catalog';
import type { FastifyInstance } from 'fastify';
import { AI_DRAFT_TIMEOUT_MS, type AiSettingRead } from '../contract';
import { writeTx, type AppDb } from '../db';
import { AppError } from '../errors';
import { effectiveOn, readAiSetting } from '../ops/ai';
import { OllamaError, type OllamaClient } from './ollama';
import { scoreDraft } from './rubric';
import {
  claim,
  countQueuedAfter,
  finishDrafted,
  finishFailed,
  nextQueued,
  purgeDiscarded,
  resetRunning,
  type AiDraftRow,
  type DraftWindow,
} from './store';
import { promptFor } from './workspace';

// The draft jobs: the one place a queued AI draft is written. Like the backup schedule, an
// installed Rampart runs them itself, on an unref'd timer: a round 60 s after start and every
// 60 s after that, one round at a time and one job at a time. Each round first purges the drafts
// a person discarded 30 or more days ago (even while AI drafts are off), then, only while AI
// drafts are effectively on, not paused, and inside the quiet hours (or for a row asked to run
// now), asks Ollama once whether it runs and drafts the queued rows oldest first. Every write is
// its own short `writeTx`: none is held while the model writes, so the app's own writes never
// wait for a draft. Rampart asks Ollama per request to keep the model loaded only while more
// drafts wait, and never changes Ollama's own settings.

/** Rounds come this often, the first this long after start. */
export const DRAFT_ROUND_EVERY_MS = 60_000;
/** After a version probe finds Ollama not running, rounds wait this long before asking again. */
export const OLLAMA_RECHECK_MS = 15 * 60_000;
/** After a job fails, no job starts for this long. */
export const FAILURE_PAUSE_MS = 60 * 60_000;
/** How long Ollama keeps the model loaded after a job while more drafts wait. */
export const KEEP_ALIVE_WHILE_MORE = '5m';
/** The failure of a job whose requirement has nothing to say by the time it runs. */
export const NOTHING_TO_SAY = 'Nothing to say yet: no objective is Met and there is no statement.';
/** The failure of a job that stopped on an error inside Rampart: the log has the rest. */
export const INTERNAL_FAILURE =
  "The draft stopped on a problem inside Rampart. Ask your IT helper to look at Rampart's log.";

export interface DraftJobsLog {
  info(fields: Record<string, unknown>, message: string): void;
  warn(fields: Record<string, unknown>, message: string): void;
}

export interface DraftJobsOptions {
  db: AppDb;
  ollama: OllamaClient;
  /** Only an installed Rampart runs the jobs; AI drafts are effectively off anywhere else. */
  installed: boolean;
  /** The app clock. Rounds run on real timers. */
  now: () => Date;
  /** The hour (0–23) the quiet hours are read in: this PC's local time by default. */
  hourOf?: (at: Date) => number;
  log: DraftJobsLog;
  /** Each draft's time limit. Default `AI_DRAFT_TIMEOUT_MS`. */
  timeoutMs?: number;
}

export interface DraftJobs {
  /**
   * On an installed Rampart: puts the rows a stop cut short back in the queue, then starts the
   * rounds (once; again, or after `stop`, does nothing). Elsewhere it does nothing.
   */
  start(): Promise<void>;
  /** Stops the rounds: a job in flight finishes and is stored, and no further job starts. */
  stop(): void;
  /** One round now; does nothing while another is in flight, or after `stop`. */
  round(): Promise<void>;
}

/** Ollama's qwen3 models reason first unless told not to; for other models `think` stays unset. */
function thinkFor(model: string): { think: false } | Record<string, never> {
  return model.startsWith('qwen3:') ? { think: false } : {};
}

/**
 * Whether `at` (ms) is less than `span` before `now`. A time ahead of the clock (the clock was
 * moved back) is not recent: a wrong date once must not hold drafting off until it comes.
 */
const within = (at: number | null, span: number, now: number): boolean =>
  at !== null && now - at >= 0 && now - at < span;

/** A failure's plain words for a person: the client's and the app's own, never anything else. */
function failureOf(error: unknown): string {
  if (error instanceof OllamaError || error instanceof AppError) return error.message;
  return INTERNAL_FAILURE;
}

/** What the log may say about an error: its kind or name, never a prompt or a model's text. */
function reasonOf(error: unknown): Record<string, unknown> {
  if (error instanceof OllamaError) return { kind: error.kind };
  if (error instanceof AppError) return { code: error.code };
  return { reason: error instanceof Error ? error.message : String(error) };
}

/** The draft jobs for one app. Nothing runs until `start`, and only on an installed Rampart. */
export function createDraftJobs({
  db,
  ollama,
  installed,
  now,
  hourOf = (at) => at.getHours(),
  log,
  timeoutMs = AI_DRAFT_TIMEOUT_MS,
}: DraftJobsOptions): DraftJobs {
  let timer: ReturnType<typeof setInterval> | null = null;
  let started = false;
  let stopped = false;
  let inRound = false;
  /** Rows a stop cut short that `start` couldn't put back yet. */
  let resetPending = false;
  /** When a job last failed (ms), for the hour's pause. */
  let failedAt: number | null = null;
  /** When a version probe last found Ollama not running (ms), for the 15-minute wait. */
  let notRunningAt: number | null = null;

  /** Read afresh after each await: `stop` may have run meanwhile. */
  const isStopped = () => stopped;

  const windowOf = (setting: AiSettingRead, at: Date): DraftWindow => ({
    hour: hourOf(at),
    quietHours: setting.quietHours,
  });

  async function requeueCutShort(): Promise<void> {
    const requeued = await writeTx(db, (tx) => resetRunning(tx));
    resetPending = false;
    if (requeued > 0) log.info({ requeued }, 'AI drafts a stop cut short are queued again');
  }

  /**
   * The settings a job may run under now, or null to end the round: AI drafts effectively on,
   * no failure in the last hour, and the clock where the round reads it.
   */
  async function readyToRun(): Promise<{ setting: AiSettingRead; window: DraftWindow } | null> {
    const at = now();
    const setting = await readAiSetting(db, log);
    if (!effectiveOn(installed, setting)) return null;
    if (within(failedAt, FAILURE_PAUSE_MS, at.getTime())) return null;
    return { setting, window: windowOf(setting, at) };
  }

  /** Fails a claimed row in plain words (NUL removed by the store). */
  async function fail(row: AiDraftRow, failure: string): Promise<void> {
    await writeTx(db, (tx) => finishFailed(tx, row.id, { failure, at: now() }));
  }

  /**
   * One claimed row: its prompt built fresh, then the model's draft and its checks stored, or a
   * failure. Answers false when the round must end (a failure pauses drafting).
   */
  async function runJob(
    row: AiDraftRow,
    setting: AiSettingRead,
    window: DraftWindow,
  ): Promise<boolean> {
    const ids = { draftId: row.id, requirementId: row.requirementId };
    let built;
    try {
      built = await promptFor(db, row.assessmentId, row.requirementId);
    } catch (error) {
      // The records, not Ollama: this row fails, and the next may still run.
      log.warn({ ...ids, ...reasonOf(error) }, 'AI draft failed: its prompt could not be built');
      await fail(row, failureOf(error));
      return true;
    }
    const { result, objectives } = built;
    if (result.kind === 'nothing-to-say') {
      log.info(ids, 'AI draft has nothing to say yet');
      await fail(row, NOTHING_TO_SAY);
      return true;
    }
    try {
      const more = await countQueuedAfter(db, row.id, window);
      log.info(ids, 'AI draft starting');
      const answer = await ollama.generate({
        model: setting.model,
        prompt: result.text,
        timeoutMs,
        ...thinkFor(setting.model),
        keepAlive: more > 0 ? KEEP_ALIVE_WHILE_MORE : 0,
      });
      const rubric = scoreDraft({
        draft: answer.text,
        prompt: result.text,
        objectiveIds: objectives.map((objective) => objective.id),
        statuses: Object.fromEntries(objectives.map((o) => [o.id, o.status])),
        help: getHelp(row.requirementId) ?? null,
      });
      const stored = await writeTx(db, (tx) =>
        finishDrafted(tx, row.id, {
          text: answer.text,
          model: setting.model,
          promptVersion: result.version,
          rubric,
          at: now(),
        }),
      );
      log.info({ ...ids, stored, score: rubric.score }, 'AI draft done');
      return true;
    } catch (error) {
      failedAt = now().getTime();
      log.warn({ ...ids, ...reasonOf(error) }, 'AI draft failed; drafting pauses for an hour');
      await fail(row, failureOf(error));
      return false;
    }
  }

  async function runRound(): Promise<void> {
    if (resetPending) await requeueCutShort();

    // 1. Purge, AI drafts on or off.
    const purged = await writeTx(db, (tx) => purgeDiscarded(tx, now()));
    if (purged > 0) log.info({ purged }, 'discarded AI drafts deleted 30 days after discarding');

    // 2–4. On, not paused, not waiting on Ollama, and a row that may run now.
    const ready = await readyToRun();
    if (ready === null) return;
    if (within(notRunningAt, OLLAMA_RECHECK_MS, now().getTime())) return;
    if ((await nextQueued(db, ready.window)) === null) return;

    // 5. One probe a round: Ollama not running leaves every row queued, with nothing failed.
    try {
      await ollama.version();
      notRunningAt = null;
    } catch (error) {
      notRunningAt = now().getTime();
      log.warn(reasonOf(error), "Ollama isn't answering; AI drafts wait 15 minutes");
      return;
    }

    // 6. One job at a time, each under the setting as it is when the job starts.
    for (;;) {
      const current = await readyToRun();
      if (current === null) return;
      const row = await nextQueued(db, current.window);
      // After `stop`, the job in flight was the last.
      if (row === null || isStopped()) return;
      const claimed = await writeTx(db, (tx) => claim(tx, row.id, now()));
      if (!claimed) continue; // a person discarded it meanwhile
      if (!(await runJob(row, current.setting, current.window))) return;
    }
  }

  async function round(): Promise<void> {
    if (inRound || stopped) return;
    inRound = true;
    try {
      await runRound();
    } catch (error) {
      log.warn(reasonOf(error), 'AI draft round failed');
    } finally {
      inRound = false;
    }
  }

  return {
    async start() {
      if (!installed || started || stopped) return;
      started = true;
      try {
        await requeueCutShort();
      } catch (error) {
        // The first round tries again before anything else.
        resetPending = true;
        log.warn(reasonOf(error), 'AI drafts a stop cut short could not be queued again yet');
      }
      if (isStopped()) return;
      timer = setInterval(() => void round(), DRAFT_ROUND_EVERY_MS);
      timer.unref();
    },
    stop() {
      stopped = true;
      if (timer !== null) clearInterval(timer);
      timer = null;
    },
    round,
  };
}

/** What `registerDraftJobs` needs from the api's deps. */
export interface DraftJobDeps {
  db: AppDb;
  ollama: OllamaClient;
  config: { installed: boolean };
  now: () => Date;
}

/** The app's draft jobs: started once the app is ready, stopped when it closes. */
export function registerDraftJobs(app: FastifyInstance, deps: DraftJobDeps): void {
  const jobs = createDraftJobs({
    db: deps.db,
    ollama: deps.ollama,
    installed: deps.config.installed,
    now: deps.now,
    log: app.log,
  });
  app.addHook('onReady', async () => {
    await jobs.start();
  });
  app.addHook('onClose', (_instance, done) => {
    jobs.stop();
    done();
  });
}
