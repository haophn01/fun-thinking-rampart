import styles from './InlineMessage.module.css';
import type { MessageTone } from './messages';

export interface InlineMessageProps {
  message: { tone: MessageTone; text: string } | null;
}

/**
 * The message by an action. Its polite live region is always there, even empty, so the first
 * message is announced. A problem takes the error Alert's look (without a second, assertive
 * alert); done is an Ink mono line.
 */
export function InlineMessage({ message }: InlineMessageProps) {
  return (
    <div aria-live="polite" className={styles.region}>
      {message?.tone === 'problem' && (
        <p data-tone="error" className={styles.problem}>
          {message.text}
        </p>
      )}
      {message?.tone === 'done' && (
        <p data-tone="done" className={styles.done}>
          {message.text}
        </p>
      )}
    </div>
  );
}
