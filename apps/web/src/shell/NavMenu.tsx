import { NavLink } from 'react-router';
import { prefetchGet } from '../api/client';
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
              // The page's reads start as the pointer or the focus reaches its link.
              onPointerEnter={() => {
                prefetchGet(route.reads ?? []);
              }}
              onPointerDown={() => {
                prefetchGet(route.reads ?? []);
              }}
              onFocus={() => {
                prefetchGet(route.reads ?? []);
              }}
            >
              {route.label}
            </NavLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}
