import { useEffect } from 'react';
import { Button } from '../look/Button';
import { clearMessages, useRecentMessages, type Message } from '../look/messages';
import styles from './RecentMessages.module.css';

/** HH:MM in local time. */
function clock(at: Date): string {
  return `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
}

/** One message: its words, where, its time and, when it came more than once, how many times. */
function Line({ message }: { message: Message }) {
  return (
    <>
      <span className={styles.text} data-tone={message.tone}>
        {message.text}
      </span>
      <span className={styles.meta}>
        <time dateTime={message.at.toISOString()}>{clock(message.at)}</time>
        <span> · {message.where}</span>
        {message.count > 1 && <span> · {message.count} times</span>}
      </span>
    </>
  );
}

export interface RecentMessagesProps {
  /** The signed-in user's id: Recent empties when it changes, and when the masthead goes. */
  userId: string | null;
}

/**
 * The Recent area under the masthead: shown only while Recent holds a message. The newest with
 * its time and where, "Show all (N)" and Clear. No live region: the inline message already spoke.
 */
export function RecentMessages({ userId }: RecentMessagesProps) {
  const messages = useRecentMessages();

  // Another user (or none) starts with an empty Recent, and so does the next sign-in after the
  // signed-in app goes away (sign out, or the session ending).
  useEffect(
    () => () => {
      clearMessages();
    },
    [userId],
  );

  const [newest] = messages;
  if (newest === undefined) return null;
  return (
    <section className={styles.recent} aria-label="Recent">
      <span className={styles.label} aria-hidden="true">
        RECENT
      </span>
      <p className={styles.newest} data-testid="recent-newest">
        <Line message={newest} />
      </p>
      <details className={styles.all}>
        <summary className={styles.summary}>Show all ({messages.length})</summary>
        <ol className={styles.list}>
          {messages.map((message) => (
            <li key={message.id} className={styles.item}>
              <Line message={message} />
            </li>
          ))}
        </ol>
      </details>
      <Button className={styles.clear} onClick={clearMessages}>
        Clear
      </Button>
    </section>
  );
}
