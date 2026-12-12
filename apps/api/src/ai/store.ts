import { randomUUID } from 'node:crypto';
import { and, asc, count, eq, inArray, lte, ne, type SQL } from 'drizzle-orm';
import { insideQuietHours, type QuietHours } from '../contract';
import { recordAudit } from '../audit/record';
import type { AppTx, Queryable } from '../db';
import { sspAiDraft } from '../db/tables';
import type { RubricResult } from './rubric';

// The AI draft store (`ssp_ai_draft`, migration 0004): the only writer of the table. Each write
// runs in the caller's `writeTx`, and every state change is conditional on the state it moves
// from, so a row that has moved on (another round, a person's decision) is left alone and the
// call answers false. No function here calls Ollama or holds a transaction open across a draft.

/** One row of the store, as drizzle reads it. */
export type AiDraftRow = typeof sspAiDraft.$inferSelect;

/** How long a discarded draft is kept after a person discards it: 30 days. */
export const DISCARDED_KEEP_MS = 30 * 24 * 60 * 60 * 1000;

/** The open states: a requirement has at most one row in them (`ssp_ai_draft_open_unique`). */
const OPEN_STATES = ['queued', 'running', 'drafted'] as const;

/** What `listDrafts` shows: everything but accepted and discarded rows. */
const LISTED_STATES = ['queued', 'running', 'drafted', 'failed'] as const;

/** The contract's order for every multi-row read: queued time, then id. */
const QUEUE_ORDER = [asc(sspAiDraft.queuedAt), asc(sspAiDraft.id)];

/** Postgres text can't hold U+0000, so it is removed from text a model or an error gives. */
function withoutNul(text: string): string {
  return text.replaceAll('\u0000', '');
}

export interface QueueDraftsInput {
  assessmentId: string;
  /** Each is queued once, in this order (`queued_at` 1 ms apart); a repeat is ignored. */
  requirementIds: readonly string[];
  /** The user who asked. */
  by: string;
  at: Date;
  /** Whether the new rows run outside the quiet hours too. False by default. */
  runNow?: boolean | undefined;
}

export interface QueueDraftsResult {
  /** The new rows, in the order asked. */
  queued: AiDraftRow[];
  /** The requirements that already had an open row (queued, running or drafted), unchanged. */
  alreadyOpen: string[];
}

/** Queues a draft for each requirement without an open one. An open row means no new row. */
export async function queueDrafts(tx: AppTx, input: QueueDraftsInput): Promise<QueueDraftsResult> {
  const requirementIds = [...new Set(input.requirementIds)];
  if (requirementIds.length === 0) return { queued: [], alreadyOpen: [] };
  const openRows = await tx
    .select({ requirementId: sspAiDraft.requirementId })
    .from(sspAiDraft)
    .where(
      and(
        eq(sspAiDraft.assessmentId, input.assessmentId),
        inArray(sspAiDraft.requirementId, requirementIds),
        inArray(sspAiDraft.state, OPEN_STATES),
      ),
    );
  const open = new Set(openRows.map((row) => row.requirementId));
  const alreadyOpen = requirementIds.filter((id) => open.has(id));
  const toQueue = requirementIds.filter((id) => !open.has(id));
  if (toQueue.length === 0) return { queued: [], alreadyOpen };
  // One millisecond apart, in the order asked, so the contract's `queued_at, id` order lists and
  // runs a batch as it was asked (catalog order for "Draft the missing statements").
  const start = input.at.getTime();
  const queued = await tx
    .insert(sspAiDraft)
    .values(
      toQueue.map((requirementId, index) => ({
        id: randomUUID(),
        assessmentId: input.assessmentId,
        requirementId,
        state: 'queued' as const,
        runNow: input.runNow ?? false,
        queuedBy: input.by,
        queuedAt: new Date(start + index).toISOString(),
      })),
    )
    .returning();
  const byRequirement = new Map(queued.map((row) => [row.requirementId, row]));
  return {
    queued: toQueue.flatMap((id) => {
      const row = byRequirement.get(id);
      return row === undefined ? [] : [row];
    }),
    alreadyOpen,
  };
}

/**
 * Marks rows to run outside the quiet hours too, and answers how many it reached (already marked
 * ones included). For the whole assessment ("Run now"): its queued rows. For one requirement
 * ("Draft this one"): its queued or running row, so the open row comes back marked. Drafted and
 * closed rows are never marked.
 */
export async function setRunNow(
  tx: AppTx,
  assessmentId: string,
  requirementId?: string,
): Promise<number> {
  const rows = await tx
    .update(sspAiDraft)
    .set({ runNow: true })
    .where(
      and(
        eq(sspAiDraft.assessmentId, assessmentId),
        requirementId === undefined
          ? eq(sspAiDraft.state, 'queued')
          : and(
              eq(sspAiDraft.requirementId, requirementId),
              inArray(sspAiDraft.state, ['queued', 'running']),
            ),
      ),
    )
    .returning({ id: sspAiDraft.id });
  return rows.length;
}

/** Puts every running row back to queued, its start forgotten (a job a stop cut short). */
export async function resetRunning(tx: AppTx): Promise<number> {
  const rows = await tx
    .update(sspAiDraft)
    .set({ state: 'queued', startedAt: null })
    .where(eq(sspAiDraft.state, 'running'))
    .returning({ id: sspAiDraft.id });
  return rows.length;
}

/** The hour it is (0–23, the PC's local time) and the setting's quiet hours. */
export interface DraftWindow {
  hour: number;
  quietHours: QuietHours;
}

/** The queued rows that may run now: all of them inside the quiet hours, else run-now ones. */
function mayRunNow(window: DraftWindow): SQL | undefined {
  return and(
    eq(sspAiDraft.state, 'queued'),
    insideQuietHours(window.quietHours, window.hour) ? undefined : eq(sspAiDraft.runNow, true),
  );
}

/** The oldest queued row (`queued_at`, then `id`) that may run now, or null. */
export async function nextQueued(db: Queryable, window: DraftWindow): Promise<AiDraftRow | null> {
  const [row] = await db
    .select()
    .from(sspAiDraft)
    .where(mayRunNow(window))
    .orderBy(...QUEUE_ORDER)
    .limit(1);
  return row ?? null;
}

/** How many queued rows other than `id` may run now: the jobs that could follow this one. */
export async function countQueuedAfter(
  db: Queryable,
  id: string,
  window: DraftWindow,
): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(sspAiDraft)
    .where(and(mayRunNow(window), ne(sspAiDraft.id, id)));
  return row?.n ?? 0;
}

/** queued → running, starting now. False when the row isn't queued. */
export async function claim(tx: AppTx, id: string, at: Date): Promise<boolean> {
  const rows = await tx
    .update(sspAiDraft)
    .set({ state: 'running', startedAt: at.toISOString() })
    .where(and(eq(sspAiDraft.id, id), eq(sspAiDraft.state, 'queued')))
    .returning({ id: sspAiDraft.id });
  return rows.length === 1;
}

export interface FinishDraftedInput {
  /** The model's text as received; only NUL characters are removed. */
  text: string;
  model: string;
  promptVersion: string;
  rubric: RubricResult;
  at: Date;
}

/** running → drafted, with the text, model, prompt version and rubric. False when not running. */
export async function finishDrafted(
  tx: AppTx,
  id: string,
  input: FinishDraftedInput,
): Promise<boolean> {
  const rows = await tx
    .update(sspAiDraft)
    .set({
      state: 'drafted',
      draftText: withoutNul(input.text),
      model: input.model,
      promptVersion: input.promptVersion,
      rubric: JSON.stringify(input.rubric),
      finishedAt: input.at.toISOString(),
    })
    .where(and(eq(sspAiDraft.id, id), eq(sspAiDraft.state, 'running')))
    .returning({ id: sspAiDraft.id });
  return rows.length === 1;
}

export interface FinishFailedInput {
  /** The plain message a person reads; never the prompt or a model's answer. */
  failure: string;
  at: Date;
}

/** running → failed, with its message (NUL characters removed). False when not running. */
export async function finishFailed(
  tx: AppTx,
  id: string,
  input: FinishFailedInput,
): Promise<boolean> {
  const rows = await tx
    .update(sspAiDraft)
    .set({
      state: 'failed',
      failure: withoutNul(input.failure),
      finishedAt: input.at.toISOString(),
    })
    .where(and(eq(sspAiDraft.id, id), eq(sspAiDraft.state, 'running')))
    .returning({ id: sspAiDraft.id });
  return rows.length === 1;
}

/** What a person decides about a draft. */
export type DraftDecision = 'accepted' | 'discarded';

/** The states each decision moves from: accept a waiting draft; discard anything not running. */
const DECIDED_FROM = {
  accepted: ['drafted'],
  discarded: ['drafted', 'queued', 'failed'],
} as const satisfies Record<DraftDecision, readonly AiDraftRow['state'][]>;

/**
 * A person's decision, by user `by` at `at`: accept only from drafted; discard from drafted,
 * queued or failed. False when the row is in neither (running, or already decided).
 */
export async function decide(
  tx: AppTx,
  id: string,
  decision: DraftDecision,
  by: string,
  at: Date,
): Promise<boolean> {
  const rows = await tx
    .update(sspAiDraft)
    .set({ state: decision, decidedAt: at.toISOString(), decidedBy: by })
    .where(and(eq(sspAiDraft.id, id), inArray(sspAiDraft.state, DECIDED_FROM[decision])))
    .returning({ id: sspAiDraft.id });
  return rows.length === 1;
}

/**
 * The assessment's queued, running, drafted and failed rows (one requirement's, when given),
 * oldest first: `queued_at`, then `id`.
 */
export async function listDrafts(
  db: Queryable,
  assessmentId: string,
  options: { requirementId?: string | undefined } = {},
): Promise<AiDraftRow[]> {
  return db
    .select()
    .from(sspAiDraft)
    .where(
      and(
        eq(sspAiDraft.assessmentId, assessmentId),
        inArray(sspAiDraft.state, LISTED_STATES),
        options.requirementId === undefined
          ? undefined
          : eq(sspAiDraft.requirementId, options.requirementId),
      ),
    )
    .orderBy(...QUEUE_ORDER);
}

/**
 * Deletes the discarded rows decided at least `DISCARDED_KEEP_MS` before `now`; a row a
 * millisecond younger stays, and no other state is ever deleted. Answers how many went.
 *
 * A purge that deletes any records one `ssp.ai_drafts_purged` event in the same transaction, by
 * the system (no user, no request, no assessment: one purge spans them all), holding only the
 * count and the cutoff, never a draft's text. A failing audit write rolls the delete back; a
 * purge that deletes nothing records nothing.
 */
export async function purgeDiscarded(tx: AppTx, now: Date): Promise<number> {
  const cutoff = new Date(now.getTime() - DISCARDED_KEEP_MS).toISOString();
  const rows = await tx
    .delete(sspAiDraft)
    .where(and(eq(sspAiDraft.state, 'discarded'), lte(sspAiDraft.decidedAt, cutoff)))
    .returning({ id: sspAiDraft.id });
  if (rows.length > 0) {
    await recordAudit(tx, {
      at: now,
      actorUserId: null,
      assessmentId: null,
      action: 'ssp.ai_drafts_purged',
      entityType: 'ssp_ai_draft',
      entityId: 'purge',
      before: null,
      after: { count: rows.length, cutoff },
      requestId: null,
    });
  }
  return rows.length;
}
