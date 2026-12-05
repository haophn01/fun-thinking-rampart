import type { FastifyInstance, FastifyRequest } from 'fastify';
import { CUI_FILES_URL, cuiFilesRequestSchema, cuiFilesResponseSchema } from '../contract';
import { writeTx } from '../db';
import { AppError } from '../errors';
import { respond } from '../respond';
import type { ApiDeps } from '../routes';
import { changeCuiFiles, cuiFilesView, readCuiFiles } from './cui-files';
import type { WriteContext } from './settings';

/** Who is writing, now, from the signed-in admin's request. */
function writeContext(deps: ApiDeps, request: FastifyRequest): WriteContext {
  const actorUserId = request.auth?.user.id;
  if (actorUserId === undefined) throw new AppError('unauthenticated', 'Sign in to continue.');
  return { actorUserId, at: deps.now(), requestId: request.id, log: request.log };
}

/**
 * The CUI files setting (`/api/ops/cui-files`), registered by `registerOpsRoutes` inside the
 * session guard: read by any signed-in user, changed by an admin. Each has its entry in
 * `CUI_ROUTE_MATRIX`.
 */
export function registerCuiRoutes(app: FastifyInstance, deps: ApiDeps): void {
  app.get(CUI_FILES_URL, async (request) =>
    respond(
      cuiFilesResponseSchema,
      cuiFilesView(await readCuiFiles(deps.db, request.log), deps.config.installed),
    ),
  );

  app.put(CUI_FILES_URL, { config: { role: 'admin' } }, async (request) => {
    const body = cuiFilesRequestSchema.parse(request.body);
    const context = writeContext(deps, request);
    const state = await writeTx(deps.db, (tx) =>
      changeCuiFiles(tx, body, deps.config.installed, context),
    );
    return respond(cuiFilesResponseSchema, cuiFilesView(state, deps.config.installed));
  });
}
