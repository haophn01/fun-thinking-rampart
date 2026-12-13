import { loadCatalog, type Requirement } from '@rampart/catalog';
import { evaluateAssessment } from '@rampart/rules';
import { configure, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthedApp } from '../../App';
import { morphName } from '../../look/Morph';

/*
 * The requirement morph (sprint morph, M1): a row's ID and the detail's title share the name
 * `morphName('req', id)`, and only one mounted element carries it at a time, so React pairs the
 * row that leaves with the title that comes (and back). jsdom has no view transitions: React's
 * ViewTransition is swapped for a marker that writes its props on a span. A MutationObserver
 * checks every DOM change, so no commit ever shows one name on two elements.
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

/** Every morph name on the page, one entry per element that carries it. */
function morphNames(): string[] {
  return [...document.querySelectorAll('[data-share="rp-morph"]')].map(
    (el) => el.getAttribute('data-name') ?? '',
  );
}

/** Names seen on two elements at once, after any DOM change. */
let doubled: string[] = [];
let observer: MutationObserver | null = null;

beforeEach(() => {
  doubled = [];
  observer = new MutationObserver(() => {
    const names = morphNames();
    for (const name of names)
      if (names.indexOf(name) !== names.lastIndexOf(name) && !doubled.includes(name))
        doubled.push(name);
  });
  observer.observe(document.body, { subtree: true, childList: true, attributes: true });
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
  expect(doubled).toEqual([]);
});

async function renderAt(path: string) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <AuthedApp />
    </MemoryRouter>,
  );
  await screen.findByRole('navigation', { name: 'Requirements' });
}

const requirementsNav = () => screen.getByRole('navigation', { name: 'Requirements' });
const rows = () => within(requirementsNav()).getAllByRole('link');
const row = (id: string) =>
  rows().find((l) => l.getAttribute('data-requirement') === id) as HTMLElement;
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
const inFamily = (family: string) =>
  catalog.requirements.filter((r) => r.family === family).map((r) => r.id);
const first = (family: string, n = 0) =>
  catalog.requirements.filter((r) => r.family === family)[n] as Requirement;

/** Each row's name is its own, on its ID; `except` carries none. */
function expectRowsNamed(family: string, except: string | null) {
  expect(rows().map((l) => l.getAttribute('data-requirement'))).toEqual(inFamily(family));
  for (const id of inFamily(family)) {
    if (id === except) expect(rowName(id), id).toBeNull();
    else {
      expect(rowName(id), id).toBe(morphName('req', id));
      const boundary = row(id).querySelector('[data-share="rp-morph"]');
      expect(boundary).toHaveAttribute('data-default', 'none');
      expect(boundary?.textContent).toBe(id);
    }
  }
  const names = morphNames();
  expect(new Set(names).size).toBe(names.length);
}

describe('the requirement morph', () => {
  it('opening a row moves its name to the title', async () => {
    const user = userEvent.setup();
    const target = first('AC', 2);
    await renderAt('/assessment?family=AC');
    expect(title()).toBeNull();
    expectRowsNamed('AC', null);

    await user.click(row(target.id));
    expect(await screen.findByRole('heading', { level: 2, name: target.id })).toBeInTheDocument();
    expect(titleName()).toBe(morphName('req', target.id));
    expectRowsNamed('AC', target.id);
    expect(morphNames().filter((n) => n === morphName('req', target.id))).toHaveLength(1);
  });

  it('closing gives the name back to the row', async () => {
    const user = userEvent.setup();
    const target = first('SC', 1);
    await renderAt(`/assessment?family=SC&req=${target.id}`);
    await screen.findByRole('heading', { level: 2, name: target.id });
    expect(titleName()).toBe(morphName('req', target.id));
    expectRowsNamed('SC', target.id);

    await user.click(screen.getByRole('link', { name: 'Back to requirements' }));
    await waitFor(() => {
      expect(title()).toBeNull();
    });
    expectRowsNamed('SC', null);
    expect(morphNames()).toHaveLength(inFamily('SC').length);
  });

  it('switching and repeats keep one name per element', async () => {
    const user = userEvent.setup();
    const a = first('AC', 0);
    const b = first('AC', 3);
    await renderAt(`/assessment?family=AC&req=${a.id}`);
    await screen.findByRole('heading', { level: 2, name: a.id });

    // A to B: A's name goes back to A's row, B's moves from B's row to the title.
    await user.click(row(b.id));
    await screen.findByRole('heading', { level: 2, name: b.id });
    expect(titleName()).toBe(morphName('req', b.id));
    expect(rowName(a.id)).toBe(morphName('req', a.id));
    expectRowsNamed('AC', b.id);

    // The open row clicked again: the same title, the same names.
    const heading = title();
    const before = morphNames();
    await user.click(row(b.id));
    expect(title()).toBe(heading);
    expect(titleName()).toBe(morphName('req', b.id));
    expect(morphNames()).toEqual(before);
    expectRowsNamed('AC', b.id);
  });

  it("a family change doesn't pair", async () => {
    const user = userEvent.setup();
    const a = first('AC', 1);
    await renderAt(`/assessment?family=AC&req=${a.id}`);
    await screen.findByRole('heading', { level: 2, name: a.id });

    const sc = within(screen.getByRole('navigation', { name: 'Families' }))
      .getAllByRole('link')
      .find((l) => l.getAttribute('data-family') === 'SC') as HTMLElement;
    await user.click(sc);
    await waitFor(() => {
      expect(title()).toBeNull();
    });
    // The title went with the old list; every new row has its own name, none twice, and A's
    // name is nowhere, so nothing pairs across the family change.
    expectRowsNamed('SC', null);
    expect(morphNames()).not.toContain(morphName('req', a.id));
    expect(morphNames()).toEqual(inFamily('SC').map((id) => morphName('req', id)));
  });
});

/*
 * A browser pairs a morph only when both ends are in the viewport. A row low in the list was
 * reached by scrolling the page, so the detail's title can sit far above the screen after a tap on
 * it (at phone width the lists are hidden too), and the row far below it after "Back to
 * requirements". jsdom has no
 * layout: `layout` says which elements are displayed and where they sit, and scrollIntoView is
 * recorded.
 */
describe("the morph's ends are brought into view", () => {
  const layout = { phone: false, titleTop: -1184, rowTop: 2400 };
  let scrolled: { text: string; options: unknown }[] = [];

  function displayed(el: Element): boolean {
    const detailShown = document.querySelector('[data-detail]') !== null;
    if (el.textContent === 'Back to requirements' && el.tagName === 'A') return layout.phone;
    if (el.getAttribute('aria-label') === 'Requirements' && el.tagName === 'NAV')
      return !(layout.phone && detailShown);
    return true;
  }

  function at(top: number, height = 30): DOMRect {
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

  beforeEach(() => {
    scrolled = [];
    layout.phone = false;
    layout.titleTop = -1184;
    layout.rowTop = 2400;
    vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
      const list = displayed(this) ? [at(0)] : [];
      return Object.assign(list, {
        item: (i: number) => list[i] ?? null,
      });
    });
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element,
    ) {
      if (this.tagName === 'H2') return at(layout.titleTop);
      if (this.hasAttribute('data-requirement')) return at(layout.rowTop, 80);
      return at(0);
    });
    Object.assign(Element.prototype, {
      scrollIntoView(this: Element, options?: unknown) {
        scrolled.push({ text: this.textContent, options });
      },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
  });

  it('opening a row low in the list brings the detail top into view, in the commit that shows it', async () => {
    layout.phone = true;
    const user = userEvent.setup();
    const target = first('AC', 8);
    await renderAt('/assessment?family=AC');
    expect(scrolled).toEqual([]);

    await user.click(row(target.id));
    await screen.findByRole('heading', { level: 2, name: target.id });
    // The detail's top ("Back to requirements", then the title) comes to the top of the screen.
    expect(scrolled).toEqual([{ text: 'Back to requirements', options: { block: 'start' } }]);
  });

  it('"Back to requirements" brings the closed row back into view', async () => {
    layout.phone = true;
    const user = userEvent.setup();
    const target = first('AC', 8);
    await renderAt(`/assessment?family=AC&req=${target.id}`);
    await screen.findByRole('heading', { level: 2, name: target.id });
    scrolled = [];

    await user.click(screen.getByRole('link', { name: 'Back to requirements' }));
    await waitFor(() => {
      expect(title()).toBeNull();
    });
    expect(scrolled).toHaveLength(1);
    expect(scrolled[0]?.options).toEqual({ block: 'center' });
    expect(scrolled[0]?.text).toContain(target.id);
  });

  it('a Back or Forward onto the detail leaves the scroll to the restore (no phone scroll)', async () => {
    // A history move (POP) puts the page back where the person left it (shell/AppRouter's
    // ScrollKeeper); bringing the detail's top into view here would undo that.
    layout.phone = true;
    const target = first('AC', 8);
    render(
      <MemoryRouter
        initialEntries={['/assessment?family=AC', `/assessment?family=AC&req=${target.id}`]}
        initialIndex={1}
      >
        <AuthedApp />
      </MemoryRouter>,
    );
    await screen.findByRole('heading', { level: 2, name: target.id });
    expect(scrolled).toEqual([]);
  });

  it('moves nothing when both ends are already in view', async () => {
    layout.phone = true;
    layout.titleTop = 120;
    layout.rowTop = 300;
    const user = userEvent.setup();
    const target = first('AC', 1);
    await renderAt('/assessment?family=AC');
    await user.click(row(target.id));
    await screen.findByRole('heading', { level: 2, name: target.id });
    await user.click(screen.getByRole('link', { name: 'Back to requirements' }));
    await waitFor(() => {
      expect(title()).toBeNull();
    });
    expect(scrolled).toEqual([]);
  });

  it('at desktop width, opening a row low in the list brings the detail into view, in the commit that shows it', async () => {
    // The list stays beside the detail, but the page was scrolled down to reach the row, so the
    // title sits above the screen and the morph would not pair. The detail's top comes into view.
    const user = userEvent.setup();
    const target = first('AC', 8);
    await renderAt('/assessment?family=AC');
    expect(scrolled).toEqual([]);

    await user.click(row(target.id));
    await screen.findByRole('heading', { level: 2, name: target.id });
    const detail = screen.getByRole('region', { name: 'Requirement detail' });
    expect(scrolled).toEqual([{ text: detail.textContent, options: { block: 'start' } }]);
  });

  it('at desktop width, a title already in view (top exactly 0 too) moves nothing', async () => {
    const user = userEvent.setup();
    await renderAt('/assessment?family=AC');
    layout.titleTop = 120;
    await user.click(row(first('AC', 1).id));
    await screen.findByRole('heading', { level: 2, name: first('AC', 1).id });
    layout.titleTop = 0;
    await user.click(row(first('AC', 3).id));
    await screen.findByRole('heading', { level: 2, name: first('AC', 3).id });
    expect(scrolled).toEqual([]);
  });

  it('at desktop width, a Back or Forward onto the detail leaves the scroll to the restore', async () => {
    const target = first('AC', 8);
    render(
      <MemoryRouter
        initialEntries={['/assessment?family=AC', `/assessment?family=AC&req=${target.id}`]}
        initialIndex={1}
      >
        <AuthedApp />
      </MemoryRouter>,
    );
    await screen.findByRole('heading', { level: 2, name: target.id });
    expect(scrolled).toEqual([]);
  });

  it('at desktop width, switching between requirements brings each new title into view', async () => {
    const user = userEvent.setup();
    await renderAt('/assessment?family=AC');
    await user.click(row(first('AC', 3).id));
    await screen.findByRole('heading', { level: 2, name: first('AC', 3).id });
    await user.click(row(first('AC', 8).id));
    await screen.findByRole('heading', { level: 2, name: first('AC', 8).id });
    expect(scrolled.map((s) => s.options)).toEqual([{ block: 'start' }, { block: 'start' }]);
  });

  it('a page that opens on a requirement with its title in view moves nothing', async () => {
    layout.phone = true;
    layout.titleTop = 120;
    const target = first('AC', 8);
    await renderAt(`/assessment?family=AC&req=${target.id}`);
    await screen.findByRole('heading', { level: 2, name: target.id });
    expect(scrolled).toEqual([]);
  });
});
