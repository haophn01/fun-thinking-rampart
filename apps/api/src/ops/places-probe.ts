import { win32 } from 'node:path';
import type { BackupDrive } from '../contract';
import {
  ProbeRefused,
  plainDetail,
  runProbeCommand,
  type ProbeCommand,
  type ProbeRunner,
} from './probes';

// The drives this PC sees, for choosing where backups go (`GET /api/ops/backups/places`, contract
// "Ops api"): one fixed PowerShell script by the status probe's rules (probes.ts). Windows
// PowerShell from System32 by absolute path, an argument array, no shell, no profile, and only
// the environment PowerShell needs. The script loads no module at all: it reads .NET's
// `DriveInfo` and writes to the console, so no module search runs and no module someone placed on
// the path can run in its place. Off Windows the list is empty and nothing runs.

/** How long the script may run before it is stopped and the list is empty. */
export const DRIVES_TIMEOUT_MS = 10_000;

/**
 * The script, the same text on every PC. It prints one line per drive:
 * `<letter>|<DriveType>|<1 ready, 0 not>|<free bytes>|<total bytes>|<label as UTF-8 base64>`, so a
 * label can hold any character without breaking the line. A drive that can't be read is not ready.
 * Only single quotes, so no quoting rule between Node and PowerShell can change it.
 */
export const DRIVES_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "$PSModuleAutoLoadingPreference = 'None'",
  '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)',
  '$lines = [Collections.Generic.List[string]]::new()',
  [
    'foreach ($d in [IO.DriveInfo]::GetDrives()) {',
    "$ready = '0'; $free = ''; $total = ''; $label = '';",
    'try { if ($d.IsReady) { $f = [string]$d.AvailableFreeSpace; $t = [string]$d.TotalSize;',
    '$l = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$d.VolumeLabel));',
    "$free = $f; $total = $t; $label = $l; $ready = '1' } } catch { $ready = '0' };",
    "$lines.Add($d.Name.Substring(0, 1) + '|' + [string]$d.DriveType + '|' + $ready + '|' + $free + '|' + $total + '|' + $label)",
    '}',
  ].join(' '),
  '[Console]::Out.Write([string]::Join([string][char]10, $lines))',
].join('; ');

/** A plain absolute folder on a lettered drive, with nothing a command line could read as syntax. */
const SYSTEM_ROOT = /^[A-Za-z]:\\[^\\/:*?"<>|%&^\r\n]+(?:\\[^\\/:*?"<>|%&^\r\n]+)*$/;

/** What PowerShell needs from the environment, and nothing else (no database URL, no key). */
const PASSED_ENV = new Set(
  [
    'SystemRoot',
    'windir',
    'SystemDrive',
    'ComSpec',
    'PATHEXT',
    'TEMP',
    'TMP',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
    'ProgramData',
    'ProgramFiles',
    'ProgramFiles(x86)',
    'ProgramW6432',
    'COMPUTERNAME',
    'USERNAME',
    'USERDOMAIN',
    'NUMBER_OF_PROCESSORS',
    'PROCESSOR_ARCHITECTURE',
    'OS',
  ].map((name) => name.toLowerCase()),
);

/**
 * The script's command: Windows PowerShell from System32 by absolute path, `-NoProfile
 * -NonInteractive -Command <DRIVES_SCRIPT>`. Refuses (ProbeRefused) a `SystemRoot` that isn't a
 * plain absolute folder. Each environment name is passed once, and PSModulePath is PowerShell's
 * own modules folder alone.
 */
export function drivesCommand(env: NodeJS.ProcessEnv): ProbeCommand {
  const systemRoot = Object.entries(env).find(([name]) => name.toLowerCase() === 'systemroot')?.[1];
  if (systemRoot === undefined || !SYSTEM_ROOT.test(systemRoot)) {
    throw new ProbeRefused('SystemRoot is not set to a plain Windows folder');
  }
  const passed = new Map<string, [string, string]>();
  for (const [name, value] of Object.entries(env)) {
    const key = name.toLowerCase();
    if (value !== undefined && PASSED_ENV.has(key) && !passed.has(key)) {
      passed.set(key, [name, value]);
    }
  }
  const system32 = win32.join(systemRoot, 'System32');
  const powershellHome = win32.join(system32, 'WindowsPowerShell', 'v1.0');
  return {
    file: win32.join(powershellHome, 'powershell.exe'),
    args: ['-NoProfile', '-NonInteractive', '-Command', DRIVES_SCRIPT],
    env: {
      ...Object.fromEntries(Array.from(passed, ([, entry]) => entry)),
      PATH: [system32, systemRoot, powershellHome].join(';'),
      PSModulePath: win32.join(powershellHome, 'Modules'),
    },
  };
}

/** Windows' drive types a backup can go to, as the contract names them. */
const KINDS: Readonly<Record<string, BackupDrive['kind']>> = {
  Removable: 'usb',
  Fixed: 'disk',
  Network: 'network',
};

const LINE = /^([A-Z])\|([A-Za-z]+)\|([01])\|(\d{0,20})\|(\d{0,20})\|([A-Za-z0-9+/]*={0,2})$/;

/** Control characters (C0, DEL and C1), which never reach a label. */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;

const MAX_LABEL = 64;

/** A size as a safe integer, or null. */
function bytes(text: string): number | null {
  if (text === '') return null;
  const value = Number(text);
  return Number.isSafeInteger(value) ? value : null;
}

/**
 * The drives in what the script printed: ready USB drives, disks and network drives, in its
 * order. A line that isn't the script's, a drive of another type (a disc, a RAM disk) and a drive
 * that isn't ready (an empty card reader, a lost network drive) are left out.
 */
export function parseDrives(stdout: string): BackupDrive[] {
  const drives: BackupDrive[] = [];
  for (const raw of stdout.split(/\r?\n/)) {
    const match = LINE.exec(raw.trim());
    if (match === null) continue;
    const [, letter = '', type = '', ready, free = '', total = '', label = ''] = match;
    const kind = KINDS[type];
    if (kind === undefined || ready !== '1') continue;
    drives.push({
      root: `${letter}:\\`,
      label: Buffer.from(label, 'base64').toString('utf8').replace(CONTROL, '').slice(0, MAX_LABEL),
      kind,
      freeBytes: bytes(free),
      totalBytes: bytes(total),
    });
  }
  return drives;
}

/** Where a list that couldn't be made is reported, for the IT helper. */
export interface DrivesLog {
  warn(fields: Record<string, unknown>, message: string): void;
}

export interface DrivesOptions {
  /** The PC's OS (`deps.machine.platform`): only Windows runs the script. */
  platform: string;
  /** Where the script's environment is picked from; `process.env` when omitted. */
  env?: NodeJS.ProcessEnv;
  /** How the script is run: `runProbeCommand` unless a test says otherwise. */
  run?: ProbeRunner;
  /** `DRIVES_TIMEOUT_MS` unless a test says otherwise. */
  timeoutMs?: number;
  log: DrivesLog;
}

/**
 * This PC's drives for a backup place. Empty off Windows, and empty (logged) when the script
 * can't run, fails, or runs past its limit, when it is stopped: choosing a drive is then typing
 * a folder.
 */
export async function listDrives({
  platform,
  env = process.env,
  run = runProbeCommand,
  timeoutMs = DRIVES_TIMEOUT_MS,
  log,
}: DrivesOptions): Promise<BackupDrive[]> {
  if (platform !== 'win32') return [];
  let command: ProbeCommand;
  try {
    command = drivesCommand(env);
  } catch (error) {
    log.warn({ reason: plainDetail(String(error)) }, 'drive list refused');
    return [];
  }
  const limit = AbortSignal.timeout(timeoutMs);
  try {
    return parseDrives(await run(command, limit));
  } catch (error) {
    const reason = limit.aborted
      ? `it took longer than ${String(timeoutMs / 1000)} s and was stopped`
      : plainDetail(error instanceof Error ? error.message : String(error));
    log.warn({ reason }, 'drive list failed');
    return [];
  }
}
