import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  RULES,
  checkSnapshot,
  describeFinding,
  isExcluded,
  isTestFixture,
  loadSnapshotConfig,
  readSnapshotConfig,
  scanText,
  secretFileKind,
  snapshotFiles,
  trackedFiles,
  type Finding,
  type RuleId,
  type SnapshotConfig,
} from '../../scripts/public-snapshot.ts';

// The public snapshot (sprint cui-and-open, H1) is `git ls-files` minus the exclusions in
// scripts/public-snapshot.json. These tests hold every file in it to the snapshot's rules, so a
// change that adds a personal path, an address, a session link or a key fails here, not after
// publishing. The samples below are put together at run time, so this file never holds one.

const root = join(import.meta.dirname, '..', '..');
const AUDIT = 'docs/public-release-audit.md';

const config = loadSnapshotConfig(root);
const check = checkSnapshot(root, config);

/** A finding as `path:line rule`: never the matched text, which may be private. */
const described = (findings: Finding[]) => findings.map(describeFinding);

/** The rules `text` breaks, as `scanText` finds them in a made-up file. */
function rulesIn(text: string, path = 'docs/sample.md', excluded: string[] = []): RuleId[] {
  return scanText(path, text, excluded).map((finding) => finding.rule);
}

const bs = '\\';
const at = '@';
const winPath = (...parts: string[]) => parts.join(bs);
/** Text put together from parts, so this file never holds the whole of a sample. */
const cat = (...parts: string[]) => parts.join('');

describe('the public snapshot', () => {
  it('the public snapshot holds no private data', () => {
    // What it is: every tracked file but the excluded ones, pod-docs/ among them by default.
    const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' })
      .split('\0')
      .filter((path) => path !== '');
    expect(trackedFiles(root)).toEqual(tracked);
    const kept = tracked.filter(
      (path) =>
        !config.exclude.some((entry) =>
          entry.path.endsWith('/') ? path.startsWith(entry.path) : path === entry.path,
        ),
    );
    expect(snapshotFiles(tracked, config)).toEqual(kept);
    expect(check.files).toEqual(kept);
    expect(kept.length).toBeGreaterThan(500);
    expect(config.exclude.map((entry) => entry.path)).toContain('pod-docs/');
    expect(kept.some((path) => path.startsWith('pod-docs/'))).toBe(false);
    for (const entry of [...config.exclude, ...config.allow]) {
      expect(entry.reason.trim().length, entry.path).toBeGreaterThan(10);
    }

    // A Windows profile path, or a personal project folder, in any spelling a file holds it.
    expect(rulesIn(`cd ${winPath('C:', 'Users', 'alice', 'repo')}`)).toEqual(['profile-path']);
    expect(rulesIn(`'${winPath('C:', '', 'Users', '', 'alice')}'`)).toEqual(['profile-path']);
    expect(rulesIn(`see ${['C:', 'Users', 'alice', 'x'].join('/')}`)).toEqual(['profile-path']);
    expect(rulesIn(`cd ${['', 'home', 'alice', 'work'].join('/')}`)).toEqual(['profile-path']);
    expect(rulesIn(`open ${['', 'Users', 'alice', 'x'].join('/')}`)).toEqual(['profile-path']);
    expect(rulesIn(`$Repo = '${winPath('D:', 'Projects', 'Thing')}'`)).toEqual(['project-path']);
    expect(rulesIn(winPath('E:', 'source', 'repos', 'x'))).toEqual(['project-path']);
    // Windows' own profiles and placeholders aren't anyone's.
    expect(rulesIn(winPath('C:', 'Users', 'Public', 'Desktop'))).toEqual([]);
    expect(rulesIn(winPath('C:', 'Users', '<you>', 'Desktop'))).toEqual([]);
    expect(rulesIn(winPath('C:', 'ProgramData', 'Rampart'))).toEqual([]);

    // An address, unless it is noreply, example.com, example.org or .invalid.
    expect(rulesIn(`write to ${['jo.smith', 'gmail.com'].join(at)}`)).toEqual(['email']);
    expect(rulesIn(`a ${['a', 'x.com'].join(at)}`)).toEqual(['email']);
    for (const fine of [
      ['noreply', 'anthropic.com'],
      ['12345+someone', 'users.noreply.github.com'],
      ['admin', 'example.com'],
      ['Admin', 'Example.COM'],
      ['ops', 'mail.example.org'],
      ['nobody', 'shop.invalid'],
    ]) {
      expect(rulesIn(`mail ${fine.join(at)} here`), fine.join(at)).toEqual([]);
    }
    // A URL's user and password are not an address (a key in one is gitleaks' to find).
    expect(rulesIn(`postgres://tool:pw${at}db.internal.net:5432/rampart`)).toEqual([]);
    expect(rulesIn(`https://k:secret${at}objects.example.test`)).toEqual([]);
    // Package names and versions aren't addresses either.
    expect(rulesIn('"@types/node": "^24.19.2", vitest@5.1.1')).toEqual([]);

    // A session link or an AI session trailer.
    expect(rulesIn(cat('https://claude.ai/code/', 'session_01AbCdEf'))).toEqual(['session-url']);
    expect(rulesIn(cat('see https://chatgpt.com/', 'share/abc-123'))).toEqual(['session-url']);
    expect(rulesIn(cat('Claude', '-Session: x'))).toEqual(['ai-trailer']);
    expect(rulesIn(cat('Co-Authored-', 'By: Claude <x>'))).toEqual(['ai-trailer']);
    expect(rulesIn('Signed-off-by: A Person')).toEqual([]);

    // A PEM private key with its body; a test that names only the header holds no key.
    const header = cat('-----BEGIN PRIV', 'ATE KEY-----');
    expect(rulesIn(`${header}\n${'MIIEv'.repeat(13)}\n`)).toEqual(['pem-private-key']);
    expect(rulesIn(`'${header}\\n${'MIIEv'.repeat(13)}'`)).toEqual(['pem-private-key']);
    expect(rulesIn(cat('-----BEGIN RSA PRIV', 'ATE KEY-----\r\n', 'A'.repeat(64)))).toEqual([
      'pem-private-key',
    ]);
    expect(rulesIn(`expect(key).toMatch(/^${header}\\n/);`)).toEqual([]);

    // Code that reads an excluded folder would fail once that folder is gone.
    expect(rulesIn(`read('pod-docs/x.md')`, 'tests/repo/x.test.ts', ['pod-docs/'])).toEqual([
      'excluded-path-read',
    ]);
    expect(rulesIn(`// see (pod-docs/x.md)`, 'tests/repo/x.test.ts', ['pod-docs/'])).toEqual([]);
    expect(rulesIn(`"pod-docs/x.md"`, 'docs/a.md', ['pod-docs/'])).toEqual([]);

    // A finding names its line, and is shown without its text.
    const [found] = scanText('a.md', `one\ntwo ${['a', 'x.com'].join(at)}\n`, []);
    expect(found).toMatchObject({ path: 'a.md', line: 2, rule: 'email' });
    expect(found && describeFinding(found)).toBe('a.md:2 email');

    // The snapshot itself: nothing but what an allowance lists, each with its reason.
    expect(check.badAllowances.map((bad) => `${bad.allowance.path}: ${bad.why}`)).toEqual([]);
    expect(described(check.findings)).toEqual([]);
    expect(check.allowed.length).toBeGreaterThan(0);
  });

  it('no secret file goes public', () => {
    for (const [path, kind] of [
      ['.env', 'env'],
      ['apps/api/.env.local', 'env'],
      ['install/rampart.env', 'env'],
      ['data/rampart.sqlite', 'database'],
      ['data/rampart.sqlite-wal', 'database'],
      ['backups/customer.db', 'database'],
      ['dump/rampart.dump', 'database'],
      ['place/Rampart-backup-20261203T000000Z.rampart', 'database'],
      ['key/rampart-secret.key', 'key'],
      ['key/database-password', 'key'],
      ['home/id_ed25519', 'key'],
      ['certs/client.p12', 'key'],
      ['certs/server.pem', 'pem'],
    ] as const) {
      expect(secretFileKind(path), path).toBe(kind);
    }
    for (const path of [
      'apps/api/src/security/secret-key.ts',
      'apps/api/src/security/secrets.ts',
      'apps/api/src/config/env.ts',
      'docs/rampart.env.md',
      'apps/api/src/auth/password.ts',
    ]) {
      expect(secretFileKind(path), path).toBeNull();
    }

    expect(isTestFixture('apps/api/ops/backup/testing/format-1-sample.rampart')).toBe(true);
    expect(isTestFixture('tests/fixtures/supply-chain/audit-high.json')).toBe(true);
    expect(isTestFixture('apps/api/src/security/key-acl.test.ts')).toBe(true);
    expect(isTestFixture('apps/api/data/rampart-secret.key')).toBe(false);
    expect(isTestFixture('key/rampart-secret.key')).toBe(false);

    // An allowance can let a test fixture through, never a key, env or database file elsewhere.
    const lenient: SnapshotConfig = {
      exclude: [],
      allow: [
        {
          path: 'key/rampart-secret.key',
          rule: 'secret-file',
          match: 'rampart-secret.key',
          reason: 'no',
        },
      ],
    };
    expect(() =>
      readSnapshotConfig(
        JSON.stringify({ exclude: [], allow: [{ ...lenient.allow[0], rule: 'nope' }] }),
      ),
    ).toThrow(/rule/);
    expect(() =>
      readSnapshotConfig(JSON.stringify({ exclude: [{ path: 'pod-docs/' }], allow: [] })),
    ).toThrow(/reason/);
    expect(RULES).toContain('secret-file');
    const refused = checkSnapshot(root, {
      exclude: config.exclude,
      allow: [
        ...config.allow,
        ...lenient.allow,
        { path: 'README.md', rule: 'pem-private-key', match: 'KEY', reason: 'no' },
      ],
    });
    expect(
      refused.badAllowances.map((bad) => `${bad.allowance.path} ${bad.allowance.rule}`),
    ).toEqual(['key/rampart-secret.key secret-file', 'README.md pem-private-key']);

    // In the snapshot: every secret-looking file is a test fixture, listed with its reason.
    const secretFiles = check.files.filter((path) => secretFileKind(path) !== null);
    for (const path of secretFiles) {
      expect(isTestFixture(path), path).toBe(true);
      expect(
        config.allow.some((entry) => entry.path === path && entry.rule === 'secret-file'),
        path,
      ).toBe(true);
    }
    expect(check.findings.filter((finding) => finding.rule === 'secret-file')).toEqual([]);
    expect(check.files.filter((path) => isExcluded(path, config))).toEqual([]);
  });

  it('every audit finding has a resolution', () => {
    expect(existsSync(join(root, AUDIT)), AUDIT).toBe(true);
    const doc = readFileSync(join(root, AUDIT), 'utf8').replace(/\r\n/g, '\n');
    const rows = findingRows(doc);
    expect(rows.length).toBeGreaterThan(5);

    const resolutions = ['fixed', 'excluded', 'allowed', 'left for the human'];
    const scanned = [...check.findings, ...check.allowed];
    for (const row of rows) {
      const at = `finding ${row.id}`;
      expect(resolutions, at).toContain(row.resolution);
      expect(row.why.length, at).toBeGreaterThan(10);
      if (row.resolution === 'allowed') {
        expect(
          config.allow.some((entry) => entry.path === row.path && entry.rule === row.rule),
          at,
        ).toBe(true);
      }
      if (row.resolution === 'excluded') {
        expect(
          config.exclude.map((entry) => entry.path),
          at,
        ).toContain(row.path);
      }
      if (row.resolution === 'fixed') {
        expect(check.files, at).toContain(row.path);
        expect(
          described(scanned.filter((f) => f.path === row.path && f.rule === row.rule)),
          at,
        ).toEqual([]);
      }
    }
    // The JSON and the report agree: every exclusion and allowance is a finding in the table.
    for (const entry of config.exclude) {
      expect(
        rows.some((row) => row.resolution === 'excluded' && row.path === entry.path),
        entry.path,
      ).toBe(true);
    }
    for (const entry of config.allow) {
      expect(
        rows.some(
          (row) =>
            row.resolution === 'allowed' && row.path === entry.path && row.rule === entry.rule,
        ),
        `${entry.path} ${entry.rule}`,
      ).toBe(true);
    }
  });
});

interface Row {
  id: string;
  path: string | null;
  rule: string | null;
  resolution: string;
  why: string;
}

/** The rows of the audit's "Findings" table: `| # | Where | Kind | Resolution | Why |`. */
function findingRows(doc: string): Row[] {
  const section = doc.split(/^## /m).find((part) => part.startsWith('Findings'));
  expect(section, 'a "## Findings" section').toBeDefined();
  const code = (cell: string) => /`([^`]+)`/.exec(cell)?.[1] ?? null;
  return (section ?? '')
    .split('\n')
    .filter((line) => /^\|\s*\d+\s*\|/.test(line))
    .map((line) => {
      const cells = line
        .split('|')
        .slice(1, -1)
        .map((cell) => cell.trim());
      expect(cells.length, line).toBe(5);
      const [id = '', where = '', kind = '', resolution = '', why = ''] = cells;
      return { id, path: code(where), rule: code(kind), resolution, why };
    });
}
