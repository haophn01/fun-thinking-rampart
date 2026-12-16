import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  AI_CHECK_KEYS,
  AI_CHECK_LABELS,
  AI_DEFAULT_MODEL,
  AI_DRAFT_CHIP,
  AI_FALLBACK_MODEL,
  AI_SENT_NOTE,
  AI_SESSION_NOTE,
} from '../../apps/api/src/contract/ai';
import { DEFAULT_OLLAMA_URL } from '../../apps/api/src/ai/ollama.ts';
import { LIVE_PROMPT_VERSION, PROMPT_VERSIONS } from '../../apps/api/src/ai/prompt.ts';
import { bannedWordsIn } from '../../apps/api/src/contract/ops';

// The AI drafts docs (sprint ai-drafts, X1): the user guide's section and its IT helper part, the
// install guide's Ollama section, SECURITY.md's section on the model, the feature doc and the
// brief's AI lines. What they cite is held to the repo, and what they say is held to the contract.

const root = join(import.meta.dirname, '..', '..');

const USER_GUIDE = 'USER-GUIDE.md';
const INSTALL_GUIDE = 'docs/install-guide.md';
const SECURITY = 'SECURITY.md';
const FEATURE_DOC = 'pod-docs/feature-details/ai-drafts.md';
const BRIEF = 'pod-docs/codebase-structure.md';
const DECISIONS = 'pod-docs/decisions.md';
/** What the drafts tab says under the chip of a draft the reviewed help guided. */
const HELP_NOTE = 'Guided by the reviewed plain-words help';

/** The user guide's section a shop reads, inside Part 6. */
const USER_HEADING = '### AI drafts';
/** The paragraph in the user guide's "Details for your IT helper" that holds the technical facts. */
const USER_HELPER_LABEL = '**AI drafts.**';
/** The install guide's section: its heading names the IT helper, so it is the helper's to read. */
const INSTALL_HEADING = '## AI drafts: Ollama, for your IT helper';
/** SECURITY.md's section inside the threat model. */
const SECURITY_HEADING = '### AI drafts: the model is an untrusted component';

const OLLAMA_DOWNLOAD = 'https://ollama.com/download';
const OWASP_LLM01 = 'https://genai.owasp.org/llm2026/llm012026-prompt-injection/';

/** Folders the build makes and git ignores: a doc may name them, and a clean clone has none. */
const GENERATED_PREFIXES = [
  'installer/.cache',
  'installer/out',
  'apps/api/dist',
  'apps/web/dist',
  'apps/api/data',
  'node_modules',
];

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

/** The `## ` section that holds line `index` of `text`: its heading line. */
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

/** Each AI part of the docs, or a problem naming the part that is missing. */
function aiParts(): { parts: { doc: string; text: string; from: string }[]; missing: string[] } {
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
      `${BRIEF} (its AI lines)`,
      brief
        .split('\n')
        .filter((line) => /\bAI\b|Ollama/.test(line))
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

describe('the AI drafts docs', () => {
  it('the AI drafts docs cite only what exists', () => {
    const { parts, missing } = aiParts();
    const problems = [...missing];
    for (const { doc, text, from } of parts) problems.push(...citationProblems(doc, text, from));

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
    expect(problems).toEqual([]);
  });

  it("the install guide's Ollama steps", () => {
    const install = read(INSTALL_GUIDE);
    const section = sectionOf(install, INSTALL_HEADING);
    expect(section, `${INSTALL_GUIDE} has "${INSTALL_HEADING}"`).not.toBeNull();
    const text = section ?? '';

    // Where Ollama comes from: its own download page, linked, never a copy of its steps.
    expect(text).toContain(`](${OLLAMA_DOWNLOAD})`);
    // The model to pull, and the fallback, as the contract names them.
    expect(text).toContain(`ollama pull ${AI_DEFAULT_MODEL}`);
    expect(text).toContain(`ollama pull ${AI_FALLBACK_MODEL}`);
    // What a model needs.
    expect(text).toMatch(/4–8 GB of memory/);
    expect(text).toMatch(/2–5 GB of disk/);

    // Nothing in the repo bundles Ollama or a model: Setup's components, the app folder's bundles
    // and Setup's own files name neither, and git tracks no model or Ollama program.
    const components = JSON.parse(read('installer/components.json')) as unknown;
    expect(JSON.stringify(components)).not.toMatch(/ollama/i);
    const assemble = read('installer/assemble.ts');
    const bundles = /export const BUNDLES = \[([^\]]*)\]/.exec(assemble)?.[1] ?? '';
    expect(bundles).toContain("'server'");
    expect(bundles).not.toContain('ai-bench');
    const tracked = trackedFiles();
    const installerMentions = tracked
      .filter((path) => path.startsWith('installer/'))
      .filter((path) => /ollama/i.test(readFileSync(join(root, path), 'latin1')));
    expect(installerMentions).toEqual([]);
    const programs = tracked.filter((path) =>
      /\.(gguf|safetensors|ggml)$|(^|\/)ollama[^/]*\.(exe|zip)$|(^|\/)OllamaSetup\.exe$/i.test(
        path,
      ),
    );
    expect(programs).toEqual([]);
  });

  it('the threat model names the model', () => {
    const security = read(SECURITY);
    const threatStart = security.indexOf('\n## Threat model (STRIDE)\n');
    const threatEnd = security.indexOf('\n## ', threatStart + 1);
    expect(threatStart).toBeGreaterThan(-1);
    const threat = security.slice(threatStart, threatEnd);

    // A `###` inside the threat model, not a `##` of its own.
    expect(threat.split('\n')).toContain(SECURITY_HEADING);
    // Its body, without the heading, says what the model is.
    const section = (sectionOf(security, SECURITY_HEADING) ?? '').slice(SECURITY_HEADING.length);
    expect(section).toMatch(/untrusted\s+component/i);
    // The injection risk, with OWASP's 2026 entry, and the controls that contain it.
    expect(section).toContain(OWASP_LLM01);
    expect(section).toMatch(/LLM01:2026/);
    expect(section).toMatch(/no\s+tools/i);
    expect(section).toMatch(/plain\s+text/i);
    expect(section).toMatch(/a\s+person\s+reviews\s+every\s+draft/i);
    // It cites the setting's (S1), the jobs' (J1) and the review api's (V1) tests.
    const files = testRefs(section).map((ref) => ref.file);
    for (const prefix of [
      'apps/api/src/ops/ai.test.ts',
      'apps/api/src/ai/jobs.test.ts',
      'apps/api/src/ssp-data/ai-drafts/',
    ]) {
      expect(
        files.some((file) => file.startsWith(prefix)),
        `cites a test in ${prefix}`,
      ).toBe(true);
    }
  });

  it("the user guide's AI drafts section is in plain words", () => {
    const user = read(USER_GUIDE);
    const section = sectionOf(user, USER_HEADING);
    expect(section, `${USER_GUIDE} has "${USER_HEADING}"`).not.toBeNull();
    const text = section ?? '';
    // It sits in a part a shop owner reads, not one for the IT helper.
    expect(enclosingTopHeading(user, user.indexOf(`\n${USER_HEADING}\n`))).not.toMatch(
      /\bIT (helper|administrator)\b/i,
    );

    expect(bannedWordsIn(text)).toEqual([]);
    // The seven checks, counted as the contract counts them, and the tab's note.
    expect(AI_CHECK_KEYS).toHaveLength(7);
    expect(text).toContain('seven ways');
    expect(text).toContain('passes all seven');
    expect(text).not.toMatch(/\bsix ways\b|\ball six\b/);
    expect(text).toContain(HELP_NOTE);
    // Model tags, the address and `ollama pull` lines are the IT helper's.
    for (const technical of [
      AI_DEFAULT_MODEL,
      AI_FALLBACK_MODEL,
      'ollama pull',
      new URL(DEFAULT_OLLAMA_URL).port,
    ]) {
      expect(text, technical).not.toContain(technical);
    }
    // What the screens say, word for word from the contract.
    for (const words of [
      AI_SENT_NOTE,
      AI_SESSION_NOTE,
      AI_DRAFT_CHIP,
      ...Object.values(AI_CHECK_LABELS),
    ]) {
      expect(text, words).toContain(words);
    }

    // The helper's paragraph names both models.
    const helper = labelledParagraph(user, USER_HELPER_LABEL) ?? '';
    expect(helper).toContain(AI_DEFAULT_MODEL);
    expect(helper).toContain(AI_FALLBACK_MODEL);
    expect(enclosingTopHeading(user, user.indexOf(`\n${USER_HELPER_LABEL}`))).toBe(
      '## Details for your IT helper',
    );
  });

  it('the feature details name the prompt versions and checks the code has', () => {
    const feature = read(FEATURE_DOC);
    expect(feature).toContain(`\`${LIVE_PROMPT_VERSION}\``);
    expect(feature).toContain('`LIVE_PROMPT_VERSION`');
    expect(feature).toContain('`PROMPT_FINGERPRINTS`');
    for (const version of PROMPT_VERSIONS) expect(feature, version).toContain(`\`${version}\``);
    for (const key of AI_CHECK_KEYS) expect(feature, key).toContain(`\`${key}\``);
    expect(feature).toContain(HELP_NOTE);
    // The deleted aliases, and the old count of checks, are gone.
    expect(feature).not.toMatch(/(?<![A-Z_])PROMPT_VERSION\b/);
    expect(feature).not.toMatch(/(?<![A-Z_])PROMPT_FINGERPRINT\b/);
    expect(feature).not.toMatch(/\bsix (check|mechanical)|\ball six\b|\b0 to 6\b/);
    // How a version goes live, and the bench arms.
    expect(feature).toContain('--prompts');
    expect(feature).toContain('bench_prompts');
    expect(feature).toMatch(/9 of 11/);
  });

  it('the security notes, the brief and the decisions say seven checks and the help', () => {
    const security = sectionOf(read(SECURITY), SECURITY_HEADING) ?? '';
    expect(security).toMatch(/Seven\s+mechanical\s+checks/);
    expect(security).toMatch(/outside\s+the\s+data\s+markers/);
    expect(security).toMatch(/line\s+breaks/);
    expect(security).toMatch(/control\s+characters/);
    expect(security).not.toMatch(/\bsix\b/i);
    const whole = read(SECURITY);
    expect(whole).not.toMatch(/\bsix checks\b/);
    for (const test of [
      '`apps/api/src/ai/rubric.test.ts` › no copied help',
      '`packages/catalog/src/help.test.ts` › text that would break the prompt',
      '`apps/api/src/ai/prompt.test.ts` › the arms carry the help outside the data markers',
    ]) {
      expect(security, test).toContain(test);
    }

    const brief = read(BRIEF);
    expect(brief).toContain('--prompts');
    expect(brief).toContain('bench_prompts');
    expect(brief).toContain('`LIVE_PROMPT_VERSION`');
    expect(brief).not.toMatch(/`rubric\.ts` the six checks/);

    const decisions = read(DECISIONS);
    const entry = decisions.split('\n## ').find((part) => part.includes('help-in-prompt')) ?? '';
    expect(entry, 'a decisions entry for sprint help-in-prompt').not.toBe('');
    for (const idea of [
      /fixed fixture help/,
      /ssp-draft-2/,
      /shop's own words/,
      /vouches for no name/,
      /checked on read/,
      /line breaks, control characters/,
    ]) {
      expect(entry, String(idea)).toMatch(idea);
    }
    expect(bannedWordsIn(entry)).toEqual([]);
  });
});
