import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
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

    // The page fades through the class the stylesheet styles.
    expect(seen.props.at(-1)).toMatchObject({ default: 'rp-page' });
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

/** A page with a link that changes only the search and one that changes the path. */
function TestPage({ name }: { name: string }) {
  const { search } = useLocation();
  return (
    <section>
      <h1>
        {name}
        {search}
      </h1>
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

  it('fades a path change, and swaps a search-only change at once', async () => {
    const user = userEvent.setup();
    await renderShellAt('/one');

    await user.click(screen.getByRole('link', { name: 'Other page' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'two' })).toBeInTheDocument();
    expect(seen.props.at(-1)).toMatchObject({ default: 'rp-page' });

    await user.click(screen.getByRole('link', { name: 'Same page, other tab' }));
    expect(
      await screen.findByRole('heading', { level: 1, name: 'two?tab=two' }),
    ).toBeInTheDocument();
    expect(seen.props.at(-1)).toMatchObject({ default: 'none' });

    // And a path change after it fades again.
    await user.click(screen.getByRole('link', { name: 'Other page' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'one' })).toBeInTheDocument();
    expect(seen.props.at(-1)).toMatchObject({ default: 'rp-page' });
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
