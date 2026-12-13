import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ANTIVIRUS_SAMPLE_WARNING,
  BLOCKED_TEXT,
  NOT_CHECKED_TEXT,
  REFUSED_NEXT_STEPS,
  SCAN_STAMPS,
  THREAT_REFUSED_TEXT,
  UNCHECKED_REFUSED_TEXT,
  UPLOAD_STEPS,
} from '../../apps/api/src/contract/virus-check';
import { bannedWordsIn } from '../../apps/api/src/contract/ops';

// The virus check docs (sprint scan, X1): the user guide's section and its IT helper paragraph,
// the install guide's section on the antivirus, SECURITY.md's section in the threat model, the
// feature doc and the brief's lines. What they cite is held to the repo, what they promise
// ("Rampart only asks the antivirus, and changes none of its settings") to the code, and what
// they quote to the contract's words.

const root = join(import.meta.dirname, '..', '..');

const USER_GUIDE = 'USER-GUIDE.md';
const INSTALL_GUIDE = 'docs/install-guide.md';
const SECURITY = 'SECURITY.md';
const FEATURE_DOC = 'pod-docs/feature-details/virus-check.md';
const BRIEF = 'pod-docs/codebase-structure.md';

/** The user guide's section a shop reads, inside Part 6. */
const USER_HEADING = '### Virus check';
/** The paragraph in the user guide's "Details for your IT helper" with the technical facts. */
const USER_HELPER_LABEL = '**Virus check.**';
/** The install guide's section, in plain words. */
const INSTALL_HEADING = '## Your antivirus';
/** SECURITY.md's section inside the threat model. */
const SECURITY_HEADING = "### The virus check: Rampart only asks the PC's antivirus";

/** Folders the build makes and git ignores: a doc may name them, and a clean clone has none. */
const GENERATED_PREFIXES = [
  'installer/.cache',
  'installer/out',
  'apps/api/dist',
  'apps/web/dist',
  'apps/api/data',
  'node_modules',
];

/**
 * Values the guide quotes from the api's status checks and re-check. Importing those modules would
 * pull the file store into the root typecheck, so the test reads their source instead.
 */
function sourceValue(path: string, pattern: RegExp): string {
  const match = pattern.exec(read(path));
  expect(match, `${path} holds ${String(pattern)}`).not.toBeNull();
  return match?.[1] ?? '';
}
const STATUS_SOURCE = 'apps/api/src/ops/status.ts';
const RECHECK_SOURCE = 'apps/api/src/ops/recheck.ts';

/** Commands that change Windows Security's settings: nothing Rampart runs may hold one. */
const ANTIVIRUS_WRITES =
  /\b(?:Set|Add|Remove)-MpPreference\b|ExclusionPath|DisableRealtimeMonitoring/i;

function read(path: string): string {
  const full = join(root, path);
  expect(existsSync(full), `${path} exists`).toBe(true);
  return readFileSync(full, 'utf8').replace(/\r\n/g, '\n');
}

/**
 * The part of `text` from the line that is exactly `heading` up to the next heading of the same
 * or a higher level, or null when no line is `heading`.
 */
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

/** The `## ` heading of the section that holds offset `index` of `text`. */
function enclosingTopHeading(text: string, index: number): string {
  const before = text.slice(0, index).split('\n');
  for (let i = before.length - 1; i >= 0; i -= 1) {
    const line = before[i] ?? '';
    if (line.startsWith('## ')) return line;
  }
  return '';
}

/** The paragraph that opens with `label`, up to the next paragraph that opens with a bold label. */
function labelledParagraph(text: string, label: string): string | null {
  const start = text.indexOf(`\n${label}`);
  if (start === -1) return null;
  const rest = text.slice(start + 1);
  const next = rest.slice(label.length).search(/\n\*\*[^*\n]+\*\*|\n#{1,6} /);
  return next === -1 ? rest : rest.slice(0, label.length + next);
}

/** Backticked items in a text. */
function backticked(text: string): string[] {
  return [...text.matchAll(/`([^`\n]+)`/g)].map((m) => m[1] ?? '');
}

/** A path written out from the repo root: a slash, no placeholder, and a top folder the repo has. */
function repoPath(token: string): boolean {
  if (!token.includes('/') || /[\s<>{}*…:|=$"'\\]/.test(token)) return false;
  if (token.startsWith('http') || token.startsWith('--') || token.startsWith('/')) return false;
  const top = token.split('/')[0] ?? '';
  return top !== '' && !top.startsWith('@') && readdirSync(root).includes(top);
}

/** `` `file` › test name `` entries, one per line or joined by `; `. */
function testRefs(text: string): { file: string; name: string }[] {
  return [...text.matchAll(/`([^`\n]+)` › ([^;|\n]+?)(?=;|\||\n|$)/g)].map((m) => ({
    file: m[1] ?? '',
    name: (m[2] ?? '').trim().replace(/\.$/, ''),
  }));
}

/** What a doc's text cites that doesn't exist: paths, links (from `from`) and test names. */
function citationProblems(doc: string, text: string, from: string): string[] {
  const problems: string[] = [];
  for (const path of new Set(backticked(text).filter(repoPath))) {
    if (GENERATED_PREFIXES.some((prefix) => path.startsWith(prefix))) continue;
    if (!existsSync(join(root, path))) problems.push(`${doc}: ${path} does not exist`);
  }
  for (const m of text.matchAll(/\]\((?!https?:|#)([^)#\s]+)(?:#[^)]*)?\)/g)) {
    const target = m[1] ?? '';
    if (!existsSync(join(root, dirname(from), target))) {
      problems.push(`${doc}: link ${target} does not exist`);
    }
  }
  for (const ref of testRefs(text)) {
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
  return problems;
}

/** Each virus check part of the docs, or a problem naming the part that is missing. */
function virusParts(): { parts: { doc: string; text: string; from: string }[]; missing: string[] } {
  const user = read(USER_GUIDE);
  const install = read(INSTALL_GUIDE);
  const security = read(SECURITY);
  const brief = read(BRIEF);
  const found: [string, string | null, string][] = [
    [`${USER_GUIDE} ${USER_HEADING}`, sectionOf(user, USER_HEADING), USER_GUIDE],
    [`${USER_GUIDE} ${USER_HELPER_LABEL}`, labelledParagraph(user, USER_HELPER_LABEL), USER_GUIDE],
    [`${INSTALL_GUIDE} ${INSTALL_HEADING}`, sectionOf(install, INSTALL_HEADING), INSTALL_GUIDE],
    [`${SECURITY} ${SECURITY_HEADING}`, sectionOf(security, SECURITY_HEADING), SECURITY],
    [FEATURE_DOC, existsSync(join(root, FEATURE_DOC)) ? read(FEATURE_DOC) : null, FEATURE_DOC],
    [
      `${BRIEF} (its virus check lines)`,
      brief
        .split('\n')
        .filter((line) => /virus|antivirus|AMSI|EICAR/i.test(line))
        .join('\n') || null,
      BRIEF,
    ],
  ];
  const parts: { doc: string; text: string; from: string }[] = [];
  const missing: string[] = [];
  for (const [doc, text, from] of found) {
    if (text === null) missing.push(`${doc}: missing`);
    else parts.push({ doc, text, from });
  }
  return { parts, missing };
}

/** Every file git tracks, repo-relative with forward slashes. */
function trackedFiles(): string[] {
  return execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' })
    .split('\0')
    .filter((path) => path !== '');
}

describe('the virus check docs', () => {
  it('the virus check docs cite only what exists', () => {
    const { parts, missing } = virusParts();
    const problems = [...missing];
    for (const { doc, text, from } of parts) problems.push(...citationProblems(doc, text, from));

    // The brief's lines say never to scan EICAR on the dev PC.
    const briefLines = parts.find((part) => part.doc.startsWith(BRIEF))?.text ?? '';
    if (!/never scan EICAR/i.test(briefLines)) problems.push(`${BRIEF}: no "never scan EICAR"`);

    // The feature doc keeps the feature-details layout and names its tests.
    if (existsSync(join(root, FEATURE_DOC))) {
      const feature = read(FEATURE_DOC);
      for (const heading of [
        'What it is',
        'How it works',
        "Why it's this way",
        'Watch out',
        'Tests',
        'History',
      ]) {
        if (!feature.includes(`\n## ${heading}\n`)) {
          problems.push(`${FEATURE_DOC}: no "## ${heading}"`);
        }
      }
      if (testRefs(feature).length < 10) problems.push(`${FEATURE_DOC}: names under 10 tests`);
    }
    // The three feature docs the virus check changed link to it.
    for (const doc of ['status-page.md', 'evidence.md', 'policies.md']) {
      const text = read(`pod-docs/feature-details/${doc}`);
      if (!text.includes('](virus-check.md)')) problems.push(`${doc}: no link to virus-check.md`);
      problems.push(...citationProblems(doc, text, `pod-docs/feature-details/${doc}`));
    }
    expect(problems).toEqual([]);
  });

  it('support, never replace', () => {
    // The threat model holds a `###` for the antivirus, not a `##` of its own.
    const security = read(SECURITY);
    const threatStart = security.indexOf('\n## Threat model (STRIDE)\n');
    const threatEnd = security.indexOf('\n## ', threatStart + 1);
    expect(threatStart).toBeGreaterThan(-1);
    const threat = security.slice(threatStart, threatEnd);
    expect(threat.split('\n')).toContain(SECURITY_HEADING);
    // The threat model's opening names the antivirus among the parts.
    expect(threat.split('\n\n')[1] ?? '').toMatch(/antivirus/i);

    const section = (sectionOf(security, SECURITY_HEADING) ?? '').slice(SECURITY_HEADING.length);
    // The antivirus is a component Rampart only asks, never replaces or changes.
    expect(section).toMatch(/component\s+Rampart\s+only\s+asks/i);
    expect(section).toMatch(/never\s+replaces/i);
    expect(section).toMatch(/never\s+(?:starts|changes)/i);
    // AMSI gives no threat name, and its depth on PDFs and zips is unknown, so the PC's own
    // real-time protection still covers the stored files.
    expect(section).toMatch(/no\s+threat\s+name/i);
    expect(section).toMatch(/PDF/);
    expect(section).toMatch(/zip/i);
    expect(section).toMatch(/real-time\s+protection/i);
    // Files go as they are, so sample sending is named, with the Status page's warning.
    expect(section).toMatch(/sample/i);
    expect(section).toContain(ANTIVIRUS_SAMPLE_WARNING);
    // It cites the scanner's, the upload path's, the re-check's, the status check's and the real
    // AMSI's tests.
    const files = testRefs(section).map((ref) => ref.file);
    for (const file of [
      'apps/api/src/uploads/scan.test.ts',
      'apps/api/src/uploads/checked-upload.test.ts',
      'apps/api/src/uploads/blocked-download.test.ts',
      'apps/api/src/ops/recheck.test.ts',
      'apps/api/src/ops/status-virus.test.ts',
      'apps/api/src/ops/antivirus-probe.test.ts',
      'apps/api/src/uploads/amsi.test.ts',
    ]) {
      expect(files, `cites a test in ${file}`).toContain(file);
    }

    // The install guide says, in plain words, that no antivirus setting is changed, how to turn
    // Windows Security back on, and the sample warning.
    const install = sectionOf(read(INSTALL_GUIDE), INSTALL_HEADING);
    expect(install, `${INSTALL_GUIDE} has "${INSTALL_HEADING}"`).not.toBeNull();
    const text = install ?? '';
    expect(text).toMatch(/changes\s+none\s+of\s+its\s+settings/i);
    expect(text).toMatch(/Real-time protection/);
    expect(text).toContain(ANTIVIRUS_SAMPLE_WARNING);
    expect(bannedWordsIn(text)).toEqual([]);

    // And the code keeps the promise: nothing Rampart ships or runs changes Windows Security.
    const writers = trackedFiles()
      .filter((path) => /^(apps|installer|scripts)\//.test(path))
      .filter((path) => !/\.test\.tsx?$/.test(path))
      .filter((path) => /\.(ts|tsx|ps1|iss|cmd|bat|js|mjs)$/.test(path))
      .filter((path) => ANTIVIRUS_WRITES.test(readFileSync(join(root, path), 'utf8')));
    expect(writers).toEqual([]);
  });

  it("the user guide's virus check section is in plain words", () => {
    const user = read(USER_GUIDE);
    const section = sectionOf(user, USER_HEADING);
    expect(section, `${USER_GUIDE} has "${USER_HEADING}"`).not.toBeNull();
    const text = section ?? '';
    // It sits in a part a shop owner reads, not one for the IT helper.
    expect(enclosingTopHeading(user, user.indexOf(`\n${USER_HEADING}\n`))).toBe(
      '## Part 6: Keeping Rampart healthy',
    );

    expect(bannedWordsIn(text)).toEqual([]);
    // AMSI and the error codes are the IT helper's.
    for (const technical of ['AMSI', 'upload_threat_found', 'upload_not_checked', 'SHA-256']) {
      expect(text, technical).not.toContain(technical);
    }
    // What the screens say, word for word from the contract and the Status page.
    for (const words of [
      ...UPLOAD_STEPS,
      ...Object.values(SCAN_STAMPS),
      THREAT_REFUSED_TEXT('report.pdf'),
      NOT_CHECKED_TEXT,
      UNCHECKED_REFUSED_TEXT,
      BLOCKED_TEXT,
      ...REFUSED_NEXT_STEPS,
      ANTIVIRUS_SAMPLE_WARNING,
      sourceValue(STATUS_SOURCE, /ANTIVIRUS_LINES = \{[^}]*?\bnone: '([^']+)'/),
      sourceValue(STATUS_SOURCE, /STORED_FILES_LINES = \{[^}]*?\bnever: '([^']+)'/),
      'Check all files now',
    ]) {
      expect(text, words).toContain(words);
    }
    // The facts a shop owner needs, in plain words.
    expect(text).toMatch(/never changes/i);
    expect(text).toMatch(/inside a PDF/i);
    expect(text).toMatch(/1 am and 4 am/);
    const limit = sourceValue(RECHECK_SOURCE, /^export const UNANSWERED_LIMIT = (\d+);$/m);
    expect(text).toContain(`${limit} files in a row`);

    // The helper's paragraph names AMSI and the error codes, under "Details for your IT helper".
    const helper = labelledParagraph(user, USER_HELPER_LABEL) ?? '';
    expect(helper).toContain('AMSI');
    expect(helper).toContain('upload_threat_found');
    expect(helper).toContain('upload_not_checked');
    expect(helper).toContain('file_threat_blocked');
    expect(enclosingTopHeading(user, user.indexOf(`\n${USER_HELPER_LABEL}`))).toBe(
      '## Details for your IT helper',
    );
  });
});
