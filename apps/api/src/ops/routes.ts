import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  PROJECT_HELP_LINKS,
  helpResponseSchema,
  helperResponseSchema,
  updateHelperRequestSchema,
  wizardResponseSchema,
  wizardStepParamSchema,
} from '../contract';
import { writeTx } from '../db';
import { AppError } from '../errors';
import { respond } from '../respond';
import type { ApiDeps } from '../routes';
import {
  finishWizard,
  markWizardStep,
  readHelper,
  readWizard,
  saveHelper,
  wizardView,
  type WriteContext,
} from './settings';

/** Who is writing, now, from the signed-in admin's request. */
function writeContext(deps: ApiDeps, request: FastifyRequest): WriteContext {
  const actorUserId = request.auth?.user.id;
  if (actorUserId === undefined) throw new AppError('unauthenticated', 'Sign in to continue.');
  return { actorUserId, at: deps.now(), requestId: request.id, log: request.log };
}

/**
 * The ops api (`/api/ops/*`), registered inside the session guard: Get help for anyone, signed
 * out too; the helper and the first-run wizard for admins.
 */
export function registerOpsRoutes(app: FastifyInstance, deps: ApiDeps): void {
  app.get('/api/ops/help', { config: { public: true } }, async (request) =>
    respond(helpResponseSchema, {
      helper: await readHelper(deps.db, request.log),
      links: [...PROJECT_HELP_LINKS],
    }),
  );

  app.put('/api/ops/helper', { config: { role: 'admin' } }, async (request) => {
    const body = updateHelperRequestSchema.parse(request.body);
    const context = writeContext(deps, request);
    const helper = await writeTx(deps.db, (tx) => saveHelper(tx, body, context));
    return respond(helperResponseSchema, { helper });
  });

  app.get('/api/ops/wizard', { config: { role: 'admin' } }, async (request) =>
    respond(
      wizardResponseSchema,
      wizardView(await readWizard(deps.db, request.log), deps.config.installed),
    ),
  );

  app.post('/api/ops/wizard/steps/:step', { config: { role: 'admin' } }, async (request) => {
    const { step } = wizardStepParamSchema.parse(request.params);
    const context = writeContext(deps, request);
    const state = await writeTx(deps.db, (tx) => markWizardStep(tx, step, context));
    return respond(wizardResponseSchema, wizardView(state, deps.config.installed));
  });

  app.post('/api/ops/wizard/finish', { config: { role: 'admin' } }, async (request) => {
    const context = writeContext(deps, request);
    const state = await writeTx(deps.db, (tx) => finishWizard(tx, context));
    return respond(wizardResponseSchema, wizardView(state, deps.config.installed));
  });
}
