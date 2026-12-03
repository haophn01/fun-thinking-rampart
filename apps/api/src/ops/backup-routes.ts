import type { FastifyInstance } from 'fastify';
import type { ApiDeps } from '../routes';

/**
 * The Backups page's routes (`/api/ops/backups*` and `/api/ops/recovery-sheet*`, contract "Ops
 * api" › Routes), registered by `registerOpsRoutes` inside the session guard. Each has its entry
 * in `BACKUP_ROUTE_MATRIX`. Empty until they are built.
 */
export const registerBackupRoutes: (app: FastifyInstance, deps: ApiDeps) => void = () => {};
