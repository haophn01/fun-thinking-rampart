import { HELP_BASELINE, helpSummary, loadHelp } from '@rampart/catalog';
import type { HelpSummary } from '@rampart/catalog';
import { AUTHOR_CREDIT, LICENSE_NAME, LICENSE_SPDX, PRODUCT_NAME } from '@rampart/api/contract';
import { usePageTitle } from '../usePageTitle';
import styles from './about.module.css';
import { PageTitle } from '../../look/PageTitle';

/**
 * About: the product, the author credit LICENSE's section 7(b) term keeps, the licence, and where
 * the licence and the notices come with it. Static: it asks the api nothing.
 */
export function AboutPage() {
  usePageTitle('About');
  return (
    <section className={styles.page}>
      <PageTitle>About {PRODUCT_NAME}</PageTitle>
      <div className={styles.sheet}>
        <p className={styles.credit}>{AUTHOR_CREDIT}</p>
        <p>
          {PRODUCT_NAME} is free software under the {LICENSE_NAME} (
          <code className={styles.id}>{LICENSE_SPDX}</code>).
        </p>
        <p>
          The full licence, and the notices for the parts {PRODUCT_NAME} includes, come with it:
        </p>
        <ul className={styles.places}>
          <li>
            <span className={styles.where}>In the source</span>
            <span>
              the <code>LICENSE</code> and <code>THIRD-PARTY-NOTICES.md</code> files
            </span>
          </li>
          <li>
            <span className={styles.where}>In an installed {PRODUCT_NAME}</span>
            <span>
              the <code>licenses</code> folder
            </span>
          </li>
        </ul>
      </div>
      <AboutThisHelp />
    </section>
  );
}

/** How much plain-words help there is and how much a person has reviewed, in one sentence. */
function reviewSentence(summary: HelpSummary): string {
  if (summary.withHelp === 0) return 'No requirement has plain-words help yet.';
  const reviewed =
    summary.reviewed === summary.withHelp
      ? 'all of them are reviewed'
      : `${String(summary.reviewed)} of them are reviewed`;
  return `${String(summary.withHelp)} of ${String(summary.requirements)} requirements have plain-words help so far; ${reviewed}.`;
}

/** What the plain-words help is and is not, and how far its review has come. Static. */
export function AboutThisHelp({ summary = helpSummary() }: { summary?: HelpSummary }) {
  const { notes, oftenFailed } = loadHelp();
  return (
    <section className={styles.help} aria-labelledby="about-help-title">
      <h2 id="about-help-title" className={styles.helpTitle}>
        About this help
      </h2>
      <div className={styles.sheet}>
        {notes.about.map((paragraph) => (
          <p key={paragraph}>{paragraph}</p>
        ))}
        <p className={styles.baseline}>Baseline: {HELP_BASELINE}.</p>
        <p>{oftenFailed.listSource}</p>
        <p className={styles.state}>{reviewSentence(summary)}</p>
        {summary.families.length > 0 && (
          <ul className={styles.families}>
            {summary.families.map((f) => (
              <li key={f.code}>
                {`${f.code} · ${String(f.reviewed)} of ${String(f.entries)} reviewed`}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
