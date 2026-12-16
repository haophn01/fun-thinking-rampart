import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { bannedWordsIn } from '../../apps/api/src/contract/ops';

// The morph sprint's user guide part (X1): opening a requirement, POA&M and evidence cards, and
// the browser's Back and Forward, said in plain words where the guide speaks of motion. It reads
// only USER-GUIDE.md, never pod-docs/.

const root = join(import.meta.dirname, '..', '..');
const HEADING = '### When you change something';

function read(path: string): string {
  const full = join(root, path);
  expect(existsSync(full), `${path} exists`).toBe(true);
  return readFileSync(full, 'utf8').replace(/\r\n/g, '\n');
}

/** The text from `heading` to the next heading of the same or a higher level. */
function sectionOf(text: string, heading: string): string {
  const lines = text.split('\n');
  const start = lines.indexOf(heading);
  expect(start, `USER-GUIDE.md has "${heading}"`).not.toBe(-1);
  const level = /^#+/.exec(heading)?.[0].length ?? 1;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    const hashes = /^(#+) /.exec(lines[i] ?? '')?.[1]?.length;
    if (hashes !== undefined && hashes <= level) {
      end = i;
      break;
    }
  }
  return lines.slice(start, end).join('\n');
}

/** The sentences of `text`: split after . ! or ?, then a space. */
function sentencesOf(text: string): string[] {
  return text
    .split('\n')
    .flatMap((line) => line.replace(/^- /, '').split(/(?<=[.!?])\s+/))
    .map((s) => s.trim())
    .filter((s) => s !== '');
}

/** The one sentence of the section that holds every word in `words`. */
function sentenceWith(part: string, ...words: string[]): string {
  const found = sentencesOf(part).filter((s) => words.every((w) => s.includes(w)));
  expect(found, `one sentence holds ${words.join(', ')}`).toHaveLength(1);
  return found[0] ?? '';
}

describe('the guide for the morphs (sprint morph, X1)', () => {
  const guide = read('USER-GUIDE.md');
  const part = sectionOf(guide, HEADING);

  it('the morph sentences are in plain words', () => {
    // Opening a requirement no longer glides its ID into the title (decisions, 2026-12-15).
    const opening = sentenceWith(part, 'Opening a requirement', 'details');
    expect(opening).toMatch(/fade/);
    expect(opening).not.toMatch(/glides/);
    const cards = sentenceWith(part, 'POA&M', 'evidence cards');
    expect(cards).toMatch(/ease open/);
    const history = sentenceWith(part, '**Back**', '**Forward**');
    expect(history).toMatch(/like any other page change/);
    // Back and Forward also bring the page back to where it was.
    expect(history).toMatch(/where you were/);
    for (const sentence of [opening, cards, history])
      expect(bannedWordsIn(sentence), sentence).toEqual([]);
    expect(bannedWordsIn(part)).toEqual([]);
    // The part stays before the IT helper's details.
    expect(guide.indexOf(HEADING)).toBeLessThan(guide.indexOf('## Details for your IT helper'));
  });

  it('the guide keeps the reduced-motion promise', () => {
    const promise = sentenceWith(part, '**Animation effects**');
    expect(promise).toMatch(/are off/);
    expect(promise).toMatch(/nothing moves at all\.$/);
    // It comes after every motion the part names, so it covers them all.
    const at = part.indexOf(promise);
    for (const motion of ['Opening a requirement', 'evidence cards', '**Forward**']) {
      expect(part.indexOf(motion), motion).toBeGreaterThanOrEqual(0);
      expect(part.indexOf(motion), motion).toBeLessThan(at);
    }
  });
});
