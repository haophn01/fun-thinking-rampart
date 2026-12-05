import {
  healthResponseSchema,
  restoreStateResponseSchema,
  type RestoreStateResponse,
} from '@rampart/api/contract';
import { useEffect, useRef, useState } from 'react';
import { apiGet } from '../../api/client';
import { Alert, Button } from '../../look';
import styles from './restore.module.css';

export const RESTORING_TITLE = 'Restoring…';
const WAITING = 'Rampart will be back in a few minutes. Keep this page open.';
const TOO_LONG =
  'This is taking longer than it should. Wait a few more minutes, then ask the person who helps you.';
const GAVE_UP_AFTER_MS = 20 * 60 * 1000;

export interface RestoringProps {
  /** The `at` of the result that was there before this restore started: it is not this one's. */
  baseline: string | null;
  /** Milliseconds between looks. */
  pollMs: number;
  /** Where "Sign in" goes: a fresh page, since every session ended with the restore. */
  onSignIn: () => void;
}

type Outcome =
  { state: 'waiting' } | { state: 'long' } | { state: 'done'; result: RestoreStateResponse };

/** Asks `/api/health`, then `/api/ops/restore/result`. Any failure is Rampart restarting. */
async function look(baseline: string | null): Promise<RestoreStateResponse | null> {
  try {
    await apiGet('/api/health', healthResponseSchema);
    const result = await apiGet('/api/ops/restore/result', restoreStateResponseSchema);
    if (result.state === 'idle' || result.state === 'staging' || result.state === 'applying') {
      return null;
    }
    // The last restore's result stays until the new one replaces it.
    if (baseline !== null && result.at === baseline) return null;
    return result;
  } catch {
    return null;
  }
}

/** "Restoring…": waits through the restart, then shows how it went and, if it worked, Sign in. */
export function Restoring({ baseline, pollMs, onSignIn }: RestoringProps) {
  const [outcome, setOutcome] = useState<Outcome>({ state: 'waiting' });
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const startedAt = Date.now();
    const tick = async () => {
      const result = await look(baseline);
      if (!live) return;
      if (result !== null) {
        setOutcome({ state: 'done', result });
        return;
      }
      if (Date.now() - startedAt > GAVE_UP_AFTER_MS) setOutcome({ state: 'long' });
      timer = setTimeout(() => void tick(), pollMs);
    };
    timer = setTimeout(() => void tick(), pollMs);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [baseline, pollMs]);

  useEffect(() => {
    heading.current?.focus();
  }, [outcome.state]);

  if (outcome.state === 'done') {
    const { result } = outcome;
    const worked = result.state === 'restored';
    return (
      <div className={styles.step}>
        <h2 ref={heading} tabIndex={-1} className={styles.title}>
          {worked ? 'Your backup is back' : 'The restore did not finish'}
        </h2>
        {worked ? (
          <>
            <p>{result.message ?? 'Rampart put your backup back.'}</p>
            <div className={styles.actions}>
              <Button variant="primary" onClick={onSignIn}>
                Sign in
              </Button>
            </div>
          </>
        ) : (
          <Alert tone="error">
            <p>{result.message ?? "Rampart couldn't finish the restore. Nothing was changed."}</p>
            <p>Ask the person who helps you.</p>
          </Alert>
        )}
      </div>
    );
  }

  return (
    <div className={styles.step}>
      <h2 ref={heading} tabIndex={-1} className={styles.title}>
        {RESTORING_TITLE}
      </h2>
      <p role="status">{outcome.state === 'long' ? TOO_LONG : WAITING}</p>
    </div>
  );
}
