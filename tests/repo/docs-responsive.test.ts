import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { bannedWordsIn } from '../../apps/api/src/contract/ops';

// The responsive sprint's user guide part (X1): what it quotes is held to the web source's own
// spelling. It reads only USER-GUIDE.md and the web source, never pod-docs/.

const root = join(import.meta.dirname, '..', '..');
const WEB = 'apps/web/src';
const HEADING = '### When you change something';

function read(path: string): string {
  const full = join(root, path);
  expect(existsSync(full), `${path} exists`).toBe(true);
  return readFileSync(full, 'utf8').replace(/\r\n/g, '\n');
}

/** Every non-test source file under the web source. */
function webSource(dir = WEB): string {
  let out = '';
  for (const name of readdirSync(join(root, dir))) {
    const rel = `${dir}/${name}`;
    if (statSync(join(root, rel)).isDirectory()) out += webSource(rel);
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out += `${read(rel)}\n`;
  }
  return out;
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

/** The value of `export const <name> = '…' | "…"` in the web source. */
function constant(source: string, name: string): string {
  const match = new RegExp(`export const ${name}\\s*=\\s*(["'])(.*?)\\1;`).exec(source);
  expect(match, `${name} is exported by the web source`).not.toBeNull();
  return match?.[2] ?? '';
}

describe('the guide for what a change says (sprint responsive, X1)', () => {
  const source = webSource();
  const guide = read('USER-GUIDE.md');

  it('the guide says what the screens say', () => {
    const part = sectionOf(guide, HEADING);
    expect(part).toContain(constant(source, 'SAVED_TEXT'));
    expect(part).toContain(constant(source, 'UNDONE_TEXT'));
    expect(constant(source, 'SAVED_TEXT')).toBe('Saved ✓');
    // Recent is the name the masthead's area is labelled with.
    expect(source).toContain('aria-label="Recent"');
    expect(part).toContain('**Recent**');
    expect(source).toContain('Show all (');
    expect(part).toContain('**Show all**');
    expect(source).toMatch(/^\s*Clear$/m);
    expect(part).toContain('**Clear**');
    expect(source).toContain("cancelLabel = 'Cancel'");
    expect(part).toContain('**Cancel**');
    expect(part).toContain('**Confirm remove**');
    expect(source).toContain('Confirm remove');
  });

  it('the virus check words match the screens', () => {
    expect(source).toContain('label="Refuse files no antivirus can check"');
    expect(source).toMatch(/^\s*Check all files now$/m);
    expect(source).toContain('Checking…');
    const virus = sectionOf(guide, '### Virus check');
    expect(virus).toContain('**Refuse files no antivirus can check**');
    expect(virus).toContain('**Check all files now**');
    expect(virus).toContain('**Checking…**');
    // The button sits inside the stored files tile, as the guide says.
    expect(virus).toContain('inside the stored files tile');
    expect(virus).not.toContain('under the stored files tile');
  });

  it('the new part is in plain words', () => {
    const part = sectionOf(guide, HEADING);
    expect(guide.indexOf(HEADING)).toBeLessThan(guide.indexOf('## Details for your IT helper'));
    expect(bannedWordsIn(part)).toEqual([]);
  });
});
