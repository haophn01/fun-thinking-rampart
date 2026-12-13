import { execFile } from 'node:child_process';
import { win32 } from 'node:path';
import { z } from 'zod';
import type { StatusCheck } from '../contract';

// The PC probe behind the status page's `network` and `disk-encrypted` checks (contract "Ops api"
// › Status): one fixed PowerShell script, run by absolute path with an argument array and no
// shell, that only reads. It needs no admin rights, so it works under `NT SERVICE\Rampart`. Each
// check is its own run of the script, side by side with its own time limit, so one that hangs
// never costs the other its answer. What they print is parsed here into GO, NO GO or — with
// plain words; status.ts decides when the probe runs.

/** The environment variable that hands the script the data folder's drive letter. */
export const PROBE_DRIVE_ENV = 'RAMPART_PROBE_DRIVE';
/** The environment variable that names the part of the script to run. */
export const PROBE_PART_ENV = 'RAMPART_PROBE_PART';

/** The script's two parts: the drive's BitLocker state, and the network connection profiles. */
export type ProbePart = 'bitlocker' | 'network';
export const PROBE_PARTS: readonly ProbePart[] = ['bitlocker', 'network'];

/**
 * How long one part may run before it is stopped and its check is —. Well under the status
 * page's own limit (status.ts), so a hung part still leaves the page the other part's answer.
 */
export const PART_TIMEOUT_MS = 10_000;

/**
 * The script, the same text for every PC and both parts: the drive and the part come through
 * `RAMPART_PROBE_DRIVE` and `RAMPART_PROBE_PART`, so nothing from outside ever becomes code. It
 * prints one JSON object:
 * - `bitlocker`: `bitlocker`, the shell's `System.Volume.BitLockerProtection` for the drive, as
 *   text, or null; and `bitlockerError`, why it couldn't be read, else null
 * - `network`: `profiles`, each network connection profile's interface and category, `[]` for
 *   none; and `profilesError`, why they couldn't be read, else null
 *
 * It never lets PowerShell search the module path for a command: on a computer with many modules
 * and no ready module cache (a new service account, or a CI runner), that search alone took over
 * 20 s (CI run 46369007252), and a module someone placed on the path would run in place of
 * Windows' own. So it turns auto-loading off and imports the two modules it uses from PowerShell's
 * own folder by path, and the Shell comes from COM directly.
 *
 * Only single quotes, so no quoting rule between Node and PowerShell can change it.
 */
export const PROBE_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "$PSModuleAutoLoadingPreference = 'None'",
  '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)',
  "Import-Module -Name ($PSHOME + '\\Modules\\Microsoft.PowerShell.Utility\\Microsoft.PowerShell.Utility.psd1')",
  `$part = $env:${PROBE_PART_ENV}`,
  `$d = $env:${PROBE_DRIVE_ENV}`,
  [
    "if ($part -ceq 'bitlocker') { $r = [ordered]@{ bitlocker = $null; bitlockerError = $null }; if ($d -cnotmatch '^[A-Z]$') { $r.bitlockerError = 'no drive letter' } else { try { $shell = [Activator]::CreateInstance([Type]::GetTypeFromProgID('Shell.Application')); $v = $shell.NameSpace($d + ':\\').Self.ExtendedProperty('System.Volume.BitLockerProtection'); if ($null -ne $v) { $r.bitlocker = [string]$v } } catch { $r.bitlockerError = $_.Exception.Message } } }",
    "elseif ($part -ceq 'network') { $r = [ordered]@{ profiles = $null; profilesError = $null }; try { Import-Module -Name ($PSHOME + '\\Modules\\NetConnection\\NetConnection.psd1'); $r.profiles = @(Get-NetConnectionProfile | ForEach-Object { [ordered]@{ alias = [string]$_.InterfaceAlias; category = [string]$_.NetworkCategory } }) } catch { if ($_.FullyQualifiedErrorId -like 'CmdletizationQuery_NotFound*') { $r.profiles = @() } else { $r.profilesError = $_.Exception.Message } } }",
    "else { [Console]::Error.Write('unknown part'); exit 2 }",
  ].join(' '),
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

/**
 * What PowerShell needs from the environment, and nothing else (no database URL, no key). Not
 * PSModulePath: the probe sets its own, PowerShell's own modules folder alone.
 */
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
    'COMPUTERNAME',
    'USERNAME',
    'USERDOMAIN',
    'NUMBER_OF_PROCESSORS',
    'PROCESSOR_ARCHITECTURE',
    'OS',
  ].map((name) => name.toLowerCase()),
);

/**
 * Windows PowerShell from System32 by absolute path running `script`: `-NoProfile
 * -NonInteractive -Command <script>`, with only the environment PowerShell needs plus `vars`.
 * Refuses (ProbeRefused) a `SystemRoot` that isn't a plain absolute folder. Each environment name
 * is passed once (the first spelling wins, as Windows' names are case-blind), and PSModulePath is
 * PowerShell's own modules folder alone. Every probe script runs by these rules.
 */
export function powershellCommand(
  script: string,
  vars: Record<string, string>,
  env: NodeJS.ProcessEnv,
): ProbeCommand {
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
    args: ['-NoProfile', '-NonInteractive', '-Command', script],
    env: {
      ...Object.fromEntries(Array.from(passed, ([, entry]) => entry)),
      PATH: [system32, systemRoot, powershellHome].join(';'),
      PSModulePath: win32.join(powershellHome, 'Modules'),
      ...vars,
    },
  };
}

/**
 * One part of the probe for `drive`: `PROBE_SCRIPT` by `powershellCommand`'s rules. Refuses
 * (ProbeRefused) a drive that isn't one letter, a part the script doesn't have, or a `SystemRoot`
 * that isn't a plain absolute folder.
 */
export function probeCommand(drive: string, part: ProbePart, env: NodeJS.ProcessEnv): ProbeCommand {
  if (!/^[A-Za-z]$/.test(drive)) {
    throw new ProbeRefused(`the data folder's drive ${JSON.stringify(drive)} isn't a drive letter`);
  }
  if (!PROBE_PARTS.includes(part)) {
    throw new ProbeRefused(`the probe has no part ${JSON.stringify(part)}`);
  }
  return powershellCommand(
    PROBE_SCRIPT,
    { [PROBE_DRIVE_ENV]: drive.toUpperCase(), [PROBE_PART_ENV]: part },
    env,
  );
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

/** What each part prints, exactly: a part that prints anything else couldn't be read. */
const partSchemas = {
  bitlocker: z.strictObject({
    bitlocker: z.string().nullable(),
    bitlockerError: z.string().nullable(),
  }),
  network: z.strictObject({
    profiles: z.array(z.strictObject({ alias: z.string(), category: z.string() })).nullable(),
    profilesError: z.string().nullable(),
  }),
} satisfies Record<ProbePart, z.ZodType>;

/** A part's answer when it has none: its value null, and why. */
function partFailed(part: ProbePart, why: string): Record<string, unknown> {
  return part === 'bitlocker'
    ? { bitlocker: null, bitlockerError: why }
    : { profiles: null, profilesError: why };
}

/** Runs one probe command; tests pass a stand-in for PowerShell. */
export type ProbeRunner = (command: ProbeCommand, signal: AbortSignal) => Promise<string>;

/** One part's answer read by its schema, or why it couldn't be: plain words for IT. */
export type PartAnswer<T> = { ok: true; data: T } | { ok: false; why: string };

/**
 * Runs one part's `command` with its own `partTimeoutMs` limit and reads what it printed with
 * `schema`. A part that fails, prints what can't be read, or runs past its limit (and is stopped)
 * answers why. Rejects only when `signal` stopped the whole probe.
 */
export async function runProbePart<T>(
  run: ProbeRunner,
  command: ProbeCommand,
  schema: z.ZodType<T>,
  signal: AbortSignal,
  partTimeoutMs: number,
): Promise<PartAnswer<T>> {
  const limit = AbortSignal.timeout(partTimeoutMs);
  let stdout: string;
  try {
    stdout = await run(command, AbortSignal.any([signal, limit]));
  } catch (error) {
    if (signal.aborted) throw error;
    if (limit.aborted) {
      return {
        ok: false,
        why: `it took longer than ${String(partTimeoutMs / 1000)} s and was stopped`,
      };
    }
    return { ok: false, why: plainDetail(error instanceof Error ? error.message : String(error)) };
  }
  let json: unknown;
  try {
    json = JSON.parse(stdout);
  } catch {
    return { ok: false, why: 'its answer can’t be read (not JSON)' };
  }
  const parsed = schema.safeParse(json);
  return parsed.success
    ? { ok: true, data: parsed.data }
    : { ok: false, why: 'its answer can’t be read (unexpected shape)' };
}

export interface ProbePartsOptions {
  /** How a part is run: `runProbeCommand` unless a test says otherwise. */
  run?: ProbeRunner;
  /** Each part's own limit: `PART_TIMEOUT_MS` unless a test says otherwise. */
  partTimeoutMs?: number;
}

/**
 * Both parts of the probe for `drive`, side by side, each with its own time limit, and their
 * answers as one JSON object (`probeChecks` reads it). A part that fails, prints what can't be
 * read, or runs past its limit (and is stopped) answers its own error, never the other part's.
 * Rejects only when nothing could run (ProbeRefused) or `signal` stopped the whole probe.
 */
export async function runProbeParts(
  drive: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
  { run = runProbeCommand, partTimeoutMs = PART_TIMEOUT_MS }: ProbePartsOptions = {},
): Promise<string> {
  // Every part's command first, so a refusal runs nothing.
  const commands = PROBE_PARTS.map((part) => ({ part, command: probeCommand(drive, part, env) }));
  const answers = await Promise.all(
    commands.map(async ({ part, command }): Promise<Record<string, unknown>> => {
      const answer = await runProbePart<Record<string, unknown>>(
        run,
        command,
        partSchemas[part],
        signal,
        partTimeoutMs,
      );
      return answer.ok ? answer.data : partFailed(part, answer.why);
    }),
  );
  return JSON.stringify(Object.assign({}, ...answers));
}

/** The real probe for the data folder `dataDir`: both parts' answers, or why none could run. */
export function probePc(dataDir: string, signal: AbortSignal): Promise<string> {
  const drive = driveLetterOf(dataDir);
  if (drive === null) {
    return Promise.reject(
      new ProbeRefused(`the data folder ${plainDetail(dataDir)} isn't on a drive with a letter`),
    );
  }
  return runProbeParts(drive, process.env, signal);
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
