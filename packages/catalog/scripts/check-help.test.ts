import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  mkdtempSync,
  readdirSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { HELP_BASELINE } from '../src/help';
import { loadCatalog } from '../src/load';

const packageDir = fileURLToPath(new URL('..', import.meta.url));
const helpDir = join(packageDir, 'data', 'help');
const AT = loadCatalog()
  .requirements.filter((r) => r.family === 'AT')
  .map((r) => r.id);

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) {
    for (const name of readdirSync(dir)) unlinkSync(join(dir, name));
    rmdirSync(dir);
  }
});

/** A copy of the bundled help folder, with some files replaced. */
function helpCopy(replace: Record<string, unknown>): string {
  const dir = mkdtempSync(join(tmpdir(), 'check-help-'));
  made.push(dir);
  for (const name of readdirSync(helpDir)) copyFileSync(join(helpDir, name), join(dir, name));
  for (const [name, json] of Object.entries(replace)) {
    writeFileSync(join(dir, name), `${JSON.stringify(json, null, 2)}\n`);
  }
  return dir;
}

/** Runs the build check as `pnpm build` does: tsx from the package folder. */
function check(...args: string[]) {
  return spawnSync(process.execPath, ['--import', 'tsx', 'scripts/check-help.ts', ...args], {
    cwd: packageDir,
    encoding: 'utf8',
  });
}

const words = (n: number) => Array.from({ length: n }, (_, i) => `w${String(i)}`).join(' ');
const entry = (id: string, asks: string) => ({
  requirementId: id,
  asks,
  exampleStatement: 'Only [3 staff] use [the shop PC].',
  usualEvidence: ['A signed list of who has access.'],
  commonMistakes: ['The list is out of date.'],
  reviewedBy: id === AT[2] ? 'Owner' : null,
  reviewedOn: id === AT[2] ? '2026-12-14' : null,
  baseline: HELP_BASELINE,
});

describe('check-help', () => {
  it('build check', () => {
    // The bundled files.
    const bundled = check();
    expect(bundled.status, bundled.stderr).toBe(0);
    expect(bundled.stdout).toMatch(/^help: \d+ of 110 requirements, \d+ reviewed$/m);

    // A drafted family with one long sentence: a warning line, then the summary, and exit 0.
    const long = `${words(26)}.`;
    const empty = Object.fromEntries(
      readdirSync(helpDir)
        .filter((n) => /^[A-Z]{2}\.json$/.test(n))
        .map((n) => [n, { family: n.slice(0, 2), entries: [] }]),
    );
    const drafted = check(
      '--dir',
      helpCopy({
        ...empty,
        'AT.json': {
          family: 'AT',
          entries: AT.map((id, i) => entry(id, i === 0 ? `Fine. ${long}` : 'Short.')),
        },
      }),
    );
    expect(drafted.status, drafted.stderr).toBe(0);
    expect(drafted.stdout.trim().split(/\r?\n/)).toEqual([
      `warning: ${AT[0] ?? ''} asks: 26 words: "${long}"`,
      'help: 3 of 110 requirements, 1 reviewed',
    ]);

    // A schema problem: each one as an error line, no summary, and exit 1.
    const broken = check(
      '--dir',
      helpCopy({
        'AT.json': { family: 'AU', entries: [entry(AT[0] ?? '', 'Short.')] },
        'notes.json': { fold: '', about: ['One.'] },
      }),
    );
    expect(broken.status).toBe(1);
    const lines = broken.stdout.trim().split(/\r?\n/);
    expect(lines).toEqual([
      'error: AT.json: family is "AU", expected "AT"',
      expect.stringMatching(/^error: AT\.json: AT is partly drafted; missing /),
      'error: notes.json: fold is empty',
    ]);
    expect(broken.stdout).not.toContain('help:');

    // A missing file or one that isn't JSON is an error too.
    const dir = helpCopy({});
    unlinkSync(join(dir, 'SI.json'));
    writeFileSync(join(dir, 'CA.json'), '{ not json');
    const unreadable = check('--dir', dir);
    expect(unreadable.status).toBe(1);
    expect(unreadable.stdout.trim().split(/\r?\n/)).toEqual([
      expect.stringMatching(/^error: CA\.json: is not valid JSON/),
      'error: SI.json: cannot be read (ENOENT)',
    ]);
  });
});
