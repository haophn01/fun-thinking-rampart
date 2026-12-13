import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Placeholder, PLACEHOLDER_DELAY_MS } from './Placeholder';

/*
 * The data placeholder (sprint responsive, direction B): the loading words are there at once for
 * a screen reader; grey row outlines appear only once a load has taken 0.2 s, so a fast answer
 * never flashes a skeleton. Time is faked, so every check lands on an exact millisecond.
 */

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

const outlines = (container: HTMLElement) => [
  ...container.querySelectorAll<HTMLElement>('[data-outline]'),
];

function advance(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

describe('outlines only after 0.2 s', () => {
  it('shows only the status line, in a busy wrapper, until 200 ms; then three hidden outlines', () => {
    expect(PLACEHOLDER_DELAY_MS).toBe(200);
    const { container } = render(<Placeholder label="Loading the roles…" />);

    const status = screen.getByRole('status');
    expect(status.tagName).toBe('P');
    expect(status).toHaveTextContent('Loading the roles…');
    const wrapper = status.parentElement;
    if (!wrapper) throw new Error('no wrapper');
    expect(wrapper).toHaveAttribute('aria-busy', 'true');
    expect(wrapper).toBe(container.firstElementChild);
    expect(outlines(container)).toHaveLength(0);

    advance(PLACEHOLDER_DELAY_MS - 1);
    expect(outlines(container)).toHaveLength(0);
    expect(wrapper.children).toHaveLength(1);

    advance(1);
    const rows = outlines(container);
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(row).toHaveAttribute('aria-hidden', 'true');
      expect(row).toBeEmptyDOMElement();
      expect(wrapper).toContainElement(row);
    }
    // Widths repeat 100 / 70 / 85 %.
    expect(rows.map((row) => row.dataset.outline)).toEqual(['100', '70', '85']);
    // The words are still there, once, for a screen reader.
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(screen.getByText('Loading the roles…')).toBe(status);
  });

  it('draws as many outlines as asked, widths repeating', () => {
    const { container } = render(<Placeholder label="Loading…" rows={7} />);
    advance(PLACEHOLDER_DELAY_MS);
    expect(outlines(container).map((row) => row.dataset.outline)).toEqual([
      '100',
      '70',
      '85',
      '100',
      '70',
      '85',
      '100',
    ]);
  });
});

describe('placeholder edges', () => {
  it('unmounted at 199 ms draws nothing and leaves no timer', () => {
    const { container, unmount } = render(<Placeholder label="Loading…" />);
    expect(vi.getTimerCount()).toBe(1);
    advance(PLACEHOLDER_DELAY_MS - 1);
    expect(outlines(container)).toHaveLength(0);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
    advance(PLACEHOLDER_DELAY_MS);
    expect(container).toBeEmptyDOMElement();
  });

  it('clamps rows to 1–8', () => {
    const cases: [number, number][] = [
      [0, 1],
      [-4, 1],
      [1, 1],
      [8, 8],
      [12, 8],
      [2.7, 2],
      [Number.NaN, 3],
      [Number.POSITIVE_INFINITY, 3],
    ];
    for (const [asked, drawn] of cases) {
      const { container, unmount } = render(<Placeholder label="Loading…" rows={asked} />);
      advance(PLACEHOLDER_DELAY_MS);
      expect(outlines(container), `rows ${String(asked)}`).toHaveLength(drawn);
      unmount();
    }
  });

  it('times a remount (a retry) from zero again', () => {
    const first = render(<Placeholder label="Loading…" />);
    advance(PLACEHOLDER_DELAY_MS);
    expect(outlines(first.container)).toHaveLength(3);
    first.unmount();

    // The load failed, Retry was pressed: a new placeholder starts its own 0.2 s.
    const again = render(<Placeholder label="Loading…" />);
    expect(outlines(again.container)).toHaveLength(0);
    advance(PLACEHOLDER_DELAY_MS - 1);
    expect(outlines(again.container)).toHaveLength(0);
    advance(1);
    expect(outlines(again.container)).toHaveLength(3);
  });

  it('keeps its outlines while the label changes, and starts no second timer', () => {
    const { container, rerender } = render(<Placeholder label="Loading…" />);
    advance(PLACEHOLDER_DELAY_MS);
    rerender(<Placeholder label="Still loading…" />);
    expect(outlines(container)).toHaveLength(3);
    expect(screen.getByRole('status')).toHaveTextContent('Still loading…');
    expect(vi.getTimerCount()).toBe(0);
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

describe('no shimmer', () => {
  const source = read('Placeholder.module.css');
  const css = source.replace(/\/\*[\s\S]*?\*\//g, '');

  it('draws each outline as an empty box with a Graphite rule, one control tall', () => {
    const outline = rules(source).find((r) => /^\.outline$/.test(r.selector));
    if (!outline) throw new Error('no .outline rule');
    expect(outline.body).toMatch(
      /border:\s*var\(--rp-rule\)\s+solid\s+var\(--rp-graphite\)\s*;/,
    );
    expect(outline.body).toMatch(/(?<![\w-])height:\s*var\(--rp-control-min\)\s*;/);
    expect(outline.body).toMatch(/background:\s*none\s*;/);
    // Each width has its rule.
    for (const width of ['100', '70', '85']) {
      const rule = rules(source).find((r) => r.selector.includes(`data-outline='${width}'`));
      expect(rule?.body, width).toMatch(new RegExp(`width:\\s*${width}%`));
    }
  });

  it('has no gradient, no animation, no transition and nothing infinite, under any setting', () => {
    expect(css).not.toMatch(/gradient/i);
    expect(css).not.toMatch(/animation/i);
    expect(css).not.toMatch(/@keyframes/i);
    expect(css).not.toMatch(/transition/i);
    expect(css).not.toMatch(/infinite/i);
    // No media query that could switch a shimmer on for some users.
    expect(css).not.toMatch(/@media/i);
  });

  it('hides the status line visually, not from a screen reader', () => {
    const status = rules(source).find((r) => /^\.status$/.test(r.selector));
    if (!status) throw new Error('no .status rule');
    expect(status.body).toMatch(/clip-path:\s*inset\(50%\)/);
    expect(status.body).not.toMatch(/display:\s*none|visibility:\s*hidden/);
  });
});
