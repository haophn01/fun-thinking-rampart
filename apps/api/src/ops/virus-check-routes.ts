import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  BLOCKED_FILES_URL,
  REFUSED_UPLOADS_URL,
  VIRUS_CHECK_URL,
  blockedFilesResponseSchema,
  refusedUploadResponseSchema,
  refusedUploadsResponseSchema,
  virusCheckRequestSchema,
  virusCheckResponseSchema,
} from '../contract';
import { AppError } from '../errors';
import { respond } from '../respond';
import type { ApiDeps } from '../routes';
import type { WriteContext } from './settings';
import {
  blockedFiles,
  changeVirusCheck,
  readVirusCheck,
  refusedUploads,
  reviewRefusedUpload,
} from './virus-check';

const ADMIN = { config: { role: 'admin' } } as const;

/** Who is writing, now, from the signed-in admin's request. */
function writeContext(deps: ApiDeps, request: FastifyRequest): WriteContext {
  const actorUserId = request.auth?.user.id;
  if (actorUserId === undefined) throw new AppError('unauthenticated', 'Sign in to continue.');
  return { actorUserId, at: deps.now(), requestId: request.id, log: request.log };
}

/** The `:id` of a refused upload's url; any text, since an id that names none is a 404. */
function idParam(request: FastifyRequest): string {
  const { id } = request.params as { id?: unknown };
  return typeof id === 'string' ? id : '';
}

/**
 * The virus check api (`VIRUS_CHECK_URL`, `REFUSED_UPLOADS_URL`, `BLOCKED_FILES_URL`), registered
 * by `registerOpsRoutes` inside the session guard: admins only, each route with its entry in
 * `VIRUS_CHECK_ROUTE_MATRIX`.
 */
export function registerVirusCheckRoutes(app: FastifyInstance, deps: ApiDeps): void {
  app.get(VIRUS_CHECK_URL, ADMIN, async (request) =>
    respond(virusCheckResponseSchema, await readVirusCheck(deps.db, request.log)),
  );

  app.put(VIRUS_CHECK_URL, ADMIN, async (request) => {
    const body = virusCheckRequestSchema.parse(request.body);
    const context = writeContext(deps, request);
    return respond(virusCheckResponseSchema, await changeVirusCheck(deps.db, body, context));
  });

  app.get(REFUSED_UPLOADS_URL, ADMIN, async () =>
    respond(refusedUploadsResponseSchema, { uploads: await refusedUploads(deps.db) }),
  );

  app.post(`${REFUSED_UPLOADS_URL}/:id/reviewed`, ADMIN, async (request) => {
    const context = writeContext(deps, request);
    const upload = await reviewRefusedUpload(deps.db, idParam(request), context);
    return respond(refusedUploadResponseSchema, { upload });
  });

  app.get(BLOCKED_FILES_URL, ADMIN, async () =>
    respond(blockedFilesResponseSchema, { files: await blockedFiles(deps.db) }),
  );
}
