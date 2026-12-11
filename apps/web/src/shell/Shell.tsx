import { ViewTransition } from 'react';
import { Outlet } from 'react-router';
import { ApiStatus } from './ApiStatus';
import { BackupWarning } from './BackupWarning';
import { Footer } from './Footer';
import { Masthead } from './Masthead';
import styles from './Shell.module.css';
import './page-transition.css';

export function Shell() {
  return (
    <>
      <Masthead />
      <ApiStatus />
      <BackupWarning />
      <main className={styles.main}>
        {/* One persistent ViewTransition: a navigation (a React transition in the router)
            cross-fades the page. No box of its own, so `.main > section` still applies. */}
        <ViewTransition default="rp-page">
          <Outlet />
        </ViewTransition>
      </main>
      <Footer />
    </>
  );
}
