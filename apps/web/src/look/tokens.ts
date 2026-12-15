/**
 * The look's source of truth (plan `## Look`, C · Inspection). tokens.css mirrors these values
 * as `--rp-*` custom properties; tokens.test.ts keeps the two in step. No other colour exists
 * anywhere in apps/web (guards.test.ts).
 */

export const COLORS = {
  vellum: '#F2F1EC',
  sheet: '#FFFFFF',
  ink: '#111111',
  graphite: '#6B6B66',
  red: '#E10600',
  blue: '#1F4BFF',
} as const;

export type ColorToken = keyof typeof COLORS;

/** The confirm box's backdrop: Ink at 35 %, not a new colour. tokens.css states it as `--rp-scrim`. */
export const SCRIM = 'rgb(17 17 17 / 0.35)';

export const FONT_FAMILIES = {
  display: "'Space Grotesk', ui-sans-serif, system-ui, 'Segoe UI', Arial, sans-serif",
  body: "'Inter', ui-sans-serif, system-ui, 'Segoe UI', Arial, sans-serif",
  mono: "'Space Mono', ui-monospace, 'SFMono-Regular', Menlo, Consolas, monospace",
} as const;

export type FontToken = keyof typeof FONT_FAMILIES;

/** The weights fonts.ts loads for each family. */
export const FONT_WEIGHTS = {
  display: [700],
  body: [400, 500, 600],
  mono: [400, 700],
} as const satisfies Record<FontToken, readonly number[]>;

/** Text sizes in CSS px. tokens.css states them in rem (px / 16) so they follow the user's zoom. */
export const TEXT_SIZES_PX = {
  'display-1': 64,
  'display-2': 40,
  'display-3': 28,
  /** The gauge panel's top answer ("1 THING TO DO", "ALL OK"): 30 px on a phone… */
  answer: 30,
  /** …and 48 px from 768 px wide. */
  'answer-lg': 48,
  'body-lg': 18,
  body: 16,
  label: 16,
  mono: 16,
} as const;

export type TextToken = keyof typeof TEXT_SIZES_PX;

/**
 * The fold's section numbers 01–04 (plan plain-words-help, look B): Space Mono 700 at 22 px,
 * like a drawing's title block. tokens.css states it as `--rp-text-number`. It stays out of
 * TEXT_SIZES_PX because the look specimen keys a class to every entry there.
 */
export const NUMBER_TEXT_PX = 22;

/**
 * Motion durations in ms (plan ux-motion): `fast` for press and hover, `base` for a status, an
 * alert or a check mark, `page` for the page fade, `fill` for a gauge filling once. tokens.css
 * states them as `--rp-dur-*` and sets every one to 0 ms under `prefers-reduced-motion: reduce`.
 */
export const DURATIONS_MS = {
  instant: 0,
  fast: 120,
  base: 200,
  page: 220,
  fill: 400,
} as const;

export type DurationToken = keyof typeof DURATIONS_MS;

/** Enter eases out, exit eases in; tokens.css states them as `--rp-ease-*`. */
export const EASINGS = {
  out: 'cubic-bezier(0.2, 0, 0, 1)',
  in: 'cubic-bezier(0.4, 0, 1, 1)',
} as const;

export type EasingToken = keyof typeof EASINGS;

/** `var(--rp-<colour>)`, for the rare inline style that needs a token (the specimen swatches). */
export function colorVar(token: ColorToken): string {
  return `var(--rp-${token})`;
}
