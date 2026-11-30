import { useId, useState, type ReactNode } from 'react';
import styles from './gauge.module.css';

/** The one place technical words may appear (sprint contract, Plain words). */
export const IT_DETAILS_LABEL = 'Details for your IT helper';

export interface ITDetailsProps {
  /** The details: versions, folders, addresses. Shown in Space Mono, so they copy exactly. */
  children: ReactNode;
}

/** "Details for your IT helper": hidden until the button is pressed, then shown under it. */
export function ITDetails({ children }: ITDetailsProps) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  return (
    <div className={styles.itDetails}>
      <button
        type="button"
        className={styles.itToggle}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => {
          setOpen((was) => !was);
        }}
      >
        <span>{IT_DETAILS_LABEL}</span>
        <span className={styles.itMark} aria-hidden="true">
          {open ? '−' : '+'}
        </span>
      </button>
      <div id={panelId} className={styles.itPanel} hidden={!open}>
        {children}
      </div>
    </div>
  );
}
