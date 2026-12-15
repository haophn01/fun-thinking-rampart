import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadHelp } from '../../packages/catalog/src/help-load';
import { bannedWordsIn } from '../../apps/api/src/contract/ops';

// The plain-words help docs (sprint help-content, D1): the user guide's Plain words part and its
// line in About Rampart, the feature details, the About feature details and the catalog README's
// review and approve commands. What they cite is held to the repo; what the guide says is held to
// the fold, the data and the contract's banned words.

const root = join(import.meta.dirname, '..', '..');

const USER_GUIDE = 'USER-GUIDE.md';
const FEATURE_DOC = 'pod-docs/feature-details/plain-words-help.md';
const ABOUT_DOC = 'pod-docs/feature-details/about-and-credit.md';
const README = 'packages/catalog/README.md';
const CATALOG_PACKAGE = 'packages/catalog/package.json';

/** The guide's part for a shop, under Step 3. */
const PLAIN_HEADING = '#### Plain words';
const ABOUT_HEADING = '### About Rampart';
const README_HEADING = '### Review and approve';

function read(path: string): string {
  const full = join(root, path);
  expect(existsSync(full), `${path} exists`).toBe(true);
  return readFileSync(full, 'utf8').replace(/\r\n/g, '\n');
}

/** From the line that is exactly `heading` to the next heading of the same or a higher level. */
function sectionOf(text: string, heading: string): string | null {
  const lines = text.split('\n');
  const start = lines.indexOf(heading);
  if (start === -1) return null;
  const level = /^#+/.exec(heading)?.[0].length ?? 1;
  const end = lines.findIndex(
    (line, i) => i > start && new RegExp(`^#{1,${String(level)}} `).test(line),
  );
  return lines.slice(start, end === -1 ? undefined : end).join('\n');
}

/** `` `file` › test name `` entries, as the feature docs write them. */
function testRefs(text: string): { file: string; name: string }[] {
  return [...text.matchAll(/`([^`\n]+)` › ([^;|\n]+?)(?=;|\||\n|$)/g)].map((m) => ({
    file: m[1] ?? '',
    name: (m[2] ?? '').trim().replace(/\.$/, ''),
  }));
}

/** The guide's Plain words part and its About Rampart section, which names the About help. */
function guideParts(): { plain: string; about: string } {
  const guide = read(USER_GUIDE);
  const plain = sectionOf(guide, PLAIN_HEADING);
  const about = sectionOf(guide, ABOUT_HEADING);
  expect(plain, `${USER_GUIDE} has "${PLAIN_HEADING}"`).not.toBeNull();
  expect(about, `${USER_GUIDE} has "${ABOUT_HEADING}"`).not.toBeNull();
  return { plain: plain ?? '', about: about ?? '' };
}

describe('the plain-words docs', () => {
  it('the user guide explains the help', () => {
    const { plain, about } = guideParts();
    const lower = plain.toLowerCase();

    // The four parts, as the fold labels them.
    const fold = readFileSync(join(root, 'apps/web/src/pages/assessment/PlainWords.tsx'), 'utf8');
    for (const label of ['WHAT IT ASKS', 'EXAMPLE TO ADAPT', 'USUAL EVIDENCE', 'COMMON MISTAKES']) {
      expect(fold, `the fold shows ${label}`).toContain(`label="${label}"`);
      expect(lower, `the guide names ${label}`).toContain(label.toLowerCase());
    }

    // The two labels a requirement can carry, and the stamp.
    expect(fold).toContain("'DRAFT — NOT YET REVIEWED'");
    expect(plain).toContain('DRAFT — NOT YET REVIEWED');
    expect(plain).toContain('Reviewed');
    expect(plain).toContain('OFTEN FAILED');
    expect(read('apps/web/src/look/InspectionStamp.tsx')).toContain("'OFTEN FAILED'");

    // The blanks, the fold being closed until opened and remembered, and the source of the mark.
    expect(plain).toContain('[your facts]');
    expect(lower).toMatch(/never paste/);
    expect(lower).toMatch(/closed/);
    expect(lower).toMatch(/remember/);
    expect(plain).toContain('DIBCAC');

    // The note, word for word, from the data the fold reads.
    expect(plain).toContain(loadHelp().notes.fold);

    // A line in About Rampart on the About this help section.
    expect(about).toContain('About this help');
  });

  it("the user guide's Plain words part is in plain words", () => {
    const { plain, about } = guideParts();
    // The words a shop never reads: the contract's banned words, in the part and in the About line.
    expect(bannedWordsIn(plain)).toEqual([]);
    expect(bannedWordsIn(about)).toEqual([]);
    // The commands that review and approve are not for the shop: nowhere in the guide.
    const guide = read(USER_GUIDE);
    expect(guide).not.toContain('help:review');
    expect(guide).not.toContain('help:approve');
  });

  it('the plain-words docs cite only what exists', () => {
    const docs = [FEATURE_DOC, ABOUT_DOC, README];
    const problems: string[] = [];
    for (const doc of docs) {
      const refs = testRefs(read(doc));
      if (doc === FEATURE_DOC) expect(refs.length, `${doc} cites tests`).toBeGreaterThan(8);
      for (const ref of refs) {
        const full = join(root, ref.file);
        if (!existsSync(full) || !statSync(full).isFile()) {
          problems.push(`${doc}: ${ref.file}: test file does not exist`);
          continue;
        }
        const source = readFileSync(full, 'utf8');
        if (!["'", '"', '`'].some((q) => source.includes(`${q}${ref.name}${q}`))) {
          problems.push(`${doc}: ${ref.file}: no test named "${ref.name}"`);
        }
      }
    }
    // The feature details name the source files they point at, and they exist.
    for (const token of [
      'packages/catalog/src/help.ts',
      'packages/catalog/src/help-load.ts',
      'packages/catalog/src/help-family-checks.ts',
      'packages/catalog/scripts/review-pages.ts',
      'packages/catalog/scripts/approve-help.ts',
      'packages/catalog/scripts/check-help.ts',
      'packages/catalog/data/help/notes.json',
      'packages/catalog/data/help/often-failed.json',
      'apps/web/src/pages/assessment/PlainWords.tsx',
      'apps/web/src/pages/about/AboutPage.tsx',
    ]) {
      if (!read(FEATURE_DOC).includes(token))
        problems.push(`${FEATURE_DOC}: does not name ${token}`);
      if (!existsSync(join(root, token))) problems.push(`${token} does not exist`);
    }
    // The About feature details point at the new file.
    const about = read(ABOUT_DOC);
    if (!about.includes('plain-words-help.md')) problems.push(`${ABOUT_DOC}: no link to the help`);
    if (!/About this help/.test(about)) problems.push(`${ABOUT_DOC}: no About this help`);
    expect(problems).toEqual([]);
  });

  it("the README's commands are the real ones", () => {
    const section = sectionOf(read(README), README_HEADING);
    expect(section, `${README} has "${README_HEADING}"`).not.toBeNull();
    const text = section ?? '';
    const scripts = (JSON.parse(read(CATALOG_PACKAGE)) as { scripts: Record<string, string> })
      .scripts;
    const sources: Record<string, string> = {
      'help:review': 'packages/catalog/scripts/review-pages.ts',
      'help:approve': 'packages/catalog/scripts/approve-help.ts',
    };
    for (const [name, file] of Object.entries(sources)) {
      // The script exists under that name, runs that file, and the README shows its command.
      expect(scripts[name], `${name} is a script`).toContain(file.split('/').pop());
      expect(text, `README shows ${name}`).toContain(`pnpm --filter @rampart/catalog ${name}`);
    }
    // Every flag the README names is one the script reads, and the other way round.
    const flags: Record<string, string[]> = {
      'help:review': ['--out'],
      'help:approve': ['--family', '--by', '--on'],
    };
    for (const [name, list] of Object.entries(flags)) {
      const source = read(sources[name] ?? '');
      for (const flag of list) {
        expect(source, `${name} reads ${flag}`).toContain(`'${flag}'`);
        expect(text, `README names ${flag}`).toContain(flag);
      }
    }
    // What each refuses, in the README's words: the messages come from the scripts.
    expect(read(sources['help:review'] ?? '')).toContain('--out <folder> is required');
    expect(text).toMatch(/absolute/i);
    expect(text).toMatch(/--out/);
    expect(text).toMatch(/unknown family/i);
    expect(text).toMatch(/real date/i);
    expect(text).toMatch(/not drafted/i);
    expect(text).toMatch(/unchanged|no change/i);
    const approve = read(sources['help:approve'] ?? '');
    for (const message of ['unknown family', 'needs a name', 'real date', 'not drafted yet']) {
      expect(approve, message).toContain(message);
    }
  });
});
