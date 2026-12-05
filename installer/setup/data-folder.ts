// Setup's data-folder step: `node data-folder.ts acl --data-dir <dir> [--rampart <account>]
// [--postgres <account>] [--caddy <account>] [--administrators <SID>]`. It gives Rampart's data
// folder and each folder in it a protected ACL (nothing inherited from above) by the sprint
// contracts' table: Administrators and SYSTEM at full control everywhere but `key\setup` (which is
// Administrators', with SYSTEM reading for the restore task) and `update` (theirs alone), and each
// service account only where it works: Rampart's account only reads `restore-journal`, where the
// restore task keeps its journal and log. A rerun gives the same ACLs, and files already in the
// folders are kept (they inherit the new entries).
//
// `node data-folder.ts remove --data-dir <dir>` is uninstall's "Also delete my data": it deletes
// exactly that folder, and only when it holds a `config\install.json` naming it and it is the
// `DataDir` Setup recorded (HKLM\SOFTWARE\Rampart, 64-bit view). It never deletes a drive's root,
// %SystemRoot%, Program Files or ProgramData, never follows a link or junction out of the folder,
// and a folder that is already gone is done (exit 0).
//
// An account is a SID (`S-1-…`) or a virtual service account `NT SERVICE\<name>`, whose SID is
// computed (it is what `sc.exe showsid <name>` prints). Its service must be registered before this
// step, or icacls can't place it. The accounts default to `NT SERVICE\Rampart`,
// `NT SERVICE\RampartPostgres` and `NT SERVICE\RampartCaddy`. `--administrators` is for tests on a
// PC where the run isn't elevated: there, the developer's own SID stands in for Administrators.
// Setup never passes it.
//
// Node 24 runs this file directly (type stripping), so it uses `node:` imports only and erasable
// TypeScript, and imports nothing from the other step files. Windows tools run from
// `%SystemRoot%\System32` by absolute path, with argument arrays and no shell. Exit 0 is done;
// exit 1 prints `rampart-setup data-folder.ts acl: <plain words>` on stderr, then `Details:` lines.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  rmdirSync,
  unlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

export const FILE = 'data-folder.ts';

export const ADMINISTRATORS = 'S-1-5-32-544';
export const SYSTEM = 'S-1-5-18';
/** Never on any entry: Everyone, Authenticated Users, Users, and their kin. */
export const NEVER_GRANTED: ReadonlySet<string> = new Set([
  'S-1-1-0', // Everyone
  'S-1-5-11', // Authenticated Users
  'S-1-5-32-545', // Users
  'S-1-5-32-546', // Guests
  'S-1-5-7', // Anonymous
  'S-1-5-4', // Interactive
  'S-1-5-2', // Network
]);

/** The three services, by their ids; each also names its own logs and temp folders. */
export const SERVICES = ['Rampart', 'RampartPostgres', 'RampartCaddy'] as const;
export type Service = (typeof SERVICES)[number];

// ---------- accounts ----------

const SID = /^S-1-\d+(?:-\d+)+$/;
const SERVICE_NAME = /^[A-Za-z0-9_.-]{1,256}$/;

/**
 * The SID of the virtual account `NT SERVICE\<name>`: S-1-5-80 and the SHA-1 of the uppercased
 * name in UTF-16LE, read as five little-endian 32-bit numbers (what `sc.exe showsid` prints).
 */
export function virtualAccountSid(service: string): string {
  const hash = createHash('sha1').update(Buffer.from(service.toUpperCase(), 'utf16le')).digest();
  const parts = [0, 4, 8, 12, 16].map((at) => String(hash.readUInt32LE(at)));
  return `S-1-5-80-${parts.join('-')}`;
}

/** The SID `account` names (a SID, or `NT SERVICE\<name>`), or why it can't be used. */
export function accountSid(account: string): { sid: string } | { problem: string } {
  const text = account.trim();
  let sid: string | null = null;
  if (SID.test(text)) sid = text;
  else {
    const virtual = /^NT SERVICE\\(.+)$/i.exec(text)?.[1];
    if (virtual !== undefined && SERVICE_NAME.test(virtual)) sid = virtualAccountSid(virtual);
  }
  if (sid === null) return { problem: `${text} is not a SID or an NT SERVICE account` };
  if (NEVER_GRANTED.has(sid)) return { problem: `${text} is a group that never gets access` };
  return { sid };
}

export interface Accounts {
  administrators: string;
  rampart: string;
  postgres: string;
  caddy: string;
}

// ---------- the table ----------

/** icacls's simple rights, each containing the one before: read, read and run, modify, full. */
export type Rights = 'R' | 'RX' | 'M' | 'F';
export const RIGHTS_MASK: Record<Rights, number> = {
  R: 0x120089,
  RX: 0x1200a9,
  M: 0x1301bf,
  F: 0x1f01ff,
};

export interface Grant {
  sid: string;
  rights: Rights;
  /** Inherited by the folder's files and folders ((OI)(CI)); false is this folder only. */
  inherit: boolean;
}

export interface FolderAcl {
  /** Under the data folder, `\`-separated; `.` is the folder itself. */
  path: string;
  grants: Grant[];
}

/** The contract's ACL for every folder, parents before their children. */
export function folderAcls(accounts: Accounts): FolderAcl[] {
  const all = (sid: string, rights: Rights): Grant => ({ sid, rights, inherit: true });
  const base = [all(accounts.administrators, 'F'), all(SYSTEM, 'F')];
  const service: Record<Service, string> = {
    Rampart: accounts.rampart,
    RampartPostgres: accounts.postgres,
    RampartCaddy: accounts.caddy,
  };
  const config = [...base, all(accounts.rampart, 'R'), all(accounts.caddy, 'R')];
  return [
    {
      path: '.',
      grants: [
        ...base,
        ...SERVICES.map((id) => ({ sid: service[id], rights: 'RX' as const, inherit: false })),
      ],
    },
    { path: 'data', grants: [...base, all(accounts.postgres, 'M')] },
    { path: 'files', grants: [...base, all(accounts.rampart, 'M')] },
    { path: 'key', grants: [...base, all(accounts.rampart, 'M')] },
    { path: 'key\\setup', grants: [all(accounts.administrators, 'F'), all(SYSTEM, 'R')] },
    { path: 'config', grants: config },
    { path: 'config\\trust', grants: config },
    { path: 'caddy', grants: [...base, all(accounts.caddy, 'M')] },
    // The backup engine's state and its scratch files, the staged restore, and the update runner's
    // record and copies (Setup's alone).
    { path: 'backup', grants: [...base, all(accounts.rampart, 'M')] },
    { path: 'restore', grants: [...base, all(accounts.rampart, 'M')] },
    // The restore task's journal and its log (sprint beta-safety): SYSTEM writes them, and
    // Rampart's account only reads them (read and traverse), so it can never change, rename or
    // delete the record of a restore that was cut short.
    { path: 'restore-journal', grants: [...base, all(accounts.rampart, 'RX')] },
    { path: 'update', grants: base },
    ...(['logs', 'temp'] as const).flatMap((top) => [
      { path: top, grants: base },
      ...SERVICES.map((id) => ({
        path: `${top}\\${id}`,
        grants: [...base, all(service[id], 'M')],
      })),
    ]),
  ];
}

// ---------- SDDL ----------

/** SDDL's two-letter names for the SIDs a DACL can carry. */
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
  SY: SYSTEM,
  WD: 'S-1-1-0',
  WR: 'S-1-5-33',
};

/** The machine-relative names: the built-in Administrator (RID 500) and Guest (RID 501). */
const ACCOUNT_RIDS: Record<string, string> = { LA: '500', LG: '501' };

/**
 * The SID an SDDL account field names: a SID as written, an alias as its SID, and `LA` or `LG`
 * in the domain of `account` (this process's own SID), as Windows writes the RID-500 account
 * that CI's runner is. Anything else stays as written.
 */
export function resolveSddlSid(field: string, account: string): string {
  if (Object.hasOwn(SID_ALIASES, field)) return SID_ALIASES[field] ?? field;
  const domain = /^(S-1-5-21-\d+-\d+-\d+)-\d+$/.exec(account)?.[1];
  if (domain !== undefined && Object.hasOwn(ACCOUNT_RIDS, field)) {
    return `${domain}-${ACCOUNT_RIDS[field] ?? ''}`;
  }
  return field;
}

const RIGHT_BITS: Record<string, number> = {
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

function rightsMask(rights: string): number {
  if (/^0x[0-9a-f]+$/i.test(rights)) return Number.parseInt(rights.slice(2), 16) >>> 0;
  let mask = 0;
  for (let at = 0; at < rights.length; at += 2) mask |= RIGHT_BITS[rights.slice(at, at + 2)] ?? 0;
  return mask >>> 0;
}

export interface AclEntry {
  /** `A` allow, `D` deny, or another SDDL entry type. */
  type: string;
  /** The two-letter flags, sorted (`CIOI`, `ID`, …). */
  flags: string;
  mask: number;
  sid: string;
}

export interface Dacl {
  protected: boolean;
  entries: AclEntry[];
}

function sortedFlags(flags: string): string {
  const pairs: string[] = [];
  for (let at = 0; at < flags.length; at += 2) pairs.push(flags.slice(at, at + 2));
  return pairs.sort().join('');
}

/** The DACL in `sddl`, its aliases resolved for `account`; null when there is none to read. */
export function parseDacl(sddl: string, account: string): Dacl | null {
  const start = /D:([A-Z]*)/.exec(sddl);
  if (start === null) return null;
  const entries: AclEntry[] = [];
  let at = start.index + start[0].length;
  while (sddl[at] === '(') {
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
    entries.push({
      type,
      flags: sortedFlags(flags),
      mask: rightsMask(rights),
      sid: resolveSddlSid(trustee, account),
    });
    at = end + 1;
  }
  return { protected: start[1]?.includes('P') ?? false, entries };
}

/** `sid|flags` → the rights, OR'd: the same access however Windows splits or merges entries. */
function accessMap(entries: readonly { sid: string; flags: string; mask: number }[]) {
  const map = new Map<string, number>();
  for (const { sid, flags, mask } of entries) {
    const key = `${sid}|${flags}`;
    map.set(key, ((map.get(key) ?? 0) | mask) >>> 0);
  }
  return map;
}

function grantEntry(grant: Grant): { sid: string; flags: string; mask: number } {
  return { sid: grant.sid, flags: grant.inherit ? 'CIOI' : '', mask: RIGHTS_MASK[grant.rights] };
}

/** What makes `dacl` other than exactly `grants`, protected; empty when it matches. */
export function aclProblems(dacl: Dacl, grants: readonly Grant[]): string[] {
  const problems: string[] = [];
  if (!dacl.protected) problems.push('inherits entries from its folder');
  for (const entry of dacl.entries) {
    if (entry.flags.includes('ID')) problems.push(`holds an inherited entry for ${entry.sid}`);
    else if (entry.type !== 'A') problems.push(`holds a ${entry.type} entry for ${entry.sid}`);
    if (NEVER_GRANTED.has(entry.sid)) problems.push(`gives access to ${entry.sid}`);
  }
  const want = accessMap(grants.map(grantEntry));
  const have = accessMap(dacl.entries.filter((entry) => entry.type === 'A'));
  for (const key of new Set([...want.keys(), ...have.keys()])) {
    const [sid = '', flags = ''] = key.split('|');
    const wanted = want.get(key);
    const held = have.get(key);
    if (wanted === held) continue;
    const scope = flags === '' ? 'this folder only' : flags;
    if (wanted === undefined) problems.push(`gives ${sid} (${scope}) rights it shouldn't have`);
    else if (held === undefined) problems.push(`is missing ${sid} (${scope})`);
    else {
      problems.push(`gives ${sid} (${scope}) 0x${held.toString(16)}, not 0x${wanted.toString(16)}`);
    }
  }
  return problems;
}

// ---------- running tools ----------

export interface ToolResult {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: Error | undefined;
}

export interface RunOptions {
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  input?: string;
  timeoutMs?: number;
}

/** Runs `file` with `args`, never through a shell. Tests pass their own to see each call. */
export type RunTool = (file: string, args: readonly string[], options?: RunOptions) => ToolResult;

/**
 * A program path Setup may start: on Windows one that starts at a drive (`C:\…`; never a bare
 * `\folder` or `C:file`, which depend on the current drive or folder), elsewhere an absolute one.
 * Anything else would be found through PATH or the current folder, where a planted program waits.
 */
export function isProgramPath(file: string): boolean {
  return process.platform === 'win32'
    ? /^[A-Za-z]:\\/.test(file) && win32.isAbsolute(file)
    : isAbsolute(file);
}

/** The default RunTool. A file that isn't an absolute path is refused, never searched or started. */
export const runTool: RunTool = (file, args, options = {}) => {
  if (!isProgramPath(file)) {
    return {
      status: null,
      stdout: '',
      stderr: '',
      error: new Error(`refused to run ${file}: not an absolute path`),
    };
  }
  const result = spawnSync(file, args, {
    shell: false,
    windowsHide: true,
    timeout: options.timeoutMs ?? 60_000,
    stdio: ['pipe', 'pipe', 'pipe'],
    ...(options.env === undefined ? {} : { env: options.env }),
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    ...(options.input === undefined ? {} : { input: options.input }),
  });
  return {
    status: result.status,
    stdout: result.stdout.toString('latin1'),
    stderr: result.stderr.toString('latin1'),
    error: result.error,
  };
};

/** `%SystemRoot%\System32\<name>`, never a PATH lookup. */
export function systemTool(name: string): string {
  const root = process.env.SystemRoot ?? process.env.windir ?? 'C:\\Windows';
  return win32.join(win32.isAbsolute(root) ? root : 'C:\\Windows', 'System32', name);
}

/** A step that can't go on: `shop` is the plain line, `details` go to the log. */
export class StepError extends Error {
  readonly details: string[];
  constructor(shop: string, details: string[] = []) {
    super(shop);
    this.name = 'StepError';
    this.details = details;
  }
}

export function toolFailure(tool: string, result: ToolResult): string {
  const how =
    result.status === null
      ? `${tool} did not finish (${result.error?.message ?? 'no exit code'})`
      : `${tool} exit code ${String(result.status)}`;
  const said = `${result.stdout}\n${result.stderr}`
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .slice(0, 5)
    .join(' | ');
  return said === '' ? how : `${how}: ${said}`;
}

const PROTECT = "Setup couldn't protect Rampart's data folder; ask your IT helper";

/** This process's own SID, from `whoami /user`. */
export function currentSid(run: RunTool): string {
  const result = run(systemTool('whoami.exe'), ['/user', '/fo', 'csv', '/nh']);
  const sid =
    result.status === 0 ? /"(S-1-\d+(?:-\d+)+)"\s*$/.exec(result.stdout.trim())?.[1] : undefined;
  if (sid === undefined) throw new StepError(PROTECT, [toolFailure('whoami', result)]);
  return sid;
}

/** `path`'s DACL as SDDL, from `icacls /save` (UTF-16LE: the name, then the SDDL). */
export function readSddl(path: string, run: RunTool): string {
  const folder = mkdtempSync(join(tmpdir(), 'rampart-setup-acl-'));
  try {
    const out = join(folder, 'acl');
    const result = run(systemTool('icacls.exe'), [path, '/save', out]);
    if (result.status !== 0) {
      throw new StepError(PROTECT, [
        `reading the ACL of ${path}: ${toolFailure('icacls', result)}`,
      ]);
    }
    const lines = readFileSync(out)
      .toString('utf16le')
      .replace(/^\uFEFF/, '')
      .split(/\r?\n/);
    return (lines[1] ?? '').trim();
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

function icaclsGrant(grant: Grant): string {
  return `*${grant.sid}:${grant.inherit ? '(OI)(CI)' : ''}(${grant.rights})`;
}

/**
 * Gives `path` exactly `grants`, protected: icacls drops what it inherited and sets each named
 * account's entries in one call (so no moment has fewer than the wanted entries), then removes
 * any other account's entry, and the result is read back by SID and checked.
 *
 * `/grant:r` replaces only an account's explicit entry of the same scope, and a folder can hold
 * explicit entries it never had set: under a folder whose own ACL isn't auto-inherited (CI's
 * temp folder is one), Windows writes the entries a new folder gets as explicit, not inherited,
 * and an old tool may have left one. So a named account holding any entry the table doesn't
 * have loses all its allow entries and gets the table's again, in one icacls call.
 */
export function applyAcl(path: string, given: readonly Grant[], run: RunTool, me: string): void {
  const icacls = systemTool('icacls.exe');
  // One account named twice with the same scope (a stand-in playing two parts) gets the larger
  // right: in one /grant:r the later would replace the earlier.
  const order: Rights[] = ['R', 'RX', 'M', 'F'];
  const merged = new Map<string, Grant>();
  for (const grant of given) {
    const key = `${grant.sid}|${String(grant.inherit)}`;
    const held = merged.get(key);
    if (held === undefined || order.indexOf(grant.rights) > order.indexOf(held.rights)) {
      merged.set(key, grant);
    }
  }
  const grants = [...merged.values()];
  const set = run(icacls, [path, '/inheritance:r', '/grant:r', ...grants.map(icaclsGrant)]);
  if (set.status !== 0) {
    throw new StepError(PROTECT, [`setting the ACL of ${path}: ${toolFailure('icacls', set)}`]);
  }
  const wanted = new Set(grants.map(({ sid }) => sid));
  const read = () => {
    const dacl = parseDacl(readSddl(path, run), me);
    if (dacl === null) throw new StepError(PROTECT, [`icacls gave no DACL for ${path}`]);
    return dacl;
  };
  const dacl = read();
  const others = [...new Set(dacl.entries.map(({ sid }) => sid))].filter((s) => !wanted.has(s));
  const denied = [
    ...new Set(dacl.entries.filter(({ type }) => type !== 'A').map(({ sid }) => sid)),
  ].filter((sid) => wanted.has(sid));
  if (others.length > 0) {
    const removed = run(icacls, [path, '/remove', ...others.map((sid) => `*${sid}`)]);
    if (removed.status !== 0) {
      throw new StepError(PROTECT, [
        `removing entries from ${path}: ${toolFailure('icacls', removed)}`,
      ]);
    }
  }
  if (denied.length > 0) {
    const removed = run(icacls, [path, '/remove:d', ...denied.map((sid) => `*${sid}`)]);
    if (removed.status !== 0) {
      throw new StepError(PROTECT, [
        `removing entries from ${path}: ${toolFailure('icacls', removed)}`,
      ]);
    }
  }
  // A named account with an allow entry of a scope or right the table doesn't give it.
  const want = accessMap(grants.map(grantEntry));
  const held = accessMap(dacl.entries.filter(({ type }) => type === 'A'));
  const strays = [
    ...new Set(
      [...held]
        .filter(([key, mask]) => want.get(key) !== mask)
        .map(([key]) => key.split('|')[0] ?? ''),
    ),
  ].filter((sid) => wanted.has(sid));
  if (strays.length > 0) {
    const regrant = grants.filter(({ sid }) => strays.includes(sid));
    const reset = run(icacls, [
      path,
      '/remove:g',
      ...strays.map((sid) => `*${sid}`),
      '/grant:r',
      ...regrant.map(icaclsGrant),
    ]);
    if (reset.status !== 0) {
      throw new StepError(PROTECT, [
        `resetting entries on ${path}: ${toolFailure('icacls', reset)}`,
      ]);
    }
  }
  const changed = others.length + denied.length + strays.length > 0;
  const problems = aclProblems(changed ? read() : dacl, grants);
  if (problems.length > 0) {
    throw new StepError(
      PROTECT,
      problems.map((problem) => `${path} ${problem}`),
    );
  }
}

// ---------- the data folder and install.json ----------

/** Why `dir` can't be Rampart's data folder, before anything is read; null when it can. */
export function dataDirProblem(dir: string): string | null {
  if (!/^[A-Za-z]:\\/.test(dir)) return `${dir} is not an absolute path on a drive (C:\\…)`;
  if (win32.resolve(dir) !== dir) return `${dir} is not written in its plain form`;
  if (win32.parse(dir).root === dir) return `${dir} is a drive's root`;
  return null;
}

/** The recorded install.json, refusing one that isn't JSON or names another data folder. */
export function readInstallFile(dataDir: string): Record<string, unknown> {
  const path = win32.join(dataDir, 'config', 'install.json');
  const missing = "Setup couldn't find what it recorded about Rampart; run Setup again";
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    throw new StepError(missing, [`${path} can't be read (${codeOf(error)})`]);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    throw new StepError(missing, [`${path} is not JSON`]);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new StepError(missing, [`${path} is not a JSON object`]);
  }
  const record = parsed as Record<string, unknown>;
  if (record.schema !== 1) throw new StepError(missing, [`${path} is not schema 1`]);
  if (
    typeof record.dataDir !== 'string' ||
    win32.resolve(record.dataDir).toLowerCase() !== dataDir.toLowerCase()
  ) {
    throw new StepError("Rampart's data folder isn't the one Setup recorded; ask your IT helper", [
      `${path} names another data folder`,
    ]);
  }
  return record;
}

export function codeOf(error: unknown): string {
  return error instanceof Error && 'code' in error && typeof error.code === 'string'
    ? error.code
    : 'unknown error';
}

/** Every folder must be a real folder: a link or junction would carry the ACL elsewhere. */
function checkFolders(dataDir: string, paths: readonly string[]): void {
  for (const path of paths) {
    const full = path === '.' ? dataDir : win32.join(dataDir, path);
    if (!existsSync(full)) continue;
    const stat = lstatSync(full);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new StepError(PROTECT, [
        `${full} is not a plain folder (a link, a junction or a file)`,
      ]);
    }
  }
}

// ---------- "delete my data" ----------

/** Where Setup records the data folder: the `DataDir` value, in the registry's 64-bit view. */
export const DATA_DIR_KEY = 'HKLM\\SOFTWARE\\Rampart';

const KEEP_OUT =
  "Setup won't delete this folder: Rampart's data can't be there; ask your IT helper";
const NOT_RECORDED =
  "Rampart's data was not deleted: the folder isn't the one Setup recorded; ask your IT helper";
const NOT_DELETED = "Setup couldn't delete all of Rampart's data; ask your IT helper";

/** `C:\…` as written in `value`, resolved; null when it isn't one. */
function plainFolder(value: string | undefined): string | null {
  return value !== undefined && /^[A-Za-z]:\\/.test(value) ? win32.resolve(value) : null;
}

function sameOrInside(dir: string, folder: string): boolean {
  const a = dir.toLowerCase();
  const b = folder.toLowerCase().replace(/\\+$/, '');
  return a === b || a.startsWith(`${b}\\`);
}

/**
 * Why `dir` is a folder Rampart's data can't be in, so `remove` never deletes it; null when it can
 * be. Windows (%SystemRoot%) and the Program Files folders, and anything in them; ProgramData
 * itself. Each is read from the environment and also taken at its usual place.
 */
export function protectedFolderProblem(
  dir: string,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const within = [
    env.SystemRoot,
    env.windir,
    env.ProgramFiles,
    env['ProgramFiles(x86)'],
    env.ProgramW6432,
    'C:\\Windows',
    'C:\\Program Files',
    'C:\\Program Files (x86)',
  ];
  for (const folder of within.map(plainFolder)) {
    if (folder !== null && sameOrInside(dir, folder)) return `${dir} is in ${folder}`;
  }
  for (const folder of [env.ProgramData, env.ALLUSERSPROFILE, 'C:\\ProgramData'].map(plainFolder)) {
    if (folder !== null && dir.toLowerCase() === folder.toLowerCase())
      return `${dir} is ProgramData`;
  }
  return null;
}

/** The `DataDir` Setup recorded, read with reg.exe; null when there is none. */
export function recordedDataDir(run: RunTool): { dir: string | null; details: string[] } {
  const result = run(systemTool('reg.exe'), ['query', DATA_DIR_KEY, '/v', 'DataDir', '/reg:64']);
  if (result.status !== 0) return { dir: null, details: [toolFailure('reg.exe', result)] };
  for (const line of result.stdout.split(/\r?\n/)) {
    const value = /^ {4}DataDir {4}REG_SZ {4}(.*)$/i.exec(line)?.[1]?.trim();
    if (value !== undefined && value !== '') return { dir: value, details: [] };
  }
  return { dir: null, details: [`${DATA_DIR_KEY} has no DataDir text`] };
}

/** Deletes `path`'s file, leaving a read-only one writable first. */
function deleteFile(path: string): void {
  try {
    unlinkSync(path);
  } catch (error) {
    if (codeOf(error) !== 'EPERM') throw error;
    chmodSync(path, 0o666);
    unlinkSync(path);
  }
}

/**
 * Deletes `path` and all it holds, never following a link: a symbolic link or junction is removed
 * itself, and what it points at stays.
 */
function deleteTree(path: string): void {
  const stat = lstatSync(path);
  if (stat.isSymbolicLink()) unlinkSync(path);
  else if (stat.isDirectory()) {
    for (const name of readdirSync(path)) deleteTree(win32.join(path, name));
    rmdirSync(path);
  } else deleteFile(path);
}

/** `remove`: "Also delete my data", for exactly the recorded data folder. */
function removeDataFolder(dataDir: string, io: Io): void {
  const problem = dataDirProblem(dataDir) ?? protectedFolderProblem(dataDir);
  if (problem !== null) throw new StepError(KEEP_OUT, [problem]);
  let stat;
  try {
    stat = lstatSync(dataDir);
  } catch (error) {
    if (codeOf(error) !== 'ENOENT') {
      throw new StepError(NOT_DELETED, [`${dataDir} can't be read (${codeOf(error)})`]);
    }
    io.out(`rampart-setup ${FILE} remove: nothing to delete, ${dataDir} is already gone`);
    return;
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new StepError(KEEP_OUT, [
      `${dataDir} is not a plain folder (a link, a junction or a file)`,
    ]);
  }
  const recorded = recordedDataDir(io.run);
  if (recorded.dir === null) {
    throw new StepError(NOT_RECORDED, [`Setup recorded no data folder`, ...recorded.details]);
  }
  if (plainFolder(recorded.dir)?.toLowerCase() !== dataDir.toLowerCase()) {
    throw new StepError(NOT_RECORDED, [`Setup recorded ${recorded.dir}, not ${dataDir}`]);
  }
  try {
    readInstallFile(dataDir);
  } catch (error) {
    if (error instanceof StepError) throw new StepError(NOT_RECORDED, error.details);
    throw error;
  }
  try {
    deleteTree(dataDir);
  } catch (error) {
    throw new StepError(NOT_DELETED, [
      `deleting ${dataDir} stopped (${codeOf(error)}); what is left is still there`,
    ]);
  }
  io.out(`rampart-setup ${FILE} remove: deleted ${dataDir}`);
}

// ---------- the command ----------

export interface Io {
  run: RunTool;
  out: (line: string) => void;
  err: (line: string) => void;
}

export const USAGE =
  'usage: node data-folder.ts acl --data-dir <dir> [--rampart <account>] [--postgres <account>] ' +
  '[--caddy <account>] [--administrators <SID>] | remove --data-dir <dir>';

function fail(io: Io, command: string, error: unknown): number {
  if (error instanceof StepError) {
    io.err(`rampart-setup ${FILE} ${command}: ${error.message}`);
    for (const detail of error.details) io.err(`Details: ${detail}`);
  } else {
    io.err(
      `rampart-setup ${FILE} ${command}: Setup hit a problem it didn't expect; ask your IT helper`,
    );
    io.err(`Details: ${error instanceof Error ? `${error.name} ${codeOf(error)}` : 'unknown'}`);
  }
  return 1;
}

function parse(argv: readonly string[]) {
  try {
    return parseArgs({
      args: [...argv],
      allowPositionals: true,
      strict: true,
      options: {
        'data-dir': { type: 'string' },
        rampart: { type: 'string' },
        postgres: { type: 'string' },
        caddy: { type: 'string' },
        administrators: { type: 'string' },
      },
    });
  } catch {
    return null;
  }
}

const WRONG = 'Setup ran this step the wrong way; ask your IT helper';

/** `acl` or `remove`, by the first argument. Returns the exit code. */
export function runDataFolder(argv: readonly string[], io: Io): number {
  const command = argv[0] ?? '';
  try {
    const parsed = parse(argv);
    if (
      parsed === null ||
      !['acl', 'remove'].includes(command) ||
      parsed.positionals.length !== 1
    ) {
      throw new StepError(WRONG, [USAGE]);
    }
    if (process.platform !== 'win32') throw new StepError('This step runs only on Windows');
    if (command === 'remove') {
      const { 'data-dir': dataDir, ...others } = parsed.values;
      if (Object.keys(others).length > 0) throw new StepError(WRONG, [USAGE]);
      removeDataFolder(dataDir ?? '', io);
    } else acl(parsed.values, io);
    return 0;
  } catch (error) {
    return fail(io, command === '' ? 'acl' : command, error);
  }
}

/** `acl`: the whole table, applied and checked. */
function acl(values: Record<string, string | undefined>, io: Io): void {
  const dataDir = values['data-dir'] ?? '';
  const dirProblem = dataDirProblem(dataDir);
  if (dirProblem !== null) throw new StepError(WRONG, [dirProblem]);

  const pick = (given: string | undefined, fallback: string, flag: string): string => {
    const found = accountSid(given ?? fallback);
    if ('problem' in found) throw new StepError(WRONG, [`--${flag}: ${found.problem}`]);
    return found.sid;
  };
  const admins = values.administrators;
  if (admins !== undefined && !SID.test(admins)) {
    throw new StepError(WRONG, ['--administrators must be a SID']);
  }
  const accounts: Accounts = {
    administrators: admins === undefined ? ADMINISTRATORS : pick(admins, admins, 'administrators'),
    rampart: pick(values.rampart, 'NT SERVICE\\Rampart', 'rampart'),
    postgres: pick(values.postgres, 'NT SERVICE\\RampartPostgres', 'postgres'),
    caddy: pick(values.caddy, 'NT SERVICE\\RampartCaddy', 'caddy'),
  };

  readInstallFile(dataDir);
  const table = folderAcls(accounts);
  checkFolders(
    dataDir,
    table.map(({ path }) => path),
  );
  for (const { path } of table) {
    mkdirSync(path === '.' ? dataDir : win32.join(dataDir, path), { recursive: true });
  }
  checkFolders(
    dataDir,
    table.map(({ path }) => path),
  );
  const me = currentSid(io.run);
  for (const { path, grants } of table) {
    applyAcl(path === '.' ? dataDir : win32.join(dataDir, path), grants, io.run, me);
  }
  io.out(`rampart-setup ${FILE} acl: protected ${String(table.length)} folders in ${dataDir}`);
}

const isMain =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  process.exitCode = runDataFolder(process.argv.slice(2), {
    run: runTool,
    out: (line) => {
      process.stdout.write(`${line}\n`);
    },
    err: (line) => {
      process.stderr.write(`${line}\n`);
    },
  });
}
