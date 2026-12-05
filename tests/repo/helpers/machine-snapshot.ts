// The leftover scan (sprint beta-on-my-pc, contract "The leftover scan"): what a Windows PC holds
// in each place Setup can leave something, read once, so two reads can be compared. It only
// reads. Its one tool is Windows PowerShell, from System32 by absolute path, with a fixed script
// that only gets and lists (`the scan only reads this computer` holds it to that).
//
//   node tests/repo/helpers/machine-snapshot.ts --out <file>
//
// writes one snapshot as JSON; CI's beta-pc job takes the baseline that way before anything
// installs. The install tests import `takeSnapshot` and `compareSnapshots`.
//
// It reads: services and their image paths; scheduled tasks and task folders; firewall rules
// with their program filters; the LocalMachine Root, CA and My stores; one level of
// HKLM\SOFTWARE, HKLM\SOFTWARE\WOW6432Node, both Uninstall keys, HKLM\SYSTEM\CurrentControlSet\
// Services, its EventLog\Application and ProfileList; the top level of Program Files, Program
// Files (x86), ProgramData and %SystemRoot%\ServiceProfiles; the common and the running
// account's Start menu Programs and Desktop; and every TCP and UDP listener with its program.
//
// A leftover is an entry of Rampart's that the baseline doesn't hold. An entry is Rampart's when
// one of its names holds `rampart` (any case), when a path it names is the program folder,
// Rampart-previous or the data folder or is under one, when it names the SID of
// NT SERVICE\RampartPostgres, \Rampart or \RampartCaddy, or when it is a certificate whose
// subject or issuer holds `Caddy Local Authority`. Anything else that differs is churn: logged,
// never a failure, since a runner changes on its own.
//
// Node 24 runs this file directly (type stripping): `node:` imports only.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { resolve, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

export type EntryKind =
  | 'service'
  | 'task'
  | 'task-folder'
  | 'firewall-rule'
  | 'certificate'
  | 'registry-key'
  | 'folder-item'
  | 'listener';

export const ENTRY_KINDS: readonly EntryKind[] = [
  'service',
  'task',
  'task-folder',
  'firewall-rule',
  'certificate',
  'registry-key',
  'folder-item',
  'listener',
];

/** One thing the PC holds. */
export interface Entry {
  kind: EntryKind;
  /** What identifies it from one snapshot to the next, within its kind. */
  id: string;
  /** Its names (a name, a display name, a subject): what the `rampart` and SID rules read. */
  names: string[];
  /** The paths and command lines it names: what the folder and SID rules read. */
  paths: string[];
}

export interface Snapshot {
  schema: 1;
  takenAt: string;
  entries: Entry[];
  /** What couldn't be read (a folder an account may not list): logged, never a failure. */
  problems: string[];
}

/** Rampart's three services: each runs as its own virtual account, NT SERVICE\<id>. */
export const SERVICE_IDS = ['RampartPostgres', 'Rampart', 'RampartCaddy'] as const;

/** What marks an entry as Rampart's: its folders and its accounts' SIDs. */
export interface Marks {
  programDir: string;
  previousDir: string;
  dataDir: string;
  sids: string[];
}

/**
 * The SID of the virtual account `NT SERVICE\<name>`: S-1-5-80 and the SHA-1 of the uppercased
 * name in UTF-16LE, read as five little-endian 32-bit numbers (what `sc.exe showsid` prints).
 * The same computation as installer/setup/data-folder.ts's `virtualAccountSid`; this file can't
 * import it (`node:` imports only), and the scan's tests hold the two to the same answers.
 */
export function serviceSid(service: string): string {
  const hash = createHash('sha1').update(Buffer.from(service.toUpperCase(), 'utf16le')).digest();
  const parts = [0, 4, 8, 12, 16].map((at) => String(hash.readUInt32LE(at)));
  return `S-1-5-80-${parts.join('-')}`;
}

/** Rampart's marks on this PC: Setup's default folders, and the three services' SIDs. */
export function rampartMarks(env: NodeJS.ProcessEnv = process.env): Marks {
  const programFiles = env.ProgramW6432 ?? env.ProgramFiles ?? 'C:\\Program Files';
  return {
    programDir: win32.join(programFiles, 'Rampart'),
    previousDir: win32.join(programFiles, 'Rampart-previous'),
    dataDir: win32.join(env.ProgramData ?? 'C:\\ProgramData', 'Rampart'),
    sids: SERVICE_IDS.map(serviceSid),
  };
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** `folder` named in `text`, itself or anything under it: never a longer name that starts alike. */
function namesFolder(text: string, folder: string): boolean {
  const trimmed = folder.replace(/[\\/]+$/, '');
  return new RegExp(`${escapeRegExp(trimmed)}(?=$|[\\\\/"'\\s;,])`, 'i').test(text);
}

/** `sid` in `text` as a whole SID, never the start of a longer one. */
function namesSid(text: string, sid: string): boolean {
  return new RegExp(`(?<![\\d-])${escapeRegExp(sid)}(?![\\d-])`, 'i').test(text);
}

/** Why `entry` is Rampart's, or null when it isn't. */
export function rampartReason(entry: Entry, marks: Marks): string | null {
  const name = entry.names.find((each) => /rampart/i.test(each));
  if (name !== undefined) return `its name ${name} holds rampart`;
  const folders = [marks.programDir, marks.previousDir, marks.dataDir];
  for (const path of entry.paths) {
    const folder = folders.find((each) => namesFolder(path, each));
    if (folder !== undefined) return `${path} is in ${folder}`;
  }
  for (const text of [entry.id, ...entry.names, ...entry.paths]) {
    const sid = marks.sids.find((each) => namesSid(text, each));
    if (sid !== undefined) return `it names ${sid}, a Rampart service's account`;
  }
  if (entry.kind === 'certificate') {
    const caddy = entry.names.find((each) => /Caddy Local Authority/i.test(each));
    if (caddy !== undefined) return `its subject or issuer ${caddy} is Caddy's`;
  }
  return null;
}

const keyOf = (entry: Entry) => `${entry.kind}\u0000${entry.id.toLowerCase()}`;

export interface Leftover {
  entry: Entry;
  reason: string;
}

export interface Comparison {
  /** Rampart's entries the baseline doesn't hold. */
  leftovers: Leftover[];
  /** Everything else that came or went: for the log, never a failure. */
  added: Entry[];
  removed: Entry[];
}

/** What `after` holds that `baseline` didn't, split into Rampart's leftovers and churn. */
export function compareSnapshots(baseline: Snapshot, after: Snapshot, marks: Marks): Comparison {
  const before = new Set(baseline.entries.map(keyOf));
  const now = new Set(after.entries.map(keyOf));
  const leftovers: Leftover[] = [];
  const added: Entry[] = [];
  for (const entry of after.entries) {
    if (before.has(keyOf(entry))) continue;
    const reason = rampartReason(entry, marks);
    if (reason === null) added.push(entry);
    else leftovers.push({ entry, reason });
  }
  const removed = baseline.entries.filter((entry) => !now.has(keyOf(entry)));
  return { leftovers, added, removed };
}

/** A leftover as one line: its kind, its id and why it is Rampart's. */
export function describeLeftover({ entry, reason }: Leftover): string {
  return `${entry.kind} ${entry.id} (${reason})`;
}

/** One entry, by its kind and its exact id. */
export interface EntryRef {
  kind: EntryKind;
  id: string;
}

const PROFILE_LIST =
  'HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\ProfileList';

/**
 * What Windows keeps of Rampart's three removed service accounts: each one's profile folder,
 * <systemRoot>\ServiceProfiles\<id>, and its ProfileList key, by the SID derived from the
 * service's name. Windows holds a service account's profile loaded after its service is removed,
 * until it restarts, and won't remove a loaded profile; CI showed that unloading its two hives
 * doesn't free it either. Forcing it out could damage Windows' own record of accounts, so
 * uninstall leaves these, and tasks.ts forget-accounts says so in its log (sprint beta-on-my-pc,
 * U1: the orchestrator's safe default, the human's to change). Exactly these six, by exact id.
 */
export function windowsKeepsProfiles(systemRoot: string): EntryRef[] {
  return SERVICE_IDS.flatMap((service): EntryRef[] => [
    { kind: 'folder-item', id: win32.join(systemRoot, 'ServiceProfiles', service) },
    { kind: 'registry-key', id: `${PROFILE_LIST}\\${serviceSid(service)}` },
  ]);
}

/** {@link windowsKeepsProfiles} on this PC. */
export const WINDOWS_KEEPS_PROFILES: readonly EntryRef[] = windowsKeepsProfiles(
  process.env.SystemRoot ?? 'C:\\Windows',
);

/**
 * `leftovers` split: those `keeps` names, by kind and exact id (case aside), and the rest, which
 * the uninstall checks require to be exactly what they expect.
 */
export function setAsideWhatWindowsKeeps(
  leftovers: readonly Leftover[],
  keeps: readonly EntryRef[] = WINDOWS_KEEPS_PROFILES,
): { kept: Leftover[]; rest: Leftover[] } {
  const kept = new Set(keeps.map((each) => keyOf({ ...each, names: [], paths: [] })));
  return {
    kept: leftovers.filter(({ entry }) => kept.has(keyOf(entry))),
    rest: leftovers.filter(({ entry }) => !kept.has(keyOf(entry))),
  };
}

// ---------- reading this PC ----------

/**
 * The script the scan runs. It only reads: every command in it gets or lists, and it writes
 * only to its own output, one JSON object. A place it can't read is a problem, not a failure.
 */
export const SCAN_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$entries = New-Object System.Collections.Generic.List[object]
$problems = New-Object System.Collections.Generic.List[string]
function Add-Entry($kind, $id, $names, $paths) {
  $entries.Add([pscustomobject]@{
    kind = $kind
    id = [string]$id
    names = @(@($names) | Where-Object { $null -ne $_ -and [string]$_ -ne '' } | ForEach-Object { [string]$_ })
    paths = @(@($paths) | Where-Object { $null -ne $_ -and [string]$_ -ne '' } | ForEach-Object { [string]$_ })
  })
}
function Read-Part($what, [scriptblock]$read) {
  try { & $read } catch { $problems.Add(('{0}: {1}' -f $what, $_.Exception.Message)) }
}
function Note-Denied($what, $denied) {
  foreach ($each in @($denied)) { $problems.Add(('{0}: {1}' -f $what, $each.Exception.Message)) }
}

Read-Part 'services' {
  foreach ($service in Get-CimInstance -ClassName Win32_Service) {
    Add-Entry 'service' $service.Name @($service.Name, $service.DisplayName) @($service.PathName)
  }
}

Read-Part 'tasks' {
  $scheduler = New-Object -ComObject Schedule.Service
  $scheduler.Connect()
  $folders = New-Object System.Collections.Generic.Queue[object]
  $folders.Enqueue($scheduler.GetFolder('\'))
  while ($folders.Count -gt 0) {
    $folder = $folders.Dequeue()
    if ($folder.Path -ne '\') { Add-Entry 'task-folder' $folder.Path @($folder.Name) @() }
    Read-Part ('tasks in ' + $folder.Path) {
      foreach ($task in @($folder.GetTasks(1))) {
        $paths = @()
        foreach ($action in @($task.Definition.Actions)) {
          if ($action.Type -eq 0) { $paths += @($action.Path, $action.Arguments, $action.WorkingDirectory) }
        }
        Add-Entry 'task' $task.Path @($task.Name) $paths
      }
    }
    Read-Part ('folders in ' + $folder.Path) {
      foreach ($child in @($folder.GetFolders(0))) { $folders.Enqueue($child) }
    }
  }
}

Read-Part 'firewall rules' {
  $programs = @{}
  foreach ($filter in Get-NetFirewallApplicationFilter -All) { $programs[[string]$filter.InstanceID] = [string]$filter.Program }
  foreach ($rule in Get-NetFirewallRule -All) {
    Add-Entry 'firewall-rule' $rule.Name @($rule.Name, $rule.DisplayName, $rule.Group) @($programs[[string]$rule.Name])
  }
}

# Each store opened read-only through .NET: the Cert: drive isn't there in every session.
foreach ($store in @('Root', 'CA', 'My')) {
  Read-Part ('certificates in LocalMachine\' + $store) {
    $opened = New-Object System.Security.Cryptography.X509Certificates.X509Store($store, 'LocalMachine')
    $opened.Open('ReadOnly, OpenExistingOnly')
    foreach ($certificate in @($opened.Certificates)) {
      Add-Entry 'certificate' ('LocalMachine\' + $store + ' ' + $certificate.Thumbprint) @($certificate.Subject, $certificate.Issuer) @()
    }
    $opened.Close()
  }
}

$keys = @(
  'SOFTWARE',
  'SOFTWARE\WOW6432Node',
  'SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall',
  'SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall',
  'SYSTEM\CurrentControlSet\Services',
  'SYSTEM\CurrentControlSet\Services\EventLog\Application',
  'SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList'
)
# The registry's 64-bit view, opened read-only: a subkey this account can't open is still listed.
$machine = [Microsoft.Win32.RegistryKey]::OpenBaseKey('LocalMachine', 'Registry64')
foreach ($parent in $keys) {
  Read-Part ('registry HKLM\' + $parent) {
    $open = $machine.OpenSubKey($parent, $false)
    if ($null -ne $open) {
      foreach ($name in @($open.GetSubKeyNames())) {
        $names = @($name)
        $paths = @()
        try {
          $key = $open.OpenSubKey($name, $false)
          if ($null -ne $key) {
            foreach ($value in @('DisplayName', 'Publisher')) { $names += $key.GetValue($value) }
            foreach ($value in @('ImagePath', 'ProfileImagePath', 'InstallLocation', 'UninstallString', 'EventMessageFile')) {
              $paths += $key.GetValue($value)
            }
            $key.Close()
          }
        } catch { $problems.Add(('registry HKLM\{0}\{1}: {2}' -f $parent, $name, $_.Exception.Message)) }
        Add-Entry 'registry-key' ('HKEY_LOCAL_MACHINE\' + $parent + '\' + $name) $names $paths
      }
      $open.Close()
    }
  }
}

$folders = @(
  $env:ProgramW6432,
  $env:ProgramFiles,
  [Environment]::GetEnvironmentVariable('ProgramFiles(x86)'),
  $env:ProgramData,
  (Join-Path $env:SystemRoot 'ServiceProfiles'),
  [Environment]::GetFolderPath('CommonPrograms'),
  [Environment]::GetFolderPath('Programs'),
  [Environment]::GetFolderPath('CommonDesktopDirectory'),
  [Environment]::GetFolderPath('DesktopDirectory')
) | Where-Object { $_ } | Sort-Object -Unique
foreach ($folder in $folders) {
  Read-Part ('folder ' + $folder) {
    $denied = $null
    foreach ($item in @(Get-ChildItem -LiteralPath $folder -Force -ErrorAction SilentlyContinue -ErrorVariable denied)) {
      Add-Entry 'folder-item' $item.FullName @($item.Name) @($item.FullName)
    }
    Note-Denied ('folder ' + $folder) $denied
  }
}

Read-Part 'listeners' {
  $programs = @{}
  foreach ($process in Get-CimInstance -ClassName Win32_Process) {
    $programs[[int]$process.ProcessId] = @([string]$process.Name, [string]$process.ExecutablePath)
  }
  $found = @()
  foreach ($socket in @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue)) { $found += ,@('TCP', $socket) }
  foreach ($socket in @(Get-NetUDPEndpoint -ErrorAction SilentlyContinue)) { $found += ,@('UDP', $socket) }
  foreach ($each in $found) {
    $socket = $each[1]
    $program = $programs[[int]$socket.OwningProcess]
    if ($null -eq $program) { $program = @(('pid ' + $socket.OwningProcess), '') }
    $id = '{0} {1}:{2} {3}' -f $each[0], $socket.LocalAddress, $socket.LocalPort, $(if ($program[1]) { $program[1] } else { $program[0] })
    Add-Entry 'listener' $id @($program[0]) @($program[1])
  }
}

[pscustomobject]@{ entries = $entries.ToArray(); problems = $problems.ToArray() } | ConvertTo-Json -Depth 4 -Compress
`;

/** Windows PowerShell 5.1, from System32 by absolute path. */
export function powershellPath(env: NodeJS.ProcessEnv = process.env): string {
  const root = env.SystemRoot ?? env.windir ?? 'C:\\Windows';
  return win32.join(
    win32.isAbsolute(root) ? root : 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  );
}

function asStrings(value: unknown): string[] {
  if (value === null || value === undefined) return [];
  return (Array.isArray(value) ? value : [value]).map(String);
}

/** The scan's JSON as a snapshot; anything that isn't an entry is a problem. */
export function parseScan(text: string, takenAt: string): Snapshot {
  const parsed = JSON.parse(text.replace(/^\uFEFF/, '')) as {
    entries?: unknown;
    problems?: unknown;
  };
  const entries: Entry[] = [];
  const problems = asStrings(parsed.problems);
  const raw =
    parsed.entries === undefined
      ? []
      : Array.isArray(parsed.entries)
        ? parsed.entries
        : [parsed.entries];
  for (const item of raw as Record<string, unknown>[]) {
    const kind = item.kind as EntryKind;
    if (!ENTRY_KINDS.includes(kind) || typeof item.id !== 'string') {
      problems.push(`not an entry: ${JSON.stringify(item).slice(0, 200)}`);
      continue;
    }
    entries.push({ kind, id: item.id, names: asStrings(item.names), paths: asStrings(item.paths) });
  }
  return { schema: 1, takenAt, entries, problems };
}

/** Reads this PC once. Windows only. */
export function takeSnapshot(env: NodeJS.ProcessEnv = process.env): Snapshot {
  if (process.platform !== 'win32') throw new Error('The leftover scan reads Windows only');
  const takenAt = new Date().toISOString();
  const result = spawnSync(
    powershellPath(env),
    [
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(SCAN_SCRIPT, 'utf16le').toString('base64'),
    ],
    {
      encoding: 'utf8',
      timeout: 600_000,
      windowsHide: true,
      shell: false,
      maxBuffer: 256 * 1024 * 1024,
    },
  );
  if (result.status !== 0) {
    throw new Error(
      `the leftover scan failed (${String(result.status ?? result.error?.message)}): ${result.stderr.slice(0, 2_000)}`,
    );
  }
  return parseScan(result.stdout.trim(), takenAt);
}

/** Reads a snapshot `--out` wrote. */
export function readSnapshot(text: string): Snapshot {
  const parsed = JSON.parse(text) as Partial<Record<keyof Snapshot, unknown>>;
  if (parsed.schema !== 1 || !Array.isArray(parsed.entries)) {
    throw new Error('not a snapshot of the leftover scan (schema 1)');
  }
  return parsed as Snapshot;
}

const isMain =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    strict: true,
    options: { out: { type: 'string' } },
  });
  if (values.out === undefined) {
    process.stderr.write('usage: node tests/repo/helpers/machine-snapshot.ts --out <file>\n');
    process.exitCode = 1;
  } else {
    const snapshot = takeSnapshot();
    writeFileSync(values.out, `${JSON.stringify(snapshot, null, 1)}\n`);
    const kinds = ENTRY_KINDS.map(
      (kind) => `${kind} ${String(snapshot.entries.filter((entry) => entry.kind === kind).length)}`,
    );
    process.stdout.write(
      `machine-snapshot: ${kinds.join(', ')}; ${String(snapshot.problems.length)} unread\n`,
    );
  }
}
