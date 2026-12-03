import type { FastifyInstance } from 'fastify';
import type { ApiDeps } from '../routes';

/**
 * The restore and update routes (`/api/ops/restore*`, `/api/setup/restore`, `/api/ops/updates/*`,
 * contract "Ops api" › Routes), registered by `registerOpsRoutes` inside the session guard. Each
 * has its entry in `RESTORE_ROUTE_MATRIX`. Empty until they are built.
 */
export const registerRestoreRoutes: (app: FastifyInstance, deps: ApiDeps) => void = () => {};
