import styles from './gauge.module.css';

export interface StepsListProps {
  /** Each step in plain words, in order. */
  steps: readonly string[];
  /** The list's accessible name, such as "How to make this network private". */
  label?: string | undefined;
}

/** Numbered steps, each number in an inspection balloon. No steps shows nothing. */
export function StepsList({ steps, label }: StepsListProps) {
  if (steps.length === 0) return null;
  return (
    // role="list" keeps the list in Safari's tree once list-style is gone.
    <ol className={styles.steps} aria-label={label} role="list">
      {steps.map((step, i) => (
        <li key={i} className={styles.step}>
          <span className={styles.balloon} data-balloon={i + 1}>
            {i + 1}
          </span>
          <span className={styles.stepText}>{step}</span>
        </li>
      ))}
    </ol>
  );
}
