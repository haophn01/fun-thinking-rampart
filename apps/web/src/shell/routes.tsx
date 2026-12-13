import { AI_SETTING_URL, CUI_FILES_URL } from '@rampart/api/contract';

export interface AppRoute {
  /** Router path; `/` is the Dashboard. */
  path: string;
  /** Nav label, h1 and the page part of `document.title`. */
  label: string;
  /** Shown in the nav to admins only; the page itself tells anyone else it is for admins. */
  adminOnly?: boolean;
  /**
   * The GETs the page makes on arrival. Its nav link starts them early (under the pointer or the
   * focus), so the page shows whole on the page change instead of "Loading…" first.
   */
  reads?: readonly string[];
}

export const APP_ROUTES: readonly AppRoute[] = [
  {
    path: '/',
    label: 'Dashboard',
    reads: ['/api/assessment', '/api/poam', '/api/system-profile', '/api/ssp/document-control'],
  },
  { path: '/assessment', label: 'Assessment', reads: ['/api/assessment', '/api/users'] },
  { path: '/poam', label: 'POA&M', reads: ['/api/poam', '/api/users'] },
  { path: '/evidence', label: 'Evidence', reads: ['/api/evidence', CUI_FILES_URL] },
  { path: '/policies', label: 'Policies', reads: ['/api/policies'] },
  {
    path: '/ssp',
    label: 'SSP',
    reads: [AI_SETTING_URL, '/api/system-profile', '/api/ssp/profile'],
  },
  { path: '/status', label: 'Status', reads: ['/api/ops/status'] },
  {
    path: '/backups',
    label: 'Backups',
    adminOnly: true,
    reads: ['/api/ops/backups', '/api/ops/recovery-sheet'],
  },
  { path: '/settings', label: 'Settings' },
];

/** The nav routes someone with `role` sees, in order. */
export function navRoutesFor(role: string | undefined): readonly AppRoute[] {
  return APP_ROUTES.filter((route) => route.adminOnly !== true || role === 'admin');
}
