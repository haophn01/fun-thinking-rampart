import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { act, render, screen } from '@testing-library/react';
import { startTransition, useEffect, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FilteredList, MotionList, MotionRow, OpenBox } from './ListMotion';

/*
 * List motion (sprint responsive). These tests use React's real <ViewTransition>. jsdom has no
 * view transitions, so only the browser's side is stubbed: `document.startViewTransition` records
 * which elements React tagged (view-transition-class) when the old page was snapshotted, then
 * runs React's update and records the tags on the new page, as a browser would capture them.
 * What a test sees is what a browser would be asked to animate.
 */

interface Tag {
  /** The element's text, which names the row or the list. */
  text: string;
  tagName: string;
  className: string;
}

interface Capture {
  old: Tag[];
  new: Tag[];
}

let captures: Capture[] = [];

function tagged(): Tag[] {
  return [...document.body.querySelectorAll<HTMLElement>('*')]
    .filter((el) => el.style.getPropertyValue('view-transition-name') !== '')
    .map((el) => ({
      text: el.textContent,
      tagName: el.tagName.toLowerCase(),
      className: el.style.getPropertyValue('view-transition-class'),
    }));
}

beforeEach(() => {
  captures = [];
  vi.stubGlobal('CSS', { escape: (value: string) => value });
  Object.assign(document, {
    fonts: { status: 'loaded', ready: Promise.resolve() },
    startViewTransition: ({ update }: { update: () => void }) => {
      const capture: Capture = { old: tagged(), new: [] };
      captures.push(capture);
      const done = Promise.resolve().then(() => {
        update();
        capture.new = tagged();
      });
      return {
        ready: done,
        finished: done,
        updateCallbackDone: done,
        types: new Set<string>(),
        skipTransition: () => undefined,
      };
    },
  });
  Object.assign(document.documentElement, { getAnimations: () => [] });
  Object.assign(Element.prototype, {
    animate: () => ({ finished: Promise.resolve(), cancel: () => undefined }),
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  for (const key of ['fonts', 'startViewTransition'] as const)
    Reflect.deleteProperty(document, key);
  Reflect.deleteProperty(document.documentElement, 'getAnimations');
  Reflect.deleteProperty(Element.prototype, 'animate');
});

/** Lets React's view transition run to its end. */
async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/** Runs a state change inside a transition, as a page does for a change meant to move. */
async function inTransition(change: () => void) {
  await act(async () => {
    startTransition(change);
    await Promise.resolve();
  });
  await settle();
}

/** Runs a state change outside any transition: the plain fallback. */
async function plainly(change: () => void) {
  await act(async () => {
    change();
    await Promise.resolve();
  });
  await settle();
}

const only = (tags: Tag[], className: string) =>
  tags.filter((tag) => tag.className.split(/\s+/).includes(className));

// ---- a list on a page ---------------------------------------------------------------------------

let setRows: (rows: string[]) => void = () => undefined;
let setFilter: (filter: string) => void = () => undefined;

function Rows({ rows }: { rows: string[] }) {
  return (
    <ul aria-label="Roles">
      {rows.map((row) => (
        <MotionRow key={row}>
          <li>{row}</li>
        </MotionRow>
      ))}
    </ul>
  );
}

function ListPage({ initial }: { initial: string[] }) {
  const [rows, set] = useState(initial);
  useEffect(() => {
    setRows = set;
  }, [set]);
  return (
    <MotionList>
      <Rows rows={rows} />
    </MotionList>
  );
}

function FilterPage({ initial, filter: start }: { initial: string[]; filter: string }) {
  const [rows, set] = useState(initial);
  const [filter, change] = useState(start);
  useEffect(() => {
    setRows = set;
  }, [set]);
  useEffect(() => {
    setFilter = change;
  }, [change]);
  return (
    <FilteredList filterKey={filter}>
      <Rows rows={rows.filter((row) => filter === 'all' || row.startsWith(filter))} />
    </FilteredList>
  );
}

describe('list motion classes', () => {
  it('fades a row in when it is added inside a transition, and names no row that stays', async () => {
    render(<ListPage initial={['alpha', 'beta']} />);
    await inTransition(() => {
      setRows(['alpha', 'beta', 'gamma']);
    });

    expect(captures).toHaveLength(1);
    const [capture] = captures;
    if (!capture) throw new Error('no view transition');
    // The new row enters under rp-row-in; it was not there before.
    expect(only(capture.new, 'rp-row-in').map((t) => t.text)).toEqual(['gamma']);
    expect(only(capture.old, 'rp-row-in')).toEqual([]);
    // Rows that stay carry no name of their own.
    const rowTags = [...capture.old, ...capture.new].filter((t) => t.tagName === 'li');
    expect(rowTags.map((t) => t.text)).toEqual(['gamma']);
    // And every tag is cleared when the transition ends.
    expect(tagged()).toEqual([]);
    expect(screen.getAllByRole('listitem')).toHaveLength(3);
  });

  it('fades a removed row out, and eases the list box so its gap closes', async () => {
    render(<ListPage initial={['alpha', 'beta', 'gamma']} />);
    await inTransition(() => {
      setRows(['alpha', 'gamma']);
    });

    const [capture] = captures;
    if (!capture) throw new Error('no view transition');
    expect(only(capture.old, 'rp-row-out').map((t) => t.text)).toEqual(['beta']);
    expect(only(capture.new, 'rp-row-out')).toEqual([]);
    expect(only(capture.new, 'rp-row-in')).toEqual([]);
    // The list's box is snapshotted as rp-list on both sides, so its size eases.
    for (const side of [capture.old, capture.new]) {
      const list = only(side, 'rp-list');
      expect(list.map((t) => t.tagName)).toEqual(['ul']);
    }
    expect(screen.queryByText('beta')).not.toBeInTheDocument();
  });

  it('swaps at once, with no view transition, when the same change is made outside one', async () => {
    render(<ListPage initial={['alpha']} />);
    await plainly(() => {
      setRows(['alpha', 'beta']);
    });
    await plainly(() => {
      setRows(['beta']);
    });
    expect(captures).toEqual([]);
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['beta']);
  });

  it('animates nothing on a first render, and no row when the whole list mounts inside a transition', async () => {
    let show: (on: boolean) => void = () => undefined;
    function Page() {
      const [on, set] = useState(false);
      useEffect(() => {
        show = set;
      }, [set]);
      return on ? <ListPage initial={['alpha', 'beta']} /> : <p>Loading the roles…</p>;
    }
    render(<Page />);
    // Data arriving by plain setState: no view transition at all.
    await plainly(() => {
      show(true);
    });
    expect(captures).toEqual([]);
    await plainly(() => {
      show(false);
    });

    // Even a list mounted inside a transition (a page change) names none of its rows.
    await inTransition(() => {
      show(true);
    });
    const rows = captures.flatMap((c) => [...c.old, ...c.new]).filter((t) => t.tagName === 'li');
    expect(rows).toEqual([]);
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
  });

  it('keeps a changed row still: only additions and removals move', async () => {
    render(<ListPage initial={['alpha', 'beta']} />);
    await inTransition(() => {
      setRows(['beta', 'alpha']);
    });
    const rows = captures.flatMap((c) => [...c.old, ...c.new]).filter((t) => t.tagName === 'li');
    expect(rows).toEqual([]);
  });

  it('fades a whole list in when it comes and out when it goes, inside a transition only', async () => {
    let show: (on: boolean) => void = () => undefined;
    function Page() {
      const [on, set] = useState(false);
      useEffect(() => {
        show = set;
      }, [set]);
      return on ? <ListPage initial={['alpha', 'beta']} /> : <p>No roles yet.</p>;
    }
    render(<Page />);
    // The same change outside a transition swaps at once.
    await plainly(() => {
      show(true);
    });
    await plainly(() => {
      show(false);
    });
    expect(captures).toEqual([]);

    // Inside one, the list comes in as one under rp-row-in; no row moves on its own.
    await inTransition(() => {
      show(true);
    });
    expect(captures).toHaveLength(1);
    const [came] = captures;
    if (!came) throw new Error('no view transition');
    expect(only(came.new, 'rp-row-in').map((t) => t.tagName)).toEqual(['ul']);
    expect(only(came.old, 'rp-row-in')).toEqual([]);
    expect([...came.old, ...came.new].filter((t) => t.tagName === 'li')).toEqual([]);

    // And it goes out as one under rp-row-out.
    await inTransition(() => {
      show(false);
    });
    expect(captures).toHaveLength(2);
    const went = captures[1];
    if (!went) throw new Error('no view transition');
    expect(only(went.old, 'rp-row-out').map((t) => t.tagName)).toEqual(['ul']);
    expect(only(went.new, 'rp-row-out')).toEqual([]);
    expect([...went.old, ...went.new].filter((t) => t.tagName === 'li')).toEqual([]);
    expect(screen.getByText('No roles yet.')).toBeInTheDocument();
    expect(tagged()).toEqual([]);
  });

  it('eases an open box under rp-open, and only the box that changed', async () => {
    let toggle: (id: string) => void = () => undefined;
    function Cards() {
      const [open, set] = useState<string | null>(null);
      useEffect(() => {
        toggle = (id) => {
          set((now) => (now === id ? null : id));
        };
      }, [set]);
      return (
        <ul>
          {['one', 'two'].map((id) => (
            <li key={id}>
              <OpenBox>
                <div data-card={id}>
                  {`card ${id}`}
                  {open === id && <p>{`details ${id}`}</p>}
                </div>
              </OpenBox>
            </li>
          ))}
        </ul>
      );
    }
    render(<Cards />);
    expect(captures).toEqual([]);

    // Opening inside a transition snapshots that card's box, old and new, under rp-open.
    await inTransition(() => {
      toggle('one');
    });
    expect(captures).toHaveLength(1);
    const [opened] = captures;
    if (!opened) throw new Error('no view transition');
    // React names every box it can't yet rule out before the change; after it, only the box
    // that changed keeps its name, so only that one animates.
    expect(only(opened.old, 'rp-open').map((t) => t.text)).toContain('card one');
    expect(only(opened.new, 'rp-open').map((t) => t.text)).toEqual(['card onedetails one']);
    expect(only(opened.new, 'rp-open')[0]?.tagName).toBe('div');
    expect(opened.new.some((t) => t.text.includes('card two'))).toBe(false);
    expect(screen.getByText('details one')).toBeInTheDocument();

    // Shutting it inside a transition eases it back.
    await inTransition(() => {
      toggle('one');
    });
    expect(captures).toHaveLength(2);
    expect(only(captures[1]?.new ?? [], 'rp-open').map((t) => t.text)).toEqual(['card one']);

    // The same change outside a transition swaps at once.
    await plainly(() => {
      toggle('two');
    });
    expect(captures).toHaveLength(2);
    expect(screen.getByText('details two')).toBeInTheDocument();
    expect(tagged()).toEqual([]);
  });
});

describe('a filter change swaps the list as one', () => {
  it('replaces the list under one new boundary, and its rows mount without their own enter', async () => {
    render(<FilterPage initial={['alpha', 'apex', 'beta', 'bravo']} filter="a" />);
    const before = screen.getByRole('list', { name: 'Roles' });
    await inTransition(() => {
      setFilter('b');
    });

    expect(captures).toHaveLength(1);
    const [capture] = captures;
    if (!capture) throw new Error('no view transition');
    // The old list leaves as one, the new one arrives as one.
    expect(only(capture.old, 'rp-swap-out').map((t) => t.text)).toEqual(['alphaapex']);
    expect(only(capture.new, 'rp-swap-in').map((t) => t.text)).toEqual(['betabravo']);
    // No row enters or leaves on its own, and no row is named.
    expect(only(capture.new, 'rp-row-in')).toEqual([]);
    expect(only(capture.old, 'rp-row-out')).toEqual([]);
    const rows = [...capture.old, ...capture.new].filter((t) => t.tagName === 'li');
    expect(rows).toEqual([]);
    // The list is a new element: the filter re-keyed the boundary.
    const after = screen.getByRole('list', { name: 'Roles' });
    expect(after).not.toBe(before);
    expect(before).not.toBeInTheDocument();
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['beta', 'bravo']);
  });

  it('keeps the same list, and fades only the new row, when a row is added under the same filter', async () => {
    render(<FilterPage initial={['alpha', 'beta']} filter="all" />);
    const before = screen.getByRole('list', { name: 'Roles' });
    await inTransition(() => {
      setRows(['alpha', 'beta', 'charlie']);
    });

    const [capture] = captures;
    if (!capture) throw new Error('no view transition');
    expect(only(capture.new, 'rp-row-in').map((t) => t.text)).toEqual(['charlie']);
    expect([...only(capture.old, 'rp-swap-out'), ...only(capture.new, 'rp-swap-in')]).toEqual([]);
    expect(screen.getByRole('list', { name: 'Roles' })).toBe(before);
  });

  it('swaps to an empty list and back as one, with no view transition outside a transition', async () => {
    render(<FilterPage initial={['alpha', 'beta']} filter="all" />);
    await inTransition(() => {
      setFilter('z');
    });
    expect(screen.queryAllByRole('listitem')).toEqual([]);
    await plainly(() => {
      setFilter('all');
    });
    expect(captures).toHaveLength(1);
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
  });
});

// ---- the stylesheet ----------------------------------------------------------------------------

const LOOK = dirname(fileURLToPath(import.meta.url));
const read = (file: string) => readFileSync(join(LOOK, file), 'utf8');

/** `selector { body }` rules of a stylesheet, comments removed. */
function rules(css: string): { selector: string; body: string }[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
  return [...text.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({
    selector: (match[1] ?? '').trim(),
    body: match[2] ?? '',
  }));
}

/** The bodies of every rule whose selector list names `pseudo`, joined. */
function bodyFor(css: string, pseudo: string): string {
  return rules(css)
    .filter((r) => r.selector.split(',').some((s) => s.trim() === pseudo))
    .map((r) => r.body)
    .join(';');
}

/** The keyframes block that the animation shorthand in `body` names. */
function keyframes(css: string, body: string): string {
  const name = /animation:\s*([\w-]+)/.exec(body)?.[1];
  if (!name) throw new Error(`no animation name in "${body}"`);
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const start = text.indexOf(`@keyframes ${name}`);
  if (start < 0) throw new Error(`no @keyframes ${name}`);
  const open = text.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === '{') depth += 1;
    if (text[i] === '}') depth -= 1;
    if (depth === 0) return text.slice(open, i + 1);
  }
  throw new Error(`unclosed @keyframes ${name}`);
}

describe('list motion uses the tokens', () => {
  const css = read('list-motion.css');

  it('fades a new row in and lifts it 4 px, on the base time', () => {
    const body = bodyFor(css, '::view-transition-new(.rp-row-in)');
    expect(body).toMatch(/animation:\s*[\w-]+\s+var\(--rp-dur-base\)\s+var\(--rp-ease-out\)/);
    const frames = keyframes(css, body);
    expect(frames).toMatch(/opacity:\s*0/);
    expect(frames).toMatch(/translate:\s*0\s+4px/);
    expect(bodyFor(css, '::view-transition-group(.rp-row-in)')).toMatch(
      /animation-duration:\s*var\(--rp-dur-base\)/,
    );
  });

  it('fades a removed row out in place, on the base time', () => {
    const body = bodyFor(css, '::view-transition-old(.rp-row-out)');
    expect(body).toMatch(/animation:\s*[\w-]+\s+var\(--rp-dur-base\)\s+var\(--rp-ease-in\)/);
    const frames = keyframes(css, body);
    expect(frames).toMatch(/opacity:\s*0/);
    expect(frames).not.toMatch(/translate|transform/);
    expect(bodyFor(css, '::view-transition-group(.rp-row-out)')).toMatch(
      /animation-duration:\s*var\(--rp-dur-base\)/,
    );
  });

  it('eases the list box on the base time', () => {
    const group = bodyFor(css, '::view-transition-group(.rp-list)');
    expect(group).toMatch(/animation-duration:\s*var\(--rp-dur-base\)/);
    expect(group).toMatch(/animation-timing-function:\s*var\(--rp-ease-out\)/);
  });

  it('cross-fades a filtered list as one on the page time', () => {
    const out = bodyFor(css, '::view-transition-old(.rp-swap-out)');
    const into = bodyFor(css, '::view-transition-new(.rp-swap-in)');
    expect(out).toMatch(/animation:\s*[\w-]+\s+var\(--rp-dur-page\)\s+var\(--rp-ease-in\)/);
    expect(into).toMatch(/animation:\s*[\w-]+\s+var\(--rp-dur-page\)\s+var\(--rp-ease-out\)/);
    expect(keyframes(css, out)).toMatch(/opacity:\s*0/);
    expect(keyframes(css, into)).toMatch(/opacity:\s*0/);
    for (const name of ['rp-swap-out', 'rp-swap-in']) {
      expect(bodyFor(css, `::view-transition-group(.${name})`), name).toMatch(
        /animation-duration:\s*var\(--rp-dur-page\)/,
      );
    }
  });

  it('eases an open box to its new size and cross-fades it, on the page time', () => {
    const group = bodyFor(css, '::view-transition-group(.rp-open)');
    expect(group).toMatch(/animation-duration:\s*var\(--rp-dur-page\)/);
    expect(group).toMatch(/animation-timing-function:\s*var\(--rp-ease-(?:out|in)\)/);
    for (const side of ['old', 'new']) {
      const body = bodyFor(css, `::view-transition-${side}(.rp-open)`);
      expect(body, side).toMatch(/animation-duration:\s*var\(--rp-dur-page\)/);
      expect(body, side).toMatch(/animation-timing-function:\s*var\(--rp-ease-(?:out|in)\)/);
    }
  });

  it('writes no literal time, no infinite loop and no slide, and is loaded by ListMotion', () => {
    const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
    // Every animation time and curve is a token.
    for (const match of text.matchAll(/animation[\w-]*:\s*([^;}]+)/g)) {
      const value = (match[1] ?? '').replace(/var\(--rp-(?:dur|ease)-[a-z]+\)/g, '');
      expect(value, match[0]).not.toMatch(/\d+m?s\b|cubic-bezier|ease|linear/);
    }
    expect(text).not.toMatch(/infinite/);
    // The only movement is the 4 px rise.
    expect([...text.matchAll(/translate:\s*([^;}]+)/g)].map((m) => m[1]?.trim())).toEqual([
      '0 4px',
    ]);
    expect(read('ListMotion.tsx')).toMatch(/import\s+'\.\/list-motion\.css'/);
  });
});
