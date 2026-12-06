// Setup's data steps (installer/setup/data-folder.ts and database.ts), run as Setup runs them:
// `node <file>.ts <command> --data-dir <dir> …`, on folders this file makes in the temp folder,
// never anything else. The ACL tests need Windows; the database tests also need the assembled app
// folder (RAMPART_PACKAGE_DIR, from `node installer/assemble.ts`), whose initdb, pg_ctl, psql,
// provision.js and migrate.js they run, with a cluster on 127.0.0.1:5462.
//
// Who stands in for whom: the service accounts are arguments, and here this account plays each
// one that must really work (Postgres runs as this account), while the ACL test uses accounts
// that exist on every Windows (TrustedInstaller, LOCAL SERVICE, NETWORK SERVICE) so the three are
// told apart. Administrators is the real group when the run is elevated (always on CI's runner);
// an unelevated run can't open an Administrators-only file, so there this account stands in for
// it too (`--administrators`), and the ACLs are checked against that.
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkKeyFileLocked } from '../../apps/api/src/security/key-acl.ts';
import {
  runDataFolder,
  runTool,
  virtualAccountSid,
  type RunTool,
} from '../../installer/setup/data-folder.ts';
import { ensurePasswordFile, runDatabase } from '../../installer/setup/database.ts';
import { suiteTempDir } from './helpers/temp-dir.ts';

const newTempDir = suiteTempDir();

const root = join(import.meta.dirname, '..', '..');
const onWindows = process.platform === 'win32';
const packageDir = process.env.RAMPART_PACKAGE_DIR ?? '';
const withPackage = onWindows && packageDir !== '';
const onCiWindows = process.env.CI === 'true' && process.env.RUNNER_OS === 'Windows';
/** Q2's scratch Postgres port (sprint backup-update's port table). */
const PG_PORT = 5462;
const SPAWNED = { timeout: 180_000 };

const script = (name: string) => join(root, 'installer', 'setup', name);
const sys = (name: string) => win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', name);
const pg = (tool: string) => join(packageDir, 'pgsql', 'bin', `${tool}.exe`);

const ADMINISTRATORS = 'S-1-5-32-544';
const SYSTEM = 'S-1-5-18';
const LOCAL_SERVICE = 'S-1-5-19';
const NETWORK_SERVICE = 'S-1-5-20';
const NEVER = ['S-1-1-0', 'S-1-5-11', 'S-1-5-32-545'];
const MASK = { R: 0x120089, RX: 0x1200a9, M: 0x1301bf, F: 0x1f01ff } as const;
const PASSWORD = /^[A-Za-z0-9]{48}$/;

// ---------- this account ----------

function whoami(args: string[]): string {
  const result = spawnSync(sys('whoami.exe'), args, { encoding: 'latin1', windowsHide: true });
  expect(result.status, result.stderr).toBe(0);
  return result.stdout;
}
const me = onWindows
  ? (/"(S-1-[\d-]+)"\s*$/.exec(whoami(['/user', '/fo', 'csv', '/nh']).trim())?.[1] ?? '')
  : '';
/** An elevated token carries the High (or System) mandatory level. */
const elevated = onWindows && /S-1-16-(12288|16384)/.test(whoami(['/groups', '/fo', 'csv', '/nh']));
const admins = elevated ? ADMINISTRATORS : me;
const adminArgs = elevated ? [] : ['--administrators', me];

// ---------- reading ACLs by SID ----------

const ALIASES: Record<string, string> = {
  BA: ADMINISTRATORS,
  SY: SYSTEM,
  LS: LOCAL_SERVICE,
  NS: NETWORK_SERVICE,
  BU: 'S-1-5-32-545',
  WD: 'S-1-1-0',
  AU: 'S-1-5-11',
  CO: 'S-1-3-0',
};
const BITS: Record<string, number> = { FA: MASK.F, FR: MASK.R, FW: 0x120116, FX: 0x1200a0 };

interface Entry {
  type: string;
  flags: string;
  mask: number;
  sid: string;
}

function sddlOf(path: string): string {
  const folder = newTempDir('q1-sddl');
  try {
    const out = join(folder, 'acl');
    const result = spawnSync(sys('icacls.exe'), [path, '/save', out], { windowsHide: true });
    expect(result.status, `icacls /save ${path}`).toBe(0);
    return (
      readFileSync(out)
        .toString('utf16le')
        .replace(/^\uFEFF/, '')
        .split(/\r?\n/)[1] ?? ''
    ).trim();
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

function dacl(path: string): { protected: boolean; entries: Entry[] } {
  const sddl = sddlOf(path);
  const head = /D:([A-Z]*)/.exec(sddl);
  expect(head, sddl).not.toBeNull();
  const entries = [
    ...sddl.matchAll(/\(([^;()]*);([^;()]*);([^;()]*);[^;()]*;[^;()]*;([^;()]*)\)/g),
  ].map(([, type = '', flags = '', rights = '', sid = '']) => {
    const pairs = flags.match(/../g) ?? [];
    const mask = /^0x/i.test(rights) ? Number.parseInt(rights, 16) : (BITS[rights] ?? -1);
    let who = ALIASES[sid] ?? sid;
    if (sid === 'LA') who = me.replace(/-\d+$/, '-500');
    return { type, flags: pairs.sort().join(''), mask, sid: who };
  });
  return { protected: head?.[1]?.includes('P') ?? false, entries };
}

/** `sid flags mask` lines, sorted: how two ACLs are compared. */
function described(entries: readonly Entry[]): string[] {
  return entries.map((e) => `${e.type} ${e.sid} ${e.flags || '-'} 0x${e.mask.toString(16)}`).sort();
}

const all = (sid: string, rights: keyof typeof MASK): Entry => ({
  type: 'A',
  flags: 'CIOI',
  mask: MASK[rights],
  sid,
});
const here = (sid: string, rights: keyof typeof MASK): Entry => ({
  type: 'A',
  flags: '',
  mask: MASK[rights],
  sid,
});

/** The contract's table, for these stand-ins. */
function contractAcls(rampart: string, postgres: string, caddy: string): Record<string, Entry[]> {
  const base = [all(admins, 'F'), all(SYSTEM, 'F')];
  const config = [...base, all(rampart, 'R'), all(caddy, 'R')];
  const services = { Rampart: rampart, RampartPostgres: postgres, RampartCaddy: caddy };
  const table: Record<string, Entry[]> = {
    '.': [...base, here(rampart, 'RX'), here(postgres, 'RX'), here(caddy, 'RX')],
    data: [...base, all(postgres, 'M')],
    files: [...base, all(rampart, 'M')],
    key: [...base, all(rampart, 'M')],
    'key\\setup': [all(admins, 'F'), all(SYSTEM, 'R')],
    config,
    'config\\trust': config,
    caddy: [...base, all(caddy, 'M')],
    backup: [...base, all(rampart, 'M')],
    restore: [...base, all(rampart, 'M')],
    // The restore task's journal and log (sprint beta-safety): Rampart's account reads them only.
    'restore-journal': [...base, all(rampart, 'RX')],
    update: base,
    logs: base,
    temp: base,
  };
  for (const [id, sid] of Object.entries(services)) {
    table[`logs\\${id}`] = [...base, all(sid, 'M')];
    table[`temp\\${id}`] = [...base, all(sid, 'M')];
  }
  return table;
}

// ---------- folders and runs ----------

const cleanups: (() => void)[] = [];
// A cleanup can stop a Postgres cluster (pg_ctl allows itself 90 s on a busy runner), so the
// hook gets more than vitest's default 10 s.
afterEach(() => {
  // Every cleanup runs, newest first (a cluster stops before its folders go), even after one fails.
  const failed: unknown[] = [];
  for (const cleanup of cleanups.splice(0).reverse()) {
    try {
      cleanup();
    } catch (error) {
      failed.push(error);
    }
  }
  if (failed.length > 0) throw failed[0];
}, 120_000);

function tempDir(label: string): string {
  const dir = newTempDir(`q1-${label}`);
  cleanups.push(() => {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  });
  return dir;
}

function writeInstall(dataDir: string, record: Record<string, unknown>): string {
  mkdirSync(join(dataDir, 'config'), { recursive: true });
  const path = join(dataDir, 'config', 'install.json');
  writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`);
  return path;
}

/** Windows' own folders on PATH and the temp folder, never a PG* or DATABASE_* variable. */
function baseEnv(): NodeJS.ProcessEnv {
  const windows = process.env.SystemRoot ?? 'C:\\Windows';
  return {
    SystemRoot: windows,
    PATH: `${join(windows, 'System32')};${windows}`,
    TEMP: tmpdir(),
    TMP: tmpdir(),
  };
}

/** `node <file> …` as Setup runs it: the folder's node.exe when there is one. */
function step(file: string, args: string[]) {
  const node = withPackage ? join(packageDir, 'node', 'node.exe') : process.execPath;
  const result = spawnSync(node, [script(file), ...args], {
    env: baseEnv(),
    encoding: 'utf8',
    timeout: 170_000,
    windowsHide: true,
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function sha256(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

/** Every file under `dir` and its SHA-256. */
function tree(dir: string, at = ''): Record<string, string> {
  const found: Record<string, string> = {};
  for (const entry of readdirSync(join(dir, at), { withFileTypes: true })) {
    const path = at === '' ? entry.name : `${at}/${entry.name}`;
    if (entry.isDirectory()) Object.assign(found, tree(dir, path));
    else found[path] = sha256(join(dir, path));
  }
  return found;
}

// ---------- the data folder ----------

describe.runIf(onWindows)('data-folder.ts acl', () => {
  // Accounts every Windows has, standing in for the three services, so each is told apart.
  const rampartAccount = 'NT SERVICE\\TrustedInstaller';
  const rampart = virtualAccountSid('TrustedInstaller');
  const standIns = [
    '--rampart',
    rampartAccount,
    '--postgres',
    LOCAL_SERVICE,
    '--caddy',
    NETWORK_SERVICE,
  ];

  it("the data folder gets exactly the contract's ACLs", SPAWNED, () => {
    if (onCiWindows) expect(elevated, "CI's runner runs elevated").toBe(true);
    // The virtual account's SID is the one Windows itself gives the service.
    const shown = spawnSync(sys('sc.exe'), ['showsid', 'TrustedInstaller'], { encoding: 'latin1' });
    expect(shown.stdout).toContain(rampart);
    expect(virtualAccountSid('Rampart')).toBe(
      'S-1-5-80-1434577199-3492376752-224043170-21764410-2736751054',
    );

    const dataDir = tempDir('acl');
    writeInstall(dataDir, { schema: 1, dataDir });
    // Files that are there before: the cluster, a stored file, a log.
    mkdirSync(join(dataDir, 'data', 'base'), { recursive: true });
    mkdirSync(join(dataDir, 'files', 'ab'), { recursive: true });
    mkdirSync(join(dataDir, 'logs', 'Rampart'), { recursive: true });
    mkdirSync(join(dataDir, 'backup'), { recursive: true });
    const sentinels = [
      'data/base/1',
      'files/ab/cdef',
      'logs/Rampart/rampart.out.log',
      'backup/state.json',
    ];
    for (const path of sentinels) writeFileSync(join(dataDir, path), randomBytes(64));
    const before = Object.fromEntries(sentinels.map((path) => [path, sha256(join(dataDir, path))]));

    const first = step('data-folder.ts', ['acl', '--data-dir', dataDir, ...standIns, ...adminArgs]);
    expect(first.stderr).toBe('');
    expect(first.status, first.stdout).toBe(0);

    const table = contractAcls(rampart, LOCAL_SERVICE, NETWORK_SERVICE);
    const sddls: Record<string, string> = {};
    for (const [path, wanted] of Object.entries(table)) {
      const full = path === '.' ? dataDir : join(dataDir, path);
      const found = dacl(full);
      expect(found.protected, `${path} is protected`).toBe(true);
      expect(described(found.entries), path).toEqual(described(wanted));
      for (const entry of found.entries)
        expect(NEVER, `${path} ${entry.sid}`).not.toContain(entry.sid);
      sddls[path] = sddlOf(full);
    }
    // The files there before keep their bytes, and only inherit: no Users, Everyone or AU.
    for (const path of sentinels) {
      expect(sha256(join(dataDir, path)), path).toBe(before[path]);
      const found = dacl(join(dataDir, path));
      expect(
        found.entries.every((entry) => entry.flags.includes('ID')),
        path,
      ).toBe(true);
      for (const entry of found.entries)
        expect(NEVER, `${path} ${entry.sid}`).not.toContain(entry.sid);
    }
    expect(described(dacl(join(dataDir, 'data/base/1')).entries)).toContain(
      `A ${LOCAL_SERVICE} ID 0x${MASK.M.toString(16)}`,
    );

    // A rerun gives the same SDDL everywhere and keeps every file.
    const again = step('data-folder.ts', ['acl', '--data-dir', dataDir, ...standIns, ...adminArgs]);
    expect(again.status, again.stderr).toBe(0);
    for (const path of Object.keys(table)) {
      expect(sddlOf(path === '.' ? dataDir : join(dataDir, path)), path).toBe(sddls[path]);
    }
    for (const path of sentinels) expect(sha256(join(dataDir, path)), path).toBe(before[path]);
  });

  it("the restore journal folder grants Rampart's account read only", SPAWNED, () => {
    const dataDir = tempDir('acl-journal');
    writeInstall(dataDir, { schema: 1, dataDir });
    const made = step('data-folder.ts', ['acl', '--data-dir', dataDir, ...standIns, ...adminArgs]);
    expect(made.status, made.stderr).toBe(0);
    const folder = join(dataDir, 'restore-journal');
    expect(existsSync(folder), 'acl makes the restore journal folder').toBe(true);
    // A journal and a log, as the restore task (SYSTEM) writes them: they inherit the folder's.
    writeFileSync(join(folder, 'journal.json'), '{}');
    writeFileSync(join(folder, 'restore.log'), 'a line\n');
    const sddls = [folder, join(folder, 'journal.json'), join(folder, 'restore.log')].map((path) =>
      sddlOf(path),
    );

    // What can write, rename or delete: any of these bits, or the generic write and all bits.
    const WRITES = 0x2 | 0x4 | 0x10 | 0x40 | 0x100 | 0x10000 | 0x40000 | 0x80000;
    const GENERIC = 0x10000000 | 0x40000000;
    for (const path of [folder, join(folder, 'journal.json'), join(folder, 'restore.log')]) {
      const found = dacl(path);
      const rampartEntries = found.entries.filter((entry) => entry.sid === rampart);
      // Read and traverse (list, read, run through): FILE_TRAVERSE is 0x20, in RX.
      expect(
        rampartEntries.map(({ type, mask }) => `${type} 0x${mask.toString(16)}`),
        path,
      ).toEqual([`A 0x${MASK.RX.toString(16)}`]);
      expect((rampartEntries[0]?.mask ?? 0) & 0x20, `${path} traverses`).toBe(0x20);
      expect((rampartEntries[0]?.mask ?? 0) & (WRITES | GENERIC), path).toBe(0);
      // Nobody but Administrators, SYSTEM and Rampart's account is named.
      expect([...new Set(found.entries.map(({ sid }) => sid))].sort(), path).toEqual(
        [...new Set([admins, SYSTEM, rampart])].sort(),
      );
    }
    expect(dacl(folder).protected).toBe(true);

    // A rerun gives the same SDDL.
    const again = step('data-folder.ts', ['acl', '--data-dir', dataDir, ...standIns, ...adminArgs]);
    expect(again.status, again.stderr).toBe(0);
    expect([folder, join(folder, 'journal.json'), join(folder, 'restore.log')].map(sddlOf)).toEqual(
      sddls,
    );
  });

  it('acl changes nothing for a folder Setup did not record, or a link out of it', SPAWNED, () => {
    const run = (dataDir: string) =>
      step('data-folder.ts', ['acl', '--data-dir', dataDir, ...standIns, ...adminArgs]);
    const expectRefused = (result: ReturnType<typeof run>, words: RegExp) => {
      expect(result.status).toBe(1);
      const [first = ''] = result.stderr.split(/\r?\n/);
      expect(first).toMatch(/^rampart-setup data-folder\.ts acl: /);
      expect(first).toMatch(words);
      expect(result.stderr).toMatch(/\nDetails: /);
    };

    // No install.json, one that isn't JSON, and one naming another folder.
    const bare = tempDir('acl-bare');
    mkdirSync(join(bare, 'data'));
    const bareSddl = sddlOf(join(bare, 'data'));
    expectRefused(run(bare), /run Setup again/);
    mkdirSync(join(bare, 'config'));
    writeFileSync(join(bare, 'config', 'install.json'), '{ not json');
    expectRefused(run(bare), /run Setup again/);
    writeInstall(bare, { schema: 1, dataDir: 'C:\\ProgramData\\Rampart' });
    expectRefused(run(bare), /isn't the one Setup recorded/);
    expect(sddlOf(join(bare, 'data'))).toBe(bareSddl);
    expect(existsSync(join(bare, 'files'))).toBe(false);

    // A junction where a folder belongs would carry the ACL out of the data folder.
    const outside = tempDir('acl-outside');
    const outsideSddl = sddlOf(outside);
    const linked = tempDir('acl-linked');
    writeInstall(linked, { schema: 1, dataDir: linked });
    symlinkSync(outside, join(linked, 'files'), 'junction');
    cleanups.push(() => {
      unlinkSync(join(linked, 'files'));
    });
    expectRefused(run(linked), /protect Rampart's data folder/);
    expect(sddlOf(outside)).toBe(outsideSddl);
    expect(sddlOf(linked)).not.toMatch(/^D:P/);

    // Not a plain absolute path, a drive's root, or Everyone as an account.
    for (const dir of ['data', 'C:\\', `${linked}\\..\\x`]) {
      expectRefused(run(dir), /wrong way/);
    }
    const everyone = step('data-folder.ts', [
      'acl',
      '--data-dir',
      linked,
      '--rampart',
      'S-1-1-0',
      ...adminArgs,
    ]);
    expectRefused(everyone, /wrong way/);
  });
});

// ---------- the data folder, against icacls as Windows behaves ----------

/** An SDDL's entries, its aliases (and `LA`, `LG` in `account`'s domain) as SIDs. */
function entriesOf(sddl: string, account: string): Entry[] {
  const domain = account.replace(/-\d+$/, '');
  const relative: Record<string, string> = { LA: `${domain}-500`, LG: `${domain}-501` };
  return [...sddl.matchAll(/\(([^;()]*);([^;()]*);([^;()]*);;;([^;()]*)\)/g)].map(
    ([, type = '', flags = '', rights = '', sid = '']) => ({
      type,
      flags: (flags.match(/../g) ?? []).sort().join(''),
      mask: rights === 'FA' ? MASK.F : Number.parseInt(rights, 16),
      sid: relative[sid] ?? ALIASES[sid] ?? sid,
    }),
  );
}

/**
 * A machine's ACLs, kept by path, with a whoami and an icacls that read and change them as the
 * real ones do: `/save` writes SDDL (the RID-500 account as `LA`), each option applies in the
 * order given, and `/grant:r` replaces only the account's explicit entry of the same scope.
 */
function fakeWindows(account: string, fresh: (path: string) => string) {
  const domain = account.replace(/-\d+$/, '');
  const written = (sid: string) =>
    sid === `${domain}-500` ? 'LA' : sid === `${domain}-501` ? 'LG' : sid;
  const RIGHTS: Record<string, number> = { F: MASK.F, M: MASK.M, RX: MASK.RX, R: MASK.R };
  const acls = new Map<string, { protected: boolean; entries: Entry[] }>();
  const aclOf = (path: string) => {
    const key = path.toLowerCase();
    let acl = acls.get(key);
    if (acl === undefined) {
      const sddl = fresh(path);
      acl = { protected: /^D:P/.test(sddl), entries: entriesOf(sddl, account) };
      acls.set(key, acl);
    }
    return acl;
  };
  const sddlOfAcl = (acl: { protected: boolean; entries: Entry[] }) =>
    `D:${acl.protected ? 'PAI' : 'AI'}${acl.entries
      .map(({ type, flags, mask, sid }) => {
        const rights = mask === MASK.F ? 'FA' : `0x${mask.toString(16)}`;
        return `(${type};${flags};${rights};;;${written(sid)})`;
      })
      .join('')}`;
  const calls: string[][] = [];
  const run: RunTool = (file, args) => {
    const ok = (stdout = '') => ({ status: 0, stdout, stderr: '' });
    const tool = win32.basename(file).toLowerCase();
    if (tool === 'whoami.exe') {
      expect(args).toEqual(['/user', '/fo', 'csv', '/nh']);
      return ok(`"shop\\administrator","${account}"\r\n`);
    }
    expect(tool).toBe('icacls.exe');
    calls.push([...args]);
    const [path = '', ...ops] = args;
    const acl = aclOf(path);
    if (ops[0] === '/save') {
      const name = win32.basename(path);
      writeFileSync(ops[1] ?? '', Buffer.from(`${name}\r\n${sddlOfAcl(acl)}\r\n`, 'utf16le'));
      return ok();
    }
    let mode = '';
    for (const op of ops) {
      if (op.startsWith('/')) {
        mode = op;
        if (op === '/inheritance:r') {
          acl.protected = true;
          acl.entries = acl.entries.filter(({ flags }) => !flags.includes('ID'));
        } else expect(['/grant:r', '/remove', '/remove:g', '/remove:d']).toContain(op);
        continue;
      }
      if (mode === '/grant:r') {
        const [, sid = '', inherit = '', rights = ''] =
          /^\*(S-1-[\d-]+):((?:\(OI\)\(CI\))?)\(([A-Z]+)\)$/.exec(op) ?? [];
        expect(RIGHTS[rights], op).toBeDefined();
        const flags = inherit === '' ? '' : 'CIOI';
        acl.entries = acl.entries.filter(
          (e) => !(e.sid === sid && e.type === 'A' && e.flags === flags),
        );
        acl.entries.push({ type: 'A', flags, mask: RIGHTS[rights] ?? 0, sid });
      } else {
        const sid = /^\*(S-1-[\d-]+)$/.exec(op)?.[1];
        expect(sid, op).toBeDefined();
        const types = mode === '/remove:g' ? ['A'] : mode === '/remove:d' ? ['D'] : ['A', 'D'];
        acl.entries = acl.entries.filter(
          (e) => !(e.sid === sid && types.includes(e.type) && !e.flags.includes('ID')),
        );
      }
    }
    return ok('processed file\r\nSuccessfully processed 1 files; Failed processing 0 files');
  };
  return { run, calls, sddl: (path: string) => sddlOfAcl(aclOf(path)) };
}

describe.runIf(onWindows)('data-folder.ts acl, on any Windows', () => {
  it("removes every entry outside the table, however it got there, and keeps the table's", () => {
    // Setup runs as the built-in Administrator (RID 500, which SDDL writes `LA`), here also
    // playing each service. Under a folder whose own ACL isn't auto-inherited (CI's temp folder
    // is one), Windows gives each new folder explicit (OI)(CI) entries, not inherited ones; and
    // the data folder also holds an explicit this-folder-only entry for Administrators.
    const account = 'S-1-5-21-1111111111-2222222222-3333333333-500';
    const dataDir = tempDir('acl-legacy');
    writeInstall(dataDir, { schema: 1, dataDir });
    const legacy = '(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;LA)';
    const windows = fakeWindows(account, (path) =>
      path === dataDir ? `D:${legacy}(A;;FA;;;BA)` : `D:${legacy}`,
    );
    const lines: string[] = [];
    const io = {
      run: windows.run,
      out: (line: string) => lines.push(line),
      err: (line: string) => lines.push(line),
    };
    const argv = ['acl', '--data-dir', dataDir, '--rampart', account, '--postgres', account];
    argv.push('--caddy', account);
    const code = runDataFolder(argv, io);
    expect(lines.join('\n')).toMatch(/^rampart-setup data-folder\.ts acl: protected 20 folders/);
    expect(code).toBe(0);

    // Each folder holds exactly the table's entries for these accounts, protected, with the real
    // Administrators group (the run is as Setup's, elevated).
    const table = Object.entries(contractAcls(account, account, account));
    const sddls: Record<string, string> = {};
    for (const [path, wanted] of table) {
      const sddl = windows.sddl(path === '.' ? dataDir : join(dataDir, path));
      expect(sddl, path).toMatch(/^D:P/);
      const want = wanted.map((e) => (e.sid === admins ? { ...e, sid: ADMINISTRATORS } : e));
      // One account in three parts holds each entry once.
      expect(described(entriesOf(sddl, account)), path).toEqual([...new Set(described(want))]);
      sddls[path] = described(entriesOf(sddl, account)).join(' ');
    }

    // A rerun finds nothing more to change, and changes nothing.
    const before = windows.calls.length;
    expect(runDataFolder(argv, io)).toBe(0);
    for (const [path] of table) {
      const sddl = windows.sddl(path === '.' ? dataDir : join(dataDir, path));
      expect(described(entriesOf(sddl, account)).join(' '), path).toBe(sddls[path]);
    }
    const changes = windows.calls.slice(before).filter((args) => args[1] !== '/save');
    expect(changes.every((args) => args[1] === '/inheritance:r')).toBe(true);
  });
});

// ---------- how Setup's tools run ----------

describe("Setup's tools", () => {
  it('Setup’s tools run only by absolute path', () => {
    // Each of these names a program PATH or the current folder could supply; none may start one.
    // The program would leave a marker file, so a refusal that came after the start would show.
    const folder = tempDir('relative');
    const marker = join(folder, 'ran');
    const script = `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'x')`;
    for (const file of [
      'node',
      'node.exe',
      '.\\node.exe',
      './node',
      'bin\\node.exe',
      '\\Program Files\\nodejs\\node.exe',
      'C:node.exe',
      '',
    ]) {
      const result = runTool(file, ['-e', script], { cwd: folder });
      expect(result.status, file).toBeNull();
      expect(result.error?.message, file).toMatch(/not an absolute path/);
      expect(result.stdout + result.stderr, file).toBe('');
      expect(existsSync(marker), file).toBe(false);
    }
    // The same program by its absolute path runs.
    const ran = runTool(process.execPath, ['-e', script], { cwd: folder });
    expect(ran.status, ran.stderr).toBe(0);
    expect(existsSync(marker)).toBe(true);
  });
});

// ---------- "delete my data" ----------

const REGISTRY_KEY = 'HKLM\\SOFTWARE\\Rampart';

/**
 * The tools `remove` may use: reg.exe reads the DataDir Setup recorded (`recorded`, or none),
 * and any other tool is a failure. Each call is kept.
 */
function registry(recorded: string | null) {
  const calls: string[][] = [];
  const run: RunTool = (file, args) => {
    calls.push([win32.basename(file).toLowerCase(), ...args]);
    expect(file.toLowerCase()).toBe(sys('reg.exe').toLowerCase());
    expect(args).toEqual(['query', REGISTRY_KEY, '/v', 'DataDir', '/reg:64']);
    if (recorded === null) {
      return {
        status: 1,
        stdout: '',
        stderr: 'ERROR: The system was unable to find the specified registry key or value.\r\n',
      };
    }
    return {
      status: 0,
      stdout: `\r\n${REGISTRY_KEY.replace('HKLM', 'HKEY_LOCAL_MACHINE')}\r\n    DataDir    REG_SZ    ${recorded}\r\n\r\n`,
      stderr: '',
    };
  };
  return { run, calls };
}

function removeData(dataDir: string, run: RunTool) {
  const lines: string[] = [];
  const code = runDataFolder(['remove', '--data-dir', dataDir], {
    run,
    out: (line) => lines.push(line),
    err: (line) => lines.push(line),
  });
  return { code, lines, text: lines.join('\n') };
}

describe.runIf(onWindows)('data-folder.ts remove', () => {
  it("delete my data removes only Rampart's data folder", SPAWNED, () => {
    // A data folder as Setup leaves it: protected, with a locked password file, the cluster's
    // files, and a junction to a folder outside it whose files must stay.
    const parent = tempDir('remove');
    const dataDir = join(parent, 'Rampart');
    mkdirSync(dataDir);
    writeInstall(dataDir, { schema: 1, dataDir, version: '1.0.0' });
    const acl = step('data-folder.ts', [
      'acl',
      '--data-dir',
      dataDir,
      '--rampart',
      me,
      '--postgres',
      me,
      '--caddy',
      me,
      ...adminArgs,
    ]);
    expect(acl.status, acl.stderr).toBe(0);
    ensurePasswordFile(
      join(dataDir, 'key', 'database-password'),
      [
        { sid: me, rights: 'R' },
        { sid: admins, rights: 'F' },
      ],
      runTool,
      me,
    );
    mkdirSync(join(dataDir, 'data', 'base', '1'), { recursive: true });
    writeFileSync(join(dataDir, 'data', 'base', '1', '1259'), randomBytes(256));
    const outside = tempDir('remove-outside');
    writeFileSync(join(outside, 'keep.txt'), 'keep me');
    symlinkSync(outside, join(dataDir, 'files', 'elsewhere'), 'junction');
    // Folders beside it, one sharing its name's start.
    const sibling = `${dataDir}-old`;
    mkdirSync(sibling);
    writeFileSync(join(sibling, 'keep.txt'), 'keep me');

    // Refused, and nothing deleted: no DataDir recorded, another one recorded, install.json
    // naming another folder, and no install.json.
    const refused = (result: ReturnType<typeof removeData>, words: RegExp) => {
      expect(result.code, result.text).toBe(1);
      expect(result.lines[0]).toMatch(/^rampart-setup data-folder\.ts remove: /);
      expect(result.lines[0]).toMatch(words);
      expect(result.text).toMatch(/\nDetails: /);
      expect(existsSync(join(dataDir, 'key', 'database-password'))).toBe(true);
      expect(existsSync(join(dataDir, 'config', 'install.json'))).toBe(true);
    };
    refused(removeData(dataDir, registry(null).run), /recorded/);
    refused(removeData(dataDir, registry(`${parent}\\Other`).run), /recorded/);
    const installPath = join(dataDir, 'config', 'install.json');
    const install = readFileSync(installPath);
    writeInstall(dataDir, { schema: 1, dataDir: sibling });
    refused(removeData(dataDir, registry(dataDir).run), /recorded/);
    writeFileSync(installPath, '{ not json');
    refused(removeData(dataDir, registry(dataDir).run), /recorded/);
    writeFileSync(installPath, install);

    // As recorded: the folder and everything in it go, the junction without what it points at.
    const done = removeData(dataDir, registry(`${dataDir.toUpperCase()}\\`).run);
    expect(done.text).toMatch(/^rampart-setup data-folder\.ts remove: deleted /);
    expect(done.code).toBe(0);
    expect(existsSync(dataDir)).toBe(false);
    expect(readFileSync(join(outside, 'keep.txt'), 'utf8')).toBe('keep me');
    expect(readFileSync(join(sibling, 'keep.txt'), 'utf8')).toBe('keep me');
    expect(readdirSync(parent).sort()).toEqual(['Rampart-old']);

    // Gone already: nothing to do, exit 0.
    const again = removeData(dataDir, registry(dataDir).run);
    expect(again.text).toMatch(/nothing to delete/);
    expect(again.code).toBe(0);
  });

  it('remove refuses a drive, Windows, Program Files or a link before reading anything', () => {
    const windows = process.env.SystemRoot ?? 'C:\\Windows';
    const programFiles = process.env.ProgramFiles ?? 'C:\\Program Files';
    const programData = process.env.ProgramData ?? 'C:\\ProgramData';
    const linkParent = tempDir('remove-link');
    const target = tempDir('remove-target');
    writeInstall(target, { schema: 1, dataDir: join(linkParent, 'Rampart') });
    symlinkSync(target, join(linkParent, 'Rampart'), 'junction');
    cleanups.push(() => {
      unlinkSync(join(linkParent, 'Rampart'));
    });
    for (const dir of [
      'C:\\',
      'D:\\',
      windows,
      join(windows, 'System32'),
      programFiles,
      join(programFiles, 'Rampart'),
      'C:\\Program Files (x86)',
      programData,
      'Rampart',
      `${linkParent}\\..\\x`,
      join(linkParent, 'Rampart'),
    ]) {
      // reg.exe would name this very folder: only the refusal itself stops it.
      const { run, calls } = registry(dir);
      const result = removeData(dir, run);
      expect(result.code, `${dir}: ${result.text}`).toBe(1);
      expect(result.lines[0], dir).toMatch(
        /^rampart-setup data-folder\.ts remove: Setup won't delete/,
      );
      expect(calls, dir).toEqual([]);
    }
    expect(readFileSync(join(target, 'config', 'install.json'), 'utf8')).toContain('schema');
  });
});

// ---------- the password files ----------

describe.runIf(onWindows)('password files', () => {
  it('each password is written only into a locked file', SPAWNED, () => {
    const folder = tempDir('pw');
    // What the lock call saw: the file must still be empty when icacls locks it.
    const seen: { path: string; size: number }[] = [];
    const watching: RunTool = (file, args, options) => {
      if (file.toLowerCase().endsWith('icacls.exe') && args.includes('/inheritance:r')) {
        const path = args[0] ?? '';
        seen.push({ path, size: statSync(path).size });
      }
      return runTool(file, args, options);
    };

    // The app's file: this account reads it (as the Rampart service will), with Administrators.
    const appPath = join(folder, 'database-password');
    const app = ensurePasswordFile(
      appPath,
      [
        { sid: me, rights: 'R' },
        { sid: admins, rights: 'F' },
      ],
      watching,
      me,
    );
    expect(app.created).toBe(true);
    expect(app.password).toMatch(PASSWORD);
    expect(readFileSync(appPath, 'utf8')).toBe(app.password);
    expect(checkKeyFileLocked(appPath)).toEqual({ ok: true });
    const appAcl = dacl(appPath);
    expect(appAcl.protected).toBe(true);
    expect(
      appAcl.entries.every(
        (entry) => entry.type === 'A' && (entry.sid === me || entry.sid === admins),
      ),
    ).toBe(true);

    // A setup file: Administrators only.
    const setupPath = join(folder, 'database-owner-password');
    const owner = ensurePasswordFile(setupPath, [{ sid: admins, rights: 'F' }], watching, me);
    expect(owner.created).toBe(true);
    expect(owner.password).toMatch(PASSWORD);
    expect(owner.password).not.toBe(app.password);
    const setupAcl = dacl(setupPath);
    expect(setupAcl.protected).toBe(true);
    expect(described(setupAcl.entries)).toEqual(described([here(admins, 'F')]));

    // Each lock happened on an empty file, and no temp name is left behind.
    expect(seen.length).toBeGreaterThanOrEqual(2);
    for (const { path, size } of seen) expect(size, path).toBe(0);
    expect(readdirSync(folder).sort()).toEqual(['database-owner-password', 'database-password']);

    // An existing file is kept byte for byte, with its own ACL.
    const appSddl = sddlOf(appPath);
    const kept = ensurePasswordFile(
      appPath,
      [
        { sid: me, rights: 'R' },
        { sid: admins, rights: 'F' },
      ],
      watching,
      me,
    );
    expect(kept).toEqual({ created: false, password: app.password });
    expect(readFileSync(appPath, 'utf8')).toBe(app.password);
    expect(sddlOf(appPath)).toBe(appSddl);

    // A lock that fails leaves no file at all.
    const failing: RunTool = (file, args, options) =>
      file.toLowerCase().endsWith('icacls.exe') && args.includes('/inheritance:r')
        ? { status: 5, stdout: '', stderr: 'Access is denied.' }
        : runTool(file, args, options);
    expect(() =>
      ensurePasswordFile(
        join(folder, 'database-admin-password'),
        [{ sid: admins, rights: 'F' }],
        failing,
        me,
      ),
    ).toThrow();
    expect(readdirSync(folder).sort()).toEqual(['database-owner-password', 'database-password']);
  });
});

// ---------- the cluster, roles and password files, on the folder's Postgres ----------

interface Install {
  dataDir: string;
  installPath: string;
  stop: () => void;
}

/** A data folder Setup recorded, with the contract's ACLs (this account as every service). */
function preparedFolder(label: string, record: Record<string, unknown> = {}): Install {
  const dataDir = tempDir(label);
  const installPath = writeInstall(dataDir, {
    schema: 1,
    dataDir,
    version: '1.0.0',
    ports: { https: 443, app: 41080, postgres: PG_PORT },
    ...record,
  });
  const acl = step('data-folder.ts', [
    'acl',
    '--data-dir',
    dataDir,
    '--rampart',
    me,
    '--postgres',
    me,
    '--caddy',
    me,
    ...adminArgs,
  ]);
  expect(acl.status, acl.stderr).toBe(0);
  const cluster = join(dataDir, 'data');
  const stop = () => {
    if (!existsSync(join(cluster, 'postmaster.pid'))) return;
    spawnSync(pg('pg_ctl'), ['-D', cluster, '-m', 'fast', '-w', 'stop'], {
      env: baseEnv(),
      stdio: 'ignore',
      timeout: 90_000,
    });
  };
  cleanups.push(stop);
  return { dataDir, installPath, stop };
}

function startCluster(install: Install, log: string): void {
  const start = spawnSync(
    pg('pg_ctl'),
    ['-D', join(install.dataDir, 'data'), '-l', log, '-w', '-t', '60', 'start'],
    // pg_ctl leaves the server running: it gets no pipe of this process to hold open.
    { env: baseEnv(), stdio: 'ignore', timeout: 90_000 },
  );
  expect(start.status, existsSync(log) ? readFileSync(log, 'utf8') : '(no log)').toBe(0);
}

function readSecret(dataDir: string, name: string): string {
  return readFileSync(join(dataDir, 'key', ...name.split('/')), 'utf8');
}

/** The folder's psql on the scratch cluster; the password goes only through PGPASSWORD. */
function psql(role: string, password: string, database: string, command: string) {
  const result = spawnSync(
    pg('psql'),
    [
      '-X',
      '-w',
      '-h',
      '127.0.0.1',
      '-p',
      String(PG_PORT),
      '-U',
      role,
      '-d',
      database,
      '-At',
      '-v',
      'ON_ERROR_STOP=1',
      '-c',
      command,
    ],
    { env: { ...baseEnv(), PGPASSWORD: password }, encoding: 'utf8', timeout: 30_000 },
  );
  return { status: result.status, out: `${result.stdout}${result.stderr}`.trim() };
}

const pkgArgs = (dataDir: string) => ['--data-dir', dataDir, '--app-dir', packageDir];
const ADMIN_FILE = 'setup/database-admin-password';
const OWNER_FILE = 'setup/database-owner-password';
const APP_FILE = 'database-password';
const BACKUP_DB_FILE = 'backup-database-password';
const BACKUP_FILE = 'backup-password';
/** The backup password: 32 Crockford base32 characters (no I, L, O or U). */
const CROCKFORD = /^[0-9A-HJKMNP-TV-Z]{32}$/;

/** The backup role as the cluster holds it, in one line: its attributes and its memberships. */
const BACKUP_ROLE_SQL =
  "select concat_ws(' ', rolname, rolcanlogin, rolinherit, rolcreatedb, rolsuper, " +
  'rolcreaterole, rolreplication, rolbypassrls, array_to_string(array(select g.rolname ' +
  'from pg_auth_members m join pg_roles g on g.oid = m.roleid where m.member = a.oid ' +
  "order by 1), ',')) from pg_authid a where rolname = 'rampart_backup'";
const BACKUP_ROLE = 'rampart_backup t t t f f f f pg_read_all_data';

/** A password file's readers: Rampart's account reads, Administrators have full control. */
function readerAcl(): string[] {
  return described(admins === me ? [here(me, 'F')] : [here(me, 'R'), here(admins, 'F')]);
}

describe.runIf(withPackage)("database.ts on the folder's Postgres", () => {
  it('the cluster is made once and never over lost data', SPAWNED, () => {
    const log = join(tempDir('cluster-log'), 'pg.log');
    const install = preparedFolder('cluster');
    const { dataDir } = install;
    const cluster = join(dataDir, 'data');
    const init = step('database.ts', [
      'init',
      '--data-dir',
      dataDir,
      '--pgsql',
      join(packageDir, 'pgsql'),
      ...adminArgs,
    ]);
    expect(init.stderr).toBe('');
    expect(init.status, init.stdout).toBe(0);
    expect(existsSync(join(cluster, 'PG_VERSION'))).toBe(true);

    // The superuser's password file: Administrators only.
    const admin = readSecret(dataDir, ADMIN_FILE);
    expect(admin).toMatch(PASSWORD);
    expect(
      described(dacl(join(dataDir, 'key', 'setup', 'database-admin-password')).entries),
    ).toEqual(described([here(admins, 'F')]));

    // Only loopback, by SCRAM.
    const hba = readFileSync(join(cluster, 'pg_hba.conf'), 'utf8')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line !== '' && !line.startsWith('#'));
    expect(hba.map((line) => line.split(/\s+/).join(' '))).toEqual([
      'host all all 127.0.0.1/32 scram-sha-256',
      'host all all ::1/128 scram-sha-256',
    ]);

    startCluster(install, log);
    const ask = (sql: string) => psql('postgres', admin, 'postgres', sql);
    expect(ask('show listen_addresses').out).toBe('127.0.0.1');
    expect(ask('show port').out).toBe(String(PG_PORT));
    expect(ask('show server_encoding').out).toBe('UTF8');
    expect(
      ask("select datcollate || ' ' || datctype from pg_database where datname = 'template1'").out,
    ).toBe('C C');
    expect(ask('show password_encryption').out).toBe('scram-sha-256');
    expect(
      ask("select rolpassword like 'SCRAM-SHA-256$%' from pg_authid where rolname = 'postgres'")
        .out,
    ).toBe('t');
    expect(
      ask(
        "select string_agg(type || ' ' || address || ' ' || auth_method, ',' order by line_number) from pg_hba_file_rules",
      ).out,
    ).toBe('host 127.0.0.1 scram-sha-256,host ::1 scram-sha-256');
    expect(psql('postgres', 'not-the-password', 'postgres', 'select 1').status).not.toBe(0);
    install.stop();

    // A rerun on the cluster touches nothing in it, nor the password file.
    const before = tree(cluster);
    const again = step('database.ts', [
      'init',
      '--data-dir',
      dataDir,
      '--pgsql',
      join(packageDir, 'pgsql'),
      ...adminArgs,
    ]);
    expect(again.status, again.stderr).toBe(0);
    expect(tree(cluster)).toEqual(before);
    expect(readSecret(dataDir, ADMIN_FILE)).toBe(admin);

    // A recorded database whose cluster is gone: exit 1, and nothing made.
    const lost = preparedFolder('lost', {
      database: {
        name: 'rampart',
        owner: 'rampart_owner',
        app: 'rampart_app',
        createdAt: '2026-11-29T12:00:00.000Z',
      },
    });
    const refused = step('database.ts', [
      'init',
      '--data-dir',
      lost.dataDir,
      '--pgsql',
      join(packageDir, 'pgsql'),
      ...adminArgs,
    ]);
    expect(refused.status).toBe(1);
    expect(refused.stderr.split(/\r?\n/)[0]).toMatch(
      /^rampart-setup database\.ts init: Rampart's data is missing/,
    );
    expect(readdirSync(join(lost.dataDir, 'data'))).toEqual([]);
    expect(readdirSync(join(lost.dataDir, 'key', 'setup'))).toEqual([]);

    // A cluster folder holding something else is left as it is.
    const other = preparedFolder('other');
    writeFileSync(join(other.dataDir, 'data', 'notes.txt'), 'keep me');
    const notEmpty = step('database.ts', [
      'init',
      '--data-dir',
      other.dataDir,
      '--pgsql',
      join(packageDir, 'pgsql'),
      ...adminArgs,
    ]);
    expect(notEmpty.status).toBe(1);
    expect(readdirSync(join(other.dataDir, 'data'))).toEqual(['notes.txt']);
  });

  it('provision and migrate rerun cleanly and repair a lost password', SPAWNED, () => {
    const log = join(tempDir('roles-log'), 'pg.log');
    const install = preparedFolder('roles');
    const { dataDir, installPath } = install;
    const init = step('database.ts', [
      'init',
      '--data-dir',
      dataDir,
      '--pgsql',
      join(packageDir, 'pgsql'),
      ...adminArgs,
    ]);
    expect(init.status, init.stderr).toBe(0);
    startCluster(install, log);
    const admin = readSecret(dataDir, ADMIN_FILE);
    const ask = (sql: string, database = 'rampart') => psql('postgres', admin, database, sql).out;
    const provision = () =>
      step('database.ts', ['provision', ...pkgArgs(dataDir), '--rampart', me, ...adminArgs]);
    const migrate = () => step('database.ts', ['migrate', ...pkgArgs(dataDir)]);

    const made = provision();
    expect(made.stderr).toBe('');
    expect(made.status, made.stdout).toBe(0);
    const migrated = migrate();
    expect(migrated.status, migrated.stderr).toBe(0);

    // The password files: the app's locked to its account, the owner's to Administrators.
    const appPassword = readSecret(dataDir, APP_FILE);
    const ownerPassword = readSecret(dataDir, OWNER_FILE);
    expect(appPassword).toMatch(PASSWORD);
    expect(ownerPassword).toMatch(PASSWORD);
    expect(checkKeyFileLocked(join(dataDir, 'key', 'database-password'))).toEqual({ ok: true });
    expect(
      described(dacl(join(dataDir, 'key', 'setup', 'database-owner-password')).entries),
    ).toEqual(described([here(admins, 'F')]));

    // install.json records the database, keeping every other key.
    const recorded = JSON.parse(readFileSync(installPath, 'utf8')) as Record<string, unknown>;
    expect(recorded).toMatchObject({
      schema: 1,
      dataDir,
      version: '1.0.0',
      ports: { postgres: PG_PORT },
    });
    const database = recorded.database as Record<string, unknown>;
    expect({ ...database, createdAt: undefined }).toEqual({
      name: 'rampart',
      owner: 'rampart_owner',
      app: 'rampart_app',
      createdAt: undefined,
    });
    expect(new Date(String(database.createdAt)).toISOString()).toBe(database.createdAt);
    expect(readFileSync(installPath)[0]).not.toBe(0xef);

    // The database, both roles and the matrix: the app role owns nothing and can't change the
    // audit log, and reaches its tables with the file's password.
    expect(
      ask(
        "select datname || ' ' || pg_get_userbyid(datdba) from pg_database where datname = 'rampart'",
        'postgres',
      ),
    ).toBe('rampart rampart_owner');
    expect(
      ask(
        "select count(*) from pg_tables where schemaname = 'public' and tableowner <> 'rampart_owner'",
      ),
    ).toBe('0');
    expect(
      ask(
        "select has_table_privilege('rampart_app', 'audit_event', 'INSERT'), has_table_privilege('rampart_app', 'audit_event', 'UPDATE')",
      ),
    ).toBe('t|f');
    expect(psql('rampart_app', appPassword, 'rampart', 'select count(*) from "user"').out).toBe(
      '0',
    );
    expect(psql('rampart_owner', ownerPassword, 'rampart', 'select 1').out).toBe('1');

    const snapshot = () => ({
      roles: ask(
        "select string_agg(rolname || ' ' || rolpassword, ',' order by rolname) from pg_authid where rolname like 'rampart%'",
        'postgres',
      ),
      grants: ask(
        "select string_agg(table_name || ' ' || privilege_type, ',' order by table_name, privilege_type) from information_schema.role_table_grants where grantee = 'rampart_app'",
      ),
      migrations: ask('select count(*) from drizzle.__drizzle_migrations'),
      install: readFileSync(installPath, 'utf8'),
      files: [APP_FILE, OWNER_FILE, ADMIN_FILE].map((name) => readSecret(dataDir, name)),
    });
    const first = snapshot();
    expect(first.grants).not.toBe('');

    // A rerun of both changes nothing.
    expect(provision().status).toBe(0);
    expect(migrate().status).toBe(0);
    expect(snapshot()).toEqual(first);

    // A lost app password file: a new password, which connects, and the old one doesn't.
    rmSync(join(dataDir, 'key', 'database-password'));
    const repaired = provision();
    expect(repaired.status, repaired.stderr).toBe(0);
    const newApp = readSecret(dataDir, APP_FILE);
    expect(newApp).toMatch(PASSWORD);
    expect(newApp).not.toBe(appPassword);
    expect(checkKeyFileLocked(join(dataDir, 'key', 'database-password'))).toEqual({ ok: true });
    expect(psql('rampart_app', newApp, 'rampart', 'select 1').out).toBe('1');
    expect(psql('rampart_app', appPassword, 'rampart', 'select 1').status).not.toBe(0);
    expect(readFileSync(installPath, 'utf8')).toBe(first.install);

    // A lost owner password file: the same, and migrate runs on the new one.
    rmSync(join(dataDir, 'key', 'setup', 'database-owner-password'));
    expect(provision().status).toBe(0);
    const newOwner = readSecret(dataDir, OWNER_FILE);
    expect(newOwner).not.toBe(ownerPassword);
    expect(migrate().status).toBe(0);
    expect(psql('rampart_owner', newOwner, 'rampart', 'select 1').out).toBe('1');

    // A lost admin password file: exit 1 in plain words, and nothing else changes.
    rmSync(join(dataDir, 'key', 'setup', 'database-admin-password'));
    const noAdmin = provision();
    expect(noAdmin.status).toBe(1);
    expect(noAdmin.stderr.split(/\r?\n/)[0]).toMatch(
      /^rampart-setup database\.ts provision: .*ask your IT helper/,
    );
    expect(readSecret(dataDir, APP_FILE)).toBe(newApp);
    expect(readSecret(dataDir, OWNER_FILE)).toBe(newOwner);
  });

  it('the backup role is made on new and existing databases', SPAWNED, () => {
    const log = join(tempDir('backup-role-log'), 'pg.log');
    const install = preparedFolder('backup-role');
    const { dataDir } = install;
    const init = step('database.ts', [
      'init',
      '--data-dir',
      dataDir,
      '--pgsql',
      join(packageDir, 'pgsql'),
      ...adminArgs,
    ]);
    expect(init.status, init.stderr).toBe(0);
    startCluster(install, log);
    const admin = readSecret(dataDir, ADMIN_FILE);
    const ask = (sql: string, database = 'postgres') => psql('postgres', admin, database, sql).out;
    const provision = () =>
      step('database.ts', ['provision', ...pkgArgs(dataDir), '--rampart', me, ...adminArgs]);
    const migrate = () => step('database.ts', ['migrate', ...pkgArgs(dataDir)]);
    const backupFile = join(dataDir, 'key', BACKUP_DB_FILE);

    // A new database: the role, its CONNECT and its locked password file, in the first run.
    const made = provision();
    expect(made.stderr).toBe('');
    expect(made.status, made.stdout).toBe(0);
    expect(migrate().status).toBe(0);
    expect(ask(BACKUP_ROLE_SQL)).toBe(BACKUP_ROLE);
    expect(ask("select has_database_privilege('rampart_backup', 'rampart', 'CONNECT')")).toBe('t');
    const first = readSecret(dataDir, BACKUP_DB_FILE);
    expect(first).toMatch(PASSWORD);
    expect(checkKeyFileLocked(backupFile)).toEqual({ ok: true });
    expect(dacl(backupFile).protected).toBe(true);
    expect(described(dacl(backupFile).entries)).toEqual(readerAcl());
    // It signs in with the file's password and reads, and can't write.
    expect(psql('rampart_backup', first, 'rampart', 'select count(*) from audit_event').out).toBe(
      '0',
    );
    const write = psql(
      'rampart_backup',
      first,
      'rampart',
      "insert into assessment (id, catalog_version) values ('a1', 'r2')",
    );
    expect(write.status).not.toBe(0);
    expect(write.out).toMatch(/permission denied/);

    // A rerun changes nothing: the role, its stored password, the database's rights, the files.
    const snapshot = () => ({
      roles: ask(
        "select string_agg(rolname || ' ' || rolpassword, ',' order by rolname) from pg_authid where rolname like 'rampart%'",
      ),
      backup: ask(BACKUP_ROLE_SQL),
      datacl: ask("select datacl::text from pg_database where datname = 'rampart'"),
      files: [APP_FILE, OWNER_FILE, BACKUP_DB_FILE, BACKUP_FILE].map((name) =>
        readSecret(dataDir, name),
      ),
      sddl: sddlOf(backupFile),
    });
    const before = snapshot();
    expect(provision().status).toBe(0);
    expect(migrate().status).toBe(0);
    expect(snapshot()).toEqual(before);

    // A lost password file resets that role's password only.
    const others = () =>
      ask(
        "select string_agg(rolname || ' ' || rolpassword, ',' order by rolname) from pg_authid where rolname in ('postgres', 'rampart_owner', 'rampart_app')",
      );
    const othersBefore = others();
    rmSync(backupFile);
    const reset = provision();
    expect(reset.status, reset.stderr).toBe(0);
    expect(reset.stdout).toMatch(/rampart_backup/);
    const second = readSecret(dataDir, BACKUP_DB_FILE);
    expect(second).toMatch(PASSWORD);
    expect(second).not.toBe(first);
    expect(checkKeyFileLocked(backupFile)).toEqual({ ok: true });
    expect(psql('rampart_backup', second, 'rampart', 'select 1').out).toBe('1');
    expect(psql('rampart_backup', first, 'rampart', 'select 1').status).not.toBe(0);
    expect(others()).toBe(othersBefore);
    expect(readSecret(dataDir, BACKUP_FILE)).toBe(before.files[3]);

    // An existing database from before the backup role: no role and no file. The next run
    // makes both, with CONNECT.
    expect(
      psql(
        'postgres',
        admin,
        'postgres',
        'REVOKE CONNECT ON DATABASE rampart FROM rampart_backup; DROP ROLE rampart_backup',
      ).status,
    ).toBe(0);
    rmSync(backupFile);
    expect(ask("select count(*) from pg_roles where rolname = 'rampart_backup'")).toBe('0');
    const upgraded = provision();
    expect(upgraded.status, upgraded.stderr).toBe(0);
    expect(ask(BACKUP_ROLE_SQL)).toBe(BACKUP_ROLE);
    const third = readSecret(dataDir, BACKUP_DB_FILE);
    expect(third).toMatch(PASSWORD);
    expect(psql('rampart_backup', third, 'rampart', 'select count(*) from "user"').out).toBe('0');
    expect(others()).toBe(othersBefore);

    // A role lost while its file is kept: made again with the file's password.
    expect(
      psql(
        'postgres',
        admin,
        'postgres',
        'REVOKE CONNECT ON DATABASE rampart FROM rampart_backup; DROP ROLE rampart_backup',
      ).status,
    ).toBe(0);
    expect(provision().status).toBe(0);
    expect(readSecret(dataDir, BACKUP_DB_FILE)).toBe(third);
    expect(psql('rampart_backup', third, 'rampart', 'select 1').out).toBe('1');
  });

  it('the backup password is made once and never changed', SPAWNED, () => {
    const log = join(tempDir('backup-password-log'), 'pg.log');
    const install = preparedFolder('backup-password');
    const { dataDir } = install;
    const init = step('database.ts', [
      'init',
      '--data-dir',
      dataDir,
      '--pgsql',
      join(packageDir, 'pgsql'),
      ...adminArgs,
    ]);
    expect(init.status, init.stderr).toBe(0);
    startCluster(install, log);
    const provision = () =>
      step('database.ts', ['provision', ...pkgArgs(dataDir), '--rampart', me, ...adminArgs]);
    const path = join(dataDir, 'key', BACKUP_FILE);
    expect(existsSync(path)).toBe(false);

    const made = provision();
    expect(made.status, made.stderr).toBe(0);
    expect(existsSync(path), 'provision made key\\backup-password').toBe(true);
    const password = readFileSync(path);
    expect(password.toString('utf8')).toMatch(CROCKFORD);
    expect(checkKeyFileLocked(path)).toEqual({ ok: true });
    expect(dacl(path).protected).toBe(true);
    expect(described(dacl(path).entries)).toEqual(readerAcl());
    const sddl = sddlOf(path);

    // Every later run keeps it byte for byte, with its lock: a rerun, and runs that replace the
    // other password files.
    const kept = () => {
      expect(readFileSync(path).equals(password)).toBe(true);
      expect(sddlOf(path)).toBe(sddl);
    };
    expect(provision().status).toBe(0);
    kept();
    for (const name of [APP_FILE, OWNER_FILE, BACKUP_DB_FILE]) {
      rmSync(join(dataDir, 'key', ...name.split('/')));
      const run = provision();
      expect(run.status, `${name}: ${run.stderr}`).toBe(0);
      kept();
    }

    // A damaged file is never replaced: provision stops in plain words and leaves it.
    writeFileSync(path, 'not a backup password');
    const damaged = provision();
    expect(damaged.status).toBe(1);
    expect(damaged.stderr.split(/\r?\n/)[0]).toMatch(
      /^rampart-setup database\.ts provision: .*ask your IT helper/,
    );
    expect(readFileSync(path, 'utf8')).toBe('not a backup password');
    writeFileSync(path, password);
    expect(provision().status).toBe(0);
    kept();
    // Only this file and the folder's own ones are in key\.
    expect(readdirSync(join(dataDir, 'key')).sort()).toEqual(
      ['backup-database-password', 'backup-password', 'database-password', 'setup'].sort(),
    );
  });

  it('no password reaches an argument or an output', SPAWNED, async () => {
    const log = join(tempDir('secrets-log'), 'pg.log');
    const install = preparedFolder('secrets');
    const { dataDir } = install;
    const calls: {
      file: string;
      args: readonly string[];
      env: string;
      input: string;
      output: string;
    }[] = [];
    const recording: RunTool = (file, args, options) => {
      const result = runTool(file, args, options);
      calls.push({
        file,
        args,
        env: JSON.stringify(options?.env ?? {}),
        input: options?.input ?? '',
        output: `${result.stdout}\n${result.stderr}`,
      });
      return result;
    };
    const lines: string[] = [];
    const io = {
      run: recording,
      out: (line: string) => lines.push(line),
      err: (line: string) => lines.push(line),
      now: () => new Date(),
      sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
    };
    expect(
      await runDatabase(
        ['init', '--data-dir', dataDir, '--pgsql', join(packageDir, 'pgsql'), ...adminArgs],
        io,
      ),
    ).toBe(0);
    startCluster(install, log);
    const provision = ['provision', ...pkgArgs(dataDir), '--rampart', me, ...adminArgs];
    expect(await runDatabase(provision, io), lines.join('\n')).toBe(0);
    expect(await runDatabase(['migrate', ...pkgArgs(dataDir)], io), lines.join('\n')).toBe(0);
    const firstApp = readSecret(dataDir, APP_FILE);
    expect(existsSync(join(dataDir, 'key', BACKUP_DB_FILE)), BACKUP_DB_FILE).toBe(true);
    const firstBackupDb = readSecret(dataDir, BACKUP_DB_FILE);
    // The reset paths too: new app and backup role passwords, set by the admin.
    rmSync(join(dataDir, 'key', 'database-password'));
    rmSync(join(dataDir, 'key', BACKUP_DB_FILE));
    expect(await runDatabase(provision, io), lines.join('\n')).toBe(0);
    install.stop();

    const backupPassword = readSecret(dataDir, BACKUP_FILE);
    expect(backupPassword).toMatch(CROCKFORD);
    const secrets = [
      firstApp,
      firstBackupDb,
      ...[APP_FILE, OWNER_FILE, ADMIN_FILE, BACKUP_DB_FILE].map((name) =>
        readSecret(dataDir, name),
      ),
    ];
    for (const secret of secrets) expect(secret).toMatch(PASSWORD);
    // provision.js was asked for the backup role by name, and said only names.
    const provisions = calls.filter(({ args }) => win32.basename(args[0] ?? '') === 'provision.js');
    expect(provisions.length).toBe(2);
    for (const { args, output } of provisions) {
      expect(args).toEqual(expect.arrayContaining(['--backup-role', 'rampart_backup']));
      expect(output).toMatch(/rampart_backup/);
    }
    // The real tools ran: initdb, psql, the folder's node with provision.js and migrate.js.
    const ran = calls.map(
      ({ file, args }) => `${win32.basename(file)} ${win32.basename(args[0] ?? '')}`,
    );
    expect(ran).toContain('initdb.exe -D');
    expect(ran.some((call) => call.startsWith('psql.exe'))).toBe(true);
    expect(ran).toContain('node.exe provision.js');
    expect(ran).toContain('node.exe migrate.js');
    const outputs = [
      ...calls.flatMap(({ args, input, output }) => [...args, input, output]),
      ...lines,
      readFileSync(log, 'utf8'),
      readFileSync(join(dataDir, 'config', 'install.json'), 'utf8'),
    ];
    for (const secret of [...secrets, backupPassword]) {
      for (const text of outputs)
        expect(text.includes(secret), `a password in: ${text.slice(0, 120)}`).toBe(false);
    }
    // They travelled, through the environment only; the backup password never left its file.
    const envs = calls.map(({ env }) => env).join('\n');
    for (const secret of secrets.slice(2)) expect(envs.includes(secret)).toBe(true);
    expect(envs.includes(backupPassword)).toBe(false);
  });

  it.runIf(elevated)(
    "init works when Setup's own account is not on the cluster folder",
    SPAWNED,
    () => {
      // As on a shop PC: the cluster folder is Postgres's account's (NETWORK SERVICE standing in),
      // and initdb drops Administrators from its own token, so Setup lends it this account and
      // takes it back after.
      const dataDir = tempDir('lend');
      writeInstall(dataDir, { schema: 1, dataDir, ports: { postgres: PG_PORT } });
      const acl = step('data-folder.ts', [
        'acl',
        '--data-dir',
        dataDir,
        '--rampart',
        me,
        '--postgres',
        NETWORK_SERVICE,
        '--caddy',
        me,
      ]);
      expect(acl.status, acl.stderr).toBe(0);
      const cluster = join(dataDir, 'data');
      const before = sddlOf(cluster);
      const init = step('database.ts', [
        'init',
        '--data-dir',
        dataDir,
        '--pgsql',
        join(packageDir, 'pgsql'),
      ]);
      expect(init.status, init.stderr).toBe(0);
      expect(existsSync(join(cluster, 'PG_VERSION'))).toBe(true);
      expect(sddlOf(cluster)).toBe(before);
      expect(
        described(dacl(join(cluster, 'PG_VERSION')).entries).some((entry) => entry.includes(me)),
      ).toBe(false);
    },
  );
});

describe.runIf(onWindows)('database.ts provision waits for Postgres', () => {
  it('provision waits up to 60 s for Postgres, and a refused password stops it at once', async () => {
    // A program folder with the files provision looks for, and a psql that never connects.
    const appDir = tempDir('wait-app');
    for (const path of [
      'node/node.exe',
      'pgsql/bin/psql.exe',
      'app/api/dist/provision.js',
      'app/api/dist/migrate.js',
    ]) {
      mkdirSync(join(appDir, ...path.split('/').slice(0, -1)), { recursive: true });
      writeFileSync(join(appDir, ...path.split('/')), '');
    }
    const dataDir = tempDir('wait');
    writeInstall(dataDir, { schema: 1, dataDir, ports: { postgres: PG_PORT } });
    mkdirSync(join(dataDir, 'key', 'setup'), { recursive: true });
    writeFileSync(join(dataDir, 'key', 'setup', 'database-admin-password'), 'A'.repeat(48));

    const attempt = async (said: string) => {
      let clock = Date.parse('2026-11-29T12:00:00Z');
      let psqlCalls = 0;
      const lines: string[] = [];
      const code = await runDatabase(
        ['provision', '--data-dir', dataDir, '--app-dir', appDir, '--rampart', me, ...adminArgs],
        {
          run: (file, args, options) => {
            if (!file.endsWith('psql.exe')) return runTool(file, args, options);
            psqlCalls++;
            return { status: 2, stdout: '', stderr: said };
          },
          out: (line) => lines.push(line),
          err: (line) => lines.push(line),
          now: () => new Date(clock),
          sleep: (ms) => {
            clock += ms;
            return Promise.resolve();
          },
        },
      );
      return { code, psqlCalls, lines, waited: clock - Date.parse('2026-11-29T12:00:00Z') };
    };

    const down = await attempt(
      'psql: error: connection to server at "127.0.0.1", port 5463 failed: Connection refused',
    );
    expect(down.code).toBe(1);
    expect(down.lines[0]).toMatch(
      /^rampart-setup database\.ts provision: Rampart's data store didn't start/,
    );
    expect(down.waited).toBe(60_000);
    expect(down.psqlCalls).toBe(61);

    const refused = await attempt(
      'psql: error: FATAL:  password authentication failed for user "postgres"',
    );
    expect(refused.code).toBe(1);
    expect(refused.lines[0]).toMatch(/ask your IT helper/);
    expect(refused.psqlCalls).toBe(1);
    expect(refused.waited).toBe(0);
  });
});
