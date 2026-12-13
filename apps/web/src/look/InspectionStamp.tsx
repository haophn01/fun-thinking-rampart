import { SCAN_STAMPS } from '@rampart/api/contract';
import styles from './InspectionStamp.module.css';

export type StampVerdict = 'accept' | 'hold';

/** A scan's stamp: SCANNED · CLEAN, NOT CHECKED, REFUSED · THREAT FOUND or BLOCKED · THREAT FOUND. */
export type ScanStampKind = keyof typeof SCAN_STAMPS;

const WORD: Record<StampVerdict, string> = { accept: 'ACCEPT', hold: 'HOLD' };

/** Ink for clean, a dashed Graphite rule for not checked, Red for a threat. */
const SCAN_TONE: Record<ScanStampKind, 'ink' | 'graphite' | 'red'> = {
  clean: 'ink',
  not_checked: 'graphite',
  threat: 'red',
  blocked: 'red',
};

export type InspectionStampProps =
  | {
      verdict: StampVerdict;
      /** The line under the verdict, such as `2 BLOCKERS` or `CONDITIONAL`. */
      detail: string;
      scan?: never;
    }
  | {
      /** A file's virus check, as an inline stamp. */
      scan: ScanStampKind;
      verdict?: never;
      detail?: never;
    };

/**
 * The one inspection stamp, always on its own Sheet face. With a verdict: a rotated Red-ink
 * inspector's stamp, HOLD or ACCEPT, with a detail line. With a scan: an inline mono stamp of the
 * scan's word, toned by what the check found.
 */
export function InspectionStamp(props: InspectionStampProps) {
  if (props.scan !== undefined) {
    const word = SCAN_STAMPS[props.scan];
    return (
      <span
        className={styles.scan}
        role="img"
        aria-label={`Stamp: ${word}`}
        data-scan={props.scan}
        data-tone={SCAN_TONE[props.scan]}
      >
        {word}
      </span>
    );
  }
  const word = WORD[props.verdict];
  return (
    <div
      className={styles.stamp}
      role="img"
      aria-label={`Inspector's stamp: ${word}`}
      data-variant={props.verdict}
    >
      <span className={styles.word}>{word}</span>
      <span className={styles.detail}>{props.detail}</span>
    </div>
  );
}
