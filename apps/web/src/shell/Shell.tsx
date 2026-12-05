import { Outlet } from 'react-router';
import { ApiStatus } from './ApiStatus';
import { BackupWarning } from './BackupWarning';
import { Footer } from './Footer';
import { Masthead } from './Masthead';
import styles from './Shell.module.css';

export function Shell() {
  return (
    <>
      <Masthead />
      <ApiStatus />
      <BackupWarning />
      <main className={styles.main}>
        <Outlet />
      </main>
      <Footer />
    </>
  );
}
