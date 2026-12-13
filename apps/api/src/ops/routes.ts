import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  PROJECT_HELP_LINKS,
  TRUST_ROOT_URL,
  TRUST_WINDOWS_URL,
  helpResponseSchema,
  helperResponseSchema,
  statusQuerySchema,
  statusResponseSchema,
  trustResponseSchema,
  updateHelperRequestSchema,
  wizardResponseSchema,
  wizardStepParamSchema,
} from '../contract';
import { writeTx } from '../db';
import { AppError } from '../errors';
import { respond } from '../respond';
import type { ApiDeps } from '../routes';
import { attachmentDisposition } from '../uploads/upload';
import { registerAiRoutes } from './ai-routes';
import { registerBackupRoutes } from './backup-routes';
import { registerCuiRoutes } from './cui-routes';
import { listDrives } from './places-probe';
import { registerRecheckRoutes } from './recheck-routes';
import { registerRestoreRoutes } from './restore-routes';
import {
  finishWizard,
  markWizardStep,
  readHelper,
  readWizard,
  saveHelper,
  wizardView,
  type WriteContext,
} from './settings';
import { createStatusChecks } from './status';
import {
  ROOT_CONTENT_TYPE,
  readTrust,
  trustView,
  windowsTrustFile,
  type TrustReady,
} from './trust';
import { registerVirusCheckRoutes } from './virus-check-routes';

/** Who is writing, now, from the signed-in admin's request. */
function writeContext(deps: ApiDeps, request: FastifyRequest): WriteContext {
  const actorUserId = request.auth?.user.id;
  if (actorUserId === undefined) throw new AppError('unauthenticated', 'Sign in to continue.');
  return { actorUserId, at: deps.now(), requestId: request.id, log: request.log };
}

/** The trust files when they can be shared; otherwise 404 `trust_unavailable`. */
function readyTrust(deps: ApiDeps, request: FastifyRequest): TrustReady {
  const state = readTrust(deps.config, request.log, deps.now());
  if (!state.available) {
    throw new AppError(
      'trust_unavailable',
      'Rampart has nothing to share with other computers yet.',
      {
        details: { reason: state.reason },
      },
    );
  }
  return state;
}

/** Answers 200 with `text` as a download that is never cached. */
function sendDownload(reply: FastifyReply, text: string, fileName: string, contentType: string) {
  const body = Buffer.from(text, 'latin1');
  return reply
    .code(200)
    .header('content-type', contentType)
    .header('content-disposition', attachmentDisposition(fileName))
    .header('content-length', String(body.length))
    .header('cache-control', 'no-store')
    .send(body);
}

/**
 * The ops api (`/api/ops/*`), registered inside the session guard: Get help for anyone, signed
 * out too; the helper and the first-run wizard for admins; the status page and the trust files
 * for any signed-in user; then the backup routes, the restore and update routes, the CUI files
 * setting, the AI drafts setting with its preview, the virus check setting with the refused
 * uploads and blocked files, and "Check all files now".
 */
export function registerOpsRoutes(app: FastifyInstance, deps: ApiDeps): void {
  const status = createStatusChecks({
    config: deps.config,
    machine: deps.machine,
    now: deps.now,
    db: deps.db,
    scanner: deps.scanner,
    antivirus: deps.antivirus,
  });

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

  app.get('/api/ops/status', async (request) => {
    const { fresh } = statusQuerySchema.parse(request.query);
    return respond(statusResponseSchema, await status.read({ fresh, log: request.log }));
  });

  app.get('/api/ops/trust', (request) =>
    respond(trustResponseSchema, trustView(readTrust(deps.config, request.log, deps.now()))),
  );

  app.get(TRUST_WINDOWS_URL, (request, reply) => {
    const ready = readyTrust(deps, request);
    return sendDownload(
      reply,
      windowsTrustFile(ready),
      ready.windowsFile,
      'application/octet-stream',
    );
  });

  app.get(TRUST_ROOT_URL, (request, reply) => {
    const ready = readyTrust(deps, request);
    return sendDownload(reply, ready.pem, ready.otherFile, ROOT_CONTENT_TYPE);
  });

  registerBackupRoutes(app, deps);
  // A new computer's restore offers this PC's drives, as the backup place step does.
  registerRestoreRoutes(app, deps, () =>
    listDrives({ platform: deps.machine.platform, log: app.log }),
  );
  registerCuiRoutes(app, deps);
  registerAiRoutes(app, deps);
  registerVirusCheckRoutes(app, deps);
  registerRecheckRoutes(app, deps);
}
