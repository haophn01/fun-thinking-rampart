import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/*
 * The motion of the shared controls, statuses, alerts and gauges (plan ux-motion, Parts): each
 * eases on the motion tokens, a press sinks 1 px with `translate`, and a focus ring never
 * animates. jsdom computes no transitions, so these read the stylesheets themselves.
 */

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (file: string) => readFileSync(join(SRC, file), 'utf8');

function cssFiles(dir = SRC): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...cssFiles(path));
    else if (entry.name.endsWith('.css')) files.push(relative(SRC, path).split(sep).join('/'));
  }
  return files.sort();
}

interface Rule {
  selector: string;
  decls: Map<string, string>;
}

/** Every innermost `selector { declarations }` rule, inside @media or not. */
function rules(css: string): Rule[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
  return [...text.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => {
    const decls = new Map<string, string>();
    for (const part of (match[2] ?? '').split(';')) {
      const at = part.indexOf(':');
      if (at > 0) decls.set(part.slice(0, at).trim(), part.slice(at + 1).trim());
    }
    return { selector: (match[1] ?? '').trim(), decls };
  });
}

/** The declaration `property` of the rule whose selector is exactly `selector`. */
function decl(file: string, selector: string, property: string): string | undefined {
  const found = rules(read(file)).filter((rule) => rule.selector === selector);
  return found.map((rule) => rule.decls.get(property)).find((value) => value !== undefined);
}

/** Asserts `selector` in `file` transitions each property on `--rp-dur-<duration>` and a curve. */
function expectTransition(
  file: string,
  selector: string,
  properties: readonly string[],
  duration: 'fast' | 'base',
) {
  const value = decl(file, selector, 'transition');
  expect(value, `${file} ${selector} has a transition`).toBeDefined();
  const parts = (value ?? '').split(/,(?![^(]*\))/).map((part) => part.trim());
  for (const property of properties) {
    const part = parts.find((p) => p.split(/\s+/)[0] === property);
    expect(part, `${file} ${selector} transitions ${property}`).toBeDefined();
    expect(part, `${file} ${selector} ${property}`).toContain(`var(--rp-dur-${duration})`);
    expect(part, `${file} ${selector} ${property}`).toMatch(/var\(--rp-ease-(?:out|in)\)/);
  }
}

/** The `from` block of `@keyframes name` in `file`. */
function keyframesFrom(file: string, name: string): string {
  const match = new RegExp(`@keyframes\\s+${name}\\s*\\{\\s*from\\s*\\{([^}]*)\\}`).exec(
    read(file),
  );
  return match?.[1] ?? '';
}

/** Asserts `selector` runs an animation once on `--rp-dur-<duration>`; returns its keyframes' `from`. */
function expectAnimation(file: string, selector: string, duration: 'base' | 'fill'): string {
  const value = decl(file, selector, 'animation') ?? '';
  expect(value, `${file} ${selector} animation`).toContain(`var(--rp-dur-${duration})`);
  expect(value, `${file} ${selector} animation`).toMatch(/var\(--rp-ease-out\)/);
  expect(value, `${file} ${selector} never loops`).not.toMatch(/infinite/);
  const name = value.split(/\s+/)[0] ?? '';
  const from = keyframesFrom(file, name);
  expect(from, `${file} @keyframes ${name}`).not.toBe('');
  return from;
}

describe('click and hover', () => {
  it('a pressed button sinks 1 px with translate, and its colours ease fast', () => {
    const file = 'look/Button.module.css';
    expectTransition(
      file,
      '.button',
      ['background-color', 'border-color', 'color', 'translate'],
      'fast',
    );
    expect(decl(file, '.button:active:not(:disabled)', 'translate')).toBe('0 1px');
    expect(decl(file, '.button:active:not(:disabled)', 'transform')).toBeUndefined();
    // No scale anywhere: neither the property nor a transform function (comments aside).
    const code = read(file).replace(/\/\*[\s\S]*?\*\//g, '');
    expect(code).not.toMatch(/(?<![\w-])scale\s*:|scale\(/);
  });

  it('the file picker presses like a button', () => {
    const file = 'look/FileField.module.css';
    expectTransition(
      file,
      '.face',
      ['background-color', 'border-color', 'color', 'translate'],
      'fast',
    );
    expect(decl(file, '.picker:active .face', 'translate')).toBe('0 1px');
    expect(read(file)).not.toMatch(/transform:\s*translateY\(1px\)/);
  });

  it('a check mark draws in over the base time', () => {
    const file = 'look/Checkbox.module.css';
    expectTransition(file, '.box', ['background-color', 'border-color'], 'fast');
    expectTransition(file, '.box::after', ['scale', 'visibility'], 'base');
    expect(decl(file, '.box::after', 'scale')).toBe('0');
    expect(decl(file, '.input:checked + .box::after', 'scale')).toBe('1');

    const choice = 'look/ChoiceList.module.css';
    expectTransition(choice, '.face', ['border-color', 'background-color'], 'fast');
    expect(expectAnimation(choice, '.radio:checked + .face .mark::after', 'base')).toMatch(
      /scale:\s*0/,
    );
  });

  it('the radio strip, the select and the text fields ease their colours fast', () => {
    expectTransition('look/RadioGroup.module.css', '.face', ['background-color', 'color'], 'fast');
    expectTransition('look/Select.module.css', '.select', ['border-color'], 'fast');
    expectTransition('look/TextField.module.css', '.input', ['border-color'], 'fast');
    expectTransition('look/TextArea.module.css', '.input', ['border-color'], 'fast');
  });

  it('never animates a focus ring', () => {
    const offenders: string[] = [];
    for (const file of cssFiles()) {
      for (const rule of rules(read(file))) {
        for (const [property, value] of rule.decls) {
          if (!/^(?:transition|animation)/.test(property)) continue;
          if (rule.selector.includes(':focus')) offenders.push(`${file} ${rule.selector}`);
          if (/\b(?:all|outline[\w-]*)\b/.test(value))
            offenders.push(`${file} ${rule.selector}: ${value}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe('statuses and alerts', () => {
  it('a changed status cross-fades its colour', () => {
    expectTransition(
      'look/StatusChip.module.css',
      '.chip',
      ['color', 'background-color', 'border-color'],
      'base',
    );
    expectTransition('look/StatusChip.module.css', '.gauge', ['background-color', 'color'], 'base');
    expectTransition(
      'look/InspectionStamp.module.css',
      '.stamp',
      ['color', 'border-color'],
      'base',
    );
    // The scan form of the one stamp (clean, not checked, threat, blocked) eases its colours too.
    expectTransition('look/InspectionStamp.module.css', '.scan', ['color', 'border-color'], 'base');
    expectTransition(
      'look/AnswerBlock.module.css',
      '.block',
      ['background-color', 'color'],
      'base',
    );
  });

  it('an alert that appears fades and rises 4 px', () => {
    const from = expectAnimation('look/Alert.module.css', '.alert', 'base');
    expect(from).toMatch(/opacity:\s*0/);
    expect(from).toMatch(/translate:\s*0\s+4px/);
    expectTransition('look/Alert.module.css', '.alert', ['border-color'], 'base');
  });
});

describe('gauges', () => {
  it('a bar fills once from zero, then eases to a new value', () => {
    const file = 'look/GraduatedBar.module.css';
    expect(expectAnimation(file, '.travel', 'fill')).toMatch(/scale:\s*0\s+1/);
    expect(decl(file, '.travel', 'transform-origin')).toBe('left');
    expectTransition(file, '.travel', ['width'], 'base');
  });

  it('a gauge plug fills once from the left, then eases a changed state', () => {
    const file = 'look/GaugeTile.module.css';
    expect(expectAnimation(file, '.plug', 'fill')).toMatch(/clip-path:\s*inset\(0 100% 0 0\)/);
    expectTransition(file, '.plug', ['background-color', 'border-color', 'color'], 'base');
  });

  it('the IT details panel fades in when opened', () => {
    expect(expectAnimation('look/gauge.module.css', '.itPanel', 'base')).toMatch(/opacity:\s*0/);
  });
});
