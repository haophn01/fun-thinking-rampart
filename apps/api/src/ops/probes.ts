import { execFile } from 'node:child_process';
import { win32 } from 'node:path';
import { z } from 'zod';
import type { StatusCheck } from '../contract';

// The PC probe behind the status page's `network` and `disk-encrypted` checks (contract "Ops api"
// › Status): one fixed PowerShell script, run by absolute path with an argument array and no
// shell, that only reads. It needs no admin rights, so it works under `NT SERVICE\Rampart`. What
// it prints is parsed here into GO, NO GO or — with plain words; status.ts decides when it runs.

/** The environment variable that hands the script the data folder's drive letter. */
export const PROBE_DRIVE_ENV = 'RAMPART_PROBE_DRIVE';

/**
 * The script, the same text for every PC: the drive comes through `RAMPART_PROBE_DRIVE`, so
 * nothing from outside ever becomes code. It prints one JSON object:
 * - `bitlocker`: the shell's `System.Volume.BitLockerProtection` for the drive, as text, or null
 * - `profiles`: each network connection profile's interface and category, `[]` for none
 * - `bitlockerError` and `profilesError`: why that part couldn't be read, else null
 *
 * Only single quotes, so no quoting rule between Node and PowerShell can change it.
 */
export const PROBE_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  '[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false',
  '$r = [ordered]@{ bitlocker = $null; bitlockerError = $null; profiles = $null; profilesError = $null }',
  `$d = $env:${PROBE_DRIVE_ENV}`,
  "if ($d -cnotmatch '^[A-Z]$') { $r.bitlockerError = 'no drive letter' } else { try { $v = (New-Object -ComObject Shell.Application).NameSpace($d + ':\\').Self.ExtendedProperty('System.Volume.BitLockerProtection'); if ($null -ne $v) { $r.bitlocker = [string]$v } } catch { $r.bitlockerError = $_.Exception.Message } }",
  "try { $r.profiles = @(Get-NetConnectionProfile | ForEach-Object { [ordered]@{ alias = [string]$_.InterfaceAlias; category = [string]$_.NetworkCategory } }) } catch { if ($_.CategoryInfo.Category -eq 'ObjectNotFound') { $r.profiles = @() } else { $r.profilesError = $_.Exception.Message } }",
  '[Console]::Out.Write((ConvertTo-Json -InputObject $r -Compress -Depth 4))',
].join('; ');

/** Thrown before anything runs, when the probe can't be run safely; the message is for IT. */
export class ProbeRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProbeRefused';
  }
}

/** One program run: an absolute path, its arguments as an array, and the whole environment. */
export interface ProbeCommand {
  file: string;
  args: readonly string[];
  env: Record<string, string>;
}

/**
 * The drive letter of a Windows data folder (`C:\ProgramData\Rampart` is `C`), or null for one
 * that isn't on a lettered drive: a share, a `\\?\` path, a relative or a POSIX path.
 */
export function driveLetterOf(dataDir: string): string | null {
  const match = /^([A-Za-z]):\\/.exec(dataDir);
  return match?.[1]?.toUpperCase() ?? null;
}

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
    'CommonProgramFiles',
    'CommonProgramFiles(x86)',
    'CommonProgramW6432',
    'PSModulePath',
    'COMPUTERNAME',
    'USERNAME',
    'USERDOMAIN',
    'NUMBER_OF_PROCESSORS',
    'PROCESSOR_ARCHITECTURE',
    'OS',
  ].map((name) => name.toLowerCase()),
);

/**
 * The probe for `drive`: Windows PowerShell from System32 by absolute path, `-NoProfile
 * -NonInteractive -Command <PROBE_SCRIPT>`. Refuses (ProbeRefused) a drive that isn't one letter,
 * or a `SystemRoot` that isn't a plain absolute folder.
 */
export function probeCommand(drive: string, env: NodeJS.ProcessEnv): ProbeCommand {
  if (!/^[A-Za-z]$/.test(drive)) {
    throw new ProbeRefused(`the data folder's drive ${JSON.stringify(drive)} isn't a drive letter`);
  }
  const systemRoot = Object.entries(env).find(([name]) => name.toLowerCase() === 'systemroot')?.[1];
  if (systemRoot === undefined || !SYSTEM_ROOT.test(systemRoot)) {
    throw new ProbeRefused('SystemRoot is not set to a plain Windows folder');
  }
  const passed: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (value !== undefined && PASSED_ENV.has(name.toLowerCase())) passed[name] = value;
  }
  const system32 = win32.join(systemRoot, 'System32');
  const powershellHome = win32.join(system32, 'WindowsPowerShell', 'v1.0');
  return {
    file: win32.join(powershellHome, 'powershell.exe'),
    args: ['-NoProfile', '-NonInteractive', '-Command', PROBE_SCRIPT],
    env: {
      ...passed,
      PATH: [system32, systemRoot, powershellHome].join(';'),
      [PROBE_DRIVE_ENV]: drive.toUpperCase(),
    },
  };
}

/** The most a probe prints before it is stopped; its JSON is a few hundred bytes. */
const MAX_OUTPUT_BYTES = 256 * 1024;

/** Control characters (C0, DEL and C1), which never reach a detail. */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;

/** The first line of a message, without control characters, at most 200 characters. */
export function plainDetail(text: string): string {
  const firstLine = text.split(/\r?\n/).find((line) => line.trim() !== '') ?? '';
  return firstLine.replace(CONTROL, '').trim().slice(0, 200);
}

/**
 * Runs `command` with no shell and no window, and resolves with what it printed on stdout. Rejects
 * when it can't start, exits non-zero, prints too much, or `signal` aborts (which kills it).
 */
export function runProbeCommand(command: ProbeCommand, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      command.file,
      [...command.args],
      {
        env: command.env,
        shell: false,
        windowsHide: true,
        signal,
        maxBuffer: MAX_OUTPUT_BYTES,
        encoding: 'utf8',
      },
      (error, stdout, stderr) => {
        if (error === null) {
          resolve(stdout);
          return;
        }
        const said = plainDetail(stderr);
        const why = error.code === undefined ? error.message : `exit code ${String(error.code)}`;
        reject(
          new Error(said === '' ? plainDetail(why) : `${plainDetail(why)}: ${said}`, {
            cause: error,
          }),
        );
      },
    );
  });
}

/** The real probe for the data folder `dataDir`: what it printed, or why it couldn't run. */
export function probePc(dataDir: string, signal: AbortSignal): Promise<string> {
  const drive = driveLetterOf(dataDir);
  if (drive === null) {
    return Promise.reject(
      new ProbeRefused(`the data folder ${plainDetail(dataDir)} isn't on a drive with a letter`),
    );
  }
  try {
    return runProbeCommand(probeCommand(drive, process.env), signal);
  } catch (error) {
    return Promise.reject(error instanceof Error ? error : new Error(String(error)));
  }
}

// ---------- what the checks say ----------

/** The two checks the probe answers. */
export type PcCheckId = 'network' | 'disk-encrypted';
export type PcChecks = Record<PcCheckId, StatusCheck>;

/** Each check's line for GO, NO GO and —: plain words, never a banned one. */
export const CHECK_LINES: Record<PcCheckId, Record<StatusCheck['state'], string>> = {
  network: {
    go: 'Other computers can reach Rampart',
    nogo: 'Other computers can’t reach Rampart',
    na: 'Couldn’t check whether other computers can reach Rampart',
  },
  'disk-encrypted': {
    go: 'Disk is encrypted',
    nogo: 'Disk isn’t encrypted',
    na: 'Couldn’t check whether the disk is encrypted',
  },
};

/** A check in `state`, its line from CHECK_LINES. */
function pcCheck(id: PcCheckId, state: StatusCheck['state'], details: string[]): StatusCheck {
  return { id, state, line: CHECK_LINES[id][state], details: details.map(plainDetail) };
}

/** Both checks as —, "Couldn't check", with `why` for the IT helper. */
export function couldntCheck(why: string): PcChecks {
  return {
    network: pcCheck('network', 'na', [why]),
    'disk-encrypted': pcCheck('disk-encrypted', 'na', [why]),
  };
}

const outputSchema = z.object({
  bitlocker: z.string().nullable(),
  bitlockerError: z.string().nullable(),
  profiles: z.array(z.object({ alias: z.string(), category: z.string() })).nullable(),
  profilesError: z.string().nullable(),
});
type ProbeOutput = z.infer<typeof outputSchema>;

/** BitLocker's `System.Volume.BitLockerProtection`: 1 is on, 2 is off, anything else is —. */
function diskCheck(output: ProbeOutput): StatusCheck {
  if (output.bitlockerError !== null) {
    return pcCheck('disk-encrypted', 'na', [
      `BitLocker couldn't be read: ${output.bitlockerError}`,
    ]);
  }
  const value = output.bitlocker;
  const detail = `BitLocker protection: ${value ?? 'none reported'} (1 is on, 2 is off)`;
  if (value === '1') return pcCheck('disk-encrypted', 'go', [detail]);
  if (value === '2') return pcCheck('disk-encrypted', 'nogo', [detail]);
  return pcCheck('disk-encrypted', 'na', [detail]);
}

/** Any Public profile is NO GO; all Private or DomainAuthenticated is GO; none is —. */
function networkCheck(output: ProbeOutput): StatusCheck {
  if (output.profilesError !== null || output.profiles === null) {
    return pcCheck('network', 'na', [
      `Network profiles couldn't be read: ${output.profilesError ?? 'none reported'}`,
    ]);
  }
  const { profiles } = output;
  if (profiles.length === 0) return pcCheck('network', 'na', ['No network connection profiles']);
  const details = profiles.map((one) => `Network profile ${one.alias}: ${one.category}`);
  if (profiles.some((one) => one.category === 'Public')) return pcCheck('network', 'nogo', details);
  const known = profiles.every(
    (one) => one.category === 'Private' || one.category === 'DomainAuthenticated',
  );
  return pcCheck('network', known ? 'go' : 'na', details);
}

/** The two checks from what the probe printed; output it can't read is — for both. */
export function probeChecks(stdout: string): PcChecks {
  let json: unknown;
  try {
    json = JSON.parse(stdout);
  } catch {
    return couldntCheck('The check’s answer can’t be read (not JSON)');
  }
  const parsed = outputSchema.safeParse(json);
  if (!parsed.success) return couldntCheck('The check’s answer can’t be read (unexpected shape)');
  return { network: networkCheck(parsed.data), 'disk-encrypted': diskCheck(parsed.data) };
}
