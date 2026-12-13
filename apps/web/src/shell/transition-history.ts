import { NavigationType, UNSAFE_createBrowserHistory } from 'react-router';

/*
 * The history the app routes through (sprint morph, H1).
 *
 * Back and Forward: React finishes a transition that starts inside a `popstate` event at once,
 * so a Back never animated. This wraps react-router's browser history and hands a `POP` to the
 * router's listener in a new task after the event; the router then sets its state inside
 * `startTransition`, as it does for a link, and the page fades (and the tabs and morphs glide).
 * `PUSH` and `REPLACE` reach the listener at once, as before.
 *
 * Scroll: the browser's own restoration is off (`manual`), since it would jump before the new
 * page is in. Each entry's position is kept under its location key when it is left, and put
 * back after a Back or Forward commits. A page that loads its data after it mounts is too short
 * at that commit, so the restore waits, frame by frame, until the page can reach the position;
 * it gives up when the user scrolls, touches or types, on the next navigation, or after 3 s
 * (then it goes as far as the page reaches).
 */

type BrowserHistory = ReturnType<typeof UNSAFE_createBrowserHistory>;
type Listener = Parameters<BrowserHistory['listen']>[0];
type Update = Parameters<Listener>[0];

export const SCROLL_STORAGE_KEY = 'rampart.scroll';
/** The most positions kept; the oldest goes first. */
export const SCROLL_ENTRIES = 50;
/** How long a restore waits for a page that is still loading before it gives up. */
export const RESTORE_WAIT_MS = 3000;
/** The user taking over: any of these ends a waiting restore. */
const USER_TAKES_OVER = ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const;

/** Each history entry's scroll position, by its location key. */
export interface ScrollKeeper {
  save(key: string, y: number): void;
  saved(key: string): number | undefined;
}

/** The browser history the app routes through: Back and Forward land as transitions. */
export interface TransitionHistory extends BrowserHistory {
  /**
   * After a commit (a layout effect): on a Back or Forward, scroll to the entry's saved
   * position; an entry with none stays where it is. A link or a replace scrolls nothing.
   */
  restoreScroll(key: string, action: NavigationType): void;
}

function sessionStorageOf(win: Window): Storage | null {
  try {
    return win.sessionStorage;
  } catch {
    return null;
  }
}

/** Saved positions in `sessionStorage`, oldest first; numbers only, anything else dropped. */
function readStored(storage: Storage | null): Map<string, number> | null {
  if (!storage) return null;
  let text: string | null;
  try {
    text = storage.getItem(SCROLL_STORAGE_KEY);
  } catch {
    return null;
  }
  const entries = new Map<string, number>();
  if (text === null) return entries;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return entries;
  }
  if (!Array.isArray(parsed)) return entries;
  for (const entry of parsed as unknown[]) {
    if (!Array.isArray(entry)) continue;
    const [key, y] = entry as unknown[];
    if (typeof key === 'string' && typeof y === 'number' && Number.isFinite(y) && y >= 0)
      entries.set(key, y);
  }
  return entries;
}

/**
 * Positions live in memory and in `sessionStorage` (`rampart.scroll`), so a reload keeps them.
 * Storage is read again on each use, so two keepers on one window agree; when it throws,
 * memory alone is used and nothing is shown.
 */
export function createScrollKeeper(win: Window): ScrollKeeper {
  const storage = sessionStorageOf(win);
  let memory = readStored(storage) ?? new Map<string, number>();
  const current = () => {
    const stored = readStored(storage);
    if (stored) memory = stored;
    return memory;
  };
  return {
    save(key, y) {
      if (!Number.isFinite(y) || y < 0) return;
      const entries = current();
      entries.delete(key);
      entries.set(key, y);
      for (const oldest of entries.keys()) {
        if (entries.size <= SCROLL_ENTRIES) break;
        entries.delete(oldest);
      }
      memory = entries;
      try {
        storage?.setItem(SCROLL_STORAGE_KEY, JSON.stringify([...entries]));
      } catch {
        // Full or refused: memory alone keeps them.
      }
    },
    saved(key) {
      return current().get(key);
    },
  };
}

/** Whether this document was loaded by a reload or a Back/Forward (not a fresh visit). */
function loadedByHistory(win: Window): boolean {
  try {
    const [entry] = win.performance.getEntriesByType('navigation') as (PerformanceEntry & {
      type?: string;
    })[];
    return entry?.type !== 'navigate';
  } catch {
    return true;
  }
}

export function createTransitionHistory(
  win: Window,
  defer: (run: () => void) => void = (run) => {
    win.setTimeout(run, 0);
  },
): TransitionHistory {
  const base = UNSAFE_createBrowserHistory({ window: win, v5Compat: true });
  const keeper = createScrollKeeper(win);
  try {
    win.history.scrollRestoration = 'manual';
  } catch {
    // Not settable here: the browser keeps its own.
  }

  let listener: Listener | null = null;
  /** A Back or Forward the router hasn't been told of yet; the latest replaces any earlier. */
  let waiting: Update | null = null;
  /** The key of the entry on screen: the one whose position is saved when it is left. */
  let shownKey = base.location.key;
  /** The last key a restore was decided for, so a repeated effect doesn't scroll again. */
  let restoredKey: string | null = null;
  const firstLoadRestores = loadedByHistory(win);

  /** Keep the shown entry's position, unless a Back is waiting: then the screen is stale. */
  const leave = () => {
    if (!waiting) keeper.save(shownKey, win.scrollY);
  };

  /** Ends a restore that is still waiting for the page to grow, if any. */
  let stopWaiting: (() => void) | null = null;

  const furthest = () => Math.max(0, win.document.documentElement.scrollHeight - win.innerHeight);

  const nextFrame = (run: () => void): (() => void) => {
    if (typeof win.requestAnimationFrame === 'function') {
      const id = win.requestAnimationFrame(run);
      return () => {
        win.cancelAnimationFrame(id);
      };
    }
    const id = win.setTimeout(run, 16);
    return () => {
      win.clearTimeout(id);
    };
  };

  /** Every navigation ends a waiting restore first (onUpdate), so at most one waits. */
  const restoreTo = (y: number) => {
    if (furthest() >= y) {
      win.scrollTo(0, y);
      return;
    }
    let cancelFrame = () => {};
    const stop = () => {
      cancelFrame();
      win.clearTimeout(timer);
      for (const type of USER_TAKES_OVER) win.removeEventListener(type, stop, true);
      if (stopWaiting === stop) stopWaiting = null;
    };
    const check = () => {
      if (furthest() >= y) {
        stop();
        win.scrollTo(0, y);
      } else cancelFrame = nextFrame(check);
    };
    const timer = win.setTimeout(() => {
      stop();
      win.scrollTo(0, Math.min(y, furthest()));
    }, RESTORE_WAIT_MS);
    for (const type of USER_TAKES_OVER)
      win.addEventListener(type, stop, { capture: true, passive: true });
    stopWaiting = stop;
    cancelFrame = nextFrame(check);
  };

  const handOn = () => {
    const update = waiting;
    waiting = null;
    if (update && listener) listener(update);
  };

  const onUpdate: Listener = (update) => {
    // Any navigation ends a restore still waiting for the page it left.
    stopWaiting?.();
    leave();
    shownKey = update.location.key;
    if (update.action === NavigationType.Pop) {
      const already = waiting !== null;
      waiting = update;
      if (!already) defer(handOn);
      return;
    }
    // A link or replace wins over a Back still waiting.
    waiting = null;
    listener?.(update);
  };

  win.addEventListener('pagehide', leave);

  return {
    get action() {
      return base.action;
    },
    get location() {
      return base.location;
    },
    createHref: (to) => base.createHref(to),
    createURL: (to) => base.createURL(to),
    encodeLocation: (to) => base.encodeLocation(to),
    push: (to, state) => {
      base.push(to, state);
    },
    replace: (to, state) => {
      base.replace(to, state);
    },
    go: (delta) => {
      base.go(delta);
    },
    listen(fn) {
      listener = fn;
      const stop = base.listen(onUpdate);
      return () => {
        stop();
        if (listener === fn) listener = null;
      };
    },
    restoreScroll(key, action) {
      const first = restoredKey === null;
      if (key === restoredKey) return;
      restoredKey = key;
      if (action !== NavigationType.Pop || (first && !firstLoadRestores)) return;
      const y = keeper.saved(key);
      if (y !== undefined) restoreTo(y);
    },
  };
}
