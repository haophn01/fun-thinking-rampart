import { helpResponseSchema, statusResponseSchema } from '@rampart/api/contract';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { apiGet } from '../api/client';
import { useSession } from '../auth/session';
import styles from './BackupWarning.module.css';

interface Warning {
  line: string;
  /** Whom to tell: the helper's name, or a plain stand-in when there is none. */
  whom: string;
}

const NO_HELPER_WHOM = 'the person who set up Rampart';

/**
 * The strip every signed-in user sees on every page while the `backup` check is NO GO: the check's
 * own line and whom to tell. It asks the api once when the app opens, and a failed ask shows
 * nothing: a strip that cried wolf would teach people to ignore it.
 */
export function BackupWarning() {
  const isAdmin = useSession().user?.role === 'admin';
  const [warning, setWarning] = useState<Warning | null>(null);

  useEffect(() => {
    const live = new AbortController();
    void (async () => {
      try {
        const status = await apiGet('/api/ops/status', statusResponseSchema);
        const backup = status.checks.find((check) => check.id === 'backup');
        if (backup?.state !== 'nogo') return;
        // The helper is a nicety: without one the strip still says what is wrong.
        const name = await apiGet('/api/ops/help', helpResponseSchema).then(
          (help) => help.helper?.name ?? null,
          () => null,
        );
        if (!live.signal.aborted) setWarning({ line: backup.line, whom: name ?? NO_HELPER_WHOM });
      } catch {
        // Nothing to show.
      }
    })();
    return () => {
      live.abort();
    };
  }, []);

  if (warning === null) return null;
  return (
    <section className={styles.strip} aria-label="Backups are behind">
      <p className={styles.line}>
        {warning.line}. Tell {warning.whom}.
      </p>
      {isAdmin ? (
        <Link className={styles.link} to="/backups">
          Open Backups
        </Link>
      ) : null}
    </section>
  );
}
