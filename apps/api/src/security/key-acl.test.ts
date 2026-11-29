import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  checkKeyFileLocked,
  currentAccountSid,
  KeyLockError,
  keyFileSddl,
  lockKeyFile,
  type RunTool,
  type ToolResult,
} from './key-acl';

const onWindows = process.platform === 'win32';
const SYSTEM32 = win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
const ICACLS = win32.join(SYSTEM32, 'icacls.exe');
const WHOAMI = win32.join(SYSTEM32, 'whoami.exe');
const USERS = 'S-1-5-32-545';
const EVERYONE = 'S-1-1-0';
const SYSTEM = 'S-1-5-18';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'rampart-acl-'));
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
    /** whoami answers `sid`, and icacls /save writes `sddl` as icacls does (UTF-16LE). */
    function fake(sid: string, sddl: string, whoamiStatus = 0): RunTool {
      return (file, args): ToolResult => {
        if (file === WHOAMI) {
          return { status: whoamiStatus, stdout: `"shop\\a, ""b""","${sid}"\r\n` };
        }
        const out = args[args.indexOf('/save') + 1];
        if (out !== undefined && args.includes('/save')) {
          writeFileSync(out, Buffer.from(`rampart-secret.key\r\n${sddl}\r\n`, 'utf16le'));
        }
        return { status: 0, stdout: '' };
      };
    }
    const service = 'S-1-5-80-1-2-3-4-5';
    const check = (sid: string, sddl: string, status = 0) =>
      checkKeyFileLocked(path, { run: fake(sid, sddl, status) });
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
    expect(entrySids(sddl).sort()).toEqual(['BA', currentAccountSid()].sort());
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
    expect(entrySids(keyFileSddl(path)).sort()).toEqual(['BA', currentAccountSid()].sort());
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
