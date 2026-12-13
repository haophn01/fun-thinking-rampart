import type { MatrixEntry } from '../security/route-matrix';

const INSTALL_WIDE = { notApplicable: 'every stored file of the install, not an assessment’s row' };

/**
 * The access matrix's entries for `registerRecheckRoutes`' routes, spread into `ROUTE_MATRIX`:
 * "Check all files now" and its state, both admins only.
 */
export const RECHECK_ROUTE_MATRIX: Readonly<Record<string, MatrixEntry>> = {
  // Whether a pass runs, and the last one.
  'GET /api/ops/files/check': {
    access: 'admin',
    sample: { url: '/api/ops/files/check' },
    idor: INSTALL_WIDE,
  },
  // Starts a pass over every stored file (202); a press while one runs starts nothing.
  'POST /api/ops/files/check': {
    access: 'admin',
    sample: { url: '/api/ops/files/check' },
    idor: INSTALL_WIDE,
  },
};
