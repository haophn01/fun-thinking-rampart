import { useCallback, useState } from 'react';

/** `'open'` reads as open; a missing value, any other value or a read that throws reads as closed. */
function readOpen(key: string): boolean {
  try {
    return window.localStorage.getItem(key) === 'open';
  } catch {
    return false;
  }
}

function writeOpen(key: string, open: boolean): void {
  try {
    window.localStorage.setItem(key, open ? 'open' : 'closed');
  } catch {
    // Storage is off or full: the fold still toggles, for this page only.
  }
}

/**
 * An open or closed state kept in `localStorage[key]` as `'open'` or `'closed'`, closed by
 * default. It is read when the component mounts (so another tab's choice shows on the next
 * fold) and again if the key changes; each toggle writes it.
 */
export function useRememberedOpen(key: string): [boolean, (next: boolean) => void] {
  const [state, setState] = useState(() => ({ key, open: readOpen(key) }));
  let current = state;
  if (state.key !== key) {
    current = { key, open: readOpen(key) };
    setState(current);
  }
  const setOpen = useCallback(
    (next: boolean) => {
      setState({ key, open: next });
      writeOpen(key, next);
    },
    [key],
  );
  return [current.open, setOpen];
}
