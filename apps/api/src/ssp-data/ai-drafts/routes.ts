import {
  AI_DRAFTS_URL,
  aiDraftAcceptRequestSchema,
  aiDraftIdParamSchema,
  aiDraftListQuerySchema,
  aiDraftListResponseSchema,
  aiDraftMissingResponseSchema,
  aiDraftResponseSchema,
  aiDraftRunNowResponseSchema,
  aiRequirementParamSchema,
} from '../../contract';
import { respond } from '../../respond';
import type { ApiDeps } from '../../routes';
import { actorOf } from '../common';
import type { SspDataRoutes } from '../routes';
import {
  acceptDraft,
  discardDraft,
  draftMissing,
  draftOne,
  readDrafts,
  runNow,
  type DraftDeps,
} from './repository';

function draftDeps(deps: ApiDeps): DraftDeps {
  return { db: deps.db, installed: deps.config.installed };
}

/**
 * The AI drafts review queue, under `/api/ssp/ai-drafts`: any signed-in user, admin or
 * contributor, lists, queues, accepts and discards. Queueing needs AI on (409 `ai_off`); the
 * list, accept and discard work with it off. Each route has its entry in
 * `AI_DRAFTS_ROUTE_MATRIX`.
 */
export const registerAiDraftRoutes: SspDataRoutes = (api, deps) => {
  api.get(AI_DRAFTS_URL, async (request) => {
    const query = aiDraftListQuerySchema.parse(request.query);
    return respond(aiDraftListResponseSchema, { drafts: await readDrafts(deps.db, query) });
  });

  api.post(`${AI_DRAFTS_URL}/draft-missing`, async (request) =>
    respond(
      aiDraftMissingResponseSchema,
      await draftMissing(draftDeps(deps), actorOf(request, deps), request.log),
    ),
  );

  api.post(`${AI_DRAFTS_URL}/requirements/:requirementId`, async (request) => {
    const { requirementId } = aiRequirementParamSchema.parse(request.params);
    const draft = await draftOne(
      draftDeps(deps),
      requirementId,
      actorOf(request, deps),
      request.log,
    );
    return respond(aiDraftResponseSchema, { draft });
  });

  api.post(`${AI_DRAFTS_URL}/run-now`, async (request) =>
    respond(aiDraftRunNowResponseSchema, await runNow(draftDeps(deps), request.log)),
  );

  api.post(`${AI_DRAFTS_URL}/:id/accept`, async (request) => {
    const { id } = aiDraftIdParamSchema.parse(request.params);
    const { text } = aiDraftAcceptRequestSchema.parse(request.body);
    const draft = await acceptDraft(deps.db, id, text, actorOf(request, deps));
    return respond(aiDraftResponseSchema, { draft });
  });

  api.post(`${AI_DRAFTS_URL}/:id/discard`, async (request) => {
    const { id } = aiDraftIdParamSchema.parse(request.params);
    const draft = await discardDraft(deps.db, id, actorOf(request, deps));
    return respond(aiDraftResponseSchema, { draft });
  });
};
