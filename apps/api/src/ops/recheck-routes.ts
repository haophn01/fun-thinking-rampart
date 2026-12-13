import type { FastifyInstance } from 'fastify';
import type { ApiDeps } from '../routes';

/**
 * "Check all files now" (`FILE_CHECK_URL`), registered by `registerOpsRoutes` inside the session
 * guard: admins only, each route with its entry in `RECHECK_ROUTE_MATRIX`. No route yet: sprint
 * scan's R1 adds them here.
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- a stub until R1 adds its routes
export function registerRecheckRoutes(app: FastifyInstance, deps: ApiDeps): void {}
