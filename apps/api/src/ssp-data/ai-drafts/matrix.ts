import { randomUUID } from 'node:crypto';
import { loadCatalog } from '@rampart/catalog';
import { count, eq } from 'drizzle-orm';
import { first } from '../../db';
import { sspAiDraft } from '../../db/tables';
import type { MatrixEntry, SeedContext } from '../../security/route-matrix';

// The access matrix's entries for the AI drafts review queue (`registerAiDraftRoutes`), spread
// into `ROUTE_MATRIX`. Every route is for any signed-in user. The samples run on the matrix's
// local apps, where AI is off: the queueing ones answer 409 `ai_off` there, and accept and
// discard name no row (404).

/** A draft id that names no row. */
const NO_ROW = '00000000-0000-4000-8000-000000000000';
const NO_URL_ID = { notApplicable: 'no row id in the url: it acts on the active assessment' };

/**
 * A draft under the second assessment, on the next requirement it has no draft for (one open
 * draft per requirement is allowed): drafted, so accepting it would succeed but for the
 * assessment, or failed, so discarding it would.
 */
async function seedDraft(ctx: SeedContext, state: 'drafted' | 'failed'): Promise<string> {
  const held = first(
    await ctx.db
      .select({ n: count() })
      .from(sspAiDraft)
      .where(eq(sspAiDraft.assessmentId, ctx.assessmentId)),
  );
  const requirement = loadCatalog().requirements[held?.n ?? 0];
  if (requirement === undefined) throw new Error('seedDraft ran out of requirements');
  const id = randomUUID();
  await ctx.db.insert(sspAiDraft).values({
    id,
    assessmentId: ctx.assessmentId,
    requirementId: requirement.id,
    state,
    queuedBy: ctx.userId,
    queuedAt: ctx.at,
    startedAt: ctx.at,
    finishedAt: ctx.at,
    ...(state === 'drafted'
      ? {
          draftText: 'Another assessment’s draft.',
          model: 'qwen3:4b-instruct',
          promptVersion: 'ssp-draft-2',
          rubric: '{}',
        }
      : { failure: 'Another assessment’s failed draft.' }),
  });
  return id;
}

export const AI_DRAFTS_ROUTE_MATRIX: Readonly<Record<string, MatrixEntry>> = {
  // The queue: queued, running, drafted and failed drafts, with AI on or off.
  'GET /api/ssp/ai-drafts': {
    access: 'session',
    sample: { url: '/api/ssp/ai-drafts' },
    idor: NO_URL_ID,
  },
  // "Draft the missing statements" and "Run now": the active assessment's requirements.
  'POST /api/ssp/ai-drafts/draft-missing': {
    access: 'session',
    sample: { url: '/api/ssp/ai-drafts/draft-missing' },
    idor: NO_URL_ID,
  },
  'POST /api/ssp/ai-drafts/run-now': {
    access: 'session',
    sample: { url: '/api/ssp/ai-drafts/run-now' },
    idor: NO_URL_ID,
  },
  // "Draft this one": a catalog requirement of the active assessment.
  'POST /api/ssp/ai-drafts/requirements/:requirementId': {
    access: 'session',
    sample: { url: '/api/ssp/ai-drafts/requirements/AC.L2-3.1.1' },
    idor: {
      notApplicable: 'catalog ids are the same for every assessment; the draft is the active one’s',
    },
  },
  // Accept and discard name a draft: another assessment's is not found.
  'POST /api/ssp/ai-drafts/:id/accept': {
    access: 'session',
    sample: {
      url: `/api/ssp/ai-drafts/${NO_ROW}/accept`,
      body: { text: 'Accepted by the matrix.' },
    },
    idor: async (ctx) => `/api/ssp/ai-drafts/${await seedDraft(ctx, 'drafted')}/accept`,
  },
  'POST /api/ssp/ai-drafts/:id/discard': {
    access: 'session',
    sample: { url: `/api/ssp/ai-drafts/${NO_ROW}/discard` },
    idor: async (ctx) => `/api/ssp/ai-drafts/${await seedDraft(ctx, 'failed')}/discard`,
  },
};
