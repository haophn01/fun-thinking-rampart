import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadCatalog } from '@rampart/catalog';
import { render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { Morph, morphName } from './Morph';

/*
 * The row-to-title morph (sprint morph, M1). jsdom has no view transitions, so React's
 * <ViewTransition> is swapped for a marker that writes the props it was given on a span.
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

/** A CSS <custom-ident> as view-transition-name takes it: ASCII letters, digits, - and _. */
const IDENT = /^-?[A-Za-z_][A-Za-z0-9_-]*$/;

describe('morph names are valid and distinct', () => {
  const ids = loadCatalog().requirements.map((r) => r.id);

  it('gives every catalog requirement id a valid, distinct name under rp-morph-req-', () => {
    expect(ids.length).toBe(110);
    const names = ids.map((id) => morphName('req', id));
    for (const name of names) {
      expect(name, name).toMatch(IDENT);
      expect(name.startsWith('rp-morph-req-'), name).toBe(true);
      expect(['none', 'auto', 'match-element']).not.toContain(name);
    }
    expect(new Set(names).size).toBe(ids.length);
  });

  it('writes each character outside [A-Za-z0-9-] as _ + its hex code + _', () => {
    expect(morphName('req', 'AC.L2-3.1.1')).toBe('rp-morph-req-AC_2e_L2-3_2e_1_2e_1');
    expect(morphName('req', 'a b')).toBe('rp-morph-req-a_20_b');
    // An underscore is itself written out, so no two ids can meet on one name.
    expect(morphName('req', 'a_2e_')).toBe('rp-morph-req-a_5f_2e_5f_');
    expect(morphName('req', 'a_2e_')).not.toBe(morphName('req', 'a.'));
    expect(morphName('req', 'é')).toBe('rp-morph-req-_e9_');
    expect(morphName('req', '😀')).toBe('rp-morph-req-_1f600_');
    expect(morphName('req', '')).toBe('rp-morph-req-');
    // A long id stays one valid name.
    const long = 'X.'.repeat(200);
    expect(morphName('req', long)).toMatch(IDENT);
  });
});

describe('a morph boundary only when named', () => {
  it('wraps the child in a ViewTransition with the name, share rp-morph and default none', () => {
    render(
      <Morph name="rp-morph-req-AC">
        <span>AC</span>
      </Morph>,
    );
    const boundary = screen.getByTestId('view-transition');
    expect(boundary).toHaveAttribute('data-name', 'rp-morph-req-AC');
    expect(boundary).toHaveAttribute('data-share', 'rp-morph');
    expect(boundary).toHaveAttribute('data-default', 'none');
    expect(boundary).not.toHaveAttribute('data-enter');
    expect(boundary).not.toHaveAttribute('data-exit');
    expect(boundary).not.toHaveAttribute('data-update');
    expect(boundary).toContainElement(screen.getByText('AC'));
  });

  it('renders only the children when the name is null', () => {
    const { container } = render(
      <Morph name={null}>
        <span>AC</span>
      </Morph>,
    );
    expect(screen.queryByTestId('view-transition')).toBeNull();
    expect(container.innerHTML).toBe('<span>AC</span>');
  });
});

// ---- the stylesheet ----------------------------------------------------------------------------

const LOOK = dirname(fileURLToPath(import.meta.url));
const read = (file: string) => readFileSync(join(LOOK, file), 'utf8');
const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');

/** The bodies of every rule whose selector list names `pseudo`, joined. */
function bodyFor(css: string, pseudo: string): string {
  return [...strip(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter((m) => (m[1] ?? '').split(',').some((s) => s.trim() === pseudo))
    .map((m) => m[2] ?? '')
    .join(';');
}

describe('the morph uses the tokens', () => {
  const css = read('morph.css');

  it('glides the group on the page time and an out curve', () => {
    const group = bodyFor(css, '::view-transition-group(.rp-morph)');
    expect(group).toMatch(/animation-duration:\s*var\(--rp-dur-page\)/);
    expect(group).toMatch(/animation-timing-function:\s*var\(--rp-ease-out\)/);
  });

  it('cross-fades the old and new snapshots on the page time and a token curve', () => {
    for (const side of ['old', 'new']) {
      const body = bodyFor(css, `::view-transition-${side}(.rp-morph)`);
      expect(body, side).toMatch(
        /animation:\s*[\w-]+\s+var\(--rp-dur-page\)\s+var\(--rp-ease-\w+\)/,
      );
      const name = /animation:\s*([\w-]+)/.exec(body)?.[1] ?? '';
      expect(strip(css), name).toMatch(
        new RegExp(`@keyframes ${name}\\s*\\{[^}]*\\{[^}]*opacity:\\s*0`),
      );
    }
  });

  it('writes no literal time, curve or loop, and is loaded by Morph.tsx', () => {
    const text = strip(css);
    for (const match of text.matchAll(/animation[\w-]*:\s*([^;}]+)/g)) {
      const value = (match[1] ?? '').replace(/var\(--rp-(?:dur|ease)-[a-z]+\)/g, '');
      expect(value, match[0]).not.toMatch(/\d+m?s\b|cubic-bezier|ease|linear/);
    }
    expect(text).not.toMatch(/infinite/);
    expect(text).not.toMatch(/translate|transform/);
    expect(read('Morph.tsx')).toMatch(/import\s+'\.\/morph\.css'/);
    expect(read('index.ts')).not.toMatch(/Morph/);
  });
});
