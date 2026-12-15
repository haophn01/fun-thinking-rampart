import { loadHelp, splitBlanks, type RequirementHelp } from '@rampart/catalog';
import { FoldSection, FoldSheet, useRememberedOpen } from '../../look';
import styles from './assessment.module.css';

/** The one stored choice: open or closed, for every requirement (plan plain-words-help). */
export const PLAIN_WORDS_KEY = 'rampart.plainWords';
export const DRAFT_LABEL = 'DRAFT — NOT YET REVIEWED';

/** The example, with each `[blank]` in Blue and its brackets kept; the text between stays plain. */
function Example({ text }: { text: string }) {
  return (
    <p>
      {splitBlanks(text).map((segment, index) =>
        segment.kind === 'blank' ? (
          <span key={index} className={styles.blank} data-blank="">
            {segment.text}
          </span>
        ) : (
          segment.text
        ),
      )}
    </p>
  );
}

/**
 * The Plain words fold on a requirement: what it asks, an example to adapt, the usual evidence and
 * common mistakes, then the note. The caller shows it only for a requirement with help.
 */
export function PlainWords({ help }: { help: RequirementHelp }) {
  const [open, setOpen] = useRememberedOpen(PLAIN_WORDS_KEY);
  const { notes } = loadHelp();
  const reviewed = help.reviewedBy !== null && help.reviewedOn !== null;
  return (
    <FoldSheet
      title="Plain words"
      open={open}
      onToggle={setOpen}
      status={
        reviewed ? (
          <span className={styles.reviewed}>Reviewed {help.reviewedOn}</span>
        ) : (
          <span className={styles.draft}>{DRAFT_LABEL}</span>
        )
      }
    >
      <FoldSection number="01" label="WHAT IT ASKS">
        <p>{help.asks}</p>
      </FoldSection>
      <FoldSection number="02" label="EXAMPLE TO ADAPT">
        <Example text={help.exampleStatement} />
      </FoldSection>
      <FoldSection number="03" label="USUAL EVIDENCE">
        <ul className={styles.plainList}>
          {help.usualEvidence.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      </FoldSection>
      <FoldSection number="04" label="COMMON MISTAKES">
        <ul className={styles.plainList}>
          {help.commonMistakes.map((item) => (
            <li key={item}>
              <span className={styles.cross} aria-hidden="true">
                ✕
              </span>{' '}
              {item}
            </li>
          ))}
        </ul>
      </FoldSection>
      <div className={styles.foldNote}>
        <p>{notes.fold}</p>
        <p>Written for NIST SP 800-171 Rev 2.</p>
      </div>
    </FoldSheet>
  );
}
