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
    </section>
  );
}
