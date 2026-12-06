import { spawnSync } from 'node:child_process';
import { chmodSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, win32 } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  checkKeyFileLocked,
  currentAccountSid,
  KeyLockError,
  keyFileSddl,
  lockKeyFile,
  resolveSddlSid,
  type RunTool,
  type ToolResult,
} from './key-acl';
import { suiteTempDir } from '../testing/temp-dir';

const tempDir = suiteTempDir();

const onWindows = process.platform === 'win32';
const SYSTEM32 = win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
const ICACLS = win32.join(SYSTEM32, 'icacls.exe');
const WHOAMI = win32.join(SYSTEM32, 'whoami.exe');
const USERS = 'S-1-5-32-545';
const EVERYONE = 'S-1-1-0';
const SYSTEM = 'S-1-5-18';
const ADMINISTRATORS = 'S-1-5-32-544';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function scratch(): string {
  const dir = tempDir('acl');
  dirs.push(dir);
  return dir;
}

function emptyFile(dir: string, name = 'rampart-secret.key'): string {
  const path = join(dir, name);
  writeFileSync(path, '', { mode: 0o600 });
  return path;
}

/** Runs the real icacls on a test file, failing the test when it fails. */
function icacls(...args: string[]): void {
  const result = spawnSync(ICACLS, args, { windowsHide: true });
  expect(result.status, result.stdout.toString('latin1')).toBe(0);
}

function problemsOf(path: string): string[] {
  const check = checkKeyFileLocked(path);
  return check.ok ? [] : check.problems;
}

/** The SIDs in an SDDL DACL's entries, aliases as written. */
function entrySids(sddl: string): string[] {
  return [...sddl.matchAll(/\(([^;()]*;){5}([^;()]+)\)/g)].map((match) => match[2] ?? '');
}

/** The SIDs in an SDDL DACL's entries, sorted, each alias resolved for the running account. */
function resolvedSids(sddl: string): string[] {
  const account = currentAccountSid();
  return entrySids(sddl)
    .map((field) => resolveSddlSid(field, account))
    .sort();
}

/** What a locked key file's entries resolve to: this account and Administrators. */
const lockedSids = (): string[] => [ADMINISTRATORS, currentAccountSid()].sort();

/** The real tools, run as the module would, with every call recorded. */
function recordingRun(): { calls: { file: string; args: readonly string[] }[]; run: RunTool } {
  const calls: { file: string; args: readonly string[] }[] = [];
  const run: RunTool = (file, args) => {
    calls.push({ file, args });
    const result = spawnSync(file, args, { windowsHide: true, shell: false });
    return { status: result.status, stdout: result.stdout.toString('latin1') };
  };
  return { calls, run };
}

/**
 * whoami answers `sid`, icacls /save writes `sddl` as icacls does (UTF-16LE), and every other
 * icacls call succeeds without changing anything. Each call is recorded.
 */
function fakeTools(
  sid: string,
  sddl: string,
  whoamiStatus = 0,
): { calls: readonly string[][]; run: RunTool } {
  const calls: string[][] = [];
  const run: RunTool = (file, args): ToolResult => {
    calls.push([file, ...args]);
    if (file === WHOAMI) {
      return { status: whoamiStatus, stdout: `"shop\\a, ""b""","${sid}"\r\n` };
    }
    const out = args[args.indexOf('/save') + 1];
    if (out !== undefined && args.includes('/save')) {
      writeFileSync(out, Buffer.from(`rampart-secret.key\r\n${sddl}\r\n`, 'utf16le'));
    }
    return { status: 0, stdout: '' };
  };
  return { calls, run };
}

describe('checkKeyFileLocked', () => {
  it('checkKeyFileLocked names what is wrong', () => {
    const dir = scratch();
    const missing = join(dir, 'missing.key');
    const absent = problemsOf(missing);
    expect(absent).toHaveLength(1);
    expect(absent[0]).toMatch(/does not exist/);

    const path = emptyFile(dir);
    lockKeyFile(path);
    expect(checkKeyFileLocked(path)).toEqual({ ok: true });

    if (onWindows) {
      // An added Users entry, then Everyone: each named by its SID, once.
      icacls(path, '/grant', `*${USERS}:(R)`);
      const users = problemsOf(path);
      expect(users).toHaveLength(1);
      expect(users[0]).toContain(USERS);
      icacls(path, '/grant', `*${EVERYONE}:(R)`);
      const both = problemsOf(path);
      expect(both).toHaveLength(2);
      expect(both.filter((line) => line.includes(USERS))).toHaveLength(1);
      expect(both.filter((line) => line.includes(EVERYONE))).toHaveLength(1);
      // Never a localized account name.
      for (const line of both) expect(line).not.toMatch(/\b(Users|Everyone|BUILTIN)\b/);

      // Locked again, then handed back to the folder's inherited entries.
      lockKeyFile(path);
      expect(checkKeyFileLocked(path)).toEqual({ ok: true });
      icacls(path, '/inheritance:e');
      expect(problemsOf(path).join('\n')).toMatch(/inherits entries from its folder/);
    } else {
      chmodSync(path, 0o640);
      const groupRead = problemsOf(path);
      expect(groupRead).toHaveLength(1);
      expect(groupRead[0]).toMatch(/mode 0640/);
      chmodSync(path, 0o604);
      expect(problemsOf(path)[0]).toMatch(/mode 0604/);
    }
  });

  it('a folder in place of the file is not a locked key file', () => {
    const dir = scratch();
    const problems = problemsOf(dir);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/is not a file/);
  });

  it.runIf(onWindows)('the ACL is read by SID, aliases included (Windows)', () => {
    const path = emptyFile(scratch());
    const service = 'S-1-5-80-1-2-3-4-5';
    const check = (sid: string, sddl: string, status = 0) =>
      checkKeyFileLocked(path, { run: fakeTools(sid, sddl, status).run });
    const problems = (sid: string, sddl: string, status = 0) => {
      const result = check(sid, sddl, status);
      return result.ok ? [] : result.problems;
    };

    // LocalSystem is written SY; a read mask in hex counts as read.
    expect(check(SYSTEM, 'D:PAI(A;;FA;;;SY)(A;;FA;;;BA)')).toEqual({ ok: true });
    expect(check(service, `D:PAI(A;;0x1200a9;;;${service})(A;;FA;;;BA)`)).toEqual({ ok: true });
    expect(check(service, `D:PAI(A;;FR;;;${service})`)).toEqual({ ok: true });
    // The account can't read it.
    expect(problems(service, `D:PAI(A;;FW;;;${service})(A;;FA;;;BA)`).join('\n')).toMatch(
      new RegExp(`${service}.*can't read`),
    );
    // A deny entry, a conditional entry and an inherited Users entry are each named by SID.
    expect(problems(service, `D:PAI(D;;FA;;;WD)(A;;FA;;;${service})`).join('\n')).toContain(
      EVERYONE,
    );
    expect(
      problems(service, `D:PAI(XA;;FA;;;WD;(@User.x == 1))(A;;FA;;;${service})`).join('\n'),
    ).toContain(EVERYONE);
    const inherited = problems(service, `D:AI(A;ID;FA;;;BU)(A;;FA;;;${service})`);
    expect(inherited.join('\n')).toMatch(/inherits entries from its folder/);
    expect(inherited.join('\n')).toContain(USERS);
    // What can't be read is never taken as locked.
    expect(problems(service, 'nonsense').join('\n')).toMatch(/can't be read/);
    expect(problems(service, `D:PAI(A;;FA;;;${service})`, 1).join('\n')).toMatch(
      /whoami exit code 1/,
    );
  });

  it.runIf(onWindows)('the built-in Administrator, written LA, is this account (Windows)', () => {
    // Windows writes a machine's RID-500 account as LA and its RID-501 account as LG, as a CI
    // runner's account is: the alias stands for that machine's SID, so it is resolved against it.
    const path = emptyFile(scratch());
    const domain = 'S-1-5-21-2315611937-1800655502-2561009274';
    const administrator = `${domain}-500`;
    const guest = `${domain}-501`;
    const problems = (sid: string, sddl: string) => {
      const result = checkKeyFileLocked(path, { run: fakeTools(sid, sddl).run });
      return result.ok ? [] : result.problems;
    };

    expect(problems(administrator, 'D:PAI(A;;FA;;;LA)(A;;FA;;;BA)')).toEqual([]);
    expect(problems(guest, 'D:PAI(A;;FA;;;LG)(A;;FA;;;BA)')).toEqual([]);
    // Locking leaves the LA entry alone: it is the account's own.
    const locking = fakeTools(administrator, 'D:PAI(A;;FA;;;LA)(A;;FA;;;BA)');
    lockKeyFile(path, { run: locking.run });
    expect(locking.calls.some((call) => call.includes('/remove'))).toBe(false);

    // Every refusal still holds for an account written LA, each extra entry named by its SID.
    expect(problems(administrator, 'D:PAI(A;;FA;;;LA)(A;;FR;;;BU)')).toEqual([
      `gives access to ${USERS}, which is not this account or Administrators`,
    ]);
    expect(problems(administrator, 'D:PAI(A;;FA;;;LA)(A;;FR;;;LG)')).toEqual([
      `gives access to ${guest}, which is not this account or Administrators`,
    ]);
    expect(problems(administrator, 'D:PAI(D;;FA;;;LA)(A;;FA;;;BA)')).toEqual([
      `has a deny entry for ${administrator}; only allow entries belong`,
      `this account (${administrator}) can't read it`,
    ]);
    expect(problems(administrator, 'D:AI(A;;FA;;;LA)(A;;FA;;;BA)')).toEqual([
      'inherits entries from its folder',
    ]);
    expect(problems(administrator, 'D:PAI(A;;FW;;;LA)(A;;FA;;;BA)')).toEqual([
      `this account (${administrator}) can't read it`,
    ]);
    // LA is another machine account's entry when this account isn't RID 500 in that domain.
    expect(problems(`${domain}-1001`, `D:PAI(A;;FA;;;${domain}-1001)(A;;FA;;;LA)`)).toEqual([
      `gives access to ${administrator}, which is not this account or Administrators`,
    ]);
    expect(problems('S-1-5-80-1-2-3-4-5', 'D:PAI(A;;FA;;;S-1-5-80-1-2-3-4-5)(A;;FA;;;LA)')).toEqual(
      ['gives access to LA, which is not this account or Administrators'],
    );
  });
});

describe('lockKeyFile', () => {
  it.runIf(onWindows)('odd paths reach icacls as one argument', () => {
    const dir = scratch();
    for (const name of ['a key with spaces.key', 'clé-ünïcødé 鍵.key', '-leading-dash.key']) {
      const path = emptyFile(dir, name);
      const { calls, run } = recordingRun();
      lockKeyFile(path, { run });
      expect(checkKeyFileLocked(path, { run })).toEqual({ ok: true });
      const icaclsCalls = calls.filter(({ file }) => file === ICACLS);
      expect(icaclsCalls.length).toBeGreaterThan(0);
      for (const { args } of icaclsCalls) {
        // The path is exactly one argument, first, and no other argument holds part of it.
        expect(args[0]).toBe(path);
        expect(args.slice(1).some((arg) => arg.includes(name))).toBe(false);
      }
      // And the real tools agree: the file is locked.
      expect(keyFileSddl(path)).toMatch(/^D:PAI?\(/);
    }
  });

  it.runIf(onWindows)('system tools come from System32', () => {
    const dir = scratch();
    const path = emptyFile(dir);
    const { calls, run } = recordingRun();
    lockKeyFile(path, { run });
    checkKeyFileLocked(path, { run });
    currentAccountSid({ run });
    expect(calls.length).toBeGreaterThan(0);
    for (const { file } of calls) expect([ICACLS, WHOAMI]).toContain(file);

    // With no PATH and no usable shell, the real tools still run.
    const saved = { PATH: process.env.PATH, ComSpec: process.env.ComSpec };
    process.env.PATH = scratch();
    process.env.ComSpec = join(scratch(), 'no-shell.exe');
    try {
      const other = emptyFile(dir, 'other.key');
      expect(currentAccountSid()).toMatch(/^S-1-5-\d+(-\d+)*$/);
      lockKeyFile(other);
      expect(checkKeyFileLocked(other)).toEqual({ ok: true });
    } finally {
      process.env.PATH = saved.PATH;
      process.env.ComSpec = saved.ComSpec;
    }
  });

  it.runIf(onWindows)('a new file is left with only this account and Administrators', () => {
    const path = emptyFile(scratch());
    lockKeyFile(path);
    const sddl = keyFileSddl(path);
    expect(sddl.startsWith('D:P')).toBe(true);
    expect(sddl).not.toContain(';ID;');
    expect(resolvedSids(sddl)).toEqual(lockedSids());
    // Locking again changes nothing.
    lockKeyFile(path);
    expect(keyFileSddl(path)).toBe(sddl);
  });

  it.runIf(onWindows)('a folder that gives new files their own entries still locks', () => {
    // No inheritable entries: a new file gets the account's default entries (SYSTEM among them).
    const bare = scratch();
    icacls(bare, '/inheritance:r', '/grant:r', `*${currentAccountSid()}:(F)`);
    const path = emptyFile(bare);
    expect(entrySids(keyFileSddl(path))).toContain('SY');
    lockKeyFile(path);
    expect(checkKeyFileLocked(path)).toEqual({ ok: true });
    expect(resolvedSids(keyFileSddl(path))).toEqual(lockedSids());
  });

  it.runIf(!onWindows)('a new file is left 0600 and owned by this process (POSIX)', () => {
    const path = emptyFile(scratch());
    chmodSync(path, 0o644);
    lockKeyFile(path);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(statSync(path).uid).toBe(process.getuid?.());
    expect(checkKeyFileLocked(path)).toEqual({ ok: true });
  });

  it('a file that cannot be locked throws KeyLockError with what failed', () => {
    const path = join(scratch(), 'missing.key');
    let thrown: unknown;
    try {
      lockKeyFile(path);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(KeyLockError);
    const error = thrown as KeyLockError;
    expect(error.path).toBe(path);
    expect(error.message).toContain(path);
    if (onWindows) {
      // icacls's own exit code for a missing file.
      expect(error.exitCode).toBe(2);
      expect(error.reason).toBe('icacls exit code 2');
    } else {
      expect(error.exitCode).toBeNull();
      expect(error.reason).toMatch(/ENOENT/);
    }
  });
});

describe('currentAccountSid', () => {
  it.runIf(onWindows)('is the SID whoami names, whatever the account is called', () => {
    expect(currentAccountSid()).toMatch(/^S-1-5-\d+(-\d+)*$/);
    const run: RunTool = () => ({
      status: 0,
      stdout: '"NT SERVICE\\Rampart, ""odd"" name","S-1-5-80-11-22-33-44-55"\r\n',
    });
    expect(currentAccountSid({ run })).toBe('S-1-5-80-11-22-33-44-55');
    expect(() => currentAccountSid({ run: () => ({ status: 1, stdout: '' }) })).toThrow(
      /whoami exit code 1/,
    );
    expect(() => currentAccountSid({ run: () => ({ status: 0, stdout: 'no sid' }) })).toThrow(
      /whoami/,
    );
  });
});

describe('resolveSddlSid', () => {
  it('resolves SDDL aliases to the SIDs they stand for, on any platform', () => {
    const domain = 'S-1-5-21-2315611937-1800655502-2561009274';
    // The machine-relative LA and LG, against the account's own domain.
    expect(resolveSddlSid('LA', `${domain}-500`)).toBe(`${domain}-500`);
    expect(resolveSddlSid('LG', `${domain}-500`)).toBe(`${domain}-501`);
    expect(resolveSddlSid('LA', `${domain}-1001`)).toBe(`${domain}-500`);
    // Well-known aliases and numeric SIDs, whatever the account.
    expect(resolveSddlSid('BA', `${domain}-500`)).toBe(ADMINISTRATORS);
    expect(resolveSddlSid('SY', 'S-1-5-80-1-2-3-4-5')).toBe(SYSTEM);
    expect(resolveSddlSid(`${domain}-1001`, `${domain}-500`)).toBe(`${domain}-1001`);
    // An account with no domain to resolve against, an alias Rampart can't resolve and names
    // that only look like keys stay as written: none of them is ever taken for the account.
    expect(resolveSddlSid('LA', SYSTEM)).toBe('LA');
    expect(resolveSddlSid('DA', `${domain}-500`)).toBe('DA');
    expect(resolveSddlSid('constructor', `${domain}-500`)).toBe('constructor');
    expect(resolveSddlSid('__proto__', `${domain}-500`)).toBe('__proto__');
  });
});
