import type { ComponentType } from 'react';
import { Route, Routes } from 'react-router';
import { ChangePasswordPage } from './auth/ChangePasswordPage';
import { Gate } from './auth/Gate';
import { SessionProvider } from './auth/session';
import { AboutPage } from './pages/about/AboutPage';
import { AssessmentPage } from './pages/assessment/AssessmentPage';
import { BackupsRoutes } from './pages/backups/BackupsPage';
import { DashboardPage } from './pages/dashboard/DashboardPage';
import { EvidencePage } from './pages/evidence/EvidencePage';
import { NotFound } from './pages/NotFound';
import { PlaceholderPage } from './pages/PlaceholderPage';
import { PoamPage } from './pages/poam/PoamPage';
import { PoliciesPage } from './pages/policies/PoliciesPage';
import { SettingsPage } from './pages/settings/SettingsPage';
import { SspPage } from './pages/ssp/SspPage';
import { StatusPage } from './pages/status/StatusPage';
import { VirusCheckPage } from './pages/virus-check/VirusCheckPage';
import { TrustPage } from './pages/wizard/TrustStep';
import { AppRouter } from './shell/AppRouter';
import { Shell } from './shell/Shell';
import { APP_ROUTES } from './shell/routes';

/** The routes that have a page module; every other nav route shows its empty-state page. */
const PAGES: Readonly<Record<string, ComponentType>> = {
  '/': DashboardPage,
  '/assessment': AssessmentPage,
  '/poam': PoamPage,
  '/evidence': EvidencePage,
  '/policies': PoliciesPage,
  '/ssp': SspPage,
  '/status': StatusPage,
  '/backups': BackupsRoutes,
  '/settings': SettingsPage,
};

/** Pages with pages of their own under them (`/backups/check`): they take the rest of the path. */
const NESTED = new Set(['/backups']);

/** The route tree, without a router or session. Its pages expect `SessionProvider` above them. */
export function AppRoutes() {
  return (
    <Routes>
      <Route element={<Shell />}>
        {APP_ROUTES.map((route) => {
          const Page = PAGES[route.path];
          return (
            <Route
              key={route.path}
              path={NESTED.has(route.path) ? `${route.path}/*` : route.path}
              element={Page ? <Page /> : <PlaceholderPage title={route.label} />}
            />
          );
        })}
        {/* The signed-in user's own page: inside the shell, but not a nav tab. */}
        <Route path="/account/password" element={<ChangePasswordPage />} />
        {/* Adding a computer later: the wizard's last step, with no counter. Not a nav tab. */}
        <Route path="/trust" element={<TrustPage />} />
        {/* The credit and the licence: linked from the footer, not a nav tab. */}
        <Route path="/about" element={<AboutPage />} />
        {/* Settings › Virus check's review screen (admins), and the Status page's "Review them". */}
        <Route path="/settings/virus-check" element={<VirusCheckPage />} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}

/** The session store and gate around the routes; mount it inside any router. */
export function AuthedApp() {
  return (
    <SessionProvider>
      <Gate>
        <AppRoutes />
      </Gate>
    </SessionProvider>
  );
}

/** The app in the browser: Back and Forward run as transitions, with scroll positions kept. */
export function App() {
  return (
    <AppRouter>
      <AuthedApp />
    </AppRouter>
  );
}
