import type { MatrixEntry } from '../security/route-matrix';

/**
 * The access matrix's entries for `registerVirusCheckRoutes`' routes, spread into `ROUTE_MATRIX`:
 * the virus check setting, the refused uploads and the blocked files (all admin). Empty until
 * sprint scan's V1 adds the routes.
 */
export const VIRUS_CHECK_ROUTE_MATRIX: Readonly<Record<string, MatrixEntry>> = {};
