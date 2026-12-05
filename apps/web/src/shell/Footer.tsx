import { AUTHOR_CREDIT } from '@rampart/api/contract';
import { Link } from 'react-router';
import styles from './Footer.module.css';

/**
 * The foot of every signed-in page: the author credit LICENSE's section 7(b) term keeps, as plain
 * text, and the way to About. It asks the api nothing.
 */
export function Footer() {
  return (
    <footer className={styles.footer}>
      <p className={styles.credit}>{AUTHOR_CREDIT}</p>
      <Link className={styles.link} to="/about">
        About
      </Link>
    </footer>
  );
}
