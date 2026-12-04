export interface AppRoute {
  /** Router path; `/` is the Dashboard. */
  path: string;
  /** Nav label, h1 and the page part of `document.title`. */
  label: string;
  /** Shown in the nav to admins only; the page itself tells anyone else it is for admins. */
  adminOnly?: boolean;
}

export const APP_ROUTES: readonly AppRoute[] = [
  { path: '/', label: 'Dashboard' },
  { path: '/assessment', label: 'Assessment' },
  { path: '/poam', label: 'POA&M' },
  { path: '/evidence', label: 'Evidence' },
  { path: '/policies', label: 'Policies' },
  { path: '/ssp', label: 'SSP' },
  { path: '/status', label: 'Status' },
  { path: '/backups', label: 'Backups', adminOnly: true },
  { path: '/settings', label: 'Settings' },
];

/** The nav routes someone with `role` sees, in order. */
export function navRoutesFor(role: string | undefined): readonly AppRoute[] {
  return APP_ROUTES.filter((route) => route.adminOnly !== true || role === 'admin');
}
