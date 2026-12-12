import { useState, ViewTransition } from 'react';
import { Outlet, useLocation } from 'react-router';
import { ApiStatus } from './ApiStatus';
import { BackupWarning } from './BackupWarning';
import { Footer } from './Footer';
import { Masthead } from './Masthead';
import styles from './Shell.module.css';
import './page-transition.css';

/** The page's view-transition class: it fades on a path change; `none` keeps it still. */
export type PageTransitionClass = 'rp-page' | 'none';

/**
 * The class for the navigation that is showing: `rp-page` when it changed the path, `none`
 * when it changed only the search or hash (an SSP tab, an Assessment requirement), which then
 * swaps at once. Kept per location key, set while rendering, so the commit carries it.
 */
function usePageTransitionClass(): PageTransitionClass {
  const { key, pathname } = useLocation();
  const [shown, setShown] = useState<{ key: string; pathname: string; cls: PageTransitionClass }>({
    key,
    pathname,
    cls: 'rp-page',
  });
  if (shown.key !== key) {
    const cls = shown.pathname === pathname ? 'none' : 'rp-page';
    setShown({ key, pathname, cls });
    return cls;
  }
  return shown.cls;
}

export function Shell() {
  const pageClass = usePageTransitionClass();
  return (
    <>
      <Masthead />
      <ApiStatus />
      <BackupWarning />
      <main className={styles.main}>
        {/* One persistent ViewTransition: a navigation to another path (a React transition in
            the router) cross-fades the page. No box of its own, so `.main > section` applies. */}
        <ViewTransition default={pageClass}>
          <Outlet />
        </ViewTransition>
      </main>
      <Footer />
    </>
  );
}
