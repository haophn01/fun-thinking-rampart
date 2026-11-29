import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, win32 } from 'node:path';

/**
 * Locks the master key file to the account that runs Rampart, and checks that it is.
 *
 * Windows: a protected DACL (nothing inherited) whose only entries allow the running account
 * and Administrators (`S-1-5-32-544`). The ACL is read as SDDL, by SID, never by the localized
 * account names; SDDL's aliases are resolved to the SIDs they stand for, the machine-relative
 * `LA` and `LG` against the account's own domain (`resolveSddlSid`), and `icacls.exe` and `whoami.exe` run from `%SystemRoot%\System32` by absolute
 * path with an argument array and no shell. Elsewhere: owned by this process's uid, mode 0600.
 */

/** What one run of a system tool gave back. */
export interface ToolResult {
  status: number | null;
  stdout: string;
  error?: Error | undefined;
}

/** Runs `file` with `args`, no shell. Tests pass their own to see the calls. */
export type RunTool = (file: string, args: readonly string[]) => ToolResult;

export interface KeyAclOptions {
  run?: RunTool;
}

export type KeyLockCheck = { ok: true } | { ok: false; problems: string[] };

/** The key file couldn't be locked. `reason` names what failed, never what the file holds. */
export class KeyLockError extends Error {
  constructor(
    readonly path: string,
    readonly reason: string,
    readonly exitCode: number | null,
  ) {
    super(`The key file ${path} can't be locked to this account (${reason})`);
    this.name = 'KeyLockError';
  }
}

/** A system tool failed, or answered something it never answers. */
class SystemToolError extends Error {
  constructor(
    readonly tool: string,
    readonly exitCode: number | null,
    detail: string,
  ) {
    super(detail);
    this.name = 'SystemToolError';
  }
}

const ADMINISTRATORS = 'S-1-5-32-544';
const TOOL_TIMEOUT_MS = 30_000;

/** `%SystemRoot%\System32\<name>`, never a PATH lookup. */
function systemTool(name: string): string {
  const root = process.env.SystemRoot ?? process.env.windir ?? 'C:\\Windows';
  return win32.join(win32.isAbsolute(root) ? root : 'C:\\Windows', 'System32', name);
}

const runTool: RunTool = (file, args) => {
  const result = spawnSync(file, args, {
    shell: false,
    windowsHide: true,
    timeout: TOOL_TIMEOUT_MS,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return { status: result.status, stdout: result.stdout.toString('latin1'), error: result.error };
};

/** Runs a System32 tool; anything but exit 0 is a `SystemToolError` naming its exit code. */
function system(name: string, args: readonly string[], options: KeyAclOptions): string {
  const tool = name.replace(/\.exe$/, '');
  const result = (options.run ?? runTool)(systemTool(name), args);
  if (result.status !== 0) {
    const how =
      result.status === null
        ? `${tool} did not finish (${errorCode(result.error) ?? 'no exit code'})`
        : `${tool} exit code ${String(result.status)}`;
    throw new SystemToolError(tool, result.status, how);
  }
  return result.stdout;
}

function errorCode(error: unknown): string | undefined {
  return error instanceof Error && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined;
}

/** The SID of the account this process runs as (Windows only), from `whoami /user`. */
export function currentAccountSid(options: KeyAclOptions = {}): string {
  const out = system('whoami.exe', ['/user', '/fo', 'csv', '/nh'], options);
  // `"<name>","<SID>"`: the name may hold anything, so the SID is read from the end.
  const sid = /"(S-1-\d+(?:-\d+)+)"\s*$/.exec(out.trim())?.[1];
  if (sid === undefined) throw new SystemToolError('whoami', 0, 'whoami named no SID');
  return sid;
}

/** The file's DACL as SDDL, from `icacls /save` (Windows only). */
export function keyFileSddl(path: string, options: KeyAclOptions = {}): string {
  const folder = mkdtempSync(join(tmpdir(), 'rampart-acl-'));
  try {
    const out = join(folder, 'acl');
    system('icacls.exe', [resolve(path), '/save', out], options);
    // UTF-16LE: the file's name on one line, its SDDL on the next.
    const lines = readFileSync(out)
      .toString('utf16le')
      .replace(/^\uFEFF/, '')
      .split(/\r?\n/);
    return (lines[1] ?? '').trim();
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** SDDL's two-letter names for the SIDs a file's DACL can carry. */
const SID_ALIASES: Record<string, string> = {
  AN: 'S-1-5-7',
  AO: 'S-1-5-32-548',
  AC: 'S-1-15-2-1',
  AU: 'S-1-5-11',
  BA: ADMINISTRATORS,
  BG: 'S-1-5-32-546',
  BO: 'S-1-5-32-551',
  BU: 'S-1-5-32-545',
  CG: 'S-1-3-1',
  CO: 'S-1-3-0',
  ED: 'S-1-5-9',
  IS: 'S-1-5-32-568',
  IU: 'S-1-5-4',
  LS: 'S-1-5-19',
  NS: 'S-1-5-20',
  NU: 'S-1-5-2',
  OW: 'S-1-3-4',
  PO: 'S-1-5-32-550',
  PS: 'S-1-5-10',
  PU: 'S-1-5-32-547',
  RC: 'S-1-5-12',
  RD: 'S-1-5-32-555',
  RE: 'S-1-5-32-552',
  RU: 'S-1-5-32-554',
  SO: 'S-1-5-32-549',
  SU: 'S-1-5-6',
  SY: 'S-1-5-18',
  WD: 'S-1-1-0',
  WR: 'S-1-5-33',
};

/**
 * SDDL's names for the accounts it writes relative to the machine's own account domain: the
 * built-in Administrator (RID 500) is `LA` and Guest (RID 501) is `LG`, so a CI runner or a shop
 * PC that runs as the built-in Administrator sees its own SID written `LA`. The other relative
 * names (`DA`, `DU`, `EA` and the like) are domain groups: never the account Rampart runs as, nor
 * Administrators, so they stay as written and are refused like any other entry.
 */
const ACCOUNT_RIDS: Record<string, string> = { LA: '500', LG: '501' };

/**
 * The SID an SDDL entry's account field names, for a process running as `account`: a numeric
 * SID as written, a well-known alias as its SID, and `LA` or `LG` as that RID in the account's
 * own domain (`S-1-5-21-a-b-c`). Windows writes `LA` only for the machine's RID-500 account, so
 * when the account is that account the alias resolves to exactly its SID. An alias Rampart
 * can't resolve stays as written, and so never matches the account.
 */
export function resolveSddlSid(field: string, account: string): string {
  if (Object.hasOwn(SID_ALIASES, field)) return SID_ALIASES[field] ?? field;
  const domain = /^(S-1-5-21-\d+-\d+-\d+)-\d+$/.exec(account)?.[1];
  if (domain !== undefined && Object.hasOwn(ACCOUNT_RIDS, field)) {
    return `${domain}-${ACCOUNT_RIDS[field] ?? ''}`;
  }
  return field;
}

/** SDDL right names as access-mask bits (the file ones, the generic ones and the standard ones). */
const RIGHTS: Record<string, number> = {
  GA: 0x10000000,
  GR: 0x80000000,
  GW: 0x40000000,
  GX: 0x20000000,
  FA: 0x1f01ff,
  FR: 0x120089,
  FW: 0x120116,
  FX: 0x1200a0,
  CC: 0x1,
  DC: 0x2,
  LC: 0x4,
  SW: 0x8,
  RP: 0x10,
  WP: 0x20,
  DT: 0x40,
  LO: 0x80,
  CR: 0x100,
  SD: 0x10000,
  RC: 0x20000,
  WD: 0x40000,
  WO: 0x80000,
};

/** Any of these bits lets the holder read the file's bytes: FILE_READ_DATA, GR, GA. */
const READ_BITS = 0x1 | 0x80000000 | 0x10000000;

interface AclEntry {
  type: string;
  flags: string;
  mask: number;
  /** The SID, its SDDL alias resolved (`resolveSddlSid`); one that can't be stays as written. */
  sid: string;
}

interface Dacl {
  protected: boolean;
  entries: AclEntry[];
}

function rightsMask(rights: string): number {
  if (/^0x[0-9a-f]+$/i.test(rights)) return Number.parseInt(rights.slice(2), 16);
  let mask = 0;
  for (let at = 0; at < rights.length; at += 2) mask |= RIGHTS[rights.slice(at, at + 2)] ?? 0;
  return mask >>> 0;
}

/** The DACL in `sddl` as `account` reads it, or null when it isn't one Rampart can read. */
function parseDacl(sddl: string, account: string): Dacl | null {
  const start = /D:([A-Z]*)/.exec(sddl);
  if (start === null) return null;
  const entries: AclEntry[] = [];
  let at = start.index + start[0].length;
  while (sddl[at] === '(') {
    // An entry ends at its matching parenthesis: a conditional entry nests its own.
    let depth = 0;
    let end = at;
    for (; end < sddl.length; end++) {
      if (sddl[end] === '(') depth++;
      if (sddl[end] === ')' && --depth === 0) break;
    }
    if (depth !== 0) return null;
    const fields = sddl.slice(at + 1, end).split(';');
    if (fields.length < 6) return null;
    const [type = '', flags = '', rights = '', , , trustee = ''] = fields;
    entries.push({ type, flags, mask: rightsMask(rights), sid: resolveSddlSid(trustee, account) });
    at = end + 1;
  }
  return { protected: start[1]?.includes('P') ?? false, entries };
}

/** What makes `dacl` other than locked to `account`; empty when it is locked. */
function daclProblems(dacl: Dacl, account: string): string[] {
  const problems: string[] = [];
  if (!dacl.protected) problems.push('inherits entries from its folder');
  if (dacl.entries.some(({ flags }) => flags.includes('ID')) && dacl.protected) {
    problems.push('holds inherited entries');
  }
  const named = new Set<string>();
  for (const { type, sid } of dacl.entries) {
    if (type === 'A' && (sid === account || sid === ADMINISTRATORS)) continue;
    if (named.has(sid)) continue;
    named.add(sid);
    problems.push(
      type === 'A'
        ? `gives access to ${sid}, which is not this account or Administrators`
        : `has a ${type === 'D' ? 'deny' : `type ${type}`} entry for ${sid}; only allow entries belong`,
    );
  }
  const canRead = dacl.entries.some(
    ({ type, sid, mask }) => type === 'A' && sid === account && (mask & READ_BITS) !== 0,
  );
  if (!canRead) problems.push(`this account (${account}) can't read it`);
  return problems;
}

/** `path`'s problems as a key file, before its ACL or mode: missing, or not a file. */
function fileProblem(path: string): string | null {
  try {
    return statSync(path).isFile() ? null : 'is not a file';
  } catch (error) {
    return errorCode(error) === 'ENOENT'
      ? 'does not exist'
      : `can't be read (${errorCode(error) ?? 'unknown error'})`;
  }
}

function windowsProblems(path: string, options: KeyAclOptions): string[] {
  let account: string;
  let sddl: string;
  try {
    account = currentAccountSid(options);
    sddl = keyFileSddl(path, options);
  } catch (error) {
    if (error instanceof SystemToolError)
      return [`its permissions can't be read (${error.message})`];
    throw error;
  }
  const dacl = parseDacl(sddl, account);
  if (dacl === null) return ["its permissions can't be read (icacls gave no DACL)"];
  return daclProblems(dacl, account);
}

function posixProblems(path: string): string[] {
  const { uid, mode } = statSync(path);
  const problems: string[] = [];
  const own = process.getuid?.();
  if (own !== undefined && uid !== own) {
    problems.push(`is owned by uid ${String(uid)}, not this process's uid ${String(own)}`);
  }
  if ((mode & 0o077) !== 0) {
    const octal = (mode & 0o777).toString(8).padStart(4, '0');
    problems.push(`has mode ${octal}, which lets other accounts in`);
  }
  return problems;
}

/**
 * Whether `path` is locked to this account. Each problem names what is wrong (an extra entry by
 * its SID, inherited entries, the mode) and never throws for a file that is merely not locked.
 */
export function checkKeyFileLocked(path: string, options: KeyAclOptions = {}): KeyLockCheck {
  const missing = fileProblem(path);
  const problems =
    missing !== null
      ? [missing]
      : process.platform === 'win32'
        ? windowsProblems(path, options)
        : posixProblems(path);
  return problems.length === 0 ? { ok: true } : { ok: false, problems };
}

/**
 * Locks `path` to this account, then checks it. Windows: icacls drops the inherited entries,
 * sets this account and Administrators to full, and removes any other entry the file was made
 * with. Elsewhere: mode 0600. Throws `KeyLockError` when a step fails or the file isn't locked
 * after it; the file itself is left for the caller to remove.
 */
export function lockKeyFile(path: string, options: KeyAclOptions = {}): void {
  const target = resolve(path);
  try {
    if (process.platform === 'win32') lockOnWindows(target, options);
    else chmodSync(target, 0o600);
  } catch (error) {
    if (error instanceof SystemToolError) {
      throw new KeyLockError(path, error.message, error.exitCode);
    }
    throw new KeyLockError(path, errorCode(error) ?? 'unknown error', null);
  }
  const check = checkKeyFileLocked(target, options);
  if (!check.ok) throw new KeyLockError(path, `still: ${check.problems.join('; ')}`, null);
}

function lockOnWindows(path: string, options: KeyAclOptions): void {
  const account = currentAccountSid(options);
  system(
    'icacls.exe',
    [path, '/inheritance:r', '/grant:r', `*${account}:(F)`, `*${ADMINISTRATORS}:(F)`],
    options,
  );
  // A folder with no inheritable entries gives a new file the account's default entries
  // (SYSTEM among them) as its own; those stay after the step above, so remove each by SID.
  const dacl = parseDacl(keyFileSddl(path, options), account);
  const others = new Set(
    (dacl?.entries ?? [])
      .map(({ sid }) => sid)
      .filter((sid) => sid !== account && sid !== ADMINISTRATORS && sid.startsWith('S-')),
  );
  if (others.size > 0) {
    system('icacls.exe', [path, '/remove', ...[...others].map((sid) => `*${sid}`)], options);
  }
}
