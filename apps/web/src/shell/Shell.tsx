import { useEffect, useState, ViewTransition, type ReactNode } from 'react';
import { Outlet, useLocation } from 'react-router';
import { ApiStatus } from './ApiStatus';
import { BackupWarning } from './BackupWarning';
import { Footer } from './Footer';
import { Masthead } from './Masthead';
import styles from './Shell.module.css';
import './page-transition.css';
import { GetHelp } from '../help/GetHelp';

/** The page's view-transition class: it fades on a path change; `none` keeps it still. */
export type PageTransitionClass = 'rp-page' | 'none';

/**
 * The page boundary. It is `rp-page` only on the render that changes the path (and on the
 * first one), set while rendering so that commit carries it; once that commit is in, it goes
 * back to `none`, so a later transition on the same page (a row added, a save, an SSP tab, an
 * Assessment family) never fades the whole page. The children come from the parent, so the
 * settle render touches nothing but the boundary.
 */
function PageBoundary({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const [shown, setShown] = useState<{ pathname: string; cls: PageTransitionClass }>({
    pathname,
    cls: 'rp-page',
  });
  let cls = shown.cls;
  if (shown.pathname !== pathname) {
    cls = 'rp-page';
    setShown({ pathname, cls });
  }
  useEffect(() => {
    if (shown.cls === 'none') return;
    // Settling after the commit is the point: the fade belongs to that commit alone.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setShown((now) => ({ ...now, cls: 'none' }));
  }, [shown]);
  return <ViewTransition default={cls}>{children}</ViewTransition>;
}

export function Shell() {
  return (
    <>
      <Masthead />
      <ApiStatus />
      <BackupWarning />
      <main className={styles.main}>
        {/* One persistent ViewTransition: a navigation to another path (a React transition in
            the router) cross-fades the page. No box of its own, so `.main > section` applies. */}
        <PageBoundary>
          <Outlet />
        </PageBoundary>
      </main>
      <Footer />
      {/* Get help: held in the bottom right of the window on every page. */}
      <GetHelp corner />
    </>
  );
}
