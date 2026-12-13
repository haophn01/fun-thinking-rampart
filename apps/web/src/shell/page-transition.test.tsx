import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { startTransition, useState, type ReactNode } from 'react';
import { Link, MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthedApp } from '../App';
import { SessionProvider } from '../auth/session';
import { Shell } from './Shell';

/*
 * The page change (plan ux-motion): the shell's outlet sits in one persistent React
 * <ViewTransition>, so a navigation cross-fades the page while the masthead stays still.
 * jsdom has no view transitions, so React's component is swapped for a marker that records
 * where it renders and what it was given; everything else is the real app.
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

const ADMIN = { id: 'u-1', email: 'ada@example.com', displayName: 'Ada', role: 'admin' };

beforeEach(() => {
  seen.props.length = 0;
  const answers: Record<string, unknown> = {
    '/api/session': { setupRequired: false, user: ADMIN, csrfToken: 'csrf-1' },
    '/api/ops/status': {
      answer: { kind: 'ok' },
      checks: [{ id: 'running', state: 'go', line: 'Rampart is running', details: [] }],
      details: ['Version 1.0.0'],
    },
    '/api/ops/trust': { available: false, reason: 'not_installed' },
  };
  vi.stubGlobal(
    'fetch',
    vi.fn((path: string) =>
      Promise.resolve(
        new Response(
          JSON.stringify(
            answers[path] ??
              (path === '/api/ops/wizard'
                ? { required: false, steps: [], finishedAt: null }
                : { status: 'ok', db: 'ok' }),
          ),
        ),
      ),
    ),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function renderAt(path: string) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <AuthedApp />
    </MemoryRouter>,
  );
  await screen.findByRole('navigation', { name: 'Primary' });
}

describe('the page change', () => {
  it('renders the outlet inside one ViewTransition, with the masthead outside it', async () => {
    await renderAt('/about');
    const transitions = screen.getAllByTestId('view-transition');
    expect(transitions).toHaveLength(1);
    const [page] = transitions;
    if (!page) throw new Error('no ViewTransition');

    // The page is inside it, directly in <main>: no extra box between main and the page.
    expect(within(page).getByRole('heading', { level: 1 })).toBeInTheDocument();
    expect(page.parentElement).toBe(screen.getByRole('main'));
    // The masthead, its nav and the footer are not.
    expect(page).not.toContainElement(screen.getByRole('banner'));
    expect(page).not.toContainElement(screen.getByRole('navigation', { name: 'Primary' }));
    expect(page).not.toContainElement(screen.getByRole('contentinfo'));

    // The page first appears through the class the stylesheet styles, then settles to none.
    expect(seen.props.map((p) => p.default)).toContain('rp-page');
    await waitFor(() => {
      expect(seen.props.at(-1)).toMatchObject({ default: 'none' });
    });
  });

  it('keeps the same ViewTransition across a navigation, so the change animates', async () => {
    const user = userEvent.setup();
    await renderAt('/about');
    const before = screen.getByTestId('view-transition');
    const nav = screen.getByRole('navigation', { name: 'Primary' });
    await user.click(within(nav).getByRole('link', { name: 'Status' }));
    expect(await screen.findByRole('heading', { level: 1, name: /Status|ALL OK/ })).toBeVisible();
    const after = screen.getAllByTestId('view-transition');
    expect(after).toHaveLength(1);
    expect(after[0]).toBe(before);
    expect(after[0]).toContainElement(screen.getByRole('heading', { level: 1 }));
  });
});

/**
 * A page with a link that changes only the search, one that changes the path, and a button
 * that updates the page inside a transition (as adding a row or saving does).
 */
function TestPage({ name }: { name: string }) {
  const { search } = useLocation();
  const [count, setCount] = useState(0);
  return (
    <section>
      <h1>
        {name}
        {search}
      </h1>
      <p>Count {count}</p>
      <button
        type="button"
        onClick={() => {
          startTransition(() => {
            setCount((c) => c + 1);
          });
        }}
      >
        Add one
      </button>
      <Link to={`/${name}?tab=two`}>Same page, other tab</Link>
      <Link to={name === 'one' ? '/two' : '/one'}>Other page</Link>
    </section>
  );
}

describe('which navigations fade', () => {
  async function renderShellAt(path: string) {
    render(
      <MemoryRouter initialEntries={[path]}>
        <SessionProvider>
          <Routes>
            <Route element={<Shell />}>
              <Route path="/one" element={<TestPage name="one" />} />
              <Route path="/two" element={<TestPage name="two" />} />
            </Route>
          </Routes>
        </SessionProvider>
      </MemoryRouter>,
    );
    await screen.findByRole('heading', { level: 1, name: 'one' });
  }

  /** The page boundary's class on each render since `from`. */
  const classesSince = (from: number) => seen.props.slice(from).map((p) => p.default);

  it('the page fades only when the path changes', async () => {
    const user = userEvent.setup();
    await renderShellAt('/one');
    // Once the first page is up, the boundary is back to still.
    await waitFor(() => {
      expect(seen.props.at(-1)).toMatchObject({ default: 'none' });
    });

    // A path change: the render that changes the path is `rp-page`, then it settles to none.
    let from = seen.props.length;
    await user.click(screen.getByRole('link', { name: 'Other page' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'two' })).toBeInTheDocument();
    expect(classesSince(from)).toContain('rp-page');
    await waitFor(() => {
      expect(seen.props.at(-1)).toMatchObject({ default: 'none' });
    });

    // A later update inside a transition on the same page (a row added, a save): still none.
    from = seen.props.length;
    await user.click(screen.getByRole('button', { name: 'Add one' }));
    expect(await screen.findByText('Count 1')).toBeInTheDocument();
    expect(classesSince(from)).not.toContain('rp-page');
    expect(seen.props.at(-1)).toMatchObject({ default: 'none' });

    // A search-only change (an SSP tab, an Assessment requirement): none on every render.
    from = seen.props.length;
    await user.click(screen.getByRole('link', { name: 'Same page, other tab' }));
    expect(
      await screen.findByRole('heading', { level: 1, name: 'two?tab=two' }),
    ).toBeInTheDocument();
    expect(classesSince(from)).not.toContain('rp-page');
    expect(seen.props.at(-1)).toMatchObject({ default: 'none' });

    // And a path change after it fades again.
    from = seen.props.length;
    await user.click(screen.getByRole('link', { name: 'Other page' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'one' })).toBeInTheDocument();
    expect(classesSince(from)).toContain('rp-page');
    await waitFor(() => {
      expect(seen.props.at(-1)).toMatchObject({ default: 'none' });
    });
    expect(screen.getAllByTestId('view-transition')).toHaveLength(1);
  });
});

// ---- the stylesheets and sources ------------------------------------------------------------

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (file: string) => readFileSync(join(SRC, file), 'utf8');

function sourceFiles(dir = SRC): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...sourceFiles(path));
    else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name))
      files.push(relative(SRC, path).split(sep).join('/'));
  }
  return files.sort();
}

/** `selector { body }` rules of a stylesheet, outside any at-rule's own braces. */
function rules(css: string): { selector: string; body: string }[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
  return [...text.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({
    selector: (match[1] ?? '').trim(),
    body: match[2] ?? '',
  }));
}

describe('the page change, in CSS and in the router', () => {
  it('fades the old page out and the new one in on the page tokens', () => {
    const css = rules(read('shell/page-transition.css'));
    const rule = (pseudo: string) =>
      css.filter((r) => r.selector.includes(`::view-transition-${pseudo}(.rp-page)`));
    for (const pseudo of ['old', 'new']) {
      const body = rule(pseudo)
        .map((r) => r.body)
        .join(';');
      expect(body, pseudo).toMatch(/animation[^;]*var\(--rp-dur-page\)/);
    }
    expect(
      rule('old')
        .map((r) => r.body)
        .join(';'),
    ).toMatch(/var\(--rp-ease-in\)/);
    expect(
      rule('new')
        .map((r) => r.body)
        .join(';'),
    ).toMatch(/var\(--rp-ease-out\)/);
    expect(rule('group').length).toBeGreaterThan(0);
    // The page rises 4 px as it fades in.
    expect(read('shell/page-transition.css')).toMatch(/translate:\s*0\s+4px/);
    // Shell.tsx loads it.
    expect(read('shell/Shell.tsx')).toMatch(/import\s+'\.\/page-transition\.css'/);
  });

  it('cross-fades rp-tab and glides the shared names on the page tokens', () => {
    const css = rules(read('shell/page-transition.css'));
    const body = (selector: string) =>
      css
        .filter((r) =>
          r.selector
            .split(',')
            .map((part) => part.trim())
            .includes(selector),
        )
        .map((r) => r.body)
        .join(';');
    // The content cross-fades as one: the old fades out, the new fades in, on the page time.
    expect(body('::view-transition-old(.rp-tab)')).toMatch(
      /animation[^;]*var\(--rp-dur-page\)[^;]*var\(--rp-ease-in\)/,
    );
    expect(body('::view-transition-new(.rp-tab)')).toMatch(
      /animation[^;]*var\(--rp-dur-page\)[^;]*var\(--rp-ease-out\)/,
    );
    // A shared element glides between positions on the page time.
    for (const name of ['.rp-ssp-tab', '.rp-family']) {
      expect(body(`::view-transition-group(${name})`), name).toMatch(
        /animation-duration:\s*var\(--rp-dur-page\)/,
      );
      expect(body(`::view-transition-group(${name})`), name).toMatch(
        /animation-timing-function:\s*var\(--rp-ease-out\)/,
      );
    }
  });

  it('keeps the masthead and the nav still, under names of their own', () => {
    expect(read('shell/Masthead.module.css')).toMatch(/view-transition-name:\s*rp-masthead/);
    expect(read('shell/NavMenu.module.css')).toMatch(/view-transition-name:\s*rp-nav/);
    const css = rules(read('shell/page-transition.css'));
    for (const name of ['rp-masthead', 'rp-nav', 'root']) {
      for (const pseudo of ['group', 'old', 'new']) {
        const hit = css.find(
          (r) =>
            r.selector.includes(`::view-transition-${pseudo}(${name})`) &&
            /animation:\s*none/.test(r.body),
        );
        expect(hit, `::view-transition-${pseudo}(${name}) has no animation`).toBeDefined();
      }
    }
  });

  it('uses no deprecated viewTransition prop and leaves React transitions on in the router', () => {
    const files = sourceFiles();
    expect(files).toContain('shell/NavMenu.tsx');
    const offenders = files.filter((file) => /\bviewTransition\b/.test(read(file)));
    expect(offenders).toEqual([]);
    const off = files.filter((file) => /useTransitions\s*=\s*\{\s*false\s*\}/.test(read(file)));
    expect(off).toEqual([]);
  });
});

/** The body of the `@media (prefers-reduced-motion: reduce)` block, braces matched. */
function reducedMotionBlock(css: string): string {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const at = text.search(/@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)\s*\{/);
  if (at < 0) return '';
  const open = text.indexOf('{', at);
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === '{') depth += 1;
    else if (text[i] === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(open + 1, i);
    }
  }
  return '';
}

describe('reduced motion', () => {
  it('reduced motion stops every view transition', () => {
    const file = read('shell/page-transition.css');
    const block = reducedMotionBlock(file);
    for (const pseudo of ['group', 'image-pair', 'old', 'new']) {
      const hit = rules(block).find(
        (r) =>
          r.selector
            .split(',')
            .map((part) => part.trim())
            .includes(`::view-transition-${pseudo}(*)`) &&
          // `(*)` is less specific than `(.rp-tab)`: only !important beats every class rule.
          /animation:\s*none\s*!important/.test(r.body),
      );
      expect(hit, `::view-transition-${pseudo}(*) has no animation`).toBeDefined();
    }
    // Every time is a token: the file writes no literal time anywhere.
    const code = file.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(code).not.toMatch(/(?<![\w.-])(?:\d+\.?\d*|\.\d+)m?s(?![\w-])/i);
  });
});

describe('the page title stays put on a page change', () => {
  it('every page heading is the one PageTitle, named apart from the page', () => {
    expect(read('look/PageTitle.module.css')).toMatch(/view-transition-name:\s*rp-page-title/);
    expect(read('look/PageTitle.tsx')).toMatch(/<h1 className=\{styles\.title\}>/);
    const pagesDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'pages');
    const files = (readdirSync(pagesDir, { recursive: true }) as string[]).filter(
      (f) => f.endsWith('.tsx') && !f.includes('.test.'),
    );
    for (const f of files) {
      expect(readFileSync(join(pagesDir, f), 'utf8'), f).not.toMatch(/<h1[\s>]/);
    }
  });

  it('does not fade or slide the title, and never shows the old one under the new', () => {
    const css = rules(read('shell/page-transition.css'));
    const has = (selector: string, decl: RegExp) =>
      css.some(
        (r) =>
          r.selector
            .split(',')
            .map((part) => part.trim())
            .includes(selector) && decl.test(r.body),
      );
    expect(has('::view-transition-group(rp-page-title)', /animation:\s*none/)).toBe(true);
    expect(has('::view-transition-new(rp-page-title)', /animation:\s*none/)).toBe(true);
    expect(has('::view-transition-old(rp-page-title)', /display:\s*none/)).toBe(true);
  });

  it('fades the page through (old out, then new in) at its own size, never stretched', () => {
    const file = read('shell/page-transition.css');
    expect(file).toMatch(/@keyframes rp-page-out\s*\{\s*40%,\s*to\s*\{\s*opacity:\s*0;/);
    expect(file).toMatch(/@keyframes rp-page-in\s*\{\s*from,\s*40%\s*\{\s*opacity:\s*0;/);
    const css = rules(file);
    const sized = css.find(
      (r) =>
        r.selector.includes('::view-transition-old(.rp-page)') &&
        /inline-size:\s*auto/.test(r.body),
    );
    expect(sized?.body).toMatch(/block-size:\s*auto/);
    expect(read('look/base.css')).toMatch(/scrollbar-gutter:\s*stable/);
  });
});

describe('the next page is read before it is shown', () => {
  it("a nav link under the pointer starts its page's reads, before the click", async () => {
    await renderAt('/status');
    const fetchMock = vi.mocked(fetch);
    const asked = (path: string) => fetchMock.mock.calls.some(([p]) => p === path);
    expect(asked('/api/poam')).toBe(false);
    const link = within(screen.getByRole('navigation', { name: 'Primary' })).getByRole('link', {
      name: 'POA&M',
    });
    await userEvent.setup().hover(link);
    expect(asked('/api/poam')).toBe(true);
    expect(asked('/api/users')).toBe(true);
  });
});
