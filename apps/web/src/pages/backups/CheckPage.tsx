import { recoverySheetStateSchema, type RecoverySheetState } from '@rampart/api/contract';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { ApiError, apiGet, apiSend } from '../../api/client';
import { Alert, Button, TextField, WizardFrame } from '../../look';
import { Placeholder } from '../../look/Placeholder';
import { usePageTitle } from '../usePageTitle';
import { formatDate } from './RecoverySheet';
import styles from './backups.module.css';
import { PageTitle } from '../../look/PageTitle';

export const CHECK_TITLE = 'Check your Recovery Sheet';
const LOAD_FAILED = "Couldn't load your Recovery Sheet.";
const CHECK_FAILED = "Couldn't check the word. Try again.";
const YEAR_MS = 365 * 24 * 60 * 60 * 1000;

type Load =
  | { phase: 'loading' }
  | { phase: 'failed' }
  | { phase: 'ready'; sheet: RecoverySheetState }
  | { phase: 'done'; sheet: RecoverySheetState };

/** The date a year after `at`, when Rampart asks again. */
function nextCheck(at: string | null): string | null {
  if (at === null) return null;
  const time = new Date(at).getTime();
  return Number.isNaN(time) ? null : formatDate(new Date(time + YEAR_MS).toISOString());
}

/**
 * `/backups/check`: the yearly check. It asks for the one word the api picked, so the shop shows
 * the sheet is still where they keep it and still right.
 */
export function CheckPage() {
  usePageTitle(CHECK_TITLE);
  const [load, setLoad] = useState<Load>({ phase: 'loading' });
  const [word, setWord] = useState('');
  const [error, setError] = useState<string | undefined>(undefined);
  const [failure, setFailure] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const read = useCallback(async () => {
    try {
      const sheet = await apiGet('/api/ops/recovery-sheet', recoverySheetStateSchema);
      if (mounted.current) setLoad({ phase: 'ready', sheet });
    } catch {
      if (mounted.current) setLoad({ phase: 'failed' });
    }
  }, []);

  useEffect(() => {
    // The first read starts as the page opens: the loading state is already set.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void read();
  }, [read]);

  async function check(position: number) {
    setFailure(null);
    const label = String(position);
    if (word.trim() === '') {
      setError(`Type word ${label}.`);
      return;
    }
    setError(undefined);
    setPending(true);
    try {
      const sheet = await apiSend(
        'POST',
        '/api/ops/recovery-sheet/check',
        { position, word },
        recoverySheetStateSchema,
      );
      if (mounted.current) setLoad({ phase: 'done', sheet });
    } catch (caught) {
      if (!mounted.current) return;
      if (caught instanceof ApiError && caught.code === 'recovery_words_wrong') {
        setError(`That isn't word ${label} on your sheet. Look again.`);
      } else {
        setFailure(CHECK_FAILED);
      }
    } finally {
      if (mounted.current) setPending(false);
    }
  }

  if (load.phase === 'loading' || load.phase === 'failed') {
    return (
      <section className={styles.page}>
        <PageTitle>{CHECK_TITLE}</PageTitle>
        {load.phase === 'loading' ? (
          <Placeholder label="Loading…" />
        ) : (
          <Alert tone="error">
            <p>{LOAD_FAILED}</p>
            <Button
              className={styles.retry}
              onClick={() => {
                setLoad({ phase: 'loading' });
                void read();
              }}
            >
              Retry
            </Button>
          </Alert>
        )}
      </section>
    );
  }

  if (load.phase === 'done') {
    const next = nextCheck(load.sheet.checkedAt);
    return (
      <section className={styles.page}>
        <PageTitle>{CHECK_TITLE}</PageTitle>
        <Alert tone="info" title="That’s right. Your Recovery Sheet works.">
          <p>
            Put it back where you keep important papers. Rampart will ask again in a year
            {next === null ? '.' : `, on ${next}.`}
          </p>
        </Alert>
        <Link className={styles.link} to="/backups">
          Back to Backups
        </Link>
      </section>
    );
  }

  const { sheet } = load;
  const position = sheet.state === 'active' ? sheet.checkPosition : null;
  if (position === null) {
    return (
      <section className={styles.page}>
        <PageTitle>{CHECK_TITLE}</PageTitle>
        <p className={styles.note}>You don’t have a Recovery Sheet to check yet.</p>
        <Link className={styles.link} to="/backups/recovery-sheet">
          Make a Recovery Sheet
        </Link>
      </section>
    );
  }
  return (
    <div className={styles.page}>
      <WizardFrame
        title={CHECK_TITLE}
        primary={{ label: 'Check', disabled: pending }}
        onSubmit={() => void check(position)}
      >
        {failure === null ? null : <Alert tone="error">{failure}</Alert>}
        <p className={styles.note}>Find your Recovery Sheet and type word {position}.</p>
        <TextField
          label={`Word ${String(position)}`}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          value={word}
          error={error}
          onChange={(event) => {
            setWord(event.target.value);
          }}
        />
        <p>
          Lost your sheet?{' '}
          <Link className={styles.link} to="/backups/recovery-sheet">
            Make a new Recovery Sheet
          </Link>
        </p>
      </WizardFrame>
    </div>
  );
}
