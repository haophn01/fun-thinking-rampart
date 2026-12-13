import type { MatrixEntry } from '../security/route-matrix';

const INSTALL_WIDE = { notApplicable: 'one install-wide ops setting, not an assessment’s row' };
const PC_WIDE = {
  notApplicable: 'what this computer’s antivirus refused or found, the same for every assessment',
};
/** An id that names no refused upload: the sample's answer is 404, past the role. */
const NO_ROW = '00000000-0000-4000-8000-000000000000';

/**
 * The access matrix's entries for `registerVirusCheckRoutes`' routes, spread into `ROUTE_MATRIX`:
 * the virus check setting, the refused uploads and the blocked files (all admin).
 */
export const VIRUS_CHECK_ROUTE_MATRIX: Readonly<Record<string, MatrixEntry>> = {
  // "Refuse uploads when no antivirus can check them": read and changed by an admin. The sample
  // asks for off, which it already is, so it writes nothing.
  'GET /api/ops/virus-check': {
    access: 'admin',
    sample: { url: '/api/ops/virus-check' },
    idor: INSTALL_WIDE,
  },
  'PUT /api/ops/virus-check': {
    access: 'admin',
    sample: { url: '/api/ops/virus-check', body: { refuseUnavailable: false } },
    idor: INSTALL_WIDE,
  },
  // The uploads the antivirus refused, newest first, and marking one reviewed.
  'GET /api/ops/refused-uploads': {
    access: 'admin',
    sample: { url: '/api/ops/refused-uploads' },
    idor: PC_WIDE,
  },
  'POST /api/ops/refused-uploads/:id/reviewed': {
    access: 'admin',
    sample: { url: `/api/ops/refused-uploads/${NO_ROW}/reviewed` },
    idor: PC_WIDE,
  },
  // The stored files the antivirus later found a threat in.
  'GET /api/ops/blocked-files': {
    access: 'admin',
    sample: { url: '/api/ops/blocked-files' },
    idor: PC_WIDE,
  },
};
