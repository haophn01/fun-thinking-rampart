import { useId } from 'react';
import styles from './ChoiceList.module.css';

export interface Choice<V extends string = string> {
  value: V;
  /** The choice in plain words, such as "Someone helps us". */
  label: string;
  /** An optional line under the label, read as the radio's description. */
  description?: string | undefined;
  /** At most one choice is recommended: outlined in blue and named "Recommended". */
  recommended?: boolean | undefined;
}

export interface ChoiceListProps<V extends string = string> {
  /** The group's name: the question. */
  legend: string;
  /** Hide the legend when the screen's title already asks the question; it stays the name. */
  legendHidden?: boolean | undefined;
  choices: readonly Choice<V>[];
  /** The chosen value; undefined, or anything not in `choices`, chooses none. */
  value: V | undefined;
  onChange: (value: V) => void;
  disabled?: boolean | undefined;
  /** The radios' shared name; unique by default, so two lists never interfere. */
  name?: string | undefined;
}

/**
 * Full-width, tap-sized choices: one native radio group, so arrow keys, Tab and screen readers
 * work the way the browser makes them work. The radios are only visually hidden.
 */
export function ChoiceList<V extends string = string>({
  legend,
  legendHidden,
  choices,
  value,
  onChange,
  disabled,
  name,
}: ChoiceListProps<V>) {
  const recommended = choices.filter((choice) => choice.recommended).length;
  if (recommended > 1) {
    throw new RangeError(`ChoiceList allows one recommended choice, got ${String(recommended)}`);
  }
  const id = useId();
  const groupName = name ?? id;

  return (
    <fieldset role="radiogroup" className={styles.group} disabled={disabled}>
      <legend className={legendHidden ? styles.hiddenLegend : styles.legend}>{legend}</legend>
      <div className={styles.choices}>
        {choices.map((choice, i) => {
          const labelId = `${id}-${String(i)}-label`;
          const descriptionId = `${id}-${String(i)}-description`;
          return (
            <label
              key={choice.value}
              className={styles.choice}
              data-recommended={choice.recommended ? 'true' : undefined}
            >
              <input
                type="radio"
                className={styles.radio}
                name={groupName}
                value={choice.value}
                checked={choice.value === value}
                // Named by the label alone: the description is read as the description.
                aria-labelledby={labelId}
                aria-describedby={choice.description === undefined ? undefined : descriptionId}
                onChange={() => {
                  onChange(choice.value);
                }}
              />
              <span className={styles.face}>
                <span className={styles.mark} aria-hidden="true" />
                <span className={styles.words}>
                  <span id={labelId} className={styles.label}>
                    {choice.label}
                    {choice.recommended ? (
                      <>
                        {' '}
                        <span className={styles.tag}>Recommended</span>
                      </>
                    ) : null}
                  </span>
                  {choice.description === undefined ? null : (
                    <span id={descriptionId} className={styles.description}>
                      {choice.description}
                    </span>
                  )}
                </span>
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
