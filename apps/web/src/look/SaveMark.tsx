import type { SaveState } from './instant';
import styles from './SaveMark.module.css';

/** What a control shows once its instant save is confirmed. */
export const SAVED_TEXT = 'Saved ✓';

export interface SaveMarkProps {
  state: SaveState;
  problem: string | null;
}

/**
 * The mark beside an instant control, in a polite live region that is always there: "Saved ✓"
 * once saved (until the next change), the plain words of a failure, and nothing while saving.
 */
export function SaveMark({ state, problem }: SaveMarkProps) {
  return (
    <span aria-live="polite" className={styles.mark}>
      {state === 'saved' && <span className={styles.saved}>{SAVED_TEXT}</span>}
      {state === 'failed' && problem !== null && (
        <span data-tone="error" className={styles.problem}>
          {problem}
        </span>
      )}
    </span>
  );
}
