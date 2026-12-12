import { loadCatalog } from '@rampart/catalog';
import { and, eq, inArray } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import { z } from 'zod';
import {
  decide,
  listDrafts,
  queueDrafts,
  setRunNow,
  type AiDraftRow,
  type DraftDecision,
} from '../../ai/store';
import { buildPrompt, selectPromptInput } from '../../ai/prompt';
import type { DraftWorkspace } from '../../ai/types';
import { loadDraftWorkspace, promptFor } from '../../ai/workspace';
import type { Actor } from '../../assessment/repository';
import { recordAudit } from '../../audit/record';
import {
  AI_CHECK_KEYS,
  estimateDraftMinutes,
  type AiDraft,
  type AiDraftCheck,
  type AiDraftListQuery,
  type AiDraftMissingResponse,
  type AiDraftRunNowResponse,
} from '../../contract';
import { first, writeTx, type AppDb, type AppTx } from '../../db';
import { requirementState, sspAiDraft } from '../../db/tables';
import { AppError } from '../../errors';
import { readAiSetting, effectiveOn } from '../../ops/ai';
import { requireAssessmentId } from '../common';

// The review api's work: queue drafts (the missing statements, one requirement now, run now),
// list them, and accept or discard one. Queueing needs AI effectively on; the list, accept and
// discard work with it off. Every write runs in one `writeTx`; accept and discard are audited.
// `src/ai/store.ts` is the only writer of the draft table; the statement an accept writes goes
// into `requirement_state` as `PATCH /api/assessment/requirements/:id` writes it. Nothing here
// writes an objective's status or talks to Ollama.

/** What every route here needs. */
export interface DraftDeps {
  db: AppDb;
  /** Whether this Rampart was installed by Setup: AI is never on otherwise. */
  installed: boolean;
}

const AI_OFF = 'AI drafts are off. An admin can turn them on in Settings.';
const NO_DRAFT = 'No such AI draft.';
const NOTHING_TO_SAY =
  'There is nothing to draft yet: no objective of this requirement is Met and it has no statement.';
const WAITING = 'This requirement has an AI draft waiting for review. Accept or discard it first.';
const NOT_WAITING = 'This AI draft is no longer waiting for review. Look at the list again.';

/** The states that hold a requirement's one open draft. */
const OPEN_STATES = ['queued', 'running', 'drafted'] as const;

// ---------- the draft as the api answers it ----------

/** One check as the rubric stores it. */
const storedCheckSchema = z.object({ ok: z.boolean(), detail: z.string() });

/** What a check reads as when the stored rubric doesn't hold it: flagged, never passed. */
const UNREAD_CHECK = 'This check could not be read. Review the draft with care.';

/** `text` as JSON, or null when it isn't JSON. */
function readJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

/**
 * The stored rubric (`RubricResult` as JSON) as the six checks in `AI_CHECK_KEYS` order, or null
 * when the row has none (it hasn't been drafted). A check the text doesn't hold, or holds in
 * another shape, reads as failed with `UNREAD_CHECK`: a person reviews the draft either way.
 */
export function checksOf(rubric: string | null): AiDraftCheck[] | null {
  if (rubric === null) return null;
  const parsed = readJson(rubric);
  const stored = typeof parsed === 'object' && parsed !== null ? parsed : {};
  return AI_CHECK_KEYS.map((key) => {
    const check = storedCheckSchema.safeParse((stored as Record<string, unknown>)[key]);
    return check.success
      ? { key, ok: check.data.ok, detail: check.data.detail }
      : { key, ok: false, detail: UNREAD_CHECK };
  });
}

/** A stored row as `aiDraftSchema` reads it. */
export function draftOf(row: AiDraftRow): AiDraft {
  return {
    id: row.id,
    requirementId: row.requirementId,
    state: row.state,
    runNow: row.runNow,
    text: row.draftText,
    model: row.model,
    promptVersion: row.promptVersion,
    checks: checksOf(row.rubric),
    failure: row.failure,
    queuedAt: row.queuedAt,
    finishedAt: row.finishedAt,
  };
}

// ---------- which requirements are missing a statement ----------

function isBlank(statement: string | null | undefined): boolean {
  return statement === null || statement === undefined || statement.trim() === '';
}

/**
 * The requirements "Draft the missing statements" queues, in catalog order: at least one Met
 * objective, an empty or blank statement, and a prompt (built as `promptFor` builds it).
 */
export function missingRequirementIds(workspace: DraftWorkspace): string[] {
  return workspace.requirements
    .filter(
      (requirement) =>
        isBlank(workspace.statements[requirement.id]) &&
        requirement.objectives.some(
          (objective) => workspace.objectiveStatuses[objective.id] === 'met',
        ) &&
        buildPrompt(selectPromptInput(workspace, requirement.id)).kind === 'prompt',
    )
    .map((requirement) => requirement.id);
}

// ---------- reads ----------

/** `GET /api/ssp/ai-drafts[?requirement=<id>]`: answers with AI off too. */
export async function readDrafts(db: AppDb, query: AiDraftListQuery): Promise<AiDraft[]> {
  const assessmentId = await requireAssessmentId(db);
  const rows = await listDrafts(db, assessmentId, { requirementId: query.requirement });
  return rows.map(draftOf);
}

// ---------- queueing (AI on only) ----------

/** 409 `ai_off` unless AI is effectively on (installed and stored on), read in `tx`. */
async function requireAiOn(tx: AppTx, deps: DraftDeps, log: FastifyBaseLogger): Promise<void> {
  if (!effectiveOn(deps.installed, await readAiSetting(tx, log))) {
    throw new AppError('ai_off', AI_OFF);
  }
}

/** The assessment's row `id`, or 404 `not_found`: another assessment's draft is not found. */
async function findDraft(tx: AppTx, assessmentId: string, id: string): Promise<AiDraftRow> {
  const row = first(
    await tx
      .select()
      .from(sspAiDraft)
      .where(and(eq(sspAiDraft.id, id), eq(sspAiDraft.assessmentId, assessmentId)))
      .limit(1),
  );
  if (row === undefined) throw new AppError('not_found', NO_DRAFT);
  return row;
}

/** Re-reads a row this transaction just wrote. */
async function reread(tx: AppTx, assessmentId: string, id: string): Promise<AiDraft> {
  return draftOf(await findDraft(tx, assessmentId, id));
}

/**
 * `POST /api/ssp/ai-drafts/draft-missing`: queues every requirement `missingRequirementIds`
 * names that has no open draft, and answers the counts and the estimate for the new ones.
 */
export function draftMissing(
  deps: DraftDeps,
  actor: Actor,
  log: FastifyBaseLogger,
): Promise<AiDraftMissingResponse> {
  return writeTx(deps.db, async (tx) => {
    const assessmentId = await requireAssessmentId(tx);
    await requireAiOn(tx, deps, log);
    const requirementIds = missingRequirementIds(await loadDraftWorkspace(tx, assessmentId));
    const { queued, alreadyOpen } = await queueDrafts(tx, {
      assessmentId,
      requirementIds,
      by: actor.userId,
      at: actor.now,
    });
    return {
      queued: queued.length,
      alreadyOpen: alreadyOpen.length,
      estimate: estimateDraftMinutes(queued.length),
    };
  });
}

let requirementIds: ReadonlySet<string> | undefined;

function isRequirement(id: string): boolean {
  requirementIds ??= new Set(loadCatalog().requirements.map((r) => r.id));
  return requirementIds.has(id);
}

/**
 * `POST /api/ssp/ai-drafts/requirements/:requirementId` ("Draft this one"): the requirement's
 * open queued or running draft, marked to run now, or a new one queued to run now. 409
 * `ai_draft_waiting` while a draft waits for review, 409 `ai_nothing_to_say` when there is
 * nothing to draft yet, 404 for a requirement the catalog doesn't hold.
 */
export function draftOne(
  deps: DraftDeps,
  requirementId: string,
  actor: Actor,
  log: FastifyBaseLogger,
): Promise<AiDraft> {
  return writeTx(deps.db, async (tx) => {
    const assessmentId = await requireAssessmentId(tx);
    await requireAiOn(tx, deps, log);
    if (!isRequirement(requirementId)) throw new AppError('not_found', 'No such requirement.');
    const open = first(
      await tx
        .select()
        .from(sspAiDraft)
        .where(
          and(
            eq(sspAiDraft.assessmentId, assessmentId),
            eq(sspAiDraft.requirementId, requirementId),
            inArray(sspAiDraft.state, OPEN_STATES),
          ),
        )
        .limit(1),
    );
    if (open?.state === 'drafted') throw new AppError('ai_draft_waiting', WAITING);
    if (open !== undefined) {
      await setRunNow(tx, assessmentId, requirementId);
      return reread(tx, assessmentId, open.id);
    }
    const { result } = await promptFor(tx, assessmentId, requirementId);
    if (result.kind === 'nothing-to-say') throw new AppError('ai_nothing_to_say', NOTHING_TO_SAY);
    const { queued } = await queueDrafts(tx, {
      assessmentId,
      requirementIds: [requirementId],
      by: actor.userId,
      at: actor.now,
      runNow: true,
    });
    const [row] = queued;
    if (row === undefined) throw new Error('the queued draft is missing');
    return draftOf(row);
  });
}

/** `POST /api/ssp/ai-drafts/run-now`: marks every queued draft to run outside the quiet hours. */
export function runNow(deps: DraftDeps, log: FastifyBaseLogger): Promise<AiDraftRunNowResponse> {
  return writeTx(deps.db, async (tx) => {
    const assessmentId = await requireAssessmentId(tx);
    await requireAiOn(tx, deps, log);
    return { queued: await setRunNow(tx, assessmentId) };
  });
}

// ---------- decisions (AI on or off) ----------

/** Records `decision` on the row, or 409 when it moved on in between. */
async function decideOrRefuse(
  tx: AppTx,
  row: AiDraftRow,
  decision: DraftDecision,
  actor: Actor,
): Promise<void> {
  if (!(await decide(tx, row.id, decision, actor.userId, actor.now))) {
    throw new AppError('ai_draft_not_waiting', NOT_WAITING);
  }
}

/**
 * `POST /api/ssp/ai-drafts/:id/accept`, in one `writeTx`: the (edited, trimmed) text becomes the
 * requirement's implementation statement, upserted as `PATCH /api/assessment/requirements/:id`
 * upserts it (the other fields kept, the row stamped; no write when it already reads so); the
 * draft is accepted; and one `ssp.ai_draft_accepted` event records the statement before and
 * after with the draft's id, model, prompt version and whether the person edited it. Only a
 * drafted row can be accepted (409 `ai_draft_not_waiting`).
 */
export function acceptDraft(db: AppDb, id: string, text: string, actor: Actor): Promise<AiDraft> {
  return writeTx(db, async (tx) => {
    const assessmentId = await requireAssessmentId(tx);
    const row = await findDraft(tx, assessmentId, id);
    if (row.state !== 'drafted') throw new AppError('ai_draft_not_waiting', NOT_WAITING);

    const where = and(
      eq(requirementState.assessmentId, assessmentId),
      eq(requirementState.requirementId, row.requirementId),
    );
    const current = first(await tx.select().from(requirementState).where(where).limit(1));
    const statementBefore = current?.implementationStatement ?? null;
    if (statementBefore !== text) {
      const stamp = { updatedBy: actor.userId, updatedAt: actor.now.toISOString() };
      if (current) {
        await tx
          .update(requirementState)
          .set({ implementationStatement: text, ...stamp })
          .where(where);
      } else {
        await tx.insert(requirementState).values({
          assessmentId,
          requirementId: row.requirementId,
          implementationStatement: text,
          ...stamp,
        });
      }
    }

    await decideOrRefuse(tx, row, 'accepted', actor);
    await recordAudit(tx, {
      at: actor.now,
      actorUserId: actor.userId,
      assessmentId,
      action: 'ssp.ai_draft_accepted',
      entityType: 'requirement_state',
      entityId: row.requirementId,
      before: { implementationStatement: statementBefore },
      after: {
        implementationStatement: text,
        aiDraft: {
          id: row.id,
          model: row.model,
          promptVersion: row.promptVersion,
          edited: text !== (row.draftText ?? '').trim(),
        },
      },
      requestId: actor.requestId,
    });
    return reread(tx, assessmentId, id);
  });
}

/**
 * `POST /api/ssp/ai-drafts/:id/discard`: a drafted, queued or failed draft is discarded, with
 * one `ssp.ai_draft_discarded` event; a running or decided one is 409 `ai_draft_not_waiting`.
 * The statement is untouched.
 */
export function discardDraft(db: AppDb, id: string, actor: Actor): Promise<AiDraft> {
  return writeTx(db, async (tx) => {
    const assessmentId = await requireAssessmentId(tx);
    const row = await findDraft(tx, assessmentId, id);
    await decideOrRefuse(tx, row, 'discarded', actor);
    await recordAudit(tx, {
      at: actor.now,
      actorUserId: actor.userId,
      assessmentId,
      action: 'ssp.ai_draft_discarded',
      entityType: 'ssp_ai_draft',
      entityId: row.id,
      before: { requirementId: row.requirementId, state: row.state },
      after: { requirementId: row.requirementId, state: 'discarded' },
      requestId: actor.requestId,
    });
    return reread(tx, assessmentId, id);
  });
}
