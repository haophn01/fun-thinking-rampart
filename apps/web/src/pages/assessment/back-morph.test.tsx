import { loadCatalog, type Requirement } from '@rampart/catalog';
import { evaluateAssessment } from '@rampart/rules';
import { act, configure, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useDeferredValue, type ReactNode } from 'react';
import { useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthedApp } from '../../App';
import { morphName } from '../../look/Morph';
import { AppRouter } from '../../shell/AppRouter';
import { createTransitionHistory } from '../../shell/transition-history';

/*
 * Opening a requirement and pressing the browser's Back (sprint morph, X1; plan Verification
 * 8c). The real Assessment page under the app's own router and history: the row's ID and the
 * detail's title share one morph name (M1), and the history hands a Back to the router after
 * the popstate event (H1), so both commits are transitions and the name moves back to its row.
 *
 * jsdom has no view transitions: React's ViewTransition is a marker that writes its props on a
 * span, and a MutationObserver checks after every DOM change that no name is on two elements.
 * Whether a commit is a transition is read through `useDeferredValue`: inside a transition it
 * gives the new value at once; in an urgent render (and a popstate's transition, which React
 * finishes at once) it gives the old value first.
 */

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  function MarkedViewTransition({ children, ...props }: Record<string, unknown>) {
    const data: Record<string, unknown> = { 'data-testid': 'view-transition' };
    for (const prop of ['name', 'share', 'enter', 'exit', 'update', 'default'])
      if (typeof props[prop] === 'string') data[`data-${prop}`] = props[prop];
    return actual.createElement('span', data, children as ReactNode);
  }
  return { ...actual, ViewTransition: MarkedViewTransition };
});

configure({ asyncUtilTimeout: 5000 });
vi.setConfig({ testTimeout: 15_000 });

const catalog = loadCatalog();
const ADMIN = { id: 'u-1', email: 'ada@example.com', displayName: 'Ada Admin', role: 'admin' };

function json(status: number, body?: unknown) {
  return new Response(body === undefined ? null : JSON.stringify(body), { status });
}

function view() {
  return {
    assessment: {
      id: 'a-1',
      type: 'self',
      conditionalStatusDate: null,
      catalogVersion: catalog.version,
      updatedAt: '2026-11-23T10:00:00.000Z',
    },
    objectiveResults: [],
    requirementStates: [],
    evaluation: evaluateAssessment(catalog, { objectiveResults: [], implementationLevels: {} }),
    closeout: null,
  };
}

/** Each render of the location: the search, what a deferred copy of it gave, and the event. */
let renders: { search: string; deferred: string; event: string | undefined }[] = [];

/** Records every render of the router's location; see the note at the top. */
function TransitionProbe() {
  const { search } = useLocation();
  const deferred = useDeferredValue(search);
  // eslint-disable-next-line @typescript-eslint/no-deprecated -- React reads it; so must the test.
  renders.push({ search, deferred, event: window.event?.type });
  return null;
}

/** The renders since `from` that were urgent (not a transition) or ran inside a popstate. */
function notTransitions(from: number) {
  return renders
    .slice(from)
    .filter((r) => r.search !== r.deferred || r.event === 'popstate')
    .map((r) => `${r.search} (deferred ${r.deferred}, event ${String(r.event)})`);
}

/** Every morph name on the page, one entry per element that carries it. */
function morphNames(): string[] {
  return [...document.querySelectorAll('[data-share="rp-morph"]')].map(
    (el) => el.getAttribute('data-name') ?? '',
  );
}

/** Names seen on two elements at once, after any DOM change. */
let doubled: string[] = [];
let observer: MutationObserver | null = null;

/** A `defer` the test runs by hand, in place of the history's next task. */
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
function nextPopstate(): Promise<void> {
  return new Promise((resolve) => {
    window.addEventListener(
      'popstate',
      () => {
        resolve();
      },
      { once: true },
    );
  });
}

beforeEach(() => {
  renders = [];
  doubled = [];
  observer = new MutationObserver(() => {
    const names = morphNames();
    for (const name of names)
      if (names.indexOf(name) !== names.lastIndexOf(name) && !doubled.includes(name))
        doubled.push(name);
  });
  observer.observe(document.body, { subtree: true, childList: true, attributes: true });
  window.sessionStorage.clear();
  // jsdom has no scrolling; the phone-width part records where it goes.
  vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
  window.history.replaceState(null, '', '/assessment?family=AC');
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string) => {
      const answers: Record<string, unknown> = {
        '/api/session': { setupRequired: false, user: ADMIN, csrfToken: 'tok' },
        '/api/assessment': view(),
        '/api/users': { users: [] },
        '/api/health': { status: 'ok', db: 'ok' },
        '/api/ops/wizard': { required: false, steps: [], finishedAt: null },
      };
      const body = answers[input];
      return Promise.resolve(
        body === undefined
          ? json(404, { error: { code: 'not_found', message: 'x' } })
          : json(200, body),
      );
    }),
  );
});

afterEach(() => {
  observer?.disconnect();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  expect(doubled).toEqual([]);
});

const unlisteners: (() => void)[] = [];
afterEach(() => {
  while (unlisteners.length) unlisteners.pop()?.();
});

async function renderApp(defer?: (run: () => void) => void) {
  const history = createTransitionHistory(window, defer);
  const { unmount } = render(
    <AppRouter history={history}>
      <TransitionProbe />
      <AuthedApp />
    </AppRouter>,
  );
  unlisteners.push(unmount);
  await screen.findByRole('navigation', { name: 'Requirements' });
  return history;
}

const requirementsNav = () => screen.getByRole('navigation', { name: 'Requirements' });
const row = (id: string) =>
  within(requirementsNav())
    .getAllByRole('link')
    .find((l) => l.getAttribute('data-requirement') === id) as HTMLElement;
/** The morph name a row's ID carries, or null. */
const rowName = (id: string) =>
  row(id).querySelector('[data-share="rp-morph"]')?.getAttribute('data-name') ?? null;
const title = () => screen.queryByRole('heading', { level: 2 });
/** The morph boundary right around the title, or null. */
const titleName = () => {
  const parent = title()?.parentElement;
  return parent?.getAttribute('data-share') === 'rp-morph'
    ? (parent.getAttribute('data-name') ?? null)
    : null;
};
const nth = (family: string, n: number) =>
  catalog.requirements.filter((r) => r.family === family)[n] as Requirement;

describe('Back into the list', () => {
  it('opening a row and pressing Back morph through the same name', async () => {
    const user = userEvent.setup();
    const deferred = manualDefer();
    const target = nth('AC', 2);
    const name = morphName('req', target.id);
    await renderApp(deferred.defer);
    expect(title()).toBeNull();
    expect(rowName(target.id)).toBe(name);

    // Open: a link, handed to the router at once, inside a transition.
    let from = renders.length;
    await user.click(row(target.id));
    expect(await screen.findByRole('heading', { level: 2, name: target.id })).toBeInTheDocument();
    expect(renders.slice(from).map((r) => r.search)).toContain(
      `?family=AC&req=${encodeURIComponent(target.id)}`,
    );
    expect(notTransitions(from)).toEqual([]);
    expect(titleName()).toBe(name);
    expect(rowName(target.id)).toBeNull();
    expect(morphNames().filter((n) => n === name)).toHaveLength(1);
    expect(deferred.waiting).toBe(0);

    // Back: during the popstate event and everything it scheduled the router has heard nothing,
    // so the detail stays; the deferred task then hands it on.
    from = renders.length;
    const popped = nextPopstate();
    window.history.back();
    await popped;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(titleName()).toBe(name);
    expect(deferred.waiting).toBe(1);
    act(() => {
      deferred.runAll();
    });
    await waitFor(() => {
      expect(title()).toBeNull();
    });
    expect(renders.slice(from).map((r) => r.search)).toContain('?family=AC');
    expect(notTransitions(from)).toEqual([]);
    expect(rowName(target.id)).toBe(name);
    expect(morphNames().filter((n) => n === name)).toHaveLength(1);
    expect(window.location.search).toBe('?family=AC');
  });
});

/*
 * At phone width the list hides while the detail shows. Opening a row low in the list scrolls
 * the detail's top into view (M1); Back then has two candidates to scroll: the history's
 * restore of the list's saved position (H1) and the list's own "bring the closed row back"
 * (M1). jsdom has no layout, so each element sits at a fixed place in the document and its box
 * on screen follows `window.scrollY`; every scroll is recorded by who made it.
 */
describe('Back into the list at phone width', () => {
  const VIEW_HEIGHT = 812;
  const PAGE_HEIGHT = 6000;
  /** Where things sit in the document. */
  const DOC = { back: 150, title: 216, row: 2400 };
  let scrollY = 0;
  let scrolls: string[] = [];
  /** The history's restore (H1) is the only caller of `window.scrollTo(0, y)` on this page. */
  const restoreTo = vi.fn((_x: number, y: number) => {
    scrollY = y;
    scrolls.push(`restore to ${String(y)}`);
  });

  function box(top: number, height = 30): DOMRect {
    return {
      top,
      bottom: top + height,
      left: 0,
      right: 100,
      width: 100,
      height,
      x: 0,
      y: top,
      toJSON: () => ({}),
    };
  }

  /** Display at phone width: the Back link shows; the list hides while the detail shows. */
  function displayed(el: Element): boolean {
    const detailShown = document.querySelector('[data-detail]') !== null;
    if (el.tagName === 'A' && el.textContent === 'Back to requirements') return true;
    if (el.tagName === 'NAV' && el.getAttribute('aria-label') === 'Requirements')
      return !detailShown;
    return true;
  }

  beforeEach(() => {
    scrollY = 0;
    scrolls = [];
    Object.defineProperty(window, 'scrollY', { configurable: true, get: () => scrollY });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: VIEW_HEIGHT });
    Object.defineProperty(document.documentElement, 'scrollHeight', {
      configurable: true,
      get: () => PAGE_HEIGHT,
    });
    vi.spyOn(window, 'scrollTo').mockImplementation(restoreTo);
    vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
      const list = displayed(this) ? [box(0)] : [];
      return Object.assign(list, { item: (i: number) => list[i] ?? null });
    });
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element,
    ) {
      if (this.tagName === 'H2') return box(DOC.title - scrollY);
      if (this.hasAttribute('data-requirement')) return box(DOC.row - scrollY, 80);
      return box(0);
    });
    Object.assign(Element.prototype, {
      scrollIntoView(this: Element, options?: ScrollIntoViewOptions) {
        if (this.hasAttribute('data-requirement')) {
          scrollY = DOC.row + 40 - VIEW_HEIGHT / 2;
          scrolls.push(`row into view (${String(options?.block)})`);
        } else {
          scrollY = DOC.back;
          scrolls.push(`detail top into view (${String(options?.block)})`);
        }
      },
    });
  });

  afterEach(() => {
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
    Reflect.deleteProperty(window, 'scrollY');
    Reflect.deleteProperty(window, 'innerHeight');
    Reflect.deleteProperty(document.documentElement, 'scrollHeight');
  });

  it('opening a row low in the list, then Back: one scroll owner, the list where it was', async () => {
    const user = userEvent.setup();
    const target = nth('AC', 8);
    const name = morphName('req', target.id);
    await renderApp();
    // The user scrolled the list down to the row, then taps it.
    scrollY = 2000;
    await user.click(row(target.id));
    await screen.findByRole('heading', { level: 2, name: target.id });
    // M1's phone scroll brings the detail's top into view.
    expect(scrolls).toEqual(['detail top into view (start)']);
    expect(scrollY).toBe(DOC.back);
    expect(titleName()).toBe(name);

    // Browser Back: H1 restores the list's saved position on the POP; with the row in view
    // there, the list's own "bring the row back" has nothing to do.
    scrolls = [];
    const from = renders.length;
    window.history.back();
    await waitFor(() => {
      expect(title()).toBeNull();
    });
    expect(scrolls).toEqual(['restore to 2000']);
    expect(scrollY).toBe(2000);
    expect(notTransitions(from)).toEqual([]);
    expect(rowName(target.id)).toBe(name);
    expect(morphNames().filter((n) => n === name)).toHaveLength(1);
  });
});
