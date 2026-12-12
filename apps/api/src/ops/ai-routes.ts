import type { FastifyInstance, FastifyRequest } from 'fastify';
import { promptFor } from '../ai/workspace';
import {
  AI_PREVIEW_URL,
  AI_SETTING_URL,
  aiPreviewResponseSchema,
  aiRequirementParamSchema,
  aiSettingRequestSchema,
  aiSettingResponseSchema,
} from '../contract';
import { findActiveAssessment } from '../assessment/repository';
import { AppError } from '../errors';
import { respond } from '../respond';
import type { ApiDeps } from '../routes';
import { changeAiSetting, readAiView, type AiDeps } from './ai';
import type { WriteContext } from './settings';

/** Who is writing, now, from the signed-in admin's request. */
function writeContext(deps: ApiDeps, request: FastifyRequest): WriteContext {
  const actorUserId = request.auth?.user.id;
  if (actorUserId === undefined) throw new AppError('unauthenticated', 'Sign in to continue.');
  return { actorUserId, at: deps.now(), requestId: request.id, log: request.log };
}

function aiDeps(deps: ApiDeps): AiDeps {
  return { db: deps.db, ollama: deps.ollama, installed: deps.config.installed };
}

/**
 * The AI drafts setting (`/api/ops/ai`) and the preview of what a draft sends
 * (`/api/ops/ai/preview/:requirementId`), registered by `registerOpsRoutes` inside the session
 * guard: read by any signed-in user, changed by an admin. Each has its entry in
 * `AI_ROUTE_MATRIX`. The preview never contacts Ollama, with AI on or off.
 */
export function registerAiRoutes(app: FastifyInstance, deps: ApiDeps): void {
  app.get(AI_SETTING_URL, async (request) =>
    respond(aiSettingResponseSchema, await readAiView(aiDeps(deps), request.log)),
  );

  app.put(AI_SETTING_URL, { config: { role: 'admin' } }, async (request) => {
    const body = aiSettingRequestSchema.parse(request.body);
    const context = writeContext(deps, request);
    return respond(aiSettingResponseSchema, await changeAiSetting(aiDeps(deps), body, context));
  });

  app.get(`${AI_PREVIEW_URL}/:requirementId`, async (request) => {
    const { requirementId } = aiRequirementParamSchema.parse(request.params);
    const active = await findActiveAssessment(deps.db);
    if (active === undefined) {
      throw new AppError('not_found', 'There is no assessment yet. Run setup first.');
    }
    const { result } = await promptFor(deps.db, active.id, requirementId);
    return respond(aiPreviewResponseSchema, result);
  });
}
