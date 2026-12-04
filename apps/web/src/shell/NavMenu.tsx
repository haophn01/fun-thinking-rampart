import { NavLink } from 'react-router';
import { useSession } from '../auth/session';
import styles from './NavMenu.module.css';
import { navRoutesFor } from './routes';

export interface NavMenuProps {
  id: string;
  open: boolean;
  onNavigate: () => void;
}

/** The text nav. On a phone it is hidden until `open`; the Masthead owns the Menu button. */
export function NavMenu({ id, open, onNavigate }: NavMenuProps) {
  const { user } = useSession();
  return (
    <nav id={id} aria-label="Primary" className={styles.nav} data-open={open}>
      <ul className={styles.list}>
        {navRoutesFor(user?.role).map((route) => (
          <li key={route.path}>
            <NavLink
              to={route.path}
              end={route.path === '/'}
              className={styles.link ?? ''}
              onClick={onNavigate}
            >
              {route.label}
            </NavLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}
