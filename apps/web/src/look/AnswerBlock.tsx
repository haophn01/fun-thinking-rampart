import { useId } from 'react';
import styles from './AnswerBlock.module.css';
import { Button } from './Button';

/** The block's one button: the one thing the shop does next. */
export interface AnswerAction {
  label: string;
  onClick: () => void;
  /** While a check runs, the button stays (still the one button) but ignores presses. */
  disabled?: boolean | undefined;
}

interface AnswerBlockBase {
  /** One plain sentence: what to do, or that all is well. */
  title: string;
  /** An optional second sentence under the title. */
  text?: string | undefined;
  /** The title's heading level: 2 by default, 1 when the block is the page's own heading. */
  headingLevel?: 1 | 2 | undefined;
}

/**
 * `todo`: Signal Red, "1 THING TO DO", and exactly one button. `ok`: Draft Blue, "ALL OK", and
 * no button. The type allows nothing else, so the top of the page never holds two things to do.
 */
export type AnswerBlockProps =
  | (AnswerBlockBase & { kind: 'todo'; action: AnswerAction })
  | (AnswerBlockBase & { kind: 'ok'; action?: never });

export const ANSWER_WORDS = { todo: '1 THING TO DO', ok: 'ALL OK' } as const;

/** Look B's signature: the full-width answer at the top of the status page. */
export function AnswerBlock(props: AnswerBlockProps) {
  const { kind, title, text, headingLevel = 2 } = props;
  const id = useId();
  const Heading = headingLevel === 1 ? 'h1' : 'h2';
  return (
    <section className={styles.block} data-kind={kind} aria-labelledby={`${id}-word ${id}-title`}>
      <p id={`${id}-word`} className={styles.word}>
        {ANSWER_WORDS[kind]}
      </p>
      <Heading id={`${id}-title`} className={styles.title}>
        {title}
      </Heading>
      {text === undefined ? null : <p className={styles.text}>{text}</p>}
      {props.kind === 'todo' ? (
        <Button
          className={styles.action}
          onClick={props.action.onClick}
          disabled={props.action.disabled}
        >
          {props.action.label}
        </Button>
      ) : null}
    </section>
  );
}
