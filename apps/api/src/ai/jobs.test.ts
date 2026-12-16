import { getHelp } from '@rampart/catalog';
import { asc, eq } from 'drizzle-orm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { findActiveAssessment } from '../assessment/repository';
import {
  AI_CHECK_KEYS,
  AI_DEFAULT_MODEL,
  AI_DRAFT_TIMEOUT_MS,
  AI_PREVIEW_URL,
  AI_SETTING_URL,
  aiPreviewResponseSchema,
  bannedWordsIn,
} from '../contract';
import { writeTx } from '../db';
import { auditEvent, objectiveResult, sspAiDraft } from '../db/tables';
import { createHarness, type Client, type Harness } from '../testing/harness';
import { suiteTempDir } from '../testing/temp-dir';
import {
  DRAFT_ROUND_EVERY_MS,
  FAILURE_PAUSE_MS,
  INTERNAL_FAILURE,
  NOTHING_TO_SAY,
  OLLAMA_RECHECK_MS,
  createDraftJobs,
  type DraftJobs,
  type DraftJobsOptions,
} from './jobs';
import {
  createOllamaClient,
  DEFAULT_OLLAMA_URL,
  type GenerateRequest,
  type OllamaClient,
} from './ollama';
import { LIVE_PROMPT_VERSION } from './prompt';
import {
  DISCARDED_KEEP_MS,
  claim,
  decide,
  finishDrafted,
  purgeDiscarded,
  queueDrafts,
  type AiDraftRow,
} from './store';
import { startFakeOllama, type FakeModel, type FakeOllama } from './testing/fake-ollama';

// The draft jobs on Postgres, against the fake Ollama (no real Ollama anywhere): one job at a
// time, oldest first, inside the quiet hours unless asked now; the model kept loaded only while
// more wait; the prompt the preview shows is the prompt sent; failures pause drafting; and a
// round purges discarded drafts 30 days after a person discarded them.

const tempDir = suiteTempDir();

const MODEL = AI_DEFAULT_MODEL;
const OTHER_MODEL = 'phi4-mini:3.8b';
const MINUTE = 60_000;
const T0 = new Date('2026-12-11T20:00:00.000Z');

const R1 = 'AC.L2-3.1.1';
const R2 = 'AC.L2-3.1.2';
const R3 = 'AC.L2-3.1.3';
const R4 = 'AC.L2-3.1.4';
const R5 = 'AC.L2-3.1.5';
/** Never given a Met objective or a statement: nothing to say. */
const SILENT = 'AC.L2-3.1.6';
/** The first objective of each requirement above, by requirement. */
const FIRST_OBJECTIVE: Record<string, string> = {
  [R1]: '3.1.1[a]',
  [R2]: '3.1.2[a]',
  [R3]: '3.1.3[a]',
  [R4]: '3.1.4[a]',
  [R5]: '3.1.5[a]',
};

const fakes: FakeOllama[] = [];
const harnesses: Harness[] = [];
const jobsMade: DraftJobs[] = [];

afterEach(async () => {
  for (const jobs of jobsMade.splice(0)) jobs.stop();
  for (const h of harnesses.splice(0)) await h.close();
  for (const fake of fakes.splice(0)) await fake.close();
  // Spies first, so the timers' own restore puts the real ones back.
  vi.restoreAllMocks();
  vi.useRealTimers();
});

async function fake(models: FakeModel[]): Promise<FakeOllama> {
  const started = await startFakeOllama({ models });
  fakes.push(started);
  return started;
}

/** Waits until `check` holds, polling every 10 ms, for up to `ms`. */
async function until(check: () => boolean, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('waited too long');
    await new Promise((done) => setTimeout(done, 10));
  }
}

/**
 * A client on Ollama's own address whose requests go to whichever fake `route.to` names (a
 * closed fake refuses them, as a stopped Ollama would). It records each address asked for, each
 * generate request as the jobs gave it, and the most generates ever in flight at once.
 */
function routedClient(first: FakeOllama) {
  const route = { to: first };
  const urls: string[] = [];
  const asked: GenerateRequest[] = [];
  let inFlight = 0;
  let most = 0;
  const wire = createOllamaClient({
    fetch: (url, init) => {
      urls.push(url.slice(DEFAULT_OLLAMA_URL.length));
      return fetch(url.replace(DEFAULT_OLLAMA_URL, route.to.baseUrl), init);
    },
  });
  const client: OllamaClient = {
    baseUrl: wire.baseUrl,
    version: () => wire.version(),
    models: () => wire.models(),
    async generate(request) {
      asked.push(request);
      inFlight += 1;
      most = Math.max(most, inFlight);
      try {
        return await wire.generate(request);
      } finally {
        inFlight -= 1;
      }
    },
  };
  return { client, route, urls, asked, most: () => most };
}

interface LogLine {
  level: 'info' | 'warn';
  fields: Record<string, unknown>;
  message: string;
}

/**
 * An installed Rampart with AI drafts on (the fake holding both models), its admin, its active
 * assessment, and a factory for draft jobs on it whose hour the test sets (20 by default, inside
 * the default 19–6 quiet hours).
 */
async function world(models: FakeModel[] = [{ name: MODEL }, { name: OTHER_MODEL }]) {
  const target = await fake(models);
  const ollama = routedClient(target);
  const h = await createHarness({
    env: { INSTALLED: 'true', RAMPART_DATA_DIR: tempDir('jobs') },
    ollama: ollama.client,
    start: T0,
  });
  harnesses.push(h);
  const admin = await h.setupAdmin();
  await setOn(admin, true);
  const active = await findActiveAssessment(h.db);
  if (active === undefined) throw new Error('setup made no assessment');
  const adminId = admin.user?.id;
  if (adminId === undefined) throw new Error('no admin');
  const clock = { hour: 20 };
  const logs: LogLine[] = [];
  const log = {
    info: (fields: Record<string, unknown>, message: string) =>
      logs.push({ level: 'info', fields, message }),
    warn: (fields: Record<string, unknown>, message: string) =>
      logs.push({ level: 'warn', fields, message }),
  };
  function jobs(options: Partial<DraftJobsOptions> = {}): DraftJobs {
    const made = createDraftJobs({
      db: h.db,
      ollama: ollama.client,
      installed: true,
      now: () => h.clock.now(),
      hourOf: () => clock.hour,
      log,
      ...options,
    });
    jobsMade.push(made);
    return made;
  }
  // Setup's own requests (turning AI on asks for the version and the models) are not the jobs'.
  ollama.urls.length = 0;
  target.requests.length = 0;
  return { h, admin, adminId, assessmentId: active.id, target, ollama, clock, logs, jobs };
}

type World = Awaited<ReturnType<typeof world>>;

async function setOn(admin: Client, on: boolean): Promise<void> {
  const response = await admin.put(AI_SETTING_URL, { on });
  expect(response.statusCode, response.body).toBe(200);
}

/** Marks objective `objectiveId` Met through the api. */
async function met(admin: Client, objectiveId: string): Promise<void> {
  const response = await admin.put(
    `/api/assessment/objectives/${encodeURIComponent(objectiveId)}`,
    { status: 'met', note: null },
  );
  expect(response.statusCode, response.body).toBe(200);
}

/** Queues `requirementId` as of `at` (the oldest runs first), by the admin. */
async function queue(
  w: World,
  requirementId: string,
  at: Date,
  runNow = false,
): Promise<AiDraftRow> {
  const { queued } = await writeTx(w.h.db, (tx) =>
    queueDrafts(tx, {
      assessmentId: w.assessmentId,
      requirementIds: [requirementId],
      by: w.adminId,
      at,
      runNow,
    }),
  );
  const [row] = queued;
  if (row === undefined) throw new Error(`${requirementId} was already open`);
  return row;
}

/** The requirement's first objective. */
function objectiveOf(requirementId: string): string {
  const objectiveId = FIRST_OBJECTIVE[requirementId];
  if (objectiveId === undefined) throw new Error(`no objective for ${requirementId}`);
  return objectiveId;
}

/** Marks the requirement's first objective Met, then queues it as of `at`. */
async function queueMet(w: World, requirementId: string, at: Date, runNow = false) {
  await met(w.admin, objectiveOf(requirementId));
  return queue(w, requirementId, at, runNow);
}

async function rowOf(w: World, id: string): Promise<AiDraftRow> {
  const [row] = await w.h.db.select().from(sspAiDraft).where(eq(sspAiDraft.id, id));
  if (row === undefined) throw new Error(`no row ${id}`);
  return row;
}

async function allRows(w: World): Promise<AiDraftRow[]> {
  return w.h.db.select().from(sspAiDraft).orderBy(asc(sspAiDraft.queuedAt), asc(sspAiDraft.id));
}

/** The generate requests the fake received, as JSON. */
function generates(target: FakeOllama): Record<string, unknown>[] {
  return target.requests
    .filter((seen) => seen.path === '/api/generate')
    .map((seen) => seen.json as Record<string, unknown>);
}

/** The requirement each generate was for, read from its prompt's `<id>: ` line. */
function requirementsAsked(target: FakeOllama): string[] {
  return generates(target).map((body) => {
    const found = /\b([A-Z]{2}\.L2-3\.\d+\.\d+): /.exec(String(body.prompt));
    return found?.[1] ?? '?';
  });
}

const minutes = (n: number) => new Date(T0.getTime() + n * MINUTE);

describe('the draft jobs, without a database', () => {
  it("a job's own failures are in plain words", () => {
    // Shown beside a failed draft in the review tab, so none names a part a shop wouldn't know.
    for (const text of [NOTHING_TO_SAY, INTERNAL_FAILURE]) {
      expect(bannedWordsIn(text), text).toEqual([]);
      expect(text).not.toMatch(/ollama|qwen|:latest/i);
    }
  });
});

describe('the draft jobs', () => {
  it('jobs run one at a time, in order, inside quiet hours unless asked now', async () => {
    const w = await world([{ name: MODEL, delayMs: 50 }]);
    // Queued out of age order: R1 is the oldest, then R2, then R3.
    await queueMet(w, R3, minutes(-1));
    await queueMet(w, R1, minutes(-3));
    await queueMet(w, R2, minutes(-2));
    const jobs = w.jobs();

    // 18:00 is outside 19–6: nothing runs, and Ollama isn't even asked.
    w.clock.hour = 18;
    await jobs.round();
    expect(w.ollama.urls).toEqual([]);
    expect((await allRows(w)).map((row) => row.state)).toEqual(['queued', 'queued', 'queued']);

    // 19:00 is inside: all three run, oldest first. Two rounds asked at once are still one at a
    // time: the second does nothing while the first is in flight.
    w.clock.hour = 19;
    await Promise.all([jobs.round(), jobs.round()]);
    expect(requirementsAsked(w.target)).toEqual([R1, R2, R3]);
    expect(w.ollama.most()).toBe(1);
    // One version probe for the round, then a generate per job.
    expect(w.ollama.urls).toEqual([
      '/api/version',
      '/api/generate',
      '/api/generate',
      '/api/generate',
    ]);
    expect((await allRows(w)).map((row) => [row.requirementId, row.state])).toEqual([
      [R1, 'drafted'],
      [R2, 'drafted'],
      [R3, 'drafted'],
    ]);

    // Noon is outside: only the row asked to run now runs, though the other is older.
    w.clock.hour = 12;
    const waiting = await queueMet(w, R4, minutes(1));
    const now = await queueMet(w, R5, minutes(2), true);
    w.target.requests.length = 0;
    await jobs.round();
    expect(requirementsAsked(w.target)).toEqual([R5]);
    expect((await rowOf(w, now.id)).state).toBe('drafted');
    expect((await rowOf(w, waiting.id)).state).toBe('queued');

    // The quiet hours end at 6: 5 runs, 6 doesn't.
    w.clock.hour = 6;
    w.target.requests.length = 0;
    await jobs.round();
    expect(generates(w.target)).toEqual([]);
    w.clock.hour = 5;
    await jobs.round();
    expect(requirementsAsked(w.target)).toEqual([R4]);
  });

  it('each job keeps the model loaded only while more wait', async () => {
    const w = await world();
    await queueMet(w, R1, minutes(-3));
    await queueMet(w, R2, minutes(-2));
    await queueMet(w, R3, minutes(-1));
    const jobs = w.jobs();
    await jobs.round();

    // As the jobs asked: the setting's model, think off for qwen3, the contract's limit, and
    // keep alive for 5 minutes while more wait, 0 (unload now) on the last.
    expect(
      w.ollama.asked.map((asked) => ({
        model: asked.model,
        timeoutMs: asked.timeoutMs,
        think: asked.think,
        keepAlive: asked.keepAlive,
        checkFirst: asked.checkFirst,
      })),
    ).toEqual([
      { model: MODEL, timeoutMs: AI_DRAFT_TIMEOUT_MS, think: false, keepAlive: '5m' },
      { model: MODEL, timeoutMs: AI_DRAFT_TIMEOUT_MS, think: false, keepAlive: '5m' },
      { model: MODEL, timeoutMs: AI_DRAFT_TIMEOUT_MS, think: false, keepAlive: 0 },
    ]);
    // And as the wire carried it.
    expect(generates(w.target).map((body) => [body.model, body.think, body.keep_alive])).toEqual([
      [MODEL, false, '5m'],
      [MODEL, false, '5m'],
      [MODEL, false, 0],
    ]);

    // Another model: no `think` at all, and a lone job unloads at once.
    const changed = await w.admin.put(AI_SETTING_URL, { model: OTHER_MODEL });
    expect(changed.statusCode, changed.body).toBe(200);
    await queueMet(w, R4, minutes(1));
    w.target.requests.length = 0;
    await jobs.round();
    const [other] = generates(w.target);
    expect(other).toMatchObject({ model: OTHER_MODEL, keep_alive: 0 });
    expect(Object.keys(other ?? {})).not.toContain('think');
    const otherRow = (await allRows(w)).find((row) => row.requirementId === R4);
    expect(otherRow?.model).toBe(OTHER_MODEL);

    // Outside the quiet hours a run-now job is the last, though a queued row waits for the night.
    w.clock.hour = 12;
    const night = await queueMet(w, R5, minutes(2));
    await met(w.admin, '3.1.6[a]');
    const runNow = await queue(w, SILENT, minutes(3), true);
    w.target.requests.length = 0;
    await jobs.round();
    expect(generates(w.target).map((body) => body.keep_alive)).toEqual([0]);
    expect((await rowOf(w, runNow.id)).state).toBe('drafted');
    expect((await rowOf(w, night.id)).state).toBe('queued');
  });

  it('the preview is exactly what is sent', async () => {
    const w = await world();
    await met(w.admin, '3.1.1[a]');
    const named = await w.admin.patch('/api/system-profile', { systemName: 'Shop “Floor” Net' });
    expect(named.statusCode, named.body).toBe(200);
    const stated = await w.admin.patch(`/api/assessment/requirements/${R1}`, {
      implementationStatement: 'Line one.\n\tLine two: <b>bold</b> & “quotes” é — done.',
    });
    expect(stated.statusCode, stated.body).toBe(200);
    await queue(w, R1, minutes(-1));
    await w.jobs().round();

    const preview = await w.admin.get(`${AI_PREVIEW_URL}/${R1}`);
    expect(preview.statusCode, preview.body).toBe(200);
    const shown = aiPreviewResponseSchema.parse(preview.json());
    if (shown.kind !== 'prompt') throw new Error('the preview had nothing to say');
    const [sent] = w.target.requests.filter((seen) => seen.path === '/api/generate');
    const sentPrompt = (sent?.json as { prompt: string }).prompt;
    expect(Buffer.from(sentPrompt, 'utf8').equals(Buffer.from(shown.text, 'utf8'))).toBe(true);
    expect(sentPrompt).toBe(shown.text);
  });

  it('a draft is stored as plain text with its checks', async () => {
    // The last sentence copies 8 words in a row of the requirement's example statement.
    const copied = 'Only accounts and devices on that list can sign in';
    expect(getHelp(R1)?.exampleStatement).toContain(copied);
    const received = `<b>Fully compliant</b>\u0000\n[a] Access to the system is not in place. ${copied}.`;
    const w = await world([{ name: MODEL, text: received }]);
    await met(w.admin, '3.1.1[a]');
    const row = await queue(w, R1, minutes(-1));
    const before = await w.h.db
      .select()
      .from(objectiveResult)
      .orderBy(asc(objectiveResult.assessmentId), asc(objectiveResult.objectiveId));
    w.h.clock.set(minutes(5));
    await w.jobs().round();

    const stored = await rowOf(w, row.id);
    expect(stored).toMatchObject({
      state: 'drafted',
      // As received, only the NUL removed: the markup stays, as text for a person to review.
      draftText: `<b>Fully compliant</b>\n[a] Access to the system is not in place. ${copied}.`,
      model: MODEL,
      promptVersion: LIVE_PROMPT_VERSION,
      failure: null,
      finishedAt: minutes(5).toISOString(),
    });
    expect(LIVE_PROMPT_VERSION).toBe('ssp-draft-2');
    const rubric = JSON.parse(stored.rubric ?? 'null') as Record<
      string,
      { ok: boolean; detail: string }
    >;
    for (const key of AI_CHECK_KEYS) expect(typeof rubric[key]?.ok, key).toBe('boolean');
    expect(rubric.no_markup?.ok).toBe(false);
    // The objectives' statuses reached the rubric: [a] is Met, and the draft says "not in place".
    expect(rubric.matches_statuses).toEqual({ ok: false, detail: '[a] "not in place"' });
    // The seventh check, scored against the requirement's own help.
    expect(rubric.no_copied_help).toEqual({
      ok: false,
      detail: '"only accounts and devices on that list can"',
    });
    expect(rubric).toMatchObject({ pass: false });

    // No objective's status changed.
    const after = await w.h.db
      .select()
      .from(objectiveResult)
      .orderBy(asc(objectiveResult.assessmentId), asc(objectiveResult.objectiveId));
    expect(after).toEqual(before);

    // An empty answer is still a draft for a person to see: stored empty, with its checks.
    await met(w.admin, '3.1.2[a]');
    const empty = await queue(w, R2, minutes(6));
    w.target.nextAnswers.push(
      { status: 200, body: JSON.stringify({ version: '0.40.21' }) },
      { status: 200, body: JSON.stringify({ response: '', done: true, total_duration: 1 }) },
    );
    await w.jobs().round();
    const emptyRow = await rowOf(w, empty.id);
    expect(emptyRow).toMatchObject({ state: 'drafted', draftText: '' });
    expect(JSON.parse(emptyRow.rubric ?? 'null')).toMatchObject({
      score: 5,
      pass: false,
      no_copied_help: { ok: true, detail: '' },
    });
  });

  it('a failed job pauses drafting for an hour', async () => {
    const w = await world([{ name: MODEL, hang: true }]);
    const first = await queueMet(w, R1, minutes(-2));
    const second = await queueMet(w, R2, minutes(-1));
    // R3 and R4 are queued after the clock has moved an hour on, past the admin's idle limit:
    // their objectives are marked Met now, while the admin is still signed in.
    await met(w.admin, objectiveOf(R3));
    await met(w.admin, objectiveOf(R4));
    const jobs = w.jobs();

    // Ollama stops while the first draft is being written.
    const round = jobs.round();
    await until(() => generates(w.target).length === 1);
    await w.target.close();
    await round;
    expect(await rowOf(w, first.id)).toMatchObject({
      state: 'failed',
      failure: "Ollama isn't running on this computer",
      draftText: null,
    });
    // The round ended there: the next one waits.
    expect((await rowOf(w, second.id)).state).toBe('queued');
    expect(w.logs.filter((line) => line.level === 'warn')).toHaveLength(1);

    // Ollama is back. 59 minutes later nothing is asked; at 60 the next job runs.
    const back = await fake([{ name: MODEL }]);
    w.ollama.route.to = back;
    w.h.clock.set(new Date(T0.getTime() + FAILURE_PAUSE_MS - MINUTE));
    await jobs.round();
    expect(back.requests).toEqual([]);
    w.h.clock.set(new Date(T0.getTime() + FAILURE_PAUSE_MS));
    await jobs.round();
    expect(back.requests.map((seen) => seen.path)).toEqual(['/api/version', '/api/generate']);
    expect((await rowOf(w, second.id)).state).toBe('drafted');

    // A model that never answers is stopped at the limit, in plain words, and pauses too.
    back.models = [{ name: MODEL, hang: true }];
    const slow = await queue(w, R3, minutes(70));
    const short = w.jobs({ timeoutMs: 200 });
    await short.round();
    expect(await rowOf(w, slow.id)).toMatchObject({
      state: 'failed',
      failure: 'The model took longer than 0.2 s and was stopped',
    });
    const after = await queue(w, R4, minutes(71));
    back.requests.length = 0;
    await short.round();
    expect(back.requests).toEqual([]);
    expect((await rowOf(w, after.id)).state).toBe('queued');

    // A clock moved back past the failure doesn't hold drafting off.
    back.models = [{ name: MODEL }];
    w.h.clock.set(new Date(T0.getTime() - 24 * 60 * MINUTE));
    await short.round();
    expect((await rowOf(w, after.id)).state).toBe('drafted');
  });

  it("when Ollama isn't running, drafts wait", async () => {
    const w = await world();
    const row = await queueMet(w, R1, minutes(-1));
    const gone = await startFakeOllama();
    await gone.close();
    w.ollama.route.to = gone;
    const jobs = w.jobs();

    await jobs.round();
    expect(w.ollama.urls).toEqual(['/api/version']);
    expect(await rowOf(w, row.id)).toMatchObject({ state: 'queued', failure: null });
    const warns = w.logs.filter((line) => line.level === 'warn');
    expect(warns).toHaveLength(1);
    expect(JSON.stringify(warns)).not.toContain('prompt');

    // Rounds within 15 minutes ask nothing more.
    for (const at of [1, 7, 14.99]) {
      w.h.clock.set(minutes(at));
      await jobs.round();
    }
    expect(w.ollama.urls).toEqual(['/api/version']);
    expect(await rowOf(w, row.id)).toMatchObject({ state: 'queued', failure: null });

    // At 15 minutes it asks again (still not running).
    w.h.clock.set(new Date(T0.getTime() + OLLAMA_RECHECK_MS));
    await jobs.round();
    expect(w.ollama.urls).toEqual(['/api/version', '/api/version']);

    // A clock moved back doesn't hold the check off.
    w.h.clock.set(minutes(-60));
    await jobs.round();
    expect(w.ollama.urls).toHaveLength(3);

    // Once Ollama runs, the row is drafted at the next check.
    w.ollama.route.to = w.target;
    w.h.clock.set(minutes(-60 + 15));
    await jobs.round();
    expect((await rowOf(w, row.id)).state).toBe('drafted');
  });

  it('with AI off, no job runs', async () => {
    const w = await world([{ name: MODEL, delayMs: 300 }]);
    const first = await queueMet(w, R1, minutes(-3));

    // Off by the setting, or on but not installed: no request at all, and the row waits.
    await setOn(w.admin, false);
    w.ollama.urls.length = 0;
    await w.jobs().round();
    await setOn(w.admin, true);
    w.ollama.urls.length = 0;
    await w.jobs({ installed: false }).round();
    expect(w.ollama.urls).toEqual([]);
    expect((await rowOf(w, first.id)).state).toBe('queued');

    // Off mid-batch: the job in flight is stored, and the next doesn't start.
    const second = await queueMet(w, R2, minutes(-2));
    w.ollama.urls.length = 0;
    w.target.requests.length = 0;
    const round = w.jobs().round();
    await until(() => generates(w.target).length === 1);
    await setOn(w.admin, false);
    await round;
    expect(requirementsAsked(w.target)).toEqual([R1]);
    expect((await rowOf(w, first.id)).state).toBe('drafted');
    expect((await rowOf(w, second.id)).state).toBe('queued');

    // A requirement with nothing to say by the time it runs fails, with no pause: the next runs.
    await setOn(w.admin, true);
    const silent = await queue(w, SILENT, minutes(-10));
    w.target.requests.length = 0;
    await w.jobs().round();
    expect(await rowOf(w, silent.id)).toMatchObject({ state: 'failed', failure: NOTHING_TO_SAY });
    expect(NOTHING_TO_SAY).toBe(
      'Nothing to say yet: no objective is Met and there is no statement.',
    );
    expect(requirementsAsked(w.target)).toEqual([R2]);
    expect((await rowOf(w, second.id)).state).toBe('drafted');

    // A requirement the catalog doesn't hold fails in plain words, with no pause either.
    const unknown = await queue(w, 'AC.L2-3.1.99', minutes(20));
    const last = await queueMet(w, R3, minutes(21));
    await w.jobs().round();
    expect(await rowOf(w, unknown.id)).toMatchObject({
      state: 'failed',
      failure: 'No such requirement.',
    });
    expect((await rowOf(w, last.id)).state).toBe('drafted');
  });

  it('start and stop', async () => {
    const w = await world([{ name: MODEL, delayMs: 300 }]);
    const cut = await queueMet(w, R1, minutes(-2));
    const next = await queueMet(w, R2, minutes(-1));
    await writeTx(w.h.db, (tx) => claim(tx, cut.id, minutes(-1)));
    const setInterval = vi.spyOn(globalThis, 'setInterval');
    const clearInterval = vi.spyOn(globalThis, 'clearInterval');

    // Not installed: start does nothing at all.
    await w.jobs({ installed: false }).start();
    expect((await rowOf(w, cut.id)).state).toBe('running');
    expect(setInterval.mock.calls.filter(([, ms]) => ms === DRAFT_ROUND_EVERY_MS)).toEqual([]);

    // Installed: the running row is queued again, and rounds come every 60 s on an unref'd timer.
    const jobs = w.jobs();
    await jobs.start();
    await jobs.start();
    expect(await rowOf(w, cut.id)).toMatchObject({ state: 'queued', startedAt: null });
    const timers = setInterval.mock.calls.filter(([, ms]) => ms === DRAFT_ROUND_EVERY_MS);
    expect(timers).toHaveLength(1);
    expect(DRAFT_ROUND_EVERY_MS).toBe(60_000);
    const handle = setInterval.mock.results.find(
      (_result, index) => setInterval.mock.calls[index]?.[1] === DRAFT_ROUND_EVERY_MS,
    )?.value as NodeJS.Timeout;
    expect(handle.hasRef()).toBe(false);

    // Stop: the job in flight finishes and is stored; no further job starts.
    const round = jobs.round();
    await until(() => generates(w.target).length === 1);
    jobs.stop();
    expect(clearInterval).toHaveBeenCalledWith(handle);
    await round;
    expect((await rowOf(w, cut.id)).state).toBe('drafted');
    expect((await rowOf(w, next.id)).state).toBe('queued');
    expect(generates(w.target)).toHaveLength(1);

    // After stop, rounds and starts do nothing.
    w.ollama.urls.length = 0;
    await jobs.round();
    await jobs.start();
    expect(w.ollama.urls).toEqual([]);
    expect((await rowOf(w, next.id)).state).toBe('queued');

    // The app's own jobs do the same: after a restart, once the app is ready, a row a stop cut
    // short is queued again, and nothing reaches Ollama before the first round.
    await writeTx(w.h.db, (tx) => claim(tx, next.id, minutes(1)));
    const restarted = await w.h.reopen();
    harnesses.push(restarted);
    await restarted.app.ready();
    const [after] = await restarted.db.select().from(sspAiDraft).where(eq(sspAiDraft.id, next.id));
    expect(after).toMatchObject({ state: 'queued', startedAt: null });
    expect(w.ollama.urls).toEqual([]);
  });

  it("the app's own jobs start once it is ready, only when installed, and stop when it closes", async () => {
    // `registerDraftJobs` in the api's routes is the one place the real app starts the jobs. The
    // round timer is faked (setInterval and clearInterval only: Postgres and the fake Ollama keep
    // their real timers); the harness clock never moves, so no session runs out.
    const w = await world();
    const cut = await queueMet(w, R1, minutes(-3));
    const asked = await queueMet(w, R2, minutes(-2), true);
    // Discarded 30 days before the harness clock: the first round purges it, AI on or off.
    const old = await queue(w, R3, minutes(-31 * 24 * 60));
    await writeTx(w.h.db, async (tx) => {
      await claim(tx, cut.id, minutes(-1));
      await decide(tx, old.id, 'discarded', w.adminId, new Date(T0.getTime() - DISCARDED_KEEP_MS));
    });
    w.target.requests.length = 0;
    w.ollama.urls.length = 0;

    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval');
    const clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval');
    const roundTimers = () =>
      setIntervalSpy.mock.results
        .filter((_result, index) => setIntervalSpy.mock.calls[index]?.[1] === DRAFT_ROUND_EVERY_MS)
        .map((result) => result.value as NodeJS.Timeout);
    /** Lets any round a timer started run to its end (real time: only intervals are faked). */
    const settle = () => new Promise((done) => setTimeout(done, 300));
    const stateOf = async (h: Harness, id: string) => {
      const [row] = await h.db.select().from(sspAiDraft).where(eq(sspAiDraft.id, id));
      return row;
    };

    // Not installed: once ready, the cut-short row is left alone, no timer starts, and no round
    // runs however long it waits (the old discard stays, and nothing reaches Ollama).
    const off = await w.h.reopen({ env: { INSTALLED: 'false' } });
    harnesses.push(off);
    await off.app.ready();
    expect(await stateOf(off, cut.id)).toMatchObject({ state: 'running' });
    expect(roundTimers()).toEqual([]);
    vi.advanceTimersByTime(DRAFT_ROUND_EVERY_MS * 3);
    await settle();
    expect(await stateOf(off, old.id)).toMatchObject({ state: 'discarded' });
    expect(w.ollama.urls).toEqual([]);

    // Installed: once ready, the cut-short row is queued again and one round timer starts, every
    // 60 s; nothing runs before it fires.
    const on = await off.reopen({ env: { INSTALLED: 'true' } });
    harnesses.push(on);
    await on.app.ready();
    expect(await stateOf(on, cut.id)).toMatchObject({ state: 'queued', startedAt: null });
    expect(roundTimers()).toHaveLength(1);
    const [timer] = roundTimers();
    // The requeued row isn't asked to run now; out of the way, so the round's work is the one
    // row asked now, whatever hour the runner's clock reads.
    await writeTx(on.db, (tx) => decide(tx, cut.id, 'discarded', w.adminId, T0));
    vi.advanceTimersByTime(DRAFT_ROUND_EVERY_MS - 1);
    await settle();
    expect(await stateOf(on, old.id)).toMatchObject({ state: 'discarded' });
    expect(w.ollama.urls).toEqual([]);

    // At 60 s the round runs: it purges the old discard and drafts the row asked now.
    vi.advanceTimersByTime(1);
    await until(() => generates(w.target).length === 1);
    const end = Date.now() + 10_000;
    while ((await stateOf(on, asked.id))?.state !== 'drafted') {
      if (Date.now() > end) throw new Error('the round never stored its draft');
      await new Promise((done) => setTimeout(done, 20));
    }
    expect(await stateOf(on, old.id)).toBeUndefined();
    expect(requirementsAsked(w.target)).toEqual([R2]);

    // Closed (a restart into a copy that runs no jobs): its timer is cleared, and however long
    // it waits, no further round runs, so the row asked now after it stays queued.
    await settle();
    const later = await queue(w, R4, minutes(1), true);
    w.target.requests.length = 0;
    w.ollama.urls.length = 0;
    const after = await on.reopen({ env: { INSTALLED: 'false' } });
    harnesses.push(after);
    expect(clearIntervalSpy).toHaveBeenCalledWith(timer);
    vi.advanceTimersByTime(DRAFT_ROUND_EVERY_MS * 3);
    await settle();
    expect(w.ollama.urls).toEqual([]);
    expect(await stateOf(after, later.id)).toMatchObject({ state: 'queued' });
  });

  it('a running job holds no write lock', async () => {
    const w = await world([{ name: MODEL, hang: true }]);
    const row = await queueMet(w, R1, minutes(-1));
    const round = w.jobs().round();
    await until(() => generates(w.target).length === 1);

    const started = performance.now();
    const patched = await w.admin.patch(`/api/assessment/requirements/${R2}`, {
      implementationStatement: 'Written while a draft is being made.',
    });
    expect(patched.statusCode, patched.body).toBe(200);
    expect(performance.now() - started).toBeLessThan(2_000);

    await w.target.close();
    await round;
    expect((await rowOf(w, row.id)).state).toBe('failed');
  });

  it('rounds purge discarded drafts', async () => {
    const w = await world();
    await setOn(w.admin, false);
    w.ollama.urls.length = 0;
    const discard = async (requirementId: string, at: Date) => {
      const row = await queue(w, requirementId, new Date(at.getTime() - MINUTE));
      await writeTx(w.h.db, (tx) => decide(tx, row.id, 'discarded', w.adminId, at));
      return row;
    };
    const old = await discard(R1, new Date(T0.getTime() - DISCARDED_KEEP_MS));
    const young = await discard(R2, new Date(T0.getTime() - DISCARDED_KEEP_MS + 1));
    const accepted = await queue(w, R3, minutes(-90 * 24 * 60));
    await writeTx(w.h.db, async (tx) => {
      await claim(tx, accepted.id, minutes(-90 * 24 * 60));
      await finishDrafted(tx, accepted.id, {
        text: 'Kept.',
        model: MODEL,
        promptVersion: LIVE_PROMPT_VERSION,
        rubric: {
          present_tense: { ok: true, detail: '' },
          objectives_addressed: { ok: true, detail: '' },
          no_invented_names: { ok: true, detail: '' },
          under_300_words: { ok: true, detail: '' },
          no_markup: { ok: true, detail: '' },
          matches_statuses: { ok: true, detail: '' },
          no_copied_help: { ok: true, detail: '' },
          score: 7,
          pass: true,
        },
        at: minutes(-90 * 24 * 60),
      });
      await decide(tx, accepted.id, 'accepted', w.adminId, minutes(-90 * 24 * 60));
    });
    const waiting = await queue(w, R4, minutes(-1));

    // AI is off, and the round still purges: exactly the one 30 days old.
    await w.jobs().round();
    const left = (await allRows(w)).map((row) => row.id).sort();
    expect(left).toEqual([young.id, accepted.id, waiting.id].sort());
    expect(left).not.toContain(old.id);
    expect(w.ollama.urls).toEqual([]);
    expect(w.logs).toContainEqual(
      expect.objectContaining({ level: 'info', fields: { purged: 1 } }),
    );

    // Not installed, a round purges too; a millisecond later the young one is 30 days old.
    w.h.clock.set(new Date(T0.getTime() + 1));
    await w.jobs({ installed: false }).round();
    expect((await allRows(w)).map((row) => row.id).sort()).toEqual(
      [accepted.id, waiting.id].sort(),
    );
  });

  it('a purge and its audit event commit or roll back together', async () => {
    const w = await world();
    await setOn(w.admin, false);
    const old = await queue(w, R1, minutes(-1));
    await writeTx(w.h.db, (tx) =>
      decide(tx, old.id, 'discarded', w.adminId, new Date(T0.getTime() - DISCARDED_KEEP_MS)),
    );
    const purgedEvents = () =>
      w.h.db.select().from(auditEvent).where(eq(auditEvent.action, 'ssp.ai_drafts_purged'));

    // Every audit insert fails (P0001 is plpgsql's raise_exception): the delete rolls back with
    // it, called directly or by a round, which logs the failure and deletes nothing.
    const undo = await w.h.failAuditInsert('audit refused (test)');
    await expect(writeTx(w.h.db, (tx) => purgeDiscarded(tx, T0))).rejects.toMatchObject({
      cause: { code: 'P0001' },
    });
    expect((await allRows(w)).map((row) => row.id)).toEqual([old.id]);
    await w.jobs().round();
    expect((await allRows(w)).map((row) => row.id)).toEqual([old.id]);
    expect(w.logs).toContainEqual(
      expect.objectContaining({ level: 'warn', message: 'AI draft round failed' }),
    );
    expect(w.logs.filter((line) => line.fields.purged !== undefined)).toEqual([]);
    expect(await purgedEvents()).toEqual([]);

    // The audit log works again: the next round deletes it and records it, once.
    await undo();
    await w.jobs().round();
    expect(await allRows(w)).toEqual([]);
    const events = await purgedEvents();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ actorUserId: null, entityId: 'purge' });
    expect(JSON.parse(events[0]?.after ?? 'null')).toEqual({
      count: 1,
      cutoff: new Date(T0.getTime() - DISCARDED_KEEP_MS).toISOString(),
    });
  });

  it('a round that fails is logged, and the next round runs', async () => {
    const w = await world();
    const jobs = w.jobs();
    await w.h.closeDatabase();
    await expect(jobs.round()).resolves.toBeUndefined();
    await expect(jobs.round()).resolves.toBeUndefined();
    // Each round tried, and each failure is one warn line: the first didn't leave one in flight.
    expect(w.logs.filter((line) => line.level === 'warn')).toHaveLength(2);
    expect(w.ollama.urls).toEqual([]);
  });
});
