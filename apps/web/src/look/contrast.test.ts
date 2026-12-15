import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  BODY_TEXT_MIN,
  BODY_TEXT_PAIRS,
  contrastRatio,
  LARGE_TEXT_MIN,
  LARGE_TEXT_PAIRS,
  type TextPair,
} from './contrast';
import { COLORS, type ColorToken } from './tokens';

const key = (pair: TextPair) => `${pair.fg} on ${pair.bg}`;
const ratio = (pair: TextPair) => contrastRatio(COLORS[pair.fg], COLORS[pair.bg]);

describe('text pairs meet WCAG', () => {
  it('computes the WCAG 2 contrast ratio', () => {
    expect(contrastRatio('#FFFFFF', '#000000')).toBeCloseTo(21, 5);
    expect(contrastRatio('#000000', '#FFFFFF')).toBeCloseTo(21, 5);
    expect(contrastRatio('#777777', '#777777')).toBeCloseTo(1, 5);
    // The two figures the plan's contrast rule quotes.
    expect(contrastRatio(COLORS.red, COLORS.sheet)).toBeCloseTo(4.97, 1);
    expect(contrastRatio(COLORS.red, COLORS.vellum)).toBeCloseTo(4.39, 1);
  });

  it('rejects anything but a six-digit hex colour', () => {
    expect(() => contrastRatio('red', '#FFFFFF')).toThrow(TypeError);
    expect(() => contrastRatio('#FFF', '#FFFFFF')).toThrow(TypeError);
  });

  it('lists exactly the contract body pairs, each at 4.5:1 or better', () => {
    expect(BODY_TEXT_MIN).toBe(4.5);
    expect(BODY_TEXT_PAIRS.map(key).sort()).toEqual(
      [
        'ink on sheet',
        'graphite on sheet',
        'blue on sheet',
        'red on sheet',
        'ink on vellum',
        'graphite on vellum',
        'blue on vellum',
        'sheet on red',
        'sheet on blue',
        'sheet on ink',
      ].sort(),
    );
    for (const pair of BODY_TEXT_PAIRS) {
      expect(ratio(pair), key(pair)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('lists the large-only pairs at 3:1 or better', () => {
    expect(LARGE_TEXT_MIN).toBe(3);
    expect(LARGE_TEXT_PAIRS.length).toBeGreaterThan(0);
    for (const pair of LARGE_TEXT_PAIRS) {
      expect(ratio(pair), key(pair)).toBeGreaterThanOrEqual(3);
    }
  });

  it('keeps red on Vellum below 4.5, out of the body list and in the large list', () => {
    const redOnVellum: TextPair = { fg: 'red', bg: 'vellum' };
    expect(ratio(redOnVellum)).toBeLessThan(4.5);
    expect(BODY_TEXT_PAIRS.map(key)).not.toContain(key(redOnVellum));
    expect(LARGE_TEXT_PAIRS.map(key)).toContain(key(redOnVellum));
  });
});

// ---- the gauge panel (plan `## Look`, layout B) -----------------------------------------------

const LOOK_DIR = dirname(fileURLToPath(import.meta.url));

/** The stylesheets of look B's controls. */
const GAUGE_CSS = [
  'AnswerBlock.module.css',
  'GaugeTile.module.css',
  'WizardFrame.module.css',
  'ChoiceList.module.css',
  'gauge.module.css',
];

/** The pairs the gauge panel may set text in: white on its two solid blocks, and the page. */
const GAUGE_PANEL_PAIRS: readonly TextPair[] = [
  { fg: 'sheet', bg: 'red' },
  { fg: 'sheet', bg: 'blue' },
  { fg: 'ink', bg: 'sheet' },
  { fg: 'graphite', bg: 'sheet' },
  { fg: 'ink', bg: 'vellum' },
  { fg: 'graphite', bg: 'vellum' },
  { fg: 'red', bg: 'sheet' },
];

function tokenOf(value: string | undefined): ColorToken | undefined {
  const name = /^var\(--rp-([a-z]+)\)$/.exec(value ?? '')?.[1];
  return (Object.keys(COLORS) as ColorToken[]).find((token) => token === name);
}

/**
 * Every text colour a stylesheet sets, with the background set in the same rule. A rule that
 * sets a colour with no token background (or a colour that isn't a token) comes back as a
 * problem, so every pair is known without guessing what sits behind it.
 */
function textPairs(css: string): { pairs: TextPair[]; problems: string[] } {
  const pairs: TextPair[] = [];
  const problems: string[] = [];
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const match of text.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = (match[1] ?? '').trim();
    const decls = new Map<string, string>();
    for (const part of (match[2] ?? '').split(';')) {
      const at = part.indexOf(':');
      if (at > 0) decls.set(part.slice(0, at).trim(), part.slice(at + 1).trim());
    }
    const color = decls.get('color');
    if (color === undefined || color === 'inherit' || color === 'currentColor') continue;
    const fg = tokenOf(color);
    const bg = tokenOf(decls.get('background') ?? decls.get('background-color'));
    if (!fg || !bg) problems.push(`${selector}: color ${color} without a token background`);
    else pairs.push({ fg, bg });
  }
  return { pairs, problems };
}

describe('the gauge panel keeps body-text contrast everywhere', () => {
  it('finds each text pair a stylesheet sets, and flags a colour with no background', () => {
    expect(
      textPairs('.a { color: var(--rp-sheet); background: var(--rp-red); } .b { color: inherit; }'),
    ).toEqual({ pairs: [{ fg: 'sheet', bg: 'red' }], problems: [] });
    expect(textPairs('.a { color: var(--rp-ink); }').problems).toHaveLength(1);
    expect(
      textPairs('.a { color: var(--rp-ink); background: transparent; }').problems,
    ).toHaveLength(1);
  });

  it('every pair the gauge panel uses is at least 4.5:1', () => {
    // Even the 30 and 48 px answer keeps body contrast: red on Vellum is never one of them.
    for (const pair of GAUGE_PANEL_PAIRS) {
      expect(ratio(pair), key(pair)).toBeGreaterThanOrEqual(BODY_TEXT_MIN);
    }
    expect(GAUGE_PANEL_PAIRS.map(key)).not.toContain('red on vellum');

    const present = GAUGE_CSS.filter((file) => existsSync(join(LOOK_DIR, file)));
    expect(present).toEqual(GAUGE_CSS);
    const used = new Set<string>();
    for (const file of present) {
      const { pairs, problems } = textPairs(readFileSync(join(LOOK_DIR, file), 'utf8'));
      expect(problems, file).toEqual([]);
      for (const pair of pairs) {
        expect(GAUGE_PANEL_PAIRS.map(key), `${file}: ${key(pair)}`).toContain(key(pair));
        used.add(key(pair));
      }
    }
    // The two solid blocks really are white on red and white on blue.
    expect(used).toContain('sheet on red');
    expect(used).toContain('sheet on blue');

    // A Status check's warning sits inside its tile in Red on the Sheet: a body pair.
    const statusCss = readFileSync(join(LOOK_DIR, '../pages/status/status.module.css'), 'utf8');
    const warningRules = [
      ...statusCss.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{[^{}]*\}/g),
    ]
      .map((match) => match[0])
      .filter((rule) => /^\s*\.warning\b/.test(rule));
    expect(warningRules.length).toBeGreaterThan(0);
    const warning = textPairs(warningRules.join('\n'));
    expect(warning.problems).toEqual([]);
    expect(warning.pairs.map(key)).toEqual(['red on sheet']);
    for (const pair of warning.pairs) {
      expect(ratio(pair), key(pair)).toBeGreaterThanOrEqual(BODY_TEXT_MIN);
    }
  });
});

// ---- the folded sheet (plan plain-words-help, look B) -----------------------------------------

describe('the folded sheet keeps body contrast', () => {
  it('the folded sheet keeps body contrast', () => {
    const fold = textPairs(readFileSync(join(LOOK_DIR, 'FoldSheet.module.css'), 'utf8'));
    // The stamp's mark form: only its own rules.
    const stampCss = readFileSync(join(LOOK_DIR, 'InspectionStamp.module.css'), 'utf8');
    const markRules = [...stampCss.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{[^{}]*\}/g)]
      .map((match) => match[0])
      .filter((rule) => /^\s*\.mark\b/.test(rule));
    expect(markRules.length).toBeGreaterThan(0);
    const mark = textPairs(markRules.join('\n'));

    expect(fold.problems).toEqual([]);
    expect(mark.problems).toEqual([]);
    expect(fold.pairs.length).toBeGreaterThan(0);
    expect(mark.pairs.map(key)).toEqual(['red on sheet']);

    for (const pair of [...fold.pairs, ...mark.pairs]) {
      expect(BODY_TEXT_PAIRS.map(key), key(pair)).toContain(key(pair));
      expect(ratio(pair), key(pair)).toBeGreaterThanOrEqual(BODY_TEXT_MIN);
      expect(key(pair)).not.toBe('red on vellum');
    }
    // The fold is all on Sheet: Ink, Graphite, Blue or Red text, never on Vellum.
    for (const pair of fold.pairs) {
      expect(pair.bg, key(pair)).toBe('sheet');
      expect(['ink', 'graphite', 'blue', 'red'], key(pair)).toContain(pair.fg);
    }
  });
});
