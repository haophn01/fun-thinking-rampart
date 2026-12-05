import type { MatrixEntry } from '../security/route-matrix';

/** An id that names no sheet. */
const NO_SHEET = '00000000-0000-4000-8000-000000000000';
const INSTALL_WIDE = {
  notApplicable: 'the install’s backups and Recovery Sheet, not an assessment’s row',
};

/**
 * The access matrix's entries for `registerBackupRoutes`' routes, spread into `ROUTE_MATRIX`.
 * Every one is an admin's. In the matrix's local apps (not installed) each read answers 200 with
 * nothing to show, and each write refuses with 409 `backups_not_ready`.
 */
export const BACKUP_ROUTE_MATRIX: Readonly<Record<string, MatrixEntry>> = {
  'GET /api/ops/backups': {
    access: 'admin',
    sample: { url: '/api/ops/backups' },
    idor: INSTALL_WIDE,
  },
  'GET /api/ops/backups/places': {
    access: 'admin',
    sample: { url: '/api/ops/backups/places' },
    idor: INSTALL_WIDE,
  },
  'PUT /api/ops/backups/place': {
    access: 'admin',
    sample: { url: '/api/ops/backups/place', body: { kind: 'usb', path: 'E:\\Rampart backups' } },
    idor: INSTALL_WIDE,
  },
  'POST /api/ops/backups/run': {
    access: 'admin',
    sample: { url: '/api/ops/backups/run' },
    idor: INSTALL_WIDE,
  },
  'GET /api/ops/recovery-sheet': {
    access: 'admin',
    sample: { url: '/api/ops/recovery-sheet' },
    idor: INSTALL_WIDE,
  },
  'POST /api/ops/recovery-sheet': {
    access: 'admin',
    sample: { url: '/api/ops/recovery-sheet' },
    idor: INSTALL_WIDE,
  },
  'POST /api/ops/recovery-sheet/confirm': {
    access: 'admin',
    sample: {
      url: '/api/ops/recovery-sheet/confirm',
      body: { sheetId: NO_SHEET, words: { '1': 'abacus', '4': 'abdomen' } },
    },
    idor: INSTALL_WIDE,
  },
  'POST /api/ops/recovery-sheet/check': {
    access: 'admin',
    sample: { url: '/api/ops/recovery-sheet/check', body: { position: 1, word: 'abacus' } },
    idor: INSTALL_WIDE,
  },
  'POST /api/ops/recovery-sheet/helper-copy': {
    access: 'admin',
    sample: { url: '/api/ops/recovery-sheet/helper-copy' },
    idor: INSTALL_WIDE,
  },
};
