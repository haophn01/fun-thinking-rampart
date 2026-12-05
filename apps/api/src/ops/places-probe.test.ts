import { describe, expect, it } from 'vitest';
import { backupDriveSchema } from '../contract';
import type { ProbeCommand } from './probes';
import {
  DRIVES_SCRIPT,
  DRIVES_TIMEOUT_MS,
  drivesCommand,
  listDrives,
  parseDrives,
} from './places-probe';

const WINDOWS_ENV = {
  SystemRoot: 'C:\\Windows',
  TEMP: 'C:\\Temp',
  DATABASE_URL: 'postgres://rampart_app:secret@127.0.0.1:5432/rampart', // gitleaks:allow (a fake)
  RAMPART_SECRET_KEY: 'a'.repeat(64),
  PSModulePath: 'C:\\Evil\\Modules',
};

/** A drive's line as the script prints it: letter|type|ready|free|total|label (base64). */
const line = (
  letter: string,
  type: string,
  ready: 0 | 1,
  free = '',
  total = '',
  label = '',
): string =>
  [letter, type, String(ready), free, total, Buffer.from(label, 'utf8').toString('base64')].join(
    '|',
  );

const silentLog = { warn: () => undefined };

describe('the drive list comes from one fixed script', () => {
  it('is Windows PowerShell from System32 by absolute path, with no profile and no modules', () => {
    const command = drivesCommand(WINDOWS_ENV);
    expect(command.file).toBe('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
    expect(command.args).toEqual(['-NoProfile', '-NonInteractive', '-Command', DRIVES_SCRIPT]);
    // No module is loaded, by name or by search: only .NET's DriveInfo and the console.
    expect(DRIVES_SCRIPT).not.toMatch(/Import-Module|Get-|ConvertTo-|Out-|Write-/i);
    expect(DRIVES_SCRIPT).toContain("$PSModuleAutoLoadingPreference = 'None'");
    expect(DRIVES_SCRIPT).toContain('[IO.DriveInfo]::GetDrives()');
    // Only single quotes, so no quoting rule between Node and PowerShell can change it.
    expect(DRIVES_SCRIPT).not.toContain('"');
    // The same text for every PC: nothing from outside becomes code.
    expect(drivesCommand({ ...WINDOWS_ENV, SystemRoot: 'D:\\WINNT' }).args[3]).toBe(DRIVES_SCRIPT);
  });

  it("passes none of the app's secrets, and only PowerShell's own modules folder", () => {
    const { env } = drivesCommand(WINDOWS_ENV);
    expect(env.DATABASE_URL).toBeUndefined();
    expect(env.RAMPART_SECRET_KEY).toBeUndefined();
    expect(env.PSModulePath).toBe('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules');
    expect(env.SystemRoot).toBe('C:\\Windows');
    expect(env.PATH?.split(';')[0]).toBe('C:\\Windows\\System32');
  });

  it('refuses a SystemRoot that is not a plain Windows folder, running nothing', async () => {
    expect(() => drivesCommand({ SystemRoot: 'C:\\Windows & calc' })).toThrow();
    expect(() => drivesCommand({})).toThrow();
    const ran: ProbeCommand[] = [];
    const drives = await listDrives({
      platform: 'win32',
      env: { SystemRoot: 'relative\\Windows' },
      run: (command) => {
        ran.push(command);
        return Promise.resolve('');
      },
      log: silentLog,
    });
    expect(drives).toEqual([]);
    expect(ran).toEqual([]);
  });

  it('reads USB drives, disks and network drives, with sizes and labels', () => {
    const drives = parseDrives(
      [
        line('C', 'Fixed', 1, '1000', '5000', 'Windows'),
        line('E', 'Removable', 1, '64000000000', '128000000000', 'SHOP BACKUP'),
        line('Z', 'Network', 1, '10', '20', 'Ünïcode | share'),
        line('D', 'CDRom', 1, '0', '700', 'DISC'),
        line('F', 'Removable', 0),
        'garbage line',
        line('G', 'Ram', 1, '1', '2', ''),
      ].join('\n'),
    );
    expect(drives).toEqual([
      { root: 'C:\\', label: 'Windows', kind: 'disk', freeBytes: 1000, totalBytes: 5000 },
      {
        root: 'E:\\',
        label: 'SHOP BACKUP',
        kind: 'usb',
        freeBytes: 64000000000,
        totalBytes: 128000000000,
      },
      { root: 'Z:\\', label: 'Ünïcode | share', kind: 'network', freeBytes: 10, totalBytes: 20 },
    ]);
    for (const drive of drives) expect(backupDriveSchema.parse(drive)).toEqual(drive);
  });

  it('keeps a label to 64 characters with no control characters', () => {
    const [drive] = parseDrives(line('E', 'Removable', 1, '1', '2', `A\u0007B${'x'.repeat(100)}`));
    expect(drive?.label).toBe(`AB${'x'.repeat(62)}`);
  });

  it('is empty off Windows, and never runs anything there', async () => {
    let runs = 0;
    const run = () => {
      runs += 1;
      return Promise.resolve(line('E', 'Removable', 1, '1', '2', 'USB'));
    };
    expect(await listDrives({ platform: 'linux', env: WINDOWS_ENV, run, log: silentLog })).toEqual(
      [],
    );
    expect(await listDrives({ platform: 'darwin', env: WINDOWS_ENV, run, log: silentLog })).toEqual(
      [],
    );
    expect(runs).toBe(0);
    expect(await listDrives({ platform: 'win32', env: WINDOWS_ENV, run, log: silentLog })).toEqual([
      { root: 'E:\\', label: 'USB', kind: 'usb', freeBytes: 1, totalBytes: 2 },
    ]);
    expect(runs).toBe(1);
  });

  it('stops the script at 10 s and answers no drives', async () => {
    expect(DRIVES_TIMEOUT_MS).toBe(10_000);
    let aborted = false;
    const warned: string[] = [];
    const drives = await listDrives({
      platform: 'win32',
      env: WINDOWS_ENV,
      timeoutMs: 50,
      log: { warn: (_fields, message) => warned.push(message) },
      run: (_command, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            aborted = true;
            reject(new Error('killed'));
          });
        }),
    });
    expect(drives).toEqual([]);
    expect(aborted).toBe(true);
    expect(warned).toHaveLength(1);
  });

  it('answers no drives when the script fails', async () => {
    const drives = await listDrives({
      platform: 'win32',
      env: WINDOWS_ENV,
      log: silentLog,
      run: () => Promise.reject(new Error('exit code 1')),
    });
    expect(drives).toEqual([]);
  });

  it.runIf(process.platform === 'win32')(
    'lists this PC’s drives for real',
    async () => {
      const drives = await listDrives({ platform: 'win32', env: process.env, log: silentLog });
      const system = (process.env.SystemDrive ?? 'C:').toUpperCase();
      expect(drives.map((drive) => drive.root)).toContain(`${system}\\`);
      for (const drive of drives) expect(backupDriveSchema.parse(drive)).toEqual(drive);
    },
    30_000,
  );
});
