import { useEffect, useState } from 'react';
import styles from './Placeholder.module.css';

/** A load that answers within this many milliseconds never shows an outline. */
export const PLACEHOLDER_DELAY_MS = 200;

const DEFAULT_ROWS = 3;
const MIN_ROWS = 1;
const MAX_ROWS = 8;
/** Outline widths in %, repeating, so the rows read as a list and not as a bar chart. */
const WIDTHS = ['100', '70', '85'] as const;

/** `rows` as a whole number from 1 to 8; anything that is not a finite number gives 3. */
function placeholderRows(rows: number | undefined): number {
  if (rows === undefined || !Number.isFinite(rows)) return DEFAULT_ROWS;
  return Math.min(MAX_ROWS, Math.max(MIN_ROWS, Math.floor(rows)));
}

export interface PlaceholderProps {
  /** Today's loading words ("Loading the roles…"), said at once to a screen reader. */
  label: string;
  /** How many row outlines to draw after the delay: 1–8, default 3. */
  rows?: number;
}

/**
 * Stands in for data that has not arrived. The wrapper is busy and the label is a visually
 * hidden status line from the first render; only once the load has taken PLACEHOLDER_DELAY_MS do
 * grey row outlines appear. They never move: no shimmer, no gradient, under any motion setting.
 * A retry mounts a new placeholder, so its delay starts again from the retry.
 */
export function Placeholder({ label, rows }: PlaceholderProps) {
  const [late, setLate] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => {
      setLate(true);
    }, PLACEHOLDER_DELAY_MS);
    return () => {
      clearTimeout(timer);
    };
  }, []);

  const count = placeholderRows(rows);
  return (
    <div aria-busy="true" className={styles.placeholder}>
      <p role="status" className={styles.status}>
        {label}
      </p>
      {late &&
        Array.from({ length: count }, (_, index) => (
          <div
            key={index}
            aria-hidden="true"
            className={styles.outline}
            data-outline={WIDTHS[index % WIDTHS.length]}
          />
        ))}
    </div>
  );
}
