import type { FastifyInstance } from 'fastify';
import type { ApiDeps } from '../routes';

/**
 * The virus check api (`VIRUS_CHECK_URL`, `REFUSED_UPLOADS_URL`, `BLOCKED_FILES_URL`), registered
 * by `registerOpsRoutes` inside the session guard: admins only, each route with its entry in
 * `VIRUS_CHECK_ROUTE_MATRIX`. No route yet: sprint scan's V1 adds them here.
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- a stub until V1 adds its routes
export function registerVirusCheckRoutes(app: FastifyInstance, deps: ApiDeps): void {}
