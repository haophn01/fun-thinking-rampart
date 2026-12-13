import type { MatrixEntry } from '../security/route-matrix';

/**
 * The access matrix's entries for `registerRecheckRoutes`' routes, spread into `ROUTE_MATRIX`:
 * "Check all files now" and its state (admin). Empty until sprint scan's R1 adds the routes.
 */
export const RECHECK_ROUTE_MATRIX: Readonly<Record<string, MatrixEntry>> = {};
