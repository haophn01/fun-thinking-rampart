import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, normalize } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '..', '..');

const INSTALLED_DOC = 'pod-docs/feature-details/installed-mode.md';
const BRIEF = 'pod-docs/codebase-structure.md';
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
});
