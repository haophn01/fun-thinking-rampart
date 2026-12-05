import type { MatrixEntry } from '../security/route-matrix';

const BACKUP_FILE = 'Rampart-backup-20261201T020000Z.rampart';
const RESTORE_BODY = { file: BACKUP_FILE, unlock: { method: 'this-computer' } };

const INSTALL_WIDE = {
  notApplicable: 'one install-wide restore or update, not an assessment’s row',
};

/** The access matrix's entries for `registerRestoreRoutes`' routes, spread into `ROUTE_MATRIX`. */
export const RESTORE_ROUTE_MATRIX: Readonly<Record<string, MatrixEntry>> = {
  // An admin's restore: the backups in a place, and staging one (refused outside an installed
  // Rampart with 404 `restore_unavailable`; the list answers `available: false` there).
  'GET /api/ops/restore': {
    access: 'admin',
    sample: { url: '/api/ops/restore' },
    idor: INSTALL_WIDE,
  },
  'POST /api/ops/restore': {
    access: 'admin',
    sample: { url: '/api/ops/restore', body: RESTORE_BODY },
    idor: INSTALL_WIDE,
  },
  // Where the last restore is: public, since Rampart restarts (and signs everyone out) on the way.
  'GET /api/ops/restore/result': {
    access: 'public',
    sample: { url: '/api/ops/restore/result' },
    idor: INSTALL_WIDE,
  },
  // A new computer's restore, before the first admin exists: public, then 404
  // `restore_unavailable` for everyone. No session can exist then, so the guard asks no CSRF
  // token of it; with a session (after setup) it is a write like any other.
  'GET /api/setup/restore': {
    access: 'public',
    sample: { url: '/api/setup/restore' },
    idor: INSTALL_WIDE,
  },
  'POST /api/setup/restore': {
    access: 'public',
    sample: {
      url: '/api/setup/restore',
      body: { ...RESTORE_BODY, place: 'E:\\Rampart backups' },
    },
    idor: INSTALL_WIDE,
  },
  // Check for updates and dismissing a failed update, for admins.
  'POST /api/ops/updates/check': {
    access: 'admin',
    sample: { url: '/api/ops/updates/check' },
    idor: INSTALL_WIDE,
  },
  'POST /api/ops/updates/dismiss': {
    access: 'admin',
    sample: { url: '/api/ops/updates/dismiss' },
    idor: INSTALL_WIDE,
  },
};
