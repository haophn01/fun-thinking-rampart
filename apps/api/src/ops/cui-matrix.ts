import type { MatrixEntry } from '../security/route-matrix';

const INSTALL_WIDE = { notApplicable: 'one install-wide ops setting, not an assessment’s row' };

/** The access matrix's entries for `registerCuiRoutes`' routes, spread into `ROUTE_MATRIX`. */
export const CUI_ROUTE_MATRIX: Readonly<Record<string, MatrixEntry>> = {
  // Whether CUI files are on: any signed-in user (the evidence page asks).
  'GET /api/ops/cui-files': {
    access: 'session',
    sample: { url: '/api/ops/cui-files' },
    idor: INSTALL_WIDE,
  },
  // Turning them on or off: admins, and only on an installed Rampart (elsewhere 404
  // `cui_files_unavailable`, after the role and the body are checked).
  'PUT /api/ops/cui-files': {
    access: 'admin',
    sample: { url: '/api/ops/cui-files', body: { on: true, understood: true } },
    idor: INSTALL_WIDE,
  },
};
