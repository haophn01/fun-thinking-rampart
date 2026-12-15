import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  COLORS,
  DURATIONS_MS,
  EASINGS,
  FONT_FAMILIES,
  NUMBER_TEXT_PX,
  SCRIM,
  TEXT_SIZES_PX,
} from './tokens';

const here = dirname(fileURLToPath(import.meta.url));
const tokensCss = readFileSync(join(here, 'tokens.css'), 'utf8');
const fontsTs = readFileSync(join(here, 'fonts.ts'), 'utf8');

/** Every `--rp-*` custom property declared in tokens.css, name → value. */
function cssCustomProperties(css: string): Map<string, string> {
  const props = new Map<string, string>();
  for (const match of css.matchAll(/(--rp-[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    const [, name, value] = match;
    if (name !== undefined && value !== undefined) props.set(name, value.trim());
  }
  return props;
}

const HEX = /^#[0-9a-f]{3,8}$/i;
const COLOUR_VALUE = /^(?:#[0-9a-f]{3,8}|(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(.*\))$/i;

describe('token values', () => {
  const props = cssCustomProperties(tokensCss);

  it('has exactly the six plan colours, in tokens.ts and tokens.css alike', () => {
    expect(COLORS).toEqual({
      vellum: '#F2F1EC',
      sheet: '#FFFFFF',
      ink: '#111111',
      graphite: '#6B6B66',
      red: '#E10600',
      blue: '#1F4BFF',
    });

    // The six, plus the confirm box's backdrop (Ink at 35 %, checked below): not a new colour.
    const cssColours = [...props].filter(
      ([name, value]) => name !== '--rp-scrim' && COLOUR_VALUE.test(value),
    );
    expect(cssColours).toHaveLength(6);
    for (const [name, hex] of Object.entries(COLORS)) {
      const value = props.get(`--rp-${name}`);
      expect(value, `--rp-${name}`).toMatch(HEX);
      expect(value?.toUpperCase()).toBe(hex);
    }
  });

  it('the scrim is Ink at 35 %', () => {
    const ink = COLORS.ink.slice(1);
    const rgb = [0, 2, 4].map((at) => Number.parseInt(ink.slice(at, at + 2), 16));
    const expected = `rgb(${rgb.join(' ')} / 0.35)`;
    expect(expected).toBe('rgb(17 17 17 / 0.35)');
    expect(SCRIM).toBe(expected);
    expect(props.get('--rp-scrim')).toBe(expected);
    // The only colour value beyond the six.
    const extra = [...props].filter(
      ([name, value]) => COLOUR_VALUE.test(value) && !(name.slice(5) in COLORS),
    );
    expect(extra).toEqual([['--rp-scrim', expected]]);
  });

  it('sets every text size at 16 px or more, with the plan scale, mirrored in tokens.css', () => {
    expect(Object.keys(TEXT_SIZES_PX).length).toBeGreaterThan(0);
    for (const px of Object.values(TEXT_SIZES_PX)) expect(px).toBeGreaterThanOrEqual(16);
    // The plan scale, plus the gauge panel's top answer: 30 px on a phone, 48 px on a desktop.
    expect(new Set(Object.values(TEXT_SIZES_PX))).toEqual(new Set([64, 48, 40, 30, 28, 18, 16]));
    expect(TEXT_SIZES_PX.answer).toBe(30);
    expect(TEXT_SIZES_PX['answer-lg']).toBe(48);

    // Every --rp-text-* in tokens.css is a TEXT_SIZES_PX entry, or the fold's number size.
    const cssSizes = [...props].filter(([name]) => name.startsWith('--rp-text-'));
    expect(cssSizes.map(([name]) => name).sort()).toEqual(
      [...Object.keys(TEXT_SIZES_PX), 'number'].map((key) => `--rp-text-${key}`).sort(),
    );
    for (const [key, px] of Object.entries(TEXT_SIZES_PX)) {
      expect(props.get(`--rp-text-${key}`), `--rp-text-${key}`).toBe(`${String(px / 16)}rem`);
    }
  });

  it('number size token', () => {
    // The fold's section numbers 01–04: 22 px, stated in rem in tokens.css like every size.
    expect(NUMBER_TEXT_PX).toBe(22);
    expect(props.get('--rp-text-number')).toBe('1.375rem');
    expect(props.get('--rp-text-number')).toBe(`${String(NUMBER_TEXT_PX / 16)}rem`);
  });

  it('gives each of the three font families a system fallback, mirrored in tokens.css', () => {
    const generic = { display: 'sans-serif', body: 'sans-serif', mono: 'monospace' } as const;
    const named = { display: 'Space Grotesk', body: 'Inter', mono: 'Space Mono' } as const;
    expect(Object.keys(FONT_FAMILIES).sort()).toEqual(['body', 'display', 'mono']);
    for (const key of ['display', 'body', 'mono'] as const) {
      const stack = FONT_FAMILIES[key].split(',').map((part) => part.trim().replace(/['"]/g, ''));
      expect(stack[0]).toBe(named[key]);
      expect(stack.length).toBeGreaterThanOrEqual(3);
      expect(stack.at(-1)).toBe(generic[key]);
      expect(props.get(`--rp-font-${key}`)).toBe(FONT_FAMILIES[key]);
    }
  });

  it('imports exactly the six font weights from @fontsource', () => {
    const imports = [...fontsTs.matchAll(/import\s+['"](@fontsource\/[^'"]+)['"]/g)].map(
      (match) => match[1],
    );
    expect(imports.sort()).toEqual(
      [
        '@fontsource/inter/400.css',
        '@fontsource/inter/500.css',
        '@fontsource/inter/600.css',
        '@fontsource/space-grotesk/700.css',
        '@fontsource/space-mono/400.css',
        '@fontsource/space-mono/700.css',
      ].sort(),
    );
  });
});

/** The reduced-motion block of tokens.css: its `:root` declarations, name → value. */
function reducedMotionBlock(css: string): Map<string, string> | undefined {
  const at = css.search(/@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)\s*\{/);
  if (at < 0) return undefined;
  return cssCustomProperties(css.slice(at));
}

/** tokens.css up to its first @media: the values every user gets. */
const rootCss = tokensCss.split('@media')[0] ?? '';

describe('motion tokens', () => {
  const props = cssCustomProperties(rootCss);

  it('has the plan durations and easings, in tokens.ts and tokens.css alike', () => {
    expect(DURATIONS_MS).toEqual({ instant: 0, fast: 120, base: 200, page: 220, fill: 400 });
    expect(EASINGS).toEqual({
      out: 'cubic-bezier(0.2, 0, 0, 1)',
      in: 'cubic-bezier(0.4, 0, 1, 1)',
    });

    const cssDurations = [...props].filter(([name]) => name.startsWith('--rp-dur-'));
    expect(cssDurations.map(([name]) => name).sort()).toEqual(
      Object.keys(DURATIONS_MS)
        .map((key) => `--rp-dur-${key}`)
        .sort(),
    );
    for (const [key, ms] of Object.entries(DURATIONS_MS)) {
      expect(props.get(`--rp-dur-${key}`), `--rp-dur-${key}`).toBe(`${String(ms)}ms`);
    }
    const cssEasings = [...props].filter(([name]) => name.startsWith('--rp-ease-'));
    expect(cssEasings.map(([name]) => name).sort()).toEqual(['--rp-ease-in', '--rp-ease-out']);
    for (const [key, curve] of Object.entries(EASINGS)) {
      expect(props.get(`--rp-ease-${key}`), `--rp-ease-${key}`).toBe(curve);
    }
  });

  it('keeps every duration at 500 ms or less', () => {
    for (const ms of Object.values(DURATIONS_MS)) expect(ms).toBeLessThanOrEqual(500);
  });

  it('sets every duration to 0 ms under prefers-reduced-motion: reduce', () => {
    const reduced = reducedMotionBlock(tokensCss);
    expect(reduced, 'a prefers-reduced-motion: reduce block').toBeDefined();
    const names = Object.keys(DURATIONS_MS).map((key) => `--rp-dur-${key}`);
    expect([...(reduced ?? new Map<string, string>()).keys()].sort()).toEqual(names.sort());
    for (const name of names) expect(reduced?.get(name), name).toBe('0ms');
  });
});
