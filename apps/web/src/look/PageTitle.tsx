import type { ReactNode } from 'react';
import styles from './PageTitle.module.css';

/**
 * A page's heading, the one <h1> of every page in the shell. It carries a view-transition name
 * of its own (`rp-page-title`), so on a page change it is lifted out of the page's snapshot: it
 * stays where it is and only its words change, while the content under it fades through
 * (shell/page-transition.css). One page title is on screen at a time, so the name is unique.
 */
export function PageTitle({ children }: { children: ReactNode }) {
  return <h1 className={styles.title}>{children}</h1>;
}
