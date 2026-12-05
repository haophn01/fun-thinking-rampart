// The public snapshot: what of this repository may go public, and the guard that checks it.
//
//   node scripts/public-snapshot.ts           check the snapshot; exit 1 on any finding
//   node scripts/public-snapshot.ts --list    print the snapshot's files, one per line
//
// The snapshot is `git ls-files` minus the exclusions in scripts/public-snapshot.json. No file in
// it may hold a Windows user-profile path or a personal project path, an email address other than
// noreply, example.com, example.org or .invalid, a session link or an AI session trailer, a PEM
// private key outside a test fixture, or be an env, database or key file; the JSON may allow one
// listed match in one file, with its reason. Findings are printed as `path:line rule`, never with
// the text they matched, which may be the private thing itself. It reads the working tree and
// writes nothing. Node 24 runs this file directly (type stripping), so it uses `node:` imports only.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const RULES = [
  'profile-path',
  'project-path',
  'email',
  'session-url',
  'ai-trailer',
  'pem-private-key',
  'secret-file',
  'excluded-path-read',
] as const;
export type RuleId = (typeof RULES)[number];

/** One match of one rule. `text` is the match itself: compare with it, never print it. */
export interface Finding {
  path: string;
  /** 1-based; 0 for `secret-file`, which is about the file, not a line. */
  line: number;
  rule: RuleId;
  text: string;
}

/** A path left out of the snapshot: a folder when it ends in `/`, otherwise one file. */
export interface Exclusion {
  path: string;
  reason: string;
}

/** Lets through, in one file, the findings of one rule whose text contains `match` (any case). */
export interface Allowance {
  path: string;
  rule: RuleId;
  match: string;
  reason: string;
}

export interface SnapshotConfig {
  exclude: Exclusion[];
  allow: Allowance[];
}

export interface SnapshotCheck {
  /** The snapshot, in `git ls-files` order. */
  files: string[];
  /** What no allowance lets through. */
  findings: Finding[];
  /** What an allowance let through. */
  allowed: Finding[];
  /** Allowances that matched nothing: safe to remove from the JSON. */
  unusedAllowances: Allowance[];
  /** Allowances the rules refuse (a secret file or key outside a test fixture). */
  badAllowances: { allowance: Allowance; why: string }[];
}

export type SecretFileKind = 'env' | 'database' | 'key' | 'pem';

export const CONFIG_FILE = 'scripts/public-snapshot.json';

/** The rules an allowance may only lift inside a test fixture. */
const FIXTURE_ONLY: readonly RuleId[] = ['secret-file', 'pem-private-key'];

/** Windows' own profile folders, which are nobody's. */
const BUILT_IN_PROFILES = new Set(['public', 'default', 'default user', 'all users']);

const SEP = String.raw`(?:\\{1,2}|/)`;
const NAME = String.raw`([^\\/\s'"\x60<>|:*?;,)(\]\[{}$%]+)`;
const PATTERNS = {
  winProfile: new RegExp(String.raw`\b[A-Za-z]:${SEP}+Users${SEP}+${NAME}`, 'gi'),
  unixProfile: new RegExp(String.raw`(?:^|[\s'"\x60(=])/(?:home|Users)/${NAME}`, 'gm'),
  project: new RegExp(
    String.raw`\b[A-Za-z]:${SEP}+(?:Projects|Documents|Desktop|Downloads|OneDrive|Dropbox|source${SEP}+repos)(?=${SEP}|['"\x60\s]|$)`,
    'gi',
  ),
  email: /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/g,
  sessionUrl:
    /https?:\/\/(?:www\.)?(?:claude\.ai\/(?:code\/session_|chat\/|share\/)|(?:chatgpt\.com|chat\.openai\.com)\/(?:share|c)\/)[A-Za-z0-9_-]+/gi,
  aiTrailer:
    /\bClaude-Session:|Co-Authored-By:[^\n<]*\b(?:Claude|ChatGPT|Copilot|Codex|Gemini)\b|Generated with \[Claude Code\]/gi,
  pem: /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----(?:\r?\n|(?:\\r)?\\n)[A-Za-z0-9+/=]{16,}/g,
} as const;

/** The user part of a URL, ending right before an `@`: `postgres://user:pw`, `${scheme}://u`. */
const URL_USERINFO = /:\/\/[^\s'"\x60/@]*$/;

const CODE_FILE = /\.(?:[cm]?[jt]sx?)$/;

/** Whether an address may be public: noreply, example.com or .org, or a `.invalid` domain. */
function publicAddress(address: string): boolean {
  const lower = address.toLowerCase();
  const domain = lower.slice(lower.lastIndexOf('@') + 1);
  return (
    lower.includes('noreply') ||
    /(?:^|\.)example\.(?:com|org)$/.test(domain) ||
    domain.endsWith('.invalid')
  );
}

/** Whether `path` is test data: a `testing` or `fixtures` folder, or a test or spec file. */
export function isTestFixture(path: string): boolean {
  return (
    /(?:^|\/)(?:testing|fixtures?|__fixtures__)\//.test(path) ||
    /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(path)
  );
}

/** The kind of secret a file's name says it holds, or null. */
export function secretFileKind(path: string): SecretFileKind | null {
  const name = basename(path).toLowerCase();
  if (name === '.env' || name.startsWith('.env.') || name.endsWith('.env')) return 'env';
  if (/\.(?:sqlite3?|sqlite-(?:wal|shm|journal)|db|dump|rampart)$/.test(name)) return 'database';
  if (/\.(?:key|p12|pfx|jks|kdbx)$/.test(name)) return 'key';
  if (/^id_(?:rsa|dsa|ecdsa|ed25519)$/.test(name) || name === 'database-password') return 'key';
  if (name.endsWith('.pem')) return 'pem';
  return null;
}

/** Whether `path` is left out by an exclusion. */
export function isExcluded(path: string, config: SnapshotConfig): boolean {
  return config.exclude.some((entry) =>
    entry.path.endsWith('/') ? path.startsWith(entry.path) : path === entry.path,
  );
}

/** The 1-based line of `index` in `text`. */
function lineAt(text: string, index: number): number {
  let line = 1;
  for (let i = text.indexOf('\n'); i !== -1 && i < index; i = text.indexOf('\n', i + 1)) line += 1;
  return line;
}

/** Every rule's matches in one file's text. `excluded` is the snapshot's excluded paths. */
export function scanText(path: string, text: string, excluded: readonly string[]): Finding[] {
  const found: Finding[] = [];
  const add = (rule: RuleId, index: number, match: string) => {
    found.push({ path, line: lineAt(text, index), rule, text: match });
  };
  for (const m of text.matchAll(PATTERNS.winProfile)) {
    if (!BUILT_IN_PROFILES.has((m[1] ?? '').toLowerCase())) add('profile-path', m.index, m[0]);
  }
  for (const m of text.matchAll(PATTERNS.unixProfile)) add('profile-path', m.index, m[0].trim());
  for (const m of text.matchAll(PATTERNS.project)) add('project-path', m.index, m[0]);
  for (const m of text.matchAll(PATTERNS.email)) {
    const before = text.slice(text.lastIndexOf('\n', m.index) + 1, m.index);
    if (URL_USERINFO.test(before)) continue;
    if (!publicAddress(m[0])) add('email', m.index, m[0]);
  }
  for (const m of text.matchAll(PATTERNS.sessionUrl)) add('session-url', m.index, m[0]);
  for (const m of text.matchAll(PATTERNS.aiTrailer)) add('ai-trailer', m.index, m[0]);
  for (const m of text.matchAll(PATTERNS.pem)) add('pem-private-key', m.index, m[0]);
  if (CODE_FILE.test(path)) {
    for (const prefix of excluded) {
      const quoted = new RegExp(`['"\x60]${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'g');
      for (const m of text.matchAll(quoted)) add('excluded-path-read', m.index, m[0].slice(1));
    }
  }
  return found.sort((a, b) => a.line - b.line);
}

/** The config file's text, checked: every entry has its reason, and every rule exists. */
export function readSnapshotConfig(text: string): SnapshotConfig {
  const raw = JSON.parse(text) as { exclude?: unknown; allow?: unknown };
  if (!Array.isArray(raw.exclude) || !Array.isArray(raw.allow)) {
    throw new Error(`${CONFIG_FILE}: needs "exclude" and "allow" lists`);
  }
  const text_ = (entry: Record<string, unknown>, key: string, at: string): string => {
    const value = entry[key];
    if (typeof value !== 'string' || value.trim() === '') {
      throw new Error(`${CONFIG_FILE}: ${at} needs a "${key}"`);
    }
    return value;
  };
  const exclude = (raw.exclude as Record<string, unknown>[]).map((entry, i) => ({
    path: text_(entry, 'path', `exclude[${String(i)}]`),
    reason: text_(entry, 'reason', `exclude[${String(i)}]`),
  }));
  const allow = (raw.allow as Record<string, unknown>[]).map((entry, i) => {
    const at = `allow[${String(i)}]`;
    const rule = text_(entry, 'rule', at);
    if (!(RULES as readonly string[]).includes(rule)) {
      throw new Error(`${CONFIG_FILE}: ${at} names an unknown rule`);
    }
    return {
      path: text_(entry, 'path', at),
      rule: rule as RuleId,
      match: text_(entry, 'match', at),
      reason: text_(entry, 'reason', at),
    };
  });
  return { exclude, allow };
}

export function loadSnapshotConfig(root: string): SnapshotConfig {
  return readSnapshotConfig(readFileSync(join(root, CONFIG_FILE), 'utf8'));
}

/** `git ls-files`, as git writes the paths (forward slashes, unquoted). */
export function trackedFiles(root: string): string[] {
  return execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' })
    .split('\0')
    .filter((path) => path !== '');
}

export function snapshotFiles(tracked: readonly string[], config: SnapshotConfig): string[] {
  return tracked.filter((path) => !isExcluded(path, config));
}

/** Text, or null for a binary file (a NUL byte in its first 8000 bytes, as git decides). */
function readText(path: string): string | null {
  const bytes = readFileSync(path);
  if (bytes.subarray(0, 8000).includes(0)) return null;
  return bytes.toString('utf8');
}

/** The snapshot of the working tree at `root`, held to every rule. */
export function checkSnapshot(root: string, config: SnapshotConfig): SnapshotCheck {
  const files = snapshotFiles(trackedFiles(root), config);
  const excluded = config.exclude.map((entry) => entry.path);
  const badAllowances = config.allow
    .filter((entry) => FIXTURE_ONLY.includes(entry.rule) && !isTestFixture(entry.path))
    .map((allowance) => ({
      allowance,
      why: `${allowance.rule} is allowed only in a test fixture`,
    }));
  const usable = config.allow.filter((entry) => !badAllowances.some((b) => b.allowance === entry));

  const findings: Finding[] = [];
  const allowed: Finding[] = [];
  const used = new Set<Allowance>();
  for (const path of files) {
    const full = join(root, path);
    if (!existsSync(full)) continue; // deleted in the working tree: not in a snapshot made now
    const kind = secretFileKind(path);
    const found: Finding[] = kind
      ? [{ path, line: 0, rule: 'secret-file', text: basename(path) }]
      : [];
    const text = readText(full);
    if (text !== null) found.push(...scanText(path, text, excluded));
    for (const finding of found) {
      const allowance = usable.find(
        (entry) =>
          entry.path === finding.path &&
          entry.rule === finding.rule &&
          finding.text.toLowerCase().includes(entry.match.toLowerCase()),
      );
      if (allowance) {
        used.add(allowance);
        allowed.push(finding);
      } else {
        findings.push(finding);
      }
    }
  }
  const unusedAllowances = usable.filter((entry) => !used.has(entry));
  return { files, findings, allowed, unusedAllowances, badAllowances };
}

/** A finding as it may be shown: where and which rule, never the text. */
export function describeFinding(finding: Finding): string {
  return `${finding.path}:${String(finding.line)} ${finding.rule}`;
}

/** The command. Returns the exit code. */
export function main(argv: readonly string[], root: string, log: (line: string) => void): number {
  const config = loadSnapshotConfig(root);
  if (argv.includes('--list')) {
    for (const path of snapshotFiles(trackedFiles(root), config)) log(path);
    return 0;
  }
  const check = checkSnapshot(root, config);
  for (const finding of check.findings) log(`FINDING ${describeFinding(finding)}`);
  for (const bad of check.badAllowances) log(`REFUSED ${bad.allowance.path}: ${bad.why}`);
  for (const entry of check.unusedAllowances) {
    log(`UNUSED  ${entry.path} ${entry.rule}: matches nothing, remove it from ${CONFIG_FILE}`);
  }
  const failed = check.findings.length + check.badAllowances.length;
  log(
    `${failed === 0 ? 'OK' : 'STOP'}: ${String(check.files.length)} files in the snapshot, ` +
      `${String(check.findings.length)} findings, ${String(check.allowed.length)} allowed matches`,
  );
  return failed === 0 ? 0 : 1;
}

const invokedDirectly =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  process.exitCode = main(
    process.argv.slice(2),
    join(dirname(fileURLToPath(import.meta.url)), '..'),
    (line) => {
      console.log(line);
    },
  );
}
