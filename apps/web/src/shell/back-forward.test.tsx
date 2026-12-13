import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode, type ReactNode } from 'react';
import { Link, NavigationType, Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionProvider } from '../auth/session';
import { AppRouter } from './AppRouter';
import { Shell } from './Shell';
import {
  SCROLL_ENTRIES,
  SCROLL_STORAGE_KEY,
  createScrollKeeper,
  createTransitionHistory,
  type TransitionHistory,
} from './transition-history';

/*
 * Browser Back and Forward (sprint morph, H1). React finishes a transition started inside a
 * `popstate` event at once, so it never animates; the app's history hands a Back to the router
 * in a new task instead, and keeps each entry's scroll position. jsdom has no view transitions,
 * so React's component is a marker that records its props, as in page-transition.test.tsx.
 */

const seen = vi.hoisted(() => ({ props: [] as Record<string, unknown>[] }));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  function MarkedViewTransition({ children, ...props }: { children?: ReactNode }) {
    seen.props.push(props);
    return actual.createElement('div', { 'data-testid': 'view-transition' }, children);
  }
  return { ...actual, ViewTransition: MarkedViewTransition };
});

type Update = { action: string; location: { pathname: string; search: string; key: string } };

/** The event being dispatched now: what React itself reads to spot a popstate. */
function currentEvent(): Event | undefined {
  // eslint-disable-next-line @typescript-eslint/no-deprecated -- React reads it; so must the test.
  return window.event;
}

/** A `defer` the test runs by hand. */
function manualDefer() {
  const queue: (() => void)[] = [];
  return {
    defer: (run: () => void) => {
      queue.push(run);
    },
    get waiting() {
      return queue.length;
    },
    runAll() {
      while (queue.length) queue.shift()?.();
    },
  };
}

/** Resolves when the window's next popstate has been dispatched to every listener. */
function nextPopstate(): Promise<PopStateEvent> {
  return new Promise((resolve) => {
    window.addEventListener(
      'popstate',
      (event) => {
        resolve(event);
      },
      { once: true },
    );
  });
}

let scrollY = 0;
/** The document's scroll height; the window is 800 tall, so the furthest scroll is this - 800. */
let pageHeight = 10_000;
const scrollTo = vi.fn((_x: number, y: number) => {
  scrollY = y;
});
const unlisteners: (() => void)[] = [];

beforeEach(() => {
  seen.props.length = 0;
  scrollY = 0;
  scrollTo.mockClear();
  Object.defineProperty(window, 'scrollY', { configurable: true, get: () => scrollY });
  pageHeight = 10_000;
  Object.defineProperty(document.documentElement, 'scrollHeight', {
    configurable: true,
    get: () => pageHeight,
  });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 });
  vi.spyOn(window, 'scrollTo').mockImplementation(scrollTo);
  window.sessionStorage.clear();
  window.history.replaceState(null, '', '/one');
  vi.stubGlobal(
    'fetch',
    vi.fn((path: string) =>
      Promise.resolve(
        new Response(
          JSON.stringify(
            path === '/api/session'
              ? { setupRequired: false, user: null, csrfToken: null }
              : { status: 'ok', db: 'ok' },
          ),
        ),
      ),
    ),
  );
});

afterEach(() => {
  while (unlisteners.length) unlisteners.pop()?.();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function historyWith(defer?: (run: () => void) => void): TransitionHistory {
  return createTransitionHistory(window, defer);
}

function listenTo(history: TransitionHistory) {
  const updates: (Update & { event: Event | undefined })[] = [];
  unlisteners.push(
    history.listen((update) => {
      updates.push({ ...(update as unknown as Update), event: currentEvent() });
    }),
  );
  return updates;
}

describe('the history', () => {
  it('Back is handed on after the popstate event', async () => {
    const deferred = manualDefer();
    const history = historyWith(deferred.defer);
    const updates = listenTo(history);
    history.push('/two');
    updates.length = 0;

    const during: number[] = [];
    let eventSeen: Event | undefined;
    window.addEventListener(
      'popstate',
      () => {
        eventSeen = currentEvent();
        during.push(updates.length);
      },
      { once: true },
    );
    const popped = nextPopstate();
    window.history.back();
    const event = await popped;

    // During the event the router has heard nothing; the event really was the current one.
    expect(eventSeen).toBe(event);
    expect(during).toEqual([0]);
    expect(updates).toHaveLength(0);
    expect(deferred.waiting).toBe(1);

    deferred.runAll();
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({ action: 'POP', location: { pathname: '/one' } });
    expect(updates[0]?.event).not.toBe(event);
  });

  it('Back is handed on in a new task by default, not during the event', async () => {
    const history = historyWith();
    const updates = listenTo(history);
    history.push('/two');
    updates.length = 0;
    const popped = nextPopstate();
    window.history.back();
    const event = await popped;
    // Microtasks after the event: still nothing.
    await Promise.resolve();
    expect(updates).toHaveLength(0);
    await waitFor(() => {
      expect(updates).toHaveLength(1);
    });
    expect(updates[0]).toMatchObject({ action: 'POP', location: { pathname: '/one' } });
    expect(updates[0]?.event).not.toBe(event);
  });

  it('links are unchanged', () => {
    const deferred = manualDefer();
    const history = historyWith(deferred.defer);
    const updates = listenTo(history);
    history.push('/two?tab=a');
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({
      action: 'PUSH',
      location: { pathname: '/two', search: '?tab=a' },
    });
    history.replace('/two?tab=b');
    expect(updates).toHaveLength(2);
    expect(updates[1]).toMatchObject({ action: 'REPLACE', location: { search: '?tab=b' } });
    expect(deferred.waiting).toBe(0);
    expect(window.location.pathname + window.location.search).toBe('/two?tab=b');
    expect(history.location.pathname).toBe('/two');
    expect(history.action).toBe('REPLACE');
  });

  it('quick Backs give the latest page once', async () => {
    const deferred = manualDefer();
    const history = historyWith(deferred.defer);
    const updates = listenTo(history);
    history.push('/two');
    history.push('/three');
    updates.length = 0;

    let popped = nextPopstate();
    window.history.back();
    await popped;
    popped = nextPopstate();
    window.history.back();
    await popped;
    expect(updates).toHaveLength(0);

    deferred.runAll();
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({ action: 'POP', location: { pathname: '/one' } });
    deferred.runAll();
    expect(updates).toHaveLength(1);
  });

  it('a link followed before a waiting Back lands wins over it', async () => {
    const deferred = manualDefer();
    const history = historyWith(deferred.defer);
    const updates = listenTo(history);
    history.push('/two');
    updates.length = 0;
    const popped = nextPopstate();
    window.history.back();
    await popped;
    history.push('/four');
    deferred.runAll();
    expect(updates.map((u) => [u.action, u.location.pathname])).toEqual([['PUSH', '/four']]);
  });

  it('a Back still waiting when the router stops listening is dropped', async () => {
    const deferred = manualDefer();
    const history = historyWith(deferred.defer);
    const updates: Update[] = [];
    const stop = history.listen((update) => {
      updates.push(update);
    });
    history.push('/two');
    updates.length = 0;
    const popped = nextPopstate();
    window.history.back();
    await popped;
    stop();
    expect(() => {
      deferred.runAll();
    }).not.toThrow();
    expect(updates).toHaveLength(0);
  });
});

// ---- the router ------------------------------------------------------------------------------

function TestPage({ name }: { name: string }) {
  const { search } = useLocation();
  return (
    <section>
      <h1>
        {name}
        {search}
      </h1>
      <Link to="/one">Page one</Link>
      <Link to="/two">Page two</Link>
      <Link to={`/${name}?tab=b`}>Tab b</Link>
    </section>
  );
}

function renderApp(history: TransitionHistory, strict = false) {
  const tree = (
    <AppRouter history={history}>
      <SessionProvider>
        <Routes>
          <Route element={<Shell />}>
            <Route path="/one" element={<TestPage name="one" />} />
            <Route path="/two" element={<TestPage name="two" />} />
          </Route>
        </Routes>
      </SessionProvider>
    </AppRouter>
  );
  return render(strict ? <StrictMode>{tree}</StrictMode> : tree);
}

/** The page boundary's class on each render since `from`. */
const classesSince = (from: number) => seen.props.slice(from).map((p) => p.default);

async function settled() {
  await waitFor(() => {
    expect(seen.props.at(-1)).toMatchObject({ default: 'none' });
  });
}

describe('Back in the app', () => {
  it('Back fades the page like a link', async () => {
    const user = userEvent.setup();
    const deferred = manualDefer();
    const history = historyWith(deferred.defer);
    renderApp(history);
    await screen.findByRole('heading', { level: 1, name: 'one' });
    await settled();
    await user.click(screen.getByRole('link', { name: 'Page two' }));
    await screen.findByRole('heading', { level: 1, name: 'two' });
    await settled();

    // Back: the router hears of it only through the deferred task, never from the event, so
    // the old page is still shown after the event and everything it scheduled.
    let from = seen.props.length;
    let popped = nextPopstate();
    window.history.back();
    await popped;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('two');
    expect(classesSince(from)).not.toContain('rp-page');
    act(() => {
      deferred.runAll();
    });
    expect(await screen.findByRole('heading', { level: 1, name: 'one' })).toBeInTheDocument();
    expect(classesSince(from)).toContain('rp-page');
    await settled();

    // Forward the same way.
    from = seen.props.length;
    popped = nextPopstate();
    window.history.forward();
    await popped;
    act(() => {
      deferred.runAll();
    });
    expect(await screen.findByRole('heading', { level: 1, name: 'two' })).toBeInTheDocument();
    expect(classesSince(from)).toContain('rp-page');
    await settled();

    // A Back that changes only the search keeps the page still.
    await user.click(screen.getByRole('link', { name: 'Tab b' }));
    await screen.findByRole('heading', { level: 1, name: 'two?tab=b' });
    await settled();
    from = seen.props.length;
    popped = nextPopstate();
    window.history.back();
    await popped;
    act(() => {
      deferred.runAll();
    });
    expect(await screen.findByRole('heading', { level: 1, name: 'two' })).toBeInTheDocument();
    expect(classesSince(from)).not.toContain('rp-page');
    expect(seen.props.at(-1)).toMatchObject({ default: 'none' });
  });

  it('Back and Forward restore the scroll', async () => {
    const user = userEvent.setup();
    const history = historyWith();
    renderApp(history);
    await screen.findByRole('heading', { level: 1, name: 'one' });
    expect(window.history.scrollRestoration).toBe('manual');
    // Nothing saved for the first entry: it isn't moved.
    expect(scrollTo).not.toHaveBeenCalled();

    scrollY = 600;
    await user.click(screen.getByRole('link', { name: 'Page two' }));
    await screen.findByRole('heading', { level: 1, name: 'two' });
    // A link scrolls as today: not at all.
    expect(scrollTo).not.toHaveBeenCalled();
    scrollY = 150;

    window.history.back();
    await screen.findByRole('heading', { level: 1, name: 'one' });
    expect(scrollY).toBe(600);
    expect(scrollTo).toHaveBeenLastCalledWith(0, 600);

    scrollY = 20;
    window.history.forward();
    await screen.findByRole('heading', { level: 1, name: 'two' });
    expect(scrollY).toBe(150);

    // A new entry, then Back and Forward onto it: it had no saved position until it was left.
    scrollTo.mockClear();
    await user.click(screen.getByRole('link', { name: 'Tab b' }));
    await screen.findByRole('heading', { level: 1, name: 'two?tab=b' });
    expect(scrollTo).not.toHaveBeenCalled();
    scrollY = 75;
    window.history.back();
    await screen.findByRole('heading', { level: 1, name: 'two' });
    expect(scrollY).toBe(150);
    window.history.forward();
    await screen.findByRole('heading', { level: 1, name: 'two?tab=b' });
    expect(scrollY).toBe(75);
  });

  it('a link or a replace never scrolls, whatever is saved', async () => {
    const user = userEvent.setup();
    const history = historyWith();
    renderApp(history);
    await screen.findByRole('heading', { level: 1, name: 'one' });
    // The next entry's key is known in advance (react-router keys come from Math.random),
    // and a position is already saved under it.
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const nextKey = (0.5).toString(36).substring(2, 10);
    createScrollKeeper(window).save(nextKey, 900);
    await user.click(screen.getByRole('link', { name: 'Page two' }));
    await screen.findByRole('heading', { level: 1, name: 'two' });
    expect(history.location.key).toBe(nextKey);
    expect(scrollTo).not.toHaveBeenCalled();
    act(() => {
      history.replace('/two?tab=b');
    });
    await screen.findByRole('heading', { level: 1, name: 'two?tab=b' });
    expect(history.location.key).toBe(nextKey);
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('two quick Backs keep the position of the page that was shown', async () => {
    const deferred = manualDefer();
    const history = historyWith(deferred.defer);
    const user = userEvent.setup();
    renderApp(history);
    await screen.findByRole('heading', { level: 1, name: 'one' });
    scrollY = 100;
    await user.click(screen.getByRole('link', { name: 'Page two' }));
    await screen.findByRole('heading', { level: 1, name: 'two' });
    scrollY = 200;
    await user.click(screen.getByRole('link', { name: 'Tab b' }));
    await screen.findByRole('heading', { level: 1, name: 'two?tab=b' });
    scrollY = 300;

    let popped = nextPopstate();
    window.history.back();
    await popped;
    popped = nextPopstate();
    window.history.back();
    await popped;
    act(() => {
      deferred.runAll();
    });
    await screen.findByRole('heading', { level: 1, name: 'one' });
    expect(scrollY).toBe(100);

    // Forward to /two: its own 200, not the 300 of the page that was shown when Back was hit.
    popped = nextPopstate();
    window.history.forward();
    await popped;
    act(() => {
      deferred.runAll();
    });
    await screen.findByRole('heading', { level: 1, name: 'two' });
    expect(scrollY).toBe(200);
    popped = nextPopstate();
    window.history.forward();
    await popped;
    act(() => {
      deferred.runAll();
    });
    await screen.findByRole('heading', { level: 1, name: 'two?tab=b' });
    expect(scrollY).toBe(300);
  });

  it('the first load restores its entry once, also under StrictMode', async () => {
    const first = historyWith();
    const key = first.location.key;
    createScrollKeeper(window).save(key, 480);
    const history = historyWith();
    renderApp(history, true);
    await screen.findByRole('heading', { level: 1, name: 'one' });
    expect(scrollY).toBe(480);
    expect(scrollTo).toHaveBeenCalledTimes(1);
  });

  it('a fresh visit to the page does not take an old position', async () => {
    vi.spyOn(window.performance, 'getEntriesByType').mockReturnValue([
      { type: 'navigate' } as unknown as PerformanceEntry,
    ]);
    createScrollKeeper(window).save(historyWith().location.key, 480);
    renderApp(historyWith());
    await screen.findByRole('heading', { level: 1, name: 'one' });
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('a reload restores the position the page was left at', async () => {
    vi.spyOn(window.performance, 'getEntriesByType').mockReturnValue([
      { type: 'reload' } as unknown as PerformanceEntry,
    ]);
    const before = historyWith();
    scrollY = 333;
    window.dispatchEvent(new Event('pagehide'));
    scrollY = 0;
    const after = historyWith();
    expect(after.location.key).toBe(before.location.key);
    // The data isn't in yet: the page is too short to reach 333 (800 tall in an 800 window).
    pageHeight = 800;
    renderApp(after);
    await screen.findByRole('heading', { level: 1, name: 'one' });
    expect(scrollY).toBe(0);
    // Once it has loaded, the position comes back.
    pageHeight = 4000;
    await waitFor(() => {
      expect(scrollY).toBe(333);
    });
    expect(scrollTo).toHaveBeenCalledTimes(1);
  });
});

describe('a restore waits for the page to load', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A history whose next restore is for `key`, with `y` saved under it and a short page. */
  function waitingRestore(y: number) {
    const history = historyWith();
    // The router listens, as in the app.
    listenTo(history);
    const key = 'mh1-wait';
    createScrollKeeper(window).save(key, y);
    history.restoreScroll(history.location.key, NavigationType.Push);
    pageHeight = 800;
    history.restoreScroll(key, NavigationType.Pop);
    return history;
  }

  it('scrolls once the page is tall enough, and only once', () => {
    waitingRestore(1500);
    expect(scrollTo).not.toHaveBeenCalled();
    vi.advanceTimersByTime(500);
    expect(scrollTo).not.toHaveBeenCalled();
    pageHeight = 2000; // furthest 1200: still short
    vi.advanceTimersByTime(100);
    expect(scrollTo).not.toHaveBeenCalled();
    pageHeight = 2300; // furthest 1500
    vi.advanceTimersByTime(50);
    expect(scrollTo).toHaveBeenCalledTimes(1);
    expect(scrollTo).toHaveBeenLastCalledWith(0, 1500);
    pageHeight = 9000;
    vi.advanceTimersByTime(5000);
    expect(scrollTo).toHaveBeenCalledTimes(1);
  });

  it('a page already tall enough scrolls at once', () => {
    const history = historyWith();
    createScrollKeeper(window).save('mh1-tall', 700);
    history.restoreScroll('mh1-tall', NavigationType.Pop);
    expect(scrollTo).toHaveBeenCalledWith(0, 700);
  });

  for (const [name, make] of [
    ['wheel', () => new WheelEvent('wheel', { deltaY: 40 })],
    ['touch', () => new Event('touchstart')],
    ['key', () => new KeyboardEvent('keydown', { key: 'PageDown' })],
    ['pointer', () => new PointerEvent('pointerdown')],
  ] as const) {
    it(`the user taking over (${name}) stops the restore`, () => {
      waitingRestore(1500);
      vi.advanceTimersByTime(100);
      window.dispatchEvent(make());
      pageHeight = 5000;
      vi.advanceTimersByTime(4000);
      expect(scrollTo).not.toHaveBeenCalled();
    });
  }

  it('a new navigation stops the restore', () => {
    const history = waitingRestore(1500);
    vi.advanceTimersByTime(100);
    history.push('/mh1-elsewhere');
    pageHeight = 5000;
    vi.advanceTimersByTime(4000);
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('a Back during the wait stops the restore', () => {
    waitingRestore(1500);
    vi.advanceTimersByTime(100);
    window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state as unknown }));
    pageHeight = 5000;
    vi.advanceTimersByTime(100);
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('after 3 s it scrolls to the furthest it can reach, then stops', () => {
    waitingRestore(1500);
    pageHeight = 1200; // furthest 400
    vi.advanceTimersByTime(2900);
    expect(scrollTo).not.toHaveBeenCalled();
    vi.advanceTimersByTime(200);
    expect(scrollTo).toHaveBeenCalledTimes(1);
    expect(scrollTo).toHaveBeenLastCalledWith(0, 400);
    pageHeight = 9000;
    vi.advanceTimersByTime(5000);
    expect(scrollTo).toHaveBeenCalledTimes(1);
  });

  it('the user taking over after it ended changes nothing', () => {
    waitingRestore(1500);
    pageHeight = 2300;
    vi.advanceTimersByTime(50);
    expect(scrollTo).toHaveBeenCalledTimes(1);
    expect(() => window.dispatchEvent(new Event('touchstart'))).not.toThrow();
    expect(scrollTo).toHaveBeenCalledTimes(1);
  });
});

describe('scroll positions edges', () => {
  const stored = (): unknown =>
    JSON.parse(window.sessionStorage.getItem(SCROLL_STORAGE_KEY) ?? 'null');

  it('keeps positions in sessionStorage, at most 50, oldest dropped', () => {
    expect(SCROLL_ENTRIES).toBe(50);
    const keeper = createScrollKeeper(window);
    for (let i = 0; i < 55; i += 1) keeper.save(`k${String(i)}`, i * 10);
    // Saving an old key again makes it the newest.
    keeper.save('k6', 7);

    const again = createScrollKeeper(window);
    expect(again.saved('k54')).toBe(540);
    expect(again.saved('k6')).toBe(7);
    expect(again.saved('k5')).toBe(50);
    for (const gone of ['k0', 'k1', 'k2', 'k3', 'k4'])
      expect(again.saved(gone), gone).toBeUndefined();
    const entries = stored() as [string, number][];
    expect(entries).toHaveLength(50);
    expect(entries.at(-1)).toEqual(['k6', 7]);
    expect(entries.every(([, y]) => typeof y === 'number')).toBe(true);
  });

  it('two keepers on one window agree', () => {
    const early = createScrollKeeper(window);
    const late = createScrollKeeper(window);
    late.save('x', 44);
    expect(early.saved('x')).toBe(44);
    early.save('y', 55);
    expect(late.saved('x')).toBe(44);
    expect(late.saved('y')).toBe(55);
  });

  it('reads only numbers back', () => {
    window.sessionStorage.setItem(
      SCROLL_STORAGE_KEY,
      // 1e400 is Infinity once parsed.
      '[["a",10],["b","x"],["c",null],[4,5],["d",-3],"junk",["e",1e400]]',
    );
    const keeper = createScrollKeeper(window);
    expect(keeper.saved('a')).toBe(10);
    for (const key of ['b', 'c', '4', 'd', 'e']) expect(keeper.saved(key), key).toBeUndefined();
    window.sessionStorage.setItem(SCROLL_STORAGE_KEY, '{not json');
    expect(createScrollKeeper(window).saved('a')).toBeUndefined();
    window.sessionStorage.setItem(SCROLL_STORAGE_KEY, '{"a":1}');
    expect(createScrollKeeper(window).saved('a')).toBeUndefined();
  });

  it('a throwing sessionStorage falls back to memory with no error', async () => {
    const error = vi.spyOn(console, 'error');
    const warn = vi.spyOn(console, 'warn');
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    const keeper = createScrollKeeper(window);
    keeper.save('a', 12);
    expect(keeper.saved('a')).toBe(12);

    // And through the app: Back still restores from memory.
    const user = userEvent.setup();
    renderApp(historyWith());
    await screen.findByRole('heading', { level: 1, name: 'one' });
    scrollY = 640;
    await user.click(screen.getByRole('link', { name: 'Page two' }));
    await screen.findByRole('heading', { level: 1, name: 'two' });
    scrollY = 0;
    window.history.back();
    await screen.findByRole('heading', { level: 1, name: 'one' });
    expect(scrollY).toBe(640);
    expect(error).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it('a window whose sessionStorage cannot even be read still keeps positions', () => {
    const win = Object.create(window) as Window;
    Object.defineProperty(win, 'sessionStorage', {
      get() {
        throw new DOMException('denied', 'SecurityError');
      },
    });
    const keeper = createScrollKeeper(win);
    keeper.save('a', 9);
    expect(keeper.saved('a')).toBe(9);
  });
});
