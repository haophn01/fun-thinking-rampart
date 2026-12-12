import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/*
 * Motion lives only in tokens (plan ux-motion): every `transition` and `animation` in the web
 * app's stylesheets takes its time from `var(--rp-dur-*)`, so the reduced-motion block in
 * tokens.css stops every one of them at once.
 */

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..');

function cssFiles(dir = SRC): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...cssFiles(path));
    else if (entry.name.endsWith('.css')) files.push(relative(SRC, path).split(sep).join('/'));
  }
  return files.sort();
}

// A transition or animation property (the shorthand or a longhand), then its value.
const MOTION_PROPERTY = /(?<![\w-])((?:transition|animation)(?:-[a-z-]+)?)\s*:\s*([^;}]+)/gi;
// A time written out: 150ms, .2s, 0s, 1.5S.
const LITERAL_TIME = /(?<![\w.-])(?:\d+\.?\d*|\.\d+)m?s(?![\w-])/i;

/** Each `transition`/`animation` declaration that writes a time instead of using a token. */
function literalTimes(css: string): string[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const found: string[] = [];
  for (const match of text.matchAll(MOTION_PROPERTY)) {
    const value = (match[2] ?? '').replace(/var\([^)]*\)/g, '');
    if (LITERAL_TIME.test(value)) found.push(`${match[1] ?? ''}: ${(match[2] ?? '').trim()}`);
  }
  return found;
}

describe('motion only through tokens', () => {
  it('scans every stylesheet under src', () => {
    const files = cssFiles();
    for (const file of ['look/base.css', 'look/tokens.css', 'look/Button.module.css']) {
      expect(files, file).toContain(file);
    }
    expect(files.some((file) => file.startsWith('shell/'))).toBe(true);
  });

  it('catches a literal time in a transition or an animation', () => {
    expect(literalTimes('a { transition: color 150ms ease; }')).toHaveLength(1);
    expect(literalTimes('a { transition: color .2s; }')).toHaveLength(1);
    expect(literalTimes('a { transition-duration: 0s; }')).toHaveLength(1);
    expect(literalTimes('a { animation: fade 1.5S ease-out both; }')).toHaveLength(1);
    expect(literalTimes('a { animation-delay: 40ms; }')).toHaveLength(1);
    expect(
      literalTimes(
        'a { transition: color var(--rp-dur-fast) var(--rp-ease-out), translate 90ms; }',
      ),
    ).toHaveLength(1);

    expect(literalTimes('a { transition: color var(--rp-dur-fast) var(--rp-ease-out); }')).toEqual(
      [],
    );
    expect(literalTimes('a { animation: rp-rise var(--rp-dur-base) var(--rp-ease-out); }')).toEqual(
      [],
    );
    expect(literalTimes('a { transition: none; animation-name: rp-fill; }')).toEqual([]);
    // The tokens themselves are custom properties, not transitions.
    expect(literalTimes(':root { --rp-dur-fast: 120ms; --rp-dur-instant: 0ms; }')).toEqual([]);
    expect(literalTimes('/* transition: color 150ms */ a { color: inherit; }')).toEqual([]);
  });

  it('has no transition or animation with a literal time anywhere under src', () => {
    const offenders = cssFiles().flatMap((file) =>
      literalTimes(readFileSync(join(SRC, file), 'utf8')).map((hit) => `${file}: ${hit}`),
    );
    expect(offenders).toEqual([]);
  });
});
