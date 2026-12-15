import { useId, type ReactNode } from 'react';
import styles from './FoldSheet.module.css';

/** The head's word: what a press will do. Hidden from the button's name, which is the title. */
export const FOLD_WORDS = { open: 'OPEN ▾', close: 'CLOSE ▴' } as const;

export interface FoldSheetProps {
  /** The fold's name, and the button's accessible name. */
  title: string;
  /** Beside the button, shown open or closed, such as the draft label. */
  status?: ReactNode;
  open: boolean;
  /** Called with the state a press asks for; the fold shows only what `open` says. */
  onToggle: (next: boolean) => void;
  children: ReactNode;
}

/**
 * The folded sheet (plan plain-words-help, look B): a full-width head row whose button opens and
 * closes a ruled Sheet body. Closed, the body stays in the page, hidden. It opens at once.
 */
export function FoldSheet({ title, status, open, onToggle, children }: FoldSheetProps) {
  const bodyId = useId();
  return (
    <div className={styles.fold}>
      <div className={styles.head}>
        <h3 className={styles.heading}>
          <button
            type="button"
            className={styles.toggle}
            aria-expanded={open}
            aria-controls={bodyId}
            onClick={() => {
              onToggle(!open);
            }}
          >
            <span className={styles.title}>{title}</span>
            <span className={styles.word} aria-hidden="true">
              {open ? FOLD_WORDS.close : FOLD_WORDS.open}
            </span>
          </button>
        </h3>
        {status !== undefined && (
          <div className={styles.status} data-part="status">
            {status}
          </div>
        )}
      </div>
      <div id={bodyId} className={styles.body} hidden={!open}>
        {children}
      </div>
    </div>
  );
}

export interface FoldSectionProps {
  /** `01`–`04`, set big like a title block's numbers. */
  number: string;
  /** Mono capitals beside the number. */
  label: string;
  children: ReactNode;
}

/** One numbered section of an open fold. */
export function FoldSection({ number, label, children }: FoldSectionProps) {
  return (
    <section className={styles.section}>
      <h4 className={styles.sectionHead}>
        <span className={styles.number} data-part="number">
          {number}
        </span>{' '}
        <span className={styles.label} data-part="label">
          {label}
        </span>
      </h4>
      <div className={styles.sectionBody}>{children}</div>
    </section>
  );
}
