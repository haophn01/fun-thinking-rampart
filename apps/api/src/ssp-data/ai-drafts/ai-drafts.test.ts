import { getHelp, loadCatalog } from '@rampart/catalog';
import { asc, eq } from 'drizzle-orm';
import type { LightMyRequestResponse } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { claim, decide, finishDrafted, finishFailed, type AiDraftRow } from '../../ai/store';
import type { RubricResult } from '../../ai/rubric';
import type { DraftWorkspace } from '../../ai/types';
import {
  AI_CHECK_KEYS,
  AI_DEFAULT_MODEL,
  AI_DEFAULT_QUIET_HOURS,
  AI_DRAFTS_URL,
  aiDraftListResponseSchema,
  aiDraftMissingResponseSchema,
  aiDraftResponseSchema,
  aiDraftRunNowResponseSchema,
  aiDraftSchema,
  assessmentViewSchema,
  auditVerifyResponseSchema,
  errorEnvelopeSchema,
  type AiDraft,
} from '../../contract';
import { writeImplementationStatement } from '../../assessment/repository';
import { writeTx } from '../../db';
import {
  assessment,
  auditEvent,
  objectiveResult,
  opsSettings,
  requirementState,
  sspAiDraft,
} from '../../db/tables';
import { AppError } from '../../errors';
import { seedOtherAssessment } from '../../security/route-matrix';
import { createHarness, type Client, type Harness } from '../../testing/harness';
import { suiteTempDir } from '../../testing/temp-dir';
import { acceptRow, draftOf, missingRequirementIds } from './repository';

// The review api: queue drafts (the missing statements, one requirement, run now), list them,
// and accept or discard each one. Accepting writes the statement; nothing here writes an
// objective's status or talks to Ollama.

const tempDir = suiteTempDir();
const catalog = loadCatalog();

const MISSING = `${AI_DRAFTS_URL}/draft-missing`;
const RUN_NOW = `${AI_DRAFTS_URL}/run-now`;
const one = (requirementId: string) => `${AI_DRAFTS_URL}/requirements/${requirementId}`;
const accept = (id: string) => `${AI_DRAFTS_URL}/${id}/accept`;
const discard = (id: string) => `${AI_DRAFTS_URL}/${id}/discard`;
/** A draft id that names no row. */
const NO_ROW = '00000000-0000-4000-8000-000000000000';

const R1 = 'AC.L2-3.1.1';
const R2 = 'AC.L2-3.1.2';
const R3 = 'AC.L2-3.1.3';
const R4 = 'AC.L2-3.1.4';
const R5 = 'AC.L2-3.1.5';
const R6 = 'AC.L2-3.1.6';

const RUBRIC: RubricResult = {
  present_tense: { ok: true, detail: '' },
  objectives_addressed: { ok: true, detail: '' },
  no_invented_names: { ok: false, detail: 'Contoso' },
  under_300_words: { ok: true, detail: '' },
  no_markup: { ok: false, detail: '<b>' },
  matches_statuses: { ok: true, detail: '' },
  no_copied_help: { ok: true, detail: '' },
  score: 5,
  pass: false,
};

const harnesses: Harness[] = [];
afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.close();
});

interface World {
  h: Harness;
  admin: Client;
  contributor: Client;
  adminId: string;
}

/**
 * An app with its admin and a contributor. Installed by Setup unless `installed: false`; AI
 * stored on unless `on: false` (stored straight into the row, so no Ollama is asked).
 */
async function world(options: { installed?: boolean; on?: boolean } = {}): Promise<World> {
  const installed = options.installed ?? true;
  const env: Record<string, string> = {};
  if (installed) Object.assign(env, { INSTALLED: 'true', RAMPART_DATA_DIR: tempDir('drafts') });
  const h = await createHarness({ env });
  harnesses.push(h);
  const admin = await h.setupAdmin();
  const adminId = admin.user?.id ?? '';
  const added = await admin.post('/api/users', {
    email: 'contributor@example.com',
    displayName: 'Contributor',
    role: 'contributor',
    password: 'contributor password 1',
  });
  expect(added.statusCode, added.body).toBe(201);
  const contributor = await h.signIn('contributor@example.com', 'contributor password 1');
  await storeSetting(h, options.on ?? true, adminId);
  return { h, admin, contributor, adminId };
}

/** Stores the AI setting's row, on or off, past the api. */
async function storeSetting(h: Harness, on: boolean, by: string): Promise<void> {
  const value = JSON.stringify({
    on,
    quietHours: AI_DEFAULT_QUIET_HOURS,
    model: AI_DEFAULT_MODEL,
    changedAt: h.clock.now().toISOString(),
    changedBy: by,
  });
  const at = h.clock.now().toISOString();
  await h.db
    .insert(opsSettings)
    .values({ key: 'ai', value, updatedBy: by, updatedAt: at })
    .onConflictDoUpdate({ target: opsSettings.key, set: { value, updatedBy: by, updatedAt: at } });
}

function ok(response: LightMyRequestResponse, status = 200): LightMyRequestResponse {
  expect(response.statusCode, response.body).toBe(status);
  return response;
}

function codeOf(response: LightMyRequestResponse): string {
  return errorEnvelopeSchema.parse(JSON.parse(response.body)).error.code;
}

/** The response's status and error code, so a mismatch names both. */
const outcome = (response: LightMyRequestResponse) =>
  `${String(response.statusCode)} ${response.statusCode < 400 ? '-' : codeOf(response)}`;

function objectiveIds(requirementId: string): string[] {
  const requirement = catalog.requirements.find((r) => r.id === requirementId);
  if (requirement === undefined) throw new Error(`no ${requirementId}`);
  return requirement.objectives.map((objective) => objective.id);
}

/** Marks the requirement's first objective (or all of them) with `status`. */
async function mark(
  client: Client,
  requirementId: string,
  status: 'met' | 'not_met' | 'na',
  all = false,
): Promise<void> {
  const ids = objectiveIds(requirementId);
  for (const id of all ? ids : ids.slice(0, 1)) {
    ok(
      await client.put(`/api/assessment/objectives/${encodeURIComponent(id)}`, {
        status,
        note: null,
      }),
    );
  }
}

async function state(client: Client, requirementId: string, body: Record<string, unknown>) {
  ok(await client.patch(`/api/assessment/requirements/${requirementId}`, body));
}

async function activeId(h: Harness): Promise<string> {
  const [row] = await h.db
    .select({ id: assessment.id })
    .from(assessment)
    .orderBy(asc(assessment.createdAt), asc(assessment.id))
    .limit(1);
  if (row === undefined) throw new Error('no assessment');
  return row.id;
}

async function rows(h: Harness): Promise<AiDraftRow[]> {
  return h.db.select().from(sspAiDraft).orderBy(asc(sspAiDraft.queuedAt), asc(sspAiDraft.id));
}

async function rowFor(h: Harness, requirementId: string): Promise<AiDraftRow> {
  const found = (await rows(h)).filter((row) => row.requirementId === requirementId);
  const last = found.at(-1);
  if (last === undefined) throw new Error(`no draft for ${requirementId}`);
  return last;
}

async function list(client: Client, query = ''): Promise<AiDraft[]> {
  return aiDraftListResponseSchema.parse(ok(await client.get(`${AI_DRAFTS_URL}${query}`)).json())
    .drafts;
}

async function draftThisOne(client: Client, requirementId: string): Promise<AiDraft> {
  return aiDraftResponseSchema.parse(ok(await client.post(one(requirementId))).json()).draft;
}

/** What the draft job would do: claim the row (unless it runs already), then store `text`. */
async function drafted(h: Harness, id: string, text = 'Access is limited to known users.') {
  await writeTx(h.db, (tx) => claim(tx, id, h.clock.now()));
  const stored = await writeTx(h.db, (tx) =>
    finishDrafted(tx, id, {
      text,
      model: AI_DEFAULT_MODEL,
      promptVersion: 'ssp-draft-2',
      rubric: RUBRIC,
      at: h.clock.now(),
    }),
  );
  expect(stored).toBe(true);
}

/** What the draft job does when Ollama fails: claim the row (unless it runs), then fail it. */
async function failed(h: Harness, id: string) {
  await writeTx(h.db, (tx) => claim(tx, id, h.clock.now()));
  const stored = await writeTx(h.db, (tx) =>
    finishFailed(tx, id, { failure: "Ollama isn't running on this computer.", at: h.clock.now() }),
  );
  expect(stored).toBe(true);
}

interface StoredEvent {
  action: string;
  entityType: string;
  entityId: string;
  assessmentId: string | null;
  actorUserId: string | null;
  before: unknown;
  after: unknown;
}

async function events(h: Harness, action: string): Promise<StoredEvent[]> {
  const stored = await h.db
    .select()
    .from(auditEvent)
    .where(eq(auditEvent.action, action))
    .orderBy(asc(auditEvent.id));
  return stored.map((row) => ({
    action: row.action,
    entityType: row.entityType,
    entityId: row.entityId,
    assessmentId: row.assessmentId,
    actorUserId: row.actorUserId,
    before: row.before === null ? null : (JSON.parse(row.before) as unknown),
    after: row.after === null ? null : (JSON.parse(row.after) as unknown),
  }));
}

async function statementOf(client: Client, requirementId: string): Promise<string | null> {
  const view = assessmentViewSchema.parse(ok(await client.get('/api/assessment')).json());
  const found = view.requirementStates.find((s) => s.requirementId === requirementId);
  return found?.implementationStatement ?? null;
}

async function verified(client: Client): Promise<boolean> {
  return auditVerifyResponseSchema.parse(ok(await client.get('/api/audit/verify')).json()).ok;
}

// ---------- the parts, without a database ----------

const T = '2026-12-12T01:00:00.000Z';

function row(overrides: Partial<AiDraftRow>): AiDraftRow {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    assessmentId: 'a1',
    requirementId: R1,
    state: 'queued',
    runNow: false,
    draftText: null,
    model: null,
    promptVersion: null,
    rubric: null,
    failure: null,
    queuedBy: 'u1',
    queuedAt: T,
    startedAt: null,
    finishedAt: null,
    decidedAt: null,
    decidedBy: null,
    ...overrides,
  };
}

/** A workspace with the catalog's requirements, `statuses` and `statements`, and nothing else. */
function workspace(
  statuses: Record<string, 'met' | 'not_met' | 'na' | 'not_assessed'>,
  statements: Record<string, string | null>,
): DraftWorkspace {
  return {
    profile: { systemName: null },
    roles: [],
    assets: [],
    providers: [],
    responsibilities: [],
    requirements: catalog.requirements,
    objectiveStatuses: statuses,
    statements,
  };
}

describe('the draft as the api answers it', () => {
  it('a drafted row gives its text, model, version and the seven checks in order', () => {
    const draft = draftOf(
      row({
        state: 'drafted',
        draftText: '<b>Fully compliant</b>',
        model: AI_DEFAULT_MODEL,
        promptVersion: 'ssp-draft-2',
        rubric: JSON.stringify(RUBRIC),
        startedAt: T,
        finishedAt: '2026-12-12T01:00:20.000Z',
      }),
    );
    expect(aiDraftSchema.parse(draft)).toEqual(draft);
    expect(draft).toEqual({
      id: '11111111-1111-4111-8111-111111111111',
      requirementId: R1,
      state: 'drafted',
      runNow: false,
      text: '<b>Fully compliant</b>',
      model: AI_DEFAULT_MODEL,
      promptVersion: 'ssp-draft-2',
      checks: [
        { key: 'present_tense', ok: true, detail: '' },
        { key: 'objectives_addressed', ok: true, detail: '' },
        { key: 'no_invented_names', ok: false, detail: 'Contoso' },
        { key: 'under_300_words', ok: true, detail: '' },
        { key: 'no_markup', ok: false, detail: '<b>' },
        { key: 'matches_statuses', ok: true, detail: '' },
        { key: 'no_copied_help', ok: true, detail: '' },
      ],
      failure: null,
      queuedAt: T,
      finishedAt: '2026-12-12T01:00:20.000Z',
    });
  });

  it('a queued, running or failed row has no checks; a failed one says why', () => {
    for (const s of ['queued', 'running'] as const) {
      const draft = draftOf(row({ state: s, runNow: true }));
      expect(aiDraftSchema.parse(draft)).toMatchObject({ state: s, runNow: true, checks: null });
    }
    const failedDraft = draftOf(
      row({ state: 'failed', failure: 'It took too long.', finishedAt: T }),
    );
    expect(aiDraftSchema.parse(failedDraft)).toMatchObject({
      state: 'failed',
      failure: 'It took too long.',
      checks: null,
      text: null,
    });
  });

  it('a rubric that cannot be read flags every check it lacks, never passes it', () => {
    const fiveChecks: Partial<RubricResult> = { ...RUBRIC };
    delete fiveChecks.matches_statuses;
    for (const rubric of ['not json', '{}', JSON.stringify(fiveChecks), 'null', '[]']) {
      const draft = draftOf(
        row({
          state: 'drafted',
          draftText: 'Text.',
          model: AI_DEFAULT_MODEL,
          promptVersion: 'ssp-draft-2',
          rubric,
        }),
      );
      expect(
        aiDraftSchema.parse(draft).checks?.map((c) => c.key),
        rubric,
      ).toEqual([...AI_CHECK_KEYS]);
      const unread = draft.checks?.filter((c) => !c.ok) ?? [];
      expect(unread.length, rubric).toBeGreaterThan(0);
      for (const check of unread) expect(check.detail.length, rubric).toBeGreaterThan(0);
    }
    // The checks that were read keep their own result.
    const partial = draftOf(
      row({
        state: 'drafted',
        draftText: 'Text.',
        model: AI_DEFAULT_MODEL,
        promptVersion: 'ssp-draft-2',
        rubric: JSON.stringify(fiveChecks),
      }),
    );
    expect(partial.checks?.map((c) => c.ok)).toEqual([true, true, false, true, false, false, true]);
    expect(partial.checks?.[2]?.detail).toBe('Contoso');
  });

  it('a rubric from before the copy check is checked on read', () => {
    // A rubric stored with the six checks only, as every draft before this one was.
    const sixChecks: Partial<RubricResult> = { ...RUBRIC, score: 4 };
    delete sixChecks.no_copied_help;
    const copied = 'Only accounts and devices on that list can sign in';
    expect(getHelp(R1)?.exampleStatement).toContain(copied);
    const drafted = (rubric: string, draftText: string | null, requirementId = R1) =>
      draftOf(
        row({
          state: 'drafted',
          requirementId,
          draftText,
          model: AI_DEFAULT_MODEL,
          promptVersion: 'ssp-draft-2',
          rubric,
        }),
      );
    const copyCheck = (draft: AiDraft) => draft.checks?.find((c) => c.key === 'no_copied_help');
    const unread = {
      key: 'no_copied_help',
      ok: false,
      detail: 'This check could not be read. Review the draft with care.',
    };

    // A copying text fails with the run quoted, against the requirement's own help.
    const copying = drafted(JSON.stringify(sixChecks), `[a] We keep it. ${copied}`);
    expect(aiDraftSchema.parse(copying)).toEqual(copying);
    expect(copyCheck(copying)).toEqual({
      key: 'no_copied_help',
      ok: false,
      detail: '"only accounts and devices on that list can"',
    });
    // The six stored checks keep their own result.
    expect(copying.checks?.slice(0, 6)).toEqual(
      AI_CHECK_KEYS.slice(0, 6).map((key) => ({ key, ...(RUBRIC[key] as object) })),
    );
    // A clean text passes; so does one with no text, or a requirement with no help.
    expect(copyCheck(drafted(JSON.stringify(sixChecks), '[a] We keep a list.'))).toEqual({
      key: 'no_copied_help',
      ok: true,
      detail: '',
    });
    expect(copyCheck(drafted(JSON.stringify(sixChecks), null))?.ok).toBe(true);
    expect(getHelp('XX.L2-3.1.1')).toBeUndefined();
    expect(copyCheck(drafted(JSON.stringify(sixChecks), copied, 'XX.L2-3.1.1'))?.ok).toBe(true);
    // A key already stored keeps its stored result, whatever the text.
    expect(copyCheck(drafted(JSON.stringify(RUBRIC), copied))).toEqual({
      key: 'no_copied_help',
      ok: true,
      detail: '',
    });

    // Held in another shape: unread, never scored or passed.
    for (const shape of [null, 'yes', true, { ok: 'yes', detail: '' }, { ok: true }]) {
      const odd = JSON.stringify({ ...sixChecks, no_copied_help: shape });
      for (const text of [copied, '[a] We keep a list.']) {
        expect(copyCheck(drafted(odd, text)), JSON.stringify(shape)).toEqual(unread);
      }
    }
    // Not a JSON object: unread.
    for (const rubric of ['not json', 'null', '[]', '"text"', '5']) {
      expect(copyCheck(drafted(rubric, '[a] We keep a list.')), rubric).toEqual(unread);
    }
    // The other six keep the existing unread rule: one missing is flagged, the copy check scored.
    const fiveOld: Partial<RubricResult> = { ...sixChecks };
    delete fiveOld.matches_statuses;
    const partial = drafted(JSON.stringify(fiveOld), '[a] We keep a list.');
    expect(partial.checks?.find((c) => c.key === 'matches_statuses')).toEqual({
      ...unread,
      key: 'matches_statuses',
    });
    expect(copyCheck(partial)).toEqual({ key: 'no_copied_help', ok: true, detail: '' });
  });

  it('the missing statements: a Met objective and an empty or blank statement', () => {
    const [r1a] = objectiveIds(R1);
    const r2 = objectiveIds(R2);
    const [r3a] = objectiveIds(R3);
    const [r4a] = objectiveIds(R4);
    const [r5a] = objectiveIds(R5);
    const statuses: Record<string, 'met' | 'not_met' | 'na' | 'not_assessed'> = {};
    statuses[r1a ?? ''] = 'met';
    // R2: its last objective Met, the others not: one Met is enough.
    for (const id of r2) statuses[id] = 'not_met';
    statuses[r2.at(-1) ?? ''] = 'met';
    statuses[r3a ?? ''] = 'met';
    statuses[r4a ?? ''] = 'not_met';
    statuses[r5a ?? ''] = 'na';
    const statements: Record<string, string | null> = {
      [R1]: null,
      [R2]: ' \n\t ',
      [R3]: 'We limit access to known users.',
      [R4]: null,
      [R5]: '',
    };
    expect(missingRequirementIds(workspace(statuses, statements))).toEqual([R1, R2]);
    // Nothing Met anywhere: nothing to draft, statement or not.
    expect(missingRequirementIds(workspace({}, statements))).toEqual([]);
    // Every requirement Met with no statement: all 110, in catalog order.
    const allMet: Record<string, 'met'> = {};
    for (const requirement of catalog.requirements) {
      for (const objective of requirement.objectives) allMet[objective.id] = 'met';
    }
    expect(missingRequirementIds(workspace(allMet, {}))).toEqual(
      catalog.requirements.map((r) => r.id),
    );
  });
});

// ---------- the routes ----------

describe('the review api', () => {
  it('draft the missing statements', async () => {
    const { h, admin, adminId } = await world();
    // Nothing Met yet: nothing to queue.
    expect(aiDraftMissingResponseSchema.parse(ok(await admin.post(MISSING)).json())).toEqual({
      queued: 0,
      alreadyOpen: 0,
      estimate: { low: 0, high: 0 },
    });

    await mark(admin, R1, 'met');
    await mark(admin, R2, 'met');
    await mark(admin, R3, 'met');
    await state(admin, R3, { implementationStatement: 'We limit access to known users.' });
    await mark(admin, R4, 'not_met', true);
    // R5 Met, with a statement stored blank (past the api, which trims it to none).
    await mark(admin, R5, 'met');
    await h.db.insert(requirementState).values({
      assessmentId: await activeId(h),
      requirementId: R5,
      implementationStatement: '   ',
      updatedBy: adminId,
      updatedAt: h.clock.now().toISOString(),
    });

    const first = aiDraftMissingResponseSchema.parse(ok(await admin.post(MISSING)).json());
    expect(first).toEqual({ queued: 3, alreadyOpen: 0, estimate: { low: 1, high: 3 } });
    // In catalog order, 1 ms apart, so the list and the jobs take them in that order.
    const queued = await rows(h);
    expect(queued.map((r) => r.requirementId)).toEqual([R1, R2, R5]);
    const start = h.clock.now().getTime();
    for (const [i, r] of queued.entries()) {
      expect(r).toMatchObject({
        assessmentId: await activeId(h),
        state: 'queued',
        runNow: false,
        queuedBy: adminId,
        queuedAt: new Date(start + i).toISOString(),
      });
    }
    expect((await list(admin)).map((d) => d.requirementId)).toEqual([R1, R2, R5]);

    // A repeat queues nothing: each already has an open draft.
    h.clock.advance(1000);
    expect(aiDraftMissingResponseSchema.parse(ok(await admin.post(MISSING)).json())).toEqual({
      queued: 0,
      alreadyOpen: 3,
      estimate: { low: 0, high: 0 },
    });
    expect(await rows(h)).toEqual(queued);

    // A body is ignored; a requirement with a closed draft is queued again.
    const r1 = await rowFor(h, R1);
    await drafted(h, r1.id);
    ok(await admin.post(discard(r1.id)));
    const again = aiDraftMissingResponseSchema.parse(
      ok(await admin.post(MISSING, { requirementIds: [R3] })).json(),
    );
    expect(again).toEqual({ queued: 1, alreadyOpen: 2, estimate: { low: 1, high: 1 } });
    expect((await rowFor(h, R1)).state).toBe('queued');

    // AI off: 409 `ai_off`, nothing stored. Not installed counts as off, even when stored on.
    await mark(admin, R6, 'met');
    await storeSetting(h, false, adminId);
    const before = await rows(h);
    expect(outcome(await admin.post(MISSING))).toBe('409 ai_off');
    expect(await rows(h)).toEqual(before);
    const local = await world({ installed: false, on: true });
    await mark(local.admin, R1, 'met');
    expect(outcome(await local.admin.post(MISSING))).toBe('409 ai_off');
    expect(await rows(local.h)).toEqual([]);

    // Signed out: 401.
    expect(outcome(await h.client().post(MISSING))).toBe('401 unauthenticated');
  });

  it('draft this one', async () => {
    const { h, admin, adminId } = await world();
    // Unknown, too long: 404 and 400.
    expect(outcome(await admin.post(one('AC.L2-3.1.99')))).toBe('404 not_found');
    expect(outcome(await admin.post(one('A'.repeat(33))))).toBe('400 validation_failed');
    // Nothing Met and no statement: nothing to say, and nothing stored.
    expect(outcome(await admin.post(one(R1)))).toBe('409 ai_nothing_to_say');
    expect(await rows(h)).toEqual([]);

    // One objective Met: queued to run now.
    await mark(admin, R1, 'met');
    const draft = await draftThisOne(admin, R1);
    expect(draft).toMatchObject({ requirementId: R1, state: 'queued', runNow: true, text: null });
    expect(await rows(h)).toEqual([
      expect.objectContaining({ id: draft.id, state: 'queued', runNow: true, queuedBy: adminId }),
    ]);
    // Asked again: the same row, as it is.
    expect(await draftThisOne(admin, R1)).toEqual(draft);
    expect(await rows(h)).toHaveLength(1);

    // A statement and nothing Met still has something to say.
    await state(admin, R4, { implementationStatement: 'Separation of duties is in place.' });
    expect(await draftThisOne(admin, R4)).toMatchObject({ requirementId: R4, runNow: true });

    // An open queued row from "Draft the missing statements" comes back marked to run now.
    await mark(admin, R2, 'met');
    ok(await admin.post(MISSING));
    const r2 = await rowFor(h, R2);
    expect(r2.runNow).toBe(false);
    const r2Now = await draftThisOne(admin, R2);
    expect(r2Now).toMatchObject({ id: r2.id, state: 'queued', runNow: true });

    // A running one too.
    await mark(admin, R3, 'met');
    ok(await admin.post(MISSING));
    const r3 = await rowFor(h, R3);
    expect(await writeTx(h.db, (tx) => claim(tx, r3.id, h.clock.now()))).toBe(true);
    expect(await draftThisOne(admin, R3)).toMatchObject({
      id: r3.id,
      state: 'running',
      runNow: true,
    });

    // A draft waiting for review: 409 `ai_draft_waiting`, unchanged.
    await drafted(h, draft.id);
    const waiting = await rowFor(h, R1);
    expect(outcome(await admin.post(one(R1)))).toBe('409 ai_draft_waiting');
    expect(await rowFor(h, R1)).toEqual(waiting);

    // A failed draft doesn't block a new one.
    await failed(h, r3.id);
    const retry = await draftThisOne(admin, R3);
    expect(retry.id).not.toBe(r3.id);
    expect(retry).toMatchObject({ state: 'queued', runNow: true });

    // AI off: 409 `ai_off`, nothing stored, before anything about the requirement.
    await storeSetting(h, false, adminId);
    const before = await rows(h);
    await mark(admin, R5, 'met');
    expect(outcome(await admin.post(one(R5)))).toBe('409 ai_off');
    expect(outcome(await admin.post(one(R2)))).toBe('409 ai_off');
    expect(outcome(await admin.post(one('AC.L2-3.1.99')))).toBe('409 ai_off');
    expect(await rows(h)).toEqual(before);
  });

  it('run now and the list', async () => {
    const { h, admin, contributor, adminId } = await world();
    expect(await list(admin)).toEqual([]);
    for (const r of [R1, R2, R3, R4, R6]) await mark(admin, r, 'met');
    ok(await admin.post(MISSING));
    // A later batch, a second on: it lists after the first.
    h.clock.advance(1000);
    await mark(admin, R5, 'met');
    ok(await admin.post(MISSING));

    const r3 = await rowFor(h, R3);
    expect(await writeTx(h.db, (tx) => claim(tx, r3.id, h.clock.now()))).toBe(true);

    // Run now marks every queued row (not the running one) and says how many.
    expect(aiDraftRunNowResponseSchema.parse(ok(await admin.post(RUN_NOW)).json())).toEqual({
      queued: 5,
    });
    const marked = await rows(h);
    expect(
      marked
        .filter((r) => r.runNow)
        .map((r) => r.requirementId)
        .sort(),
    ).toEqual([R1, R2, R4, R5, R6].sort());
    expect((await rowFor(h, R3)).runNow).toBe(false);
    // Again: the same five.
    expect(aiDraftRunNowResponseSchema.parse(ok(await admin.post(RUN_NOW)).json())).toEqual({
      queued: 5,
    });

    // Each state: R1 drafted, R2 failed, R3 running, R4 accepted, R6 discarded, R5 queued.
    const r1 = await rowFor(h, R1);
    const r2 = await rowFor(h, R2);
    const r4 = await rowFor(h, R4);
    const r5 = await rowFor(h, R5);
    const r6 = await rowFor(h, R6);
    await drafted(h, r1.id);
    await failed(h, r2.id);
    await drafted(h, r4.id);
    await writeTx(h.db, (tx) => decide(tx, r4.id, 'accepted', adminId, h.clock.now()));
    await writeTx(h.db, (tx) => decide(tx, r6.id, 'discarded', adminId, h.clock.now()));
    // No queued row is left in the first batch, so run now reaches only R5.
    expect(aiDraftRunNowResponseSchema.parse(ok(await admin.post(RUN_NOW)).json())).toEqual({
      queued: 1,
    });

    // Only queued, running, drafted and failed rows: the first batch in catalog order, then the
    // later one.
    const all = await list(contributor);
    const expected = (await rows(h))
      .filter((r) => ['queued', 'running', 'drafted', 'failed'].includes(r.state))
      .map((r) => r.id);
    expect(all.map((d) => d.id)).toEqual(expected);
    expect(all.map((d) => d.requirementId)).toEqual([R1, R2, R3, R5]);
    expect(all.at(-1)).toMatchObject({ id: r5.id, state: 'queued', runNow: true });
    expect(all.find((d) => d.id === r1.id)).toMatchObject({
      state: 'drafted',
      text: 'Access is limited to known users.',
      model: AI_DEFAULT_MODEL,
      promptVersion: 'ssp-draft-2',
    });
    expect(all.find((d) => d.id === r1.id)?.checks?.map((c) => c.key)).toEqual([...AI_CHECK_KEYS]);
    expect(all.find((d) => d.id === r2.id)).toMatchObject({
      state: 'failed',
      failure: "Ollama isn't running on this computer.",
    });
    expect(all.find((d) => d.id === r3.id)).toMatchObject({ state: 'running', runNow: false });

    // Filtered by `?requirement`.
    expect((await list(admin, `?requirement=${R1}`)).map((d) => d.id)).toEqual([r1.id]);
    expect(await list(admin, `?requirement=${R4}`)).toEqual([]);
    expect(await list(admin, `?requirement=${R6}`)).toEqual([]);
    expect(await list(admin, '?requirement=AC.L2-3.1.99')).toEqual([]);
    expect(outcome(await admin.get(`${AI_DRAFTS_URL}?other=1`))).toBe('400 validation_failed');
    expect(outcome(await admin.get(`${AI_DRAFTS_URL}?requirement=`))).toBe('400 validation_failed');

    // With AI off the list still answers; run now is 409 `ai_off` and marks nothing.
    await storeSetting(h, false, adminId);
    expect((await list(admin)).map((d) => d.id)).toEqual(expected);
    const before = await rows(h);
    expect(outcome(await admin.post(RUN_NOW))).toBe('409 ai_off');
    expect(await rows(h)).toEqual(before);

    // Signed out: 401.
    expect(outcome(await h.client().get(AI_DRAFTS_URL))).toBe('401 unauthenticated');
  });

  it('every route is 404 without an assessment', async () => {
    const { h, admin } = await world();
    await h.removeAssessments();
    const answers = [
      await admin.get(AI_DRAFTS_URL),
      await admin.post(MISSING),
      await admin.post(one(R1)),
      await admin.post(RUN_NOW),
      await admin.post(accept(NO_ROW), { text: 'Words.' }),
      await admin.post(discard(NO_ROW)),
    ];
    expect(answers.map(outcome)).toEqual(Array.from({ length: 6 }, () => '404 not_found'));
  });

  it('accept', async () => {
    const { h, admin, adminId } = await world();
    await mark(admin, R1, 'met');
    await mark(admin, R2, 'met');
    await mark(admin, R3, 'met');
    // R2 has a statement and a planned implementation already; accepting replaces only the
    // statement.
    await state(admin, R2, {
      implementationStatement: 'Old words.',
      plannedImplementation: 'Keep the plan.',
    });
    ok(await admin.post(MISSING));
    const r2Draft = await draftThisOne(admin, R2);
    const r1 = await rowFor(h, R1);
    const r3 = await rowFor(h, R3);
    await drafted(h, r1.id, 'Access is limited to known users.\n');
    await drafted(h, r2Draft.id, 'Drafted words.');

    // Accept as drafted (the trailing line break trimmed is no edit).
    h.clock.advance(5000);
    const accepted = aiDraftResponseSchema.parse(
      ok(await admin.post(accept(r1.id), { text: 'Access is limited to known users.' })).json(),
    ).draft;
    expect(accepted).toMatchObject({ id: r1.id, state: 'accepted', requirementId: R1 });
    expect(await statementOf(admin, R1)).toBe('Access is limited to known users.');
    const stored = await rowFor(h, R1);
    expect(stored).toMatchObject({
      state: 'accepted',
      decidedBy: adminId,
      decidedAt: h.clock.now().toISOString(),
    });
    expect(await events(h, 'ssp.ai_draft_accepted')).toEqual([
      {
        action: 'ssp.ai_draft_accepted',
        entityType: 'requirement_state',
        entityId: R1,
        assessmentId: await activeId(h),
        actorUserId: adminId,
        before: { implementationStatement: null },
        after: {
          implementationStatement: 'Access is limited to known users.',
          aiDraft: {
            id: r1.id,
            model: AI_DEFAULT_MODEL,
            promptVersion: 'ssp-draft-2',
            edited: false,
          },
        },
      },
    ]);
    const [r1State] = await h.db
      .select()
      .from(requirementState)
      .where(eq(requirementState.requirementId, R1));
    expect(r1State).toMatchObject({
      implementationStatement: 'Access is limited to known users.',
      updatedBy: adminId,
      updatedAt: h.clock.now().toISOString(),
    });

    // Edited, then accepted: the edit is stored, trimmed, and `edited` says so.
    const edited = await admin.post(accept(r2Draft.id), { text: '  Edited words.  ' });
    ok(edited);
    expect(await statementOf(admin, R2)).toBe('Edited words.');
    const [r2State] = await h.db
      .select()
      .from(requirementState)
      .where(eq(requirementState.requirementId, R2));
    expect(r2State).toMatchObject({
      implementationStatement: 'Edited words.',
      plannedImplementation: 'Keep the plan.',
    });
    const acceptedEvents = await events(h, 'ssp.ai_draft_accepted');
    expect(acceptedEvents).toHaveLength(2);
    expect(acceptedEvents[1]).toMatchObject({
      entityId: R2,
      before: { implementationStatement: 'Old words.' },
      after: {
        implementationStatement: 'Edited words.',
        aiDraft: { id: r2Draft.id, edited: true },
      },
    });
    // The accept is its own event: no second event for the statement.
    expect((await events(h, 'requirement_state.updated')).filter((e) => e.entityId === R1)).toEqual(
      [],
    );

    // A second accept, a queued row, a failed row: 409, nothing changed.
    const before = { rows: await rows(h), events: (await h.db.select().from(auditEvent)).length };
    expect(outcome(await admin.post(accept(r1.id), { text: 'Again.' }))).toBe(
      '409 ai_draft_not_waiting',
    );
    expect(outcome(await admin.post(accept(r3.id), { text: 'Queued.' }))).toBe(
      '409 ai_draft_not_waiting',
    );
    await failed(h, r3.id);
    const afterFail = await rows(h);
    expect(outcome(await admin.post(accept(r3.id), { text: 'Failed.' }))).toBe(
      '409 ai_draft_not_waiting',
    );
    expect(await rows(h)).toEqual(afterFail);
    expect(afterFail.filter((r) => r.id !== r3.id)).toEqual(
      before.rows.filter((r) => r.id !== r3.id),
    );
    expect((await h.db.select().from(auditEvent)).length).toBe(before.events);
    expect(await statementOf(admin, R1)).toBe('Access is limited to known users.');

    // Blank, too long, missing, an unknown key: 400. An unknown id: 404. Not a uuid: 400.
    await mark(admin, R4, 'met');
    const r4 = await draftThisOne(admin, R4);
    await drafted(h, r4.id);
    for (const body of [{ text: '   ' }, { text: 'x'.repeat(20_001) }, {}, { text: 'A', x: 1 }]) {
      expect(outcome(await admin.post(accept(r4.id), body))).toBe('400 validation_failed');
    }
    expect(outcome(await admin.post(accept(NO_ROW), { text: 'Words.' }))).toBe('404 not_found');
    expect(outcome(await admin.post(accept('not-a-uuid'), { text: 'Words.' }))).toBe(
      '400 validation_failed',
    );
    expect((await rowFor(h, R4)).state).toBe('drafted');

    // Accept works with AI off, at the longest text.
    await storeSetting(h, false, adminId);
    ok(await admin.post(accept(r4.id), { text: 'y'.repeat(20_000) }));
    expect(await statementOf(admin, R4)).toBe('y'.repeat(20_000));

    expect(await verified(admin)).toBe(true);
  });

  it('discard', async () => {
    const { h, admin, adminId } = await world();
    for (const r of [R1, R2, R3, R4]) await mark(admin, r, 'met');
    ok(await admin.post(MISSING));
    const [r1, r2, r3, r4] = await Promise.all([R1, R2, R3, R4].map((r) => rowFor(h, r)));
    if (!r1 || !r2 || !r3 || !r4) throw new Error('rows missing');
    await drafted(h, r1.id);
    await failed(h, r2.id);
    // r3 stays queued; r4 runs.
    expect(await writeTx(h.db, (tx) => claim(tx, r4.id, h.clock.now()))).toBe(true);

    // Drafted, queued and failed: each discarded with one event.
    for (const target of [r1, r3, r2]) {
      const answer = aiDraftResponseSchema.parse(ok(await admin.post(discard(target.id))).json());
      expect(answer.draft).toMatchObject({ id: target.id, state: 'discarded' });
    }
    const discardedEvents = await events(h, 'ssp.ai_draft_discarded');
    expect(discardedEvents).toEqual([
      {
        action: 'ssp.ai_draft_discarded',
        entityType: 'ssp_ai_draft',
        entityId: r1.id,
        assessmentId: await activeId(h),
        actorUserId: adminId,
        before: { requirementId: R1, state: 'drafted' },
        after: { requirementId: R1, state: 'discarded' },
      },
      expect.objectContaining({
        entityId: r3.id,
        before: { requirementId: R3, state: 'queued' },
      }),
      expect.objectContaining({
        entityId: r2.id,
        before: { requirementId: R2, state: 'failed' },
      }),
    ]);
    expect(await rowFor(h, R1)).toMatchObject({
      state: 'discarded',
      decidedBy: adminId,
      decidedAt: h.clock.now().toISOString(),
    });
    // The statement is untouched.
    expect(await statementOf(admin, R1)).toBeNull();

    // A second discard, a running row, an accepted row: 409, nothing changed.
    await mark(admin, R5, 'met');
    const r5 = await draftThisOne(admin, R5);
    await drafted(h, r5.id);
    ok(await admin.post(accept(r5.id), { text: 'Accepted words.' }));
    const before = { rows: await rows(h), events: (await h.db.select().from(auditEvent)).length };
    for (const id of [r1.id, r4.id, r5.id]) {
      expect(outcome(await admin.post(discard(id))), id).toBe('409 ai_draft_not_waiting');
    }
    expect(outcome(await admin.post(discard(NO_ROW)))).toBe('404 not_found');
    expect(await rows(h)).toEqual(before.rows);
    expect((await h.db.select().from(auditEvent)).length).toBe(before.events);

    // Discard works with AI off.
    await storeSetting(h, false, adminId);
    await failed(h, r4.id);
    ok(await admin.post(discard(r4.id)));
    expect(await events(h, 'ssp.ai_draft_discarded')).toHaveLength(4);
    expect(await verified(admin)).toBe(true);
  });

  it('a draft that moved on after it was read is refused, and nothing is written', async () => {
    const { h, admin, adminId } = await world();
    await mark(admin, R1, 'met');
    await state(admin, R1, { implementationStatement: 'Old words.' });
    const draft = await draftThisOne(admin, R1);
    await drafted(h, draft.id);
    const assessmentId = await activeId(h);
    const actor = { userId: adminId, now: h.clock.now(), requestId: 'race-test' };
    for (const moveOn of ['discarded', 'accepted'] as const) {
      // Read while it waits...
      const [read] = await h.db.select().from(sspAiDraft).where(eq(sspAiDraft.id, draft.id));
      if (read === undefined) throw new Error('no draft');
      expect(read.state).toBe('drafted');
      // ...then it moves on (a person elsewhere) before this accept decides.
      const restore = { state: read.state, decidedAt: null, decidedBy: null };
      await writeTx(h.db, (tx) => decide(tx, draft.id, moveOn, adminId, h.clock.now()));
      const before = {
        rows: await rows(h),
        states: await h.db.select().from(requirementState),
        events: (await h.db.select().from(auditEvent)).length,
      };
      const refused = await writeTx(h.db, (tx) =>
        acceptRow(tx, assessmentId, read, 'New words.', actor),
      ).then(
        () => 'accepted',
        (error: unknown) => (error instanceof AppError ? error.code : String(error)),
      );
      expect(refused, moveOn).toBe('ai_draft_not_waiting');
      expect(await rows(h)).toEqual(before.rows);
      expect(await h.db.select().from(requirementState)).toEqual(before.states);
      expect((await h.db.select().from(auditEvent)).length).toBe(before.events);
      expect(await statementOf(admin, R1)).toBe('Old words.');
      // Put it back to drafted for the next case (past the store: a test-only reset).
      await h.db.update(sspAiDraft).set(restore).where(eq(sspAiDraft.id, draft.id));
    }
    // The same read, still waiting, is accepted.
    const [read] = await h.db.select().from(sspAiDraft).where(eq(sspAiDraft.id, draft.id));
    if (read === undefined) throw new Error('no draft');
    await writeTx(h.db, (tx) => acceptRow(tx, assessmentId, read, 'New words.', actor));
    expect(await statementOf(admin, R1)).toBe('New words.');
  });

  it('the statement writer is the one PATCH uses', async () => {
    const { h, admin, adminId } = await world();
    const assessmentId = await activeId(h);
    const write = (requirementId: string, statement: string | null, at = h.clock.now()) =>
      writeTx(h.db, (tx) =>
        writeImplementationStatement(tx, {
          assessmentId,
          requirementId,
          statement,
          actor: { userId: adminId, now: at },
        }),
      );
    const stateOf = async (requirementId: string) => {
      const [found] = await h.db
        .select()
        .from(requirementState)
        .where(eq(requirementState.requirementId, requirementId));
      return found;
    };

    // No row: one is inserted, stamped, and there was no statement before.
    expect(await write(R1, 'First words.')).toEqual({ before: null, changed: true });
    expect(await stateOf(R1)).toMatchObject({
      implementationStatement: 'First words.',
      updatedBy: adminId,
      updatedAt: h.clock.now().toISOString(),
    });
    // The same words again: nothing written, the stamp kept.
    const stamped = await stateOf(R1);
    expect(await write(R1, 'First words.', new Date(h.clock.now().getTime() + 60_000))).toEqual({
      before: 'First words.',
      changed: false,
    });
    expect(await stateOf(R1)).toEqual(stamped);
    // A row PATCH made: only the statement changes, the other fields stay.
    await state(admin, R2, {
      implementationStatement: 'Old words.',
      plannedImplementation: 'Keep the plan.',
      naRationale: 'Keep the reason.',
    });
    h.clock.advance(1000);
    expect(await write(R2, 'New words.')).toEqual({ before: 'Old words.', changed: true });
    expect(await stateOf(R2)).toMatchObject({
      implementationStatement: 'New words.',
      plannedImplementation: 'Keep the plan.',
      naRationale: 'Keep the reason.',
      updatedAt: h.clock.now().toISOString(),
    });
    // It audits nothing itself: the caller does.
    expect((await events(h, 'requirement_state.updated')).map((e) => e.entityId)).toEqual([R2]);
    // And PATCH, through it, still writes its one event per change.
    await state(admin, R2, { implementationStatement: 'Words from PATCH.' });
    expect(await events(h, 'requirement_state.updated')).toEqual([
      expect.objectContaining({ entityId: R2, before: null }),
      expect.objectContaining({
        entityId: R2,
        before: { implementationStatement: 'New words.' },
        after: { implementationStatement: 'Words from PATCH.' },
      }),
    ]);
  });

  it("another assessment's draft is not found", async () => {
    const { h, admin, adminId } = await world();
    // A second assessment, created after the active one, with a waiting and a queued draft.
    const other = await seedOtherAssessment(h.db, adminId);
    const base = {
      assessmentId: other.assessmentId,
      queuedBy: adminId,
      queuedAt: other.at,
      runNow: false,
    };
    await h.db.insert(sspAiDraft).values([
      {
        ...base,
        id: '22222222-2222-4222-8222-222222222222',
        requirementId: R1,
        state: 'drafted',
        draftText: 'Theirs.',
        model: AI_DEFAULT_MODEL,
        promptVersion: 'ssp-draft-2',
        rubric: JSON.stringify(RUBRIC),
      },
      {
        ...base,
        id: '33333333-3333-4333-8333-333333333333',
        requirementId: R2,
        state: 'queued',
      },
    ]);
    const before = await rows(h);
    expect(
      outcome(await admin.post(accept('22222222-2222-4222-8222-222222222222'), { text: 'Mine.' })),
    ).toBe('404 not_found');
    expect(outcome(await admin.post(discard('33333333-3333-4333-8333-333333333333')))).toBe(
      '404 not_found',
    );
    // Run now leaves its queued row alone; the list never shows its drafts.
    expect(aiDraftRunNowResponseSchema.parse(ok(await admin.post(RUN_NOW)).json())).toEqual({
      queued: 0,
    });
    expect(await rows(h)).toEqual(before);
    expect(await list(admin)).toEqual([]);
    expect(await list(admin, `?requirement=${R1}`)).toEqual([]);
    expect(await statementOf(admin, R1)).toBeNull();

    // Its open draft on R1 doesn't hold up the active assessment's own.
    await mark(admin, R1, 'met');
    expect(await draftThisOne(admin, R1)).toMatchObject({ requirementId: R1, state: 'queued' });
    expect((await list(admin)).map((d) => d.requirementId)).toEqual([R1]);
  });

  it("both roles review, and no route writes an objective's status", async () => {
    const { h, admin, contributor } = await world();
    for (const r of [R1, R2, R3]) await mark(admin, r, 'met');
    await mark(admin, R4, 'not_met', true);
    const results = () =>
      h.db.select().from(objectiveResult).orderBy(asc(objectiveResult.objectiveId));
    const resultsBefore = await results();
    const objectiveEvents = (await events(h, 'objective_result.updated')).length;

    // The contributor does all of it.
    expect(aiDraftMissingResponseSchema.parse(ok(await contributor.post(MISSING)).json())).toEqual({
      queued: 3,
      alreadyOpen: 0,
      estimate: { low: 1, high: 3 },
    });
    expect(await list(contributor)).toHaveLength(3);
    const r1 = await rowFor(h, R1);
    const r2 = await rowFor(h, R2);
    expect(await draftThisOne(contributor, R1)).toMatchObject({ id: r1.id, runNow: true });
    expect(aiDraftRunNowResponseSchema.parse(ok(await contributor.post(RUN_NOW)).json())).toEqual({
      queued: 3,
    });
    await drafted(h, r1.id);
    await drafted(h, r2.id);
    ok(await contributor.post(accept(r1.id), { text: 'Accepted by the contributor.' }));
    ok(await contributor.post(discard(r2.id)));
    const contributorId = contributor.user?.id ?? '';
    expect(await rowFor(h, R1)).toMatchObject({ state: 'accepted', decidedBy: contributorId });
    expect(await rowFor(h, R2)).toMatchObject({ state: 'discarded', decidedBy: contributorId });
    expect(await events(h, 'ssp.ai_draft_accepted')).toEqual([
      expect.objectContaining({ actorUserId: contributorId, entityId: R1 }),
    ]);

    // The admin too, on R3.
    const r3 = await rowFor(h, R3);
    await drafted(h, r3.id);
    ok(await admin.post(accept(r3.id), { text: 'Accepted by the admin.' }));

    // No route changed an objective's status, or wrote an event saying so.
    expect(await results()).toEqual(resultsBefore);
    expect(await events(h, 'objective_result.updated')).toHaveLength(objectiveEvents);
    expect(await verified(contributor)).toBe(true);
  });
});
