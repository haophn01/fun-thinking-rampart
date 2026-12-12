import { USER_GUIDE_URL } from '@rampart/api/contract';
import { useId } from 'react';
import styles from './auth.module.css';

/** The user guide's section on a forgotten password (USER-GUIDE.md, Part 9). */
export const FORGOT_PASSWORD_GUIDE_SECTION = 'Forgot your password';
const SECTION_ANCHOR = 'forgot-your-password';

/**
 * The sign-in page's "Forgot your password?": how to get back in. Rampart sends no email, so an
 * admin resets it, or for the only admin, someone at the Rampart computer runs one command. The
 * same words for everyone, so it never tells whether an account exists.
 */
export function ForgotPassword({ guideUrl = USER_GUIDE_URL }: { guideUrl?: string | null }) {
  const headingId = useId();
  const section = `"${FORGOT_PASSWORD_GUIDE_SECTION}"`;
  return (
    <section className={styles.forgot} aria-labelledby={headingId}>
      <h2 id={headingId} className={styles.forgotHeading}>
        Forgot your password?
      </h2>
      <p>
        Ask an admin to reset it in Settings › Users. You must choose a new password when you next
        sign in.
      </p>
      <p>
        If you&apos;re the only admin, it is reset on the computer Rampart runs on, with one
        command. The steps are in Rampart&apos;s user guide, under{' '}
        {guideUrl === null ? (
          section
        ) : (
          <a className={styles.forgotLink} href={`${guideUrl}#${SECTION_ANCHOR}`} rel="noreferrer">
            {section}
          </a>
        )}
        .
      </p>
    </section>
  );
}
