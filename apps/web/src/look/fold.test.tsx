import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { FOLD_WORDS, FoldSection, FoldSheet } from './FoldSheet';
import { useRememberedOpen } from './remembered';
import { NUMBER_TEXT_PX, TEXT_SIZES_PX } from './tokens';

const LOOK_DIR = dirname(fileURLToPath(import.meta.url));
const KEY = 'rampart.plainWords';
const DRAFT = 'DRAFT — NOT YET REVIEWED';

/** The fold as F1 uses it: its open state remembered under `storageKey`. */
function RememberedFold({ storageKey = KEY, status }: { storageKey?: string; status?: ReactNode }) {
  const [open, setOpen] = useRememberedOpen(storageKey);
  return (
    <FoldSheet title="Plain words" status={status} open={open} onToggle={setOpen}>
      <FoldSection number="01" label="WHAT IT ASKS">
        <p>Only approved people get in.</p>
      </FoldSection>
      <p>Plain-words guidance.</p>
    </FoldSheet>
  );
}

function head(name = 'Plain words') {
  return screen.getByRole('button', { name });
}

/** The body the head's button controls. */
function bodyOf(button: HTMLElement): HTMLElement {
  const id = button.getAttribute('aria-controls') ?? '';
  expect(id).not.toBe('');
  const body = document.getElementById(id);
  expect(body).not.toBeNull();
  return body as HTMLElement;
}

function expectOpen(open: boolean) {
  const button = head();
  expect(button).toHaveAttribute('aria-expanded', String(open));
  const body = bodyOf(button);
  if (open) {
    expect(body).not.toHaveAttribute('hidden');
    expect(body).toBeVisible();
  } else {
    // Closed, the body stays in the DOM, hidden.
    expect(body).toBeInTheDocument();
    expect(body).toHaveAttribute('hidden');
    expect(body).not.toBeVisible();
  }
}

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe('the fold', () => {
  it('opens and closes by mouse and keyboard', async () => {
    const user = userEvent.setup();
    const { container } = render(<RememberedFold />);
    expectOpen(false);
    expect(head()).toHaveAttribute('type', 'button');
    expect(container.querySelector('details, summary')).toBeNull();

    await user.click(head());
    expectOpen(true);
    await user.click(head());
    expectOpen(false);

    head().focus();
    await user.keyboard('{Enter}');
    expectOpen(true);
    await user.keyboard('{Enter}');
    expectOpen(false);

    await user.keyboard(' ');
    expectOpen(true);
    await user.keyboard(' ');
    expectOpen(false);
  });

  it('is controlled: a press asks for the other state and shows only what it is given', async () => {
    const user = userEvent.setup();
    const onToggle = vi.fn();
    const sheet = (open: boolean) => (
      <FoldSheet title="Plain words" open={open} onToggle={onToggle}>
        <p>Body</p>
      </FoldSheet>
    );
    const { rerender } = render(sheet(false));
    await user.click(head());
    expect(onToggle).toHaveBeenLastCalledWith(true);
    // Nothing changed the prop, so it stays closed.
    expectOpen(false);

    rerender(sheet(true));
    expectOpen(true);
    await user.click(head());
    expect(onToggle).toHaveBeenLastCalledWith(false);
    expect(onToggle).toHaveBeenCalledTimes(2);
  });

  it('head shows title, word and status', async () => {
    const user = userEvent.setup();
    expect(FOLD_WORDS).toEqual({ open: 'OPEN ▾', close: 'CLOSE ▴' });
    render(<RememberedFold status={<span>{DRAFT}</span>} />);

    // The accessible name is the title alone: the word is hidden from it, the status sits outside.
    const button = head();
    expect(button).toHaveAccessibleName('Plain words');
    const word = within(button).getByText(FOLD_WORDS.open);
    expect(word).toHaveAttribute('aria-hidden', 'true');
    expect(within(button).queryByText(FOLD_WORDS.close)).toBeNull();

    const status = screen.getByText(DRAFT);
    expect(status).toBeVisible();
    expect(button).not.toContainElement(status);
    expect(bodyOf(button)).not.toContainElement(status);

    await user.click(button);
    expect(within(button).getByText(FOLD_WORDS.close)).toHaveAttribute('aria-hidden', 'true');
    expect(within(button).queryByText(FOLD_WORDS.open)).toBeNull();
    expect(screen.getByText(DRAFT)).toBeVisible();
  });

  it('has no status slot without a status, and gives each fold its own body', () => {
    const { container } = render(
      <>
        <FoldSheet title="Plain words" open={false} onToggle={() => undefined}>
          <p>One</p>
        </FoldSheet>
        <FoldSheet title="More words" open={false} onToggle={() => undefined}>
          <p>Two</p>
        </FoldSheet>
      </>,
    );
    expect(container.querySelector('[data-part="status"]')).toBeNull();
    const one = bodyOf(head('Plain words'));
    const two = bodyOf(head('More words'));
    expect(one).not.toBe(two);
    expect(one).toHaveTextContent('One');
    expect(two).toHaveTextContent('Two');
  });

  it('numbered sections', () => {
    render(
      <FoldSheet title="Plain words" open onToggle={() => undefined}>
        <FoldSection number="01" label="WHAT IT ASKS">
          <p>Only approved people get in.</p>
        </FoldSection>
        <FoldSection number="04" label="COMMON MISTAKES">
          <ul>
            <li>Shared logins</li>
          </ul>
        </FoldSection>
      </FoldSheet>,
    );
    // The head is the fold's heading (h3, under the requirement's h2); sections sit under it.
    expect(screen.getByRole('heading', { level: 3 })).toHaveTextContent(/^Plain words/);
    const headings = screen.getAllByRole('heading', { level: 4 });
    expect(headings.map((h) => h.textContent)).toEqual(['01 WHAT IT ASKS', '04 COMMON MISTAKES']);
    const first = screen.getByRole('heading', { name: '01 WHAT IT ASKS' });
    expect(within(first).getByText('01')).toHaveAttribute('data-part', 'number');
    expect(within(first).getByText('WHAT IT ASKS')).toHaveAttribute('data-part', 'label');
    // Each section holds its own content under its heading.
    const section = first.closest('section');
    expect(section).not.toBeNull();
    expect(section).toHaveTextContent('Only approved people get in.');
    expect(section).not.toHaveTextContent('Shared logins');
    expect(screen.getByRole('listitem')).toHaveTextContent('Shared logins');
  });

  describe('remembered open state', () => {
    it('stored open opens; missing, closed and unknown values are closed', () => {
      const cases: [string | null, boolean][] = [
        ['open', true],
        [null, false],
        ['closed', false],
        ['OPEN', false],
        ['true', false],
        ['', false],
        [' open', false],
      ];
      for (const [stored, open] of cases) {
        window.localStorage.clear();
        if (stored !== null) window.localStorage.setItem(KEY, stored);
        const { unmount } = render(<RememberedFold />);
        expect(head(), String(stored)).toHaveAttribute('aria-expanded', String(open));
        unmount();
      }
    });

    it('writes open and closed, and the next fold to mount picks it up', async () => {
      const user = userEvent.setup();
      const first = render(<RememberedFold />);
      await user.click(head());
      expect(window.localStorage.getItem(KEY)).toBe('open');
      first.unmount();

      // One value for every requirement: the next fold opens.
      const second = render(<RememberedFold />);
      expectOpen(true);
      await user.click(head());
      expect(window.localStorage.getItem(KEY)).toBe('closed');
      second.unmount();

      // Another tab wrote it: the fold reads it when it next mounts.
      window.localStorage.setItem(KEY, 'open');
      render(<RememberedFold />);
      expectOpen(true);
    });

    it('reads again when the key changes', () => {
      window.localStorage.setItem('rampart.other', 'open');
      const { rerender } = render(<RememberedFold />);
      expectOpen(false);
      rerender(<RememberedFold storageKey="rampart.other" />);
      expectOpen(true);
      rerender(<RememberedFold />);
      expectOpen(false);
    });

    it('a throwing read is closed, and the fold still toggles', async () => {
      const user = userEvent.setup();
      window.localStorage.setItem(KEY, 'open');
      vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
        throw new DOMException('denied', 'SecurityError');
      });
      render(<RememberedFold />);
      expectOpen(false);
      await user.click(head());
      expectOpen(true);
    });

    it('a throwing write still toggles in memory and shows nothing', async () => {
      const user = userEvent.setup();
      const errors = vi.spyOn(console, 'error');
      // An error thrown in a click handler doesn't fail the click: it lands on window.
      const uncaught = vi.fn((event: ErrorEvent) => {
        event.preventDefault();
      });
      window.addEventListener('error', uncaught);
      onTestFinished(() => {
        window.removeEventListener('error', uncaught);
      });
      const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new DOMException('full', 'QuotaExceededError');
      });
      render(<RememberedFold />);
      await user.click(head());
      expectOpen(true);
      await user.click(head());
      expectOpen(false);
      expect(setItem).toHaveBeenCalledTimes(2);
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.queryByRole('status')).toBeNull();
      expect(errors).not.toHaveBeenCalled();
      expect(uncaught).not.toHaveBeenCalled();
    });
  });
});

// ---- the stylesheet ------------------------------------------------------------------------

interface CssRule {
  selector: string;
  decls: Map<string, string>;
}

/** Innermost rule blocks: a rule inside @media comes out with its own selector. */
function cssRules(css: string): CssRule[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
  return [...text.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => {
    const decls = new Map<string, string>();
    for (const part of (m[2] ?? '').split(';')) {
      const at = part.indexOf(':');
      if (at > 0) decls.set(part.slice(0, at).trim(), part.slice(at + 1).trim());
    }
    return { selector: (m[1] ?? '').trim(), decls };
  });
}

const foldCss = readFileSync(join(LOOK_DIR, 'FoldSheet.module.css'), 'utf8');
const tokensCss = readFileSync(join(LOOK_DIR, 'tokens.css'), 'utf8');

/** A size token's px: the TEXT_SIZES_PX scale, plus the fold's number size. */
const SIZE_PX: Record<string, number> = { ...TEXT_SIZES_PX, number: NUMBER_TEXT_PX };

/** `var(--rp-control-min)` or a px length, as px. */
function lengthPx(value: string | undefined): number {
  if (value === 'var(--rp-control-min)') {
    return Number(/--rp-control-min:\s*(\d+)px;/.exec(tokensCss)?.[1] ?? Number.NaN);
  }
  return Number(/^(\d+(?:\.\d+)?)px$/.exec(value ?? '')?.[1] ?? Number.NaN);
}

describe('the fold stylesheet', () => {
  const rules = cssRules(foldCss);
  const rule = (selector: string) => rules.find((r) => r.selector === selector)?.decls;

  it('sizes', () => {
    const sizes = rules.flatMap((r) =>
      r.decls.has('font-size') ? [[r.selector, r.decls.get('font-size') ?? '']] : [],
    );
    expect(sizes.length).toBeGreaterThan(0);
    for (const [selector, size] of sizes) {
      const token = /^var\(--rp-text-([a-z0-9-]+)\)$/.exec(size ?? '')?.[1];
      expect(token, `${selector ?? ''}: ${size ?? ''}`).toBeDefined();
      expect(SIZE_PX[token ?? ''], `${selector ?? ''}: ${size ?? ''}`).toBeGreaterThanOrEqual(16);
    }
    expect(foldCss).not.toMatch(/(?:^|[\s;{])font\s*:/);
    // The numbers are Space Mono 700 at 22 px; the labels Space Mono caps at 16 px.
    expect(rule('.number')?.get('font-size')).toBe('var(--rp-text-number)');
    expect(rule('.number')?.get('font-family')).toBe('var(--rp-font-mono)');
    expect(rule('.number')?.get('font-weight')).toBe('700');
    expect(rule('.label')?.get('font-size')).toBe('var(--rp-text-mono)');
    expect(rule('.label')?.get('font-family')).toBe('var(--rp-font-mono)');
    expect(rule('.label')?.get('text-transform')).toBe('uppercase');
    // The head row and its button are each at least 44 px high.
    expect(lengthPx(rule('.head')?.get('min-height'))).toBeGreaterThanOrEqual(44);
    expect(lengthPx(rule('.toggle')?.get('min-height'))).toBeGreaterThanOrEqual(44);
  });

  it('opens at once: no animation or transition', () => {
    expect(foldCss).not.toMatch(/\b(?:animation|transition)(?:-[a-z-]+)?\s*:/);
    expect(foldCss).not.toMatch(/@keyframes/);
  });

  it('keeps the closed body hidden, one column under 768 px and 2 × 2 from 768 px', () => {
    expect(rule('.body[hidden]')?.get('display')).toBe('none');
    const base = rule('.body');
    expect(base?.get('display')).toBe('grid');
    expect(base?.get('grid-template-columns') ?? 'none').not.toMatch(/repeat\(2|1fr 1fr/);

    const media = /@media\s*\(\s*min-width:\s*768px\s*\)\s*\{([\s\S]*?\})\s*\}/.exec(foldCss);
    expect(media, 'a min-width: 768px block').not.toBeNull();
    const wide = cssRules(media?.[1] ?? '').find((r) => r.selector === '.body')?.decls;
    expect(wide?.get('grid-template-columns')).toBe('repeat(2, minmax(0, 1fr))');
    // Anything in the body that isn't a section (the note) spans the whole row.
    expect(rule('.body > :not(.section)')?.get('grid-column')).toBe('1 / -1');
  });
});
