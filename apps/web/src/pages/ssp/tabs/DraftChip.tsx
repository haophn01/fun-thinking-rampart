import { AI_DRAFT_CHIP, AI_DRAFT_GAUGE } from '@rampart/api/contract';
import styles from './DraftChip.module.css';

/**
 * "AI draft — not reviewed": the gauge block DRAFT in the dashed Graphite N/A style (never GO or
 * NO GO, since nobody has reviewed the draft yet), then the plain words.
 */
export function DraftChip() {
  return (
    <span className={styles.chip}>
      <span className={styles.block}>{AI_DRAFT_GAUGE}</span>
      <span className={styles.words}>{AI_DRAFT_CHIP}</span>
    </span>
  );
}
