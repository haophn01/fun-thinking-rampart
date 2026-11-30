import { useId, type ReactNode, type SyntheticEvent } from 'react';
import { Button } from './Button';
import styles from './WizardFrame.module.css';

export interface WizardProgress {
  /** This step, from 1 to `of`. */
  step: number;
  /** How many steps the wizard has. */
  of: number;
}

export interface WizardPrimary {
  label: string;
  /** `next` is Signal Red; `finish` is Draft Blue, for the last step only. */
  tone?: 'next' | 'finish' | undefined;
  /** While a step saves, the button stays but neither a click nor Enter submits. */
  disabled?: boolean | undefined;
}

export interface WizardFrameProps {
  /** Omit it for a step shown outside the wizard: then there's no counter and no scale. */
  progress?: WizardProgress | undefined;
  /** The step's one question, 28 px. */
  title: string;
  /** The question's answer: choices or fields. */
  children?: ReactNode;
  /** The screen's one primary button, which submits the frame's form. */
  primary: WizardPrimary;
  /** Called on the button or Enter in a field, unless the button is disabled. */
  onSubmit: () => void;
  /** 1 by default: a wizard step is the whole screen. */
  headingLevel?: 1 | 2 | undefined;
}

function checkProgress({ step, of }: WizardProgress): void {
  if (!Number.isInteger(of) || of < 1 || !Number.isInteger(step) || step < 1 || step > of) {
    throw new RangeError(
      `WizardFrame needs a whole step from 1 to its count, got ${String(step)} of ${String(of)}`,
    );
  }
}

/** A graduated scale with one division per step, travelled to this step. */
function StepScale({ step, of, labelledBy }: WizardProgress & { labelledBy: string }) {
  const ticks = Array.from({ length: of + 1 }, (_, i) => (i * 100) / of);
  return (
    <div
      className={styles.scale}
      role="progressbar"
      aria-labelledby={labelledBy}
      aria-valuemin={0}
      aria-valuemax={of}
      aria-valuenow={step}
      aria-valuetext={`Step ${String(step)} of ${String(of)}`}
    >
      {ticks.map((left, i) => (
        <span
          key={i}
          className={styles.tick}
          data-edge={i === 0 ? 'start' : i === of ? 'end' : undefined}
          style={{ left: `${String(left)}%` }}
        />
      ))}
      <span className={styles.travel} style={{ width: `${String((step * 100) / of)}%` }} />
    </div>
  );
}

/**
 * One wizard screen: "STEP n OF m" and its scale, the question, its answer, and one primary
 * button. It is a form, so Enter in a field submits it like the button does.
 */
export function WizardFrame({
  progress,
  title,
  children,
  primary,
  onSubmit,
  headingLevel = 1,
}: WizardFrameProps) {
  if (progress) checkProgress(progress);
  const id = useId();
  const Heading = headingLevel === 1 ? 'h1' : 'h2';
  const tone = primary.tone ?? 'next';

  function submit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!primary.disabled) onSubmit();
  }

  return (
    <form className={styles.frame} aria-labelledby={`${id}-title`} onSubmit={submit} noValidate>
      {progress ? (
        <div className={styles.progress}>
          <p id={`${id}-counter`} className={styles.counter}>
            STEP {progress.step} OF {progress.of}
          </p>
          <StepScale {...progress} labelledBy={`${id}-counter`} />
        </div>
      ) : null}
      <Heading id={`${id}-title`} className={styles.title}>
        {title}
      </Heading>
      {children === undefined ? null : <div className={styles.body}>{children}</div>}
      <div className={styles.actions}>
        <Button
          type="submit"
          variant="primary"
          data-tone={tone}
          className={styles[tone]}
          disabled={primary.disabled}
        >
          {primary.label}
        </Button>
      </div>
    </form>
  );
}
