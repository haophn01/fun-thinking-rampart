import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, normalize } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '..', '..');

const INSTALLED_DOC = 'pod-docs/feature-details/installed-mode.md';
const BRIEF = 'pod-docs/codebase-structure.md';
/** The installer sprint's docs: the brief and the four feature docs it touches. */
const INSTALLER_DOCS = [
  BRIEF,
  INSTALLED_DOC,
  'pod-docs/feature-details/first-run-wizard.md',
  'pod-docs/feature-details/status-page.md',
  'pod-docs/feature-details/setup-and-sign-in.md',
] as const;
/** The backup-update sprint's docs: the brief and the six feature docs it touches or adds. */
const BACKUP_DOCS = [
  BRIEF,
  INSTALLED_DOC,
  'pod-docs/feature-details/first-run-wizard.md',
  'pod-docs/feature-details/status-page.md',
  'pod-docs/feature-details/backups.md',
  'pod-docs/feature-details/updates.md',
  'pod-docs/feature-details/setup-and-sign-in.md',
] as const;
/** The two docs this sprint adds keep the feature-details layout. */
const NEW_DOCS = ['pod-docs/feature-details/backups.md', 'pod-docs/feature-details/updates.md'];
/** The cui-and-open sprint's docs: the brief and the five feature docs it adds or changes. */
const CUI_DOC = 'pod-docs/feature-details/cui-files.md';
const CUI_OPEN_DOCS = [
  BRIEF,
  CUI_DOC,
  'pod-docs/feature-details/evidence.md',
  'pod-docs/feature-details/backups.md',
  'pod-docs/feature-details/updates.md',
  INSTALLED_DOC,
] as const;
/**
 * Files the same sprint writes in the same wave (the notices, the helper's docs, W1's screens and
 * their tests): a doc may name them before they land. Once one exists, it is checked like any other.
 */
const PLANNED_FILES = new Set([
  'THIRD-PARTY-NOTICES.md',
  'docs/helper-guide.md',
  'docs/hardening-guide.md',
  'docs/ssp-rampart.md',
  'docs/esp-helper.md',
  'apps/web/src/pages/settings/CuiFilesPanel.tsx',
  'apps/web/src/pages/settings/cui-files.test.tsx',
  'apps/web/src/pages/evidence/cui-upload.test.tsx',
]);
/** A planned file that has not landed yet. */
const notYet = (path: string): boolean => PLANNED_FILES.has(path) && !existsSync(join(root, path));
/** Where an error code, or any other snake_case name a doc cites, must be written in the code. */
const CODE_FOLDERS = ['apps/api', 'apps/web/src', 'installer'];
/** Names a doc may write that are not in the code: a GitHub event and a Caddy option. */
const NOT_CODE_NAMES = new Set(['pull_request', 'skip_install_trust']);
/** Folders the build makes and git ignores: a doc may name them, and a clean clone has none. */
const GENERATED_PREFIXES = [
  'installer/.cache',
  'installer/out',
  'apps/api/dist',
  'apps/web/dist',
  'apps/api/data',
  'node_modules',
];

/** `sslmode` values: hyphenated words that a paragraph about startup rules may name. */
const NOT_RULES = new Set(['verify-ca', 'verify-full']);

/** A path written out in full from the repo root: its first folder is one the repo has. */
function startsAtRepoRoot(path: string): boolean {
  const top = path.split('/')[0] ?? '';
  return top !== '' && !top.startsWith('@') && readdirSync(root).includes(top);
}
/** Where startup rules are defined: static ones as `id: '<rule>'`, runtime ones as a quoted code. */
const STARTUP = 'apps/api/src/security/startup.ts';
const INSTALLED_START = 'apps/api/src/security/installed-start.ts';

function read(path: string): string {
  return readFileSync(join(root, path), 'utf8').replace(/\r\n/g, '\n');
}

/** Backticked items in a text. */
function backticked(text: string): string[] {
  return [...text.matchAll(/`([^`\n]+)`/g)].map((m) => m[1] ?? '');
}

/** A repo path a doc cites: it has a slash and no placeholder, wildcard, URL or command. */
function looksLikeRepoPath(token: string): boolean {
  if (!token.includes('/') || /[\s<>{}*…:|=$"']/.test(token)) return false;
  return !token.startsWith('http') && !token.startsWith('--') && !token.startsWith('./');
}

function pathProblem(path: string): string | null {
  if (isAbsolute(path) || normalize(path).startsWith('..')) return `${path}: not repo-relative`;
  return existsSync(join(root, path)) ? null : `${path}: does not exist`;
}

/** `` `file` › test name `` entries joined by `; `, as SECURITY.md writes them. */
function testRefs(text: string): { file: string; name: string }[] {
  return [...text.matchAll(/`([^`\n]+)` › ([^;|\n]+?)(?=;|\||\n|$)/g)].map((m) => ({
    file: m[1] ?? '',
    name: (m[2] ?? '').trim().replace(/\.$/, ''),
  }));
}

/** A rule id: lower-case words joined by hyphens. */
const RULE_ID = /^[a-z0-9]+(?:-[a-z0-9]+)+$/;

/**
 * The rule ids a doc names: the backticked ids in each paragraph or bullet (with its indented
 * sub-items) that says "startup rule".
 */
function namedRules(text: string): string[] {
  const blocks: string[] = [];
  for (const line of text.split('\n')) {
    const previous = blocks.pop();
    if (previous === undefined) blocks.push(line);
    else if (/^\s+\S/.test(line)) blocks.push(`${previous}\n${line}`);
    else blocks.push(previous, line);
  }
  const ids = new Set<string>();
  for (const block of blocks) {
    if (!/startup rules?/i.test(block)) continue;
    for (const token of backticked(block)) if (RULE_ID.test(token)) ids.add(token);
  }
  return [...ids];
}

/** The ids installed mode defines: the static rules for it, and the runtime checks' codes. */
function definedInstalledRules(): { staticIds: string[]; runtimeIds: string[] } {
  const startup = read(STARTUP);
  const staticIds = [...startup.matchAll(/id: '([a-z0-9-]+)'/g)].map((m) => m[1] ?? '');
  const runtimeSource = read(INSTALLED_START);
  const codes = /const INSTALLED_START_RULE_IDS = \[([^\]]*)\]/.exec(runtimeSource)?.[1] ?? '';
  const runtimeIds = [...codes.matchAll(/'([a-z0-9-]+)'/g)].map((m) => m[1] ?? '');
  return { staticIds, runtimeIds };
}

/** The text of every source file under `CODE_FOLDERS`, joined, for "is this name in the code". */
function sourceText(): string {
  const parts: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory()) {
        if (['node_modules', 'dist', 'data', '.cache', 'out'].includes(entry.name)) continue;
        walk(path);
      } else if (/\.(ts|tsx|iss|sql)$/.test(entry.name)) {
        parts.push(readFileSync(join(root, path), 'utf8'));
      }
    }
  };
  for (const folder of CODE_FOLDERS) walk(folder);
  return parts.join('\n');
}

describe('the installed-mode docs', () => {
  it('installed-mode.md cites only files and tests that exist', () => {
    const text = read(INSTALLED_DOC);
    const problems: string[] = [];

    const paths = backticked(text).filter(looksLikeRepoPath);
    expect(paths.length).toBeGreaterThan(10);
    for (const path of paths) {
      const problem = pathProblem(path);
      if (problem !== null) problems.push(problem);
    }

    // Markdown links resolve from the doc's own folder.
    for (const m of text.matchAll(/\]\((?!https?:|#)([^)#\s]+)(?:#[^)]*)?\)/g)) {
      const target = m[1] ?? '';
      if (!existsSync(join(root, dirname(INSTALLED_DOC), target))) {
        problems.push(`${target}: link target does not exist`);
      }
    }

    const refs = testRefs(text);
    expect(refs.length).toBeGreaterThan(8);
    for (const ref of refs) {
      const full = join(root, ref.file);
      if (!existsSync(full) || !statSync(full).isFile()) {
        problems.push(`${ref.file}: test file does not exist`);
        continue;
      }
      const source = readFileSync(full, 'utf8');
      const found = ["'", '"', '`'].some((q) => source.includes(`${q}${ref.name}${q}`));
      if (!found) problems.push(`${ref.file}: no test named "${ref.name}"`);
    }
    expect(problems).toEqual([]);
  });

  it('the docs name only real startup rules', () => {
    const { staticIds, runtimeIds } = definedInstalledRules();
    expect(runtimeIds).toEqual([
      'installed-data-dir',
      'installed-key-unreadable',
      'installed-key-not-locked',
      'installed-file-store',
      'installed-database-password',
      'installed-database-unreachable',
      'installed-limited-role',
      'installed-schema-not-current',
    ]);
    const defined = new Set([...staticIds, ...runtimeIds]);

    const problems: string[] = [];
    for (const doc of [INSTALLED_DOC, BRIEF]) {
      const named = namedRules(read(doc));
      expect(named.length, `${doc} names no startup rule`).toBeGreaterThan(0);
      for (const id of named) {
        if (!defined.has(id)) problems.push(`${doc}: ${id} is not a startup rule`);
      }
    }

    // installed-mode.md names every rule that only installed mode adds, so none goes unexplained.
    const named = new Set(namedRules(read(INSTALLED_DOC)));
    const installedOnly = [...defined].filter((id) =>
      /^(installed-|one-mode-only$|data-dir-needs-installed$|database-remote-needs-tls$)/.test(id),
    );
    for (const id of installedOnly) {
      if (!named.has(id)) problems.push(`${INSTALLED_DOC}: does not name ${id}`);
    }
    expect(problems).toEqual([]);
  });

  it('the installer docs cite only what exists', () => {
    const { staticIds, runtimeIds } = definedInstalledRules();
    const defined = new Set([...staticIds, ...runtimeIds]);
    const problems: string[] = [];
    for (const doc of INSTALLER_DOCS) {
      if (!existsSync(join(root, doc))) {
        problems.push(`${doc}: does not exist`);
        continue;
      }
      const text = read(doc);
      if (/arrives? with N1/i.test(text)) problems.push(`${doc}: still says "arrives with N1"`);

      for (const path of backticked(text).filter(looksLikeRepoPath).filter(startsAtRepoRoot)) {
        if (GENERATED_PREFIXES.some((prefix) => path.startsWith(prefix))) continue;
        const problem = pathProblem(path);
        if (problem !== null) problems.push(`${doc}: ${problem}`);
      }
      for (const m of text.matchAll(/\]\((?!https?:|#)([^)#\s]+)(?:#[^)]*)?\)/g)) {
        const target = m[1] ?? '';
        if (!existsSync(join(root, dirname(doc), target))) {
          problems.push(`${doc}: ${target}: link target does not exist`);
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
      for (const id of namedRules(text)) {
        if (!defined.has(id) && !NOT_RULES.has(id)) {
          problems.push(`${doc}: ${id} is not a startup rule`);
        }
      }
    }
    expect(problems).toEqual([]);
  });

  it('the backup and update docs cite only what exists', () => {
    const corpus = sourceText();
    const problems: string[] = [];
    for (const doc of NEW_DOCS) {
      if (!existsSync(join(root, doc))) {
        problems.push(`${doc}: does not exist`);
        continue;
      }
      for (const heading of [
        'What it is',
        'How it works',
        "Why it's this way",
        'Watch out',
        'Tests',
        'History',
      ]) {
        if (!read(doc).includes(`\n## ${heading}\n`)) problems.push(`${doc}: no "## ${heading}"`);
      }
    }
    const { staticIds, runtimeIds } = definedInstalledRules();
    const defined = new Set([...staticIds, ...runtimeIds]);
    for (const doc of BACKUP_DOCS) {
      if (!existsSync(join(root, doc))) continue;
      const text = read(doc);
      // Words that were true before this sprint and are now wrong.
      for (const stale of [
        /(?:are|is) sprint backup-update's/i,
        /aren't on the branch/i,
        /isn't on the branch/i,
        /refuses any other installed version/i,
      ]) {
        if (stale.test(text)) problems.push(`${doc}: still says ${String(stale)}`);
      }
      for (const path of backticked(text).filter(looksLikeRepoPath).filter(startsAtRepoRoot)) {
        if (GENERATED_PREFIXES.some((prefix) => path.startsWith(prefix))) continue;
        const problem = pathProblem(path);
        if (problem !== null) problems.push(`${doc}: ${problem}`);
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
      // An error code (or any other snake_case name) is written somewhere in the code.
      for (const token of new Set(
        backticked(text).filter((t) => /^[a-z]+(?:_[a-z0-9]+)+$/.test(t)),
      )) {
        if (!NOT_CODE_NAMES.has(token) && !corpus.includes(token))
          problems.push(`${doc}: ${token} is not in the code`);
      }
      for (const id of namedRules(text)) {
        if (!defined.has(id) && !NOT_RULES.has(id)) {
          problems.push(`${doc}: ${id} is not a startup rule`);
        }
      }
    }
    expect(problems).toEqual([]);
  });

  it('the cui-and-open docs cite only what exists', () => {
    const corpus = sourceText();
    const { staticIds, runtimeIds } = definedInstalledRules();
    const defined = new Set([...staticIds, ...runtimeIds]);
    const problems: string[] = [];

    // cui-files.md is new and keeps the feature-details layout.
    expect(existsSync(join(root, CUI_DOC)), `${CUI_DOC} exists`).toBe(true);
    for (const heading of [
      'What it is',
      'How it works',
      "Why it's this way",
      'Watch out',
      'Tests',
      'History',
    ]) {
      if (!read(CUI_DOC).includes(`\n## ${heading}\n`)) {
        problems.push(`${CUI_DOC}: no "## ${heading}"`);
      }
    }

    for (const doc of CUI_OPEN_DOCS) {
      const text = read(doc);
      for (const path of backticked(text).filter(looksLikeRepoPath).filter(startsAtRepoRoot)) {
        if (notYet(path)) continue;
        if (GENERATED_PREFIXES.some((prefix) => path.startsWith(prefix))) continue;
        const problem = pathProblem(path);
        if (problem !== null) problems.push(`${doc}: ${problem}`);
      }
      for (const m of text.matchAll(/\]\((?!https?:|#)([^)#\s]+)(?:#[^)]*)?\)/g)) {
        const target = m[1] ?? '';
        if (!existsSync(join(root, dirname(doc), target))) {
          problems.push(`${doc}: ${target}: link target does not exist`);
        }
      }
      for (const ref of testRefs(text)) {
        if (notYet(ref.file)) continue;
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
      for (const token of new Set(
        backticked(text).filter((t) => /^[a-z]+(?:_[a-z0-9]+)+$/.test(t)),
      )) {
        if (!NOT_CODE_NAMES.has(token) && !corpus.includes(token)) {
          problems.push(`${doc}: ${token} is not in the code`);
        }
      }
      for (const id of namedRules(text)) {
        if (!defined.has(id) && !NOT_RULES.has(id)) {
          problems.push(`${doc}: ${id} is not a startup rule`);
        }
      }
      // Words that were true before this sprint and are now wrong.
      for (const stale of [
        /only a reference to where the file really lives/i,
        /files of CUI-flagged evidence are references, not stored files/i,
        /No CUI in V1/,
        /still runs the human's live install as the superuser until sprint cui-and-open/i,
        /written here from the sprint contract/i,
        /must carry a source offer before any `?Setup\.exe`? is given out \(sprint cui-and-open\)/i,
      ]) {
        if (stale.test(text)) problems.push(`${doc}: still says ${String(stale)}`);
      }
    }

    // What cui-files.md says about the sealed store is what the code pins.
    const cui = read(CUI_DOC);
    expect(read('apps/api/src/security/secrets.ts')).toContain('rampart cui-file v1');
    expect(read('apps/api/storage/encrypted.ts')).toContain('RCUI');
    expect(read('apps/api/src/contract/ops.ts')).toContain('CUI_CHECKLIST');
    for (const phrase of [
      'AES-256-GCM',
      'rampart cui-file v1',
      'RCUI',
      'HKDF',
      'GET /api/ops/cui-files',
      'PUT /api/ops/cui-files',
      'ops.cui_files_changed',
      'cui_file_refused',
      'cui_files_unavailable',
      'CUI_CHECKLIST',
      'Defender',
    ]) {
      if (!cui.includes(phrase)) problems.push(`${CUI_DOC}: does not say ${phrase}`);
    }

    // The brief, backups and the move: `export` is the engine's own entry, not one of its commands.
    expect(read('apps/api/ops/backup/cli.ts')).toContain("'export'");
    const brief = read(BRIEF);
    for (const phrase of [
      'backup.js export',
      'docs/runbook-move-to-installer.md',
      '/about',
      '/api/ops/cui-files',
    ]) {
      if (!brief.includes(phrase)) problems.push(`${BRIEF}: does not say ${phrase}`);
    }
    const backups = read('pod-docs/feature-details/backups.md');
    for (const phrase of ['storage_key', 'export']) {
      if (!backups.includes(phrase)) problems.push(`backups.md: does not say ${phrase}`);
    }
    expect(read('pod-docs/feature-details/evidence.md')).toContain('cui-files.md');

    expect(problems).toEqual([]);
  });
});
