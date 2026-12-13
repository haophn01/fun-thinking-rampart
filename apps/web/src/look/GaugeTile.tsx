import { useId, type ReactNode } from 'react';
import styles from './GaugeTile.module.css';

/** GO, NO GO, or — for a check that doesn't apply here or couldn't run. */
export type GaugeState = 'go' | 'nogo' | 'na';

/** The word each state shows. The word carries the meaning; the colour only repeats it. */
export const GAUGE_WORDS: Record<GaugeState, string> = { go: 'GO', nogo: 'NO GO', na: '—' };

export interface GaugeTileProps {
  state: GaugeState;
  /** One plain line under the plug, such as "Rampart is running". */
  line: string;
  /**
   * What else belongs to this check, under its line (a warning, a button). It is not part of the
   * tile's name, which stays plug + line. Nothing to show leaves the tile as plug and line only.
   */
  children?: ReactNode;
}

/**
 * A square tile: a solid GO or NO GO plug (a dashed — for neither) over one plain line, then
 * anything else that belongs to the check.
 */
export function GaugeTile({ state, line, children }: GaugeTileProps) {
  const id = useId();
  return (
    <li className={styles.tile} data-state={state} aria-labelledby={`${id}-plug ${id}-line`}>
      <span id={`${id}-plug`} className={styles.plug}>
        {GAUGE_WORDS[state]}
      </span>
      <span id={`${id}-line`} className={styles.line}>
        {line}
      </span>
      {children === undefined || children === null || typeof children === 'boolean' ? null : (
        <div className={styles.slot}>{children}</div>
      )}
    </li>
  );
}

export interface GaugeGridProps {
  /** The list's accessible name, such as "Checks". */
  label: string;
  /** GaugeTile elements. */
  children: ReactNode;
}

/** The tiles in a ruled grid: 2 columns on a phone, 3 from 768 px. */
export function GaugeGrid({ label, children }: GaugeGridProps) {
  return (
    // role="list" keeps the list in Safari's tree once list-style is gone.
    <ul className={styles.grid} aria-label={label} role="list">
      {children}
    </ul>
  );
}
