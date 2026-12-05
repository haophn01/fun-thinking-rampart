// Setup's restore task (sprint backup-update, contract "The staged restore and the restore task"),
// and what Windows keeps for Rampart's service accounts once uninstall has removed the services
// (sprint beta-on-my-pc, contract "What Setup changes, and what uninstall leaves"):
//
//   node tasks.ts register --data-dir <dir> --app-dir <app>
//   node tasks.ts unregister
//   node tasks.ts forget-accounts
//
// `register` makes the Windows task `\Rampart\Rampart restore` from an XML file (UTF-16 with a
// BOM, as Task Scheduler writes its own): it runs as SYSTEM, has no trigger (it runs only when
// started), stops after 2 h, ignores a second start while it runs, and runs one fixed command,
//
//   <app>\node\node.exe "<app>\setup\restore.ts" apply --data-dir "<dir>" --app-dir "<app>"
//
// Its security descriptor lets SYSTEM and Administrators do anything with it, and Rampart's own
// account (NT SERVICE\Rampart) only read and start it: the app starts it with
// `schtasks.exe /run /tn "\Rampart\Rampart restore"` once a backup is staged, and the task does
// what the account itself must never do (replace the data with the admin's password). `/f`
// replaces an earlier task of the same name, so a Repair or an update registers it again.
// `unregister` deletes it; a task that isn't there is fine. Then it deletes the task folder
// `\Rampart` that `/create` made, by that exact name, and only when nothing else is in it: a
// folder holding a task or a folder Setup didn't make stays. schtasks can't delete a folder, so
// System32's Windows PowerShell does, through Task Scheduler's own COM object.
//
// `forget-accounts` runs after uninstall has removed the three services. For each, by its exact
// name and the SID derived from it (NT SERVICE\<id>), it removes what Windows made for the
// service's virtual account: its profile (the folder under %SystemRoot%\ServiceProfiles and its
// ProfileList entry, through Windows' own Win32_UserProfile, found by that SID alone), and the
// Application event source WinSW registered under the service's name (that one key, never what is
// under it). A service that is still there keeps all of it. A profile Windows still holds loaded
// (it does, after a service is removed, until it restarts) is tried once, with its hives unloaded
// first, then left where it is: one line says so, naming the account and its SID, and that alone
// is no failure. It is Windows' own record of a removed account; Setup never forces it out.
//
// schtasks.exe, sc.exe and powershell.exe run from System32 by absolute path, with argument arrays
// and no shell; PowerShell runs a fixed script, given whole as -EncodedCommand. Node 24
// runs this file directly (type stripping): `node:` imports only. Exit 0 is done; exit 1 prints
// `rampart-setup tasks.ts <command>: <plain words>` on stderr, then `Details:` lines.
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  NEVER_GRANTED,
  SERVICES,
  StepError,
  codeOf,
  dataDirProblem,
  runTool,
  systemTool,
  toolFailure,
  virtualAccountSid,
  type RunTool,
  type Service,
  type ToolResult,
} from './data-folder.ts';

export const FILE = 'tasks.ts';

/** The task folder `/create` makes for the task, under the root folder. */
export const TASK_FOLDER = '\\Rampart';

/** The task's full name: the folder `\Rampart`, the task `Rampart restore`. */
export const TASK_NAME = `${TASK_FOLDER}\\Rampart restore`;

const SYSTEM_SID = 'S-1-5-18';

/** The task's security descriptor: SYSTEM and Administrators full, Rampart read and run. */
export function taskSddl(rampartSid: string): string {
  return `D:P(A;;FA;;;SY)(A;;FA;;;BA)(A;;GRGX;;;${rampartSid})`;
}

/** NT SERVICE\Rampart's SID, computed as Windows does (what `sc.exe showsid Rampart` prints). */
export function rampartSid(): string {
  return virtualAccountSid('Rampart');
}

/** Text for an element's content: `&`, `<` and `>` escaped (quotes are plain text there). */
function escapeXml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export interface TaskOptions {
  appDir: string;
  dataDir: string;
  rampartSid: string;
}

/** The task's XML, as text (written to disk as UTF-16 with a BOM). */
export function taskXml({ appDir, dataDir, rampartSid: sid }: TaskOptions): string {
  const node = win32.join(appDir, 'node', 'node.exe');
  const setup = win32.join(appDir, 'setup');
  const script = win32.join(setup, 'restore.ts');
  const args = `"${script}" apply --data-dir "${dataDir}" --app-dir "${appDir}"`;
  return [
    '<?xml version="1.0" encoding="UTF-16"?>',
    '<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">',
    '  <RegistrationInfo>',
    '    <Author>Rampart Setup</Author>',
    '    <Description>Puts a Rampart backup in place when Rampart asks for it.</Description>',
    `    <URI>${escapeXml(TASK_NAME)}</URI>`,
    `    <SecurityDescriptor>${escapeXml(taskSddl(sid))}</SecurityDescriptor>`,
    '  </RegistrationInfo>',
    '  <Principals>',
    '    <Principal id="Author">',
    `      <UserId>${SYSTEM_SID}</UserId>`,
    '      <RunLevel>HighestAvailable</RunLevel>',
    '    </Principal>',
    '  </Principals>',
    '  <Settings>',
    '    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>',
    '    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>',
    '    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>',
    '    <AllowHardTerminate>true</AllowHardTerminate>',
    '    <StartWhenAvailable>false</StartWhenAvailable>',
    '    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>',
    '    <IdleSettings>',
    '      <StopOnIdleEnd>false</StopOnIdleEnd>',
    '      <RestartOnIdle>false</RestartOnIdle>',
    '    </IdleSettings>',
    '    <AllowStartOnDemand>true</AllowStartOnDemand>',
    '    <Enabled>true</Enabled>',
    '    <Hidden>false</Hidden>',
    '    <RunOnlyIfIdle>false</RunOnlyIfIdle>',
    '    <WakeToRun>false</WakeToRun>',
    '    <ExecutionTimeLimit>PT2H</ExecutionTimeLimit>',
    '    <Priority>7</Priority>',
    '  </Settings>',
    '  <Actions Context="Author">',
    '    <Exec>',
    `      <Command>${escapeXml(node)}</Command>`,
    `      <Arguments>${escapeXml(args)}</Arguments>`,
    `      <WorkingDirectory>${escapeXml(setup)}</WorkingDirectory>`,
    '    </Exec>',
    '  </Actions>',
    '</Task>',
    '',
  ].join('\r\n');
}

/** The XML's bytes: UTF-16 little-endian after its BOM. */
function utf16(text: string): Buffer {
  return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
}

// ---------- what uninstall removes besides the task ----------

/**
 * Deletes the task folder `\Rampart` once it holds nothing: no task (hidden ones counted) and no
 * folder. Prints `deleted`, `kept` (it holds something else) or `absent`.
 */
export const FOLDER_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  '$scheduler = New-Object -ComObject Schedule.Service',
  '$scheduler.Connect()',
  'try {',
  "  $folder = $scheduler.GetFolder('\\Rampart')",
  '} catch {',
  '  $cause = $_.Exception',
  '  while ($null -ne $cause.InnerException) { $cause = $cause.InnerException }',
  "  # ERROR_FILE_NOT_FOUND and ERROR_PATH_NOT_FOUND, as HRESULTs: there's no such folder.",
  "  if ($cause.HResult -eq -2147024894 -or $cause.HResult -eq -2147024893) { 'absent'; exit 0 }",
  '  throw',
  '}',
  "if ($folder.GetTasks(1).Count -gt 0 -or $folder.GetFolders(0).Count -gt 0) { 'kept'; exit 0 }",
  "$scheduler.GetFolder('\\').DeleteFolder('Rampart', 0)",
  "'deleted'",
  '',
].join('\r\n');

/** The key Windows keeps an Application event source in, by its exact name. */
export const EVENT_SOURCES = 'HKLM:\\SYSTEM\\CurrentControlSet\\Services\\EventLog\\Application';

/**
 * For one of Rampart's services, gone: its Application event source, then its account's profile,
 * found by the SID derived from its name. Prints `source removed|absent`, then
 * `profile removed <folder>|absent|loaded`.
 *
 * Windows keeps a service account's profile loaded after the service is gone. The script asks
 * reg.exe to unload that SID's two hives (HKU\<SID> and HKU\<SID>_Classes), by their exact
 * names; Windows refuses while anything still has one open, and then the profile stays loaded
 * and is left as it is.
 */
export function accountScript(service: Service): string {
  if (!(SERVICES as readonly string[]).includes(service)) {
    throw new Error(`${service} is not one of Rampart's services`);
  }
  const sid = virtualAccountSid(service);
  const reg = systemTool('reg.exe');
  if (reg.includes("'")) throw new Error(`${reg} can't be quoted`);
  const lookup = `@(Get-CimInstance -ClassName Win32_UserProfile -Filter "SID = '${sid}'")`;
  return [
    "$ErrorActionPreference = 'Stop'",
    "$ProgressPreference = 'SilentlyContinue'",
    `$source = '${EVENT_SOURCES}\\${service}'`,
    "if (Test-Path -LiteralPath $source) { Remove-Item -LiteralPath $source; 'source removed' } else { 'source absent' }",
    `$found = ${lookup}`,
    'if ($found.Count -gt 0 -and $found[0].Loaded) {',
    // reg.exe's refusal on stderr is an answer, not an error to stop on; it goes to the log.
    "  $ErrorActionPreference = 'Continue'",
    `  foreach ($hive in @('HKU\\${sid}_Classes', 'HKU\\${sid}')) {`,
    `    $said = & '${reg}' unload $hive 2>&1`,
    "    [Console]::Error.WriteLine(('reg unload {0}: exit {1} {2}' -f $hive, $LASTEXITCODE, (@($said) -join ' ')))",
    '  }',
    "  $ErrorActionPreference = 'Stop'",
    `  $found = ${lookup}`,
    '}',
    "if ($found.Count -eq 0) { 'profile absent'; exit 0 }",
    "if ($found[0].Loaded) { 'profile loaded'; exit 0 }",
    '$folder = [string]$found[0].LocalPath',
    'Remove-CimInstance -InputObject $found[0]',
    "'profile removed ' + $folder",
    '',
  ].join('\r\n');
}

/** Windows PowerShell 5.1, from System32. */
function powershell(): string {
  return systemTool('WindowsPowerShell\\v1.0\\powershell.exe');
}

/** Runs `script` in Windows PowerShell, whole, as -EncodedCommand (no file, no quoting). */
function runScript(run: RunTool, script: string): ToolResult {
  return run(powershell(), [
    '-NoProfile',
    '-NonInteractive',
    '-EncodedCommand',
    Buffer.from(script, 'utf16le').toString('base64'),
  ]);
}

/** A script's output lines, trimmed, without blank ones. */
function linesOf(result: ToolResult): string[] {
  return result.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '');
}

/** sc.exe's exit code for a service that doesn't exist. */
const NO_SUCH_SERVICE = 1060;

// ---------- the commands ----------

export interface TasksDeps {
  run: RunTool;
  /** NT SERVICE\Rampart's SID; `rampartSid` when Setup runs it. */
  rampartSid: () => string;
  out: (line: string) => void;
  err: (line: string) => void;
}

const ASK_HELPER = 'ask your IT helper';
const WRONG = `Setup ran this step the wrong way; ${ASK_HELPER}`;
const NOT_SET_UP = `Setup couldn't set up Rampart's restore; run Setup again, or ${ASK_HELPER}`;
const NOT_ALL_REMOVED = `Setup couldn't remove all of Rampart from this computer; ${ASK_HELPER}`;

export const USAGE =
  'usage: node tasks.ts register --data-dir <dir> --app-dir <app> | unregister | forget-accounts';

const COMMANDS = ['register', 'unregister', 'forget-accounts'] as const;

/**
 * Why `dir` can't go into the task's command line: a plain absolute folder on a drive, with no
 * `"` (it would end the quoted argument), no `%` (Task Scheduler expands variables) and no
 * control character.
 */
function folderProblem(flag: string, dir: string): string | null {
  const problem = dataDirProblem(dir);
  if (problem !== null) return `--${flag}: ${problem}`;
  // eslint-disable-next-line no-control-regex -- control characters are what this refuses
  if (/["%\u0000-\u001f\u007f]/.test(dir)) {
    return `--${flag}: ${dir} holds a character a task's command can't carry (" % or a control character)`;
  }
  return null;
}

function register(argv: readonly string[], deps: TasksDeps): void {
  let values;
  try {
    ({ values } = parseArgs({
      args: [...argv],
      strict: true,
      options: { 'data-dir': { type: 'string' }, 'app-dir': { type: 'string' } },
    }));
  } catch {
    throw new StepError(WRONG, [USAGE]);
  }
  const dataDir = values['data-dir'];
  const appDir = values['app-dir'];
  if (dataDir === undefined || appDir === undefined) throw new StepError(WRONG, [USAGE]);
  for (const [flag, dir] of [
    ['data-dir', dataDir],
    ['app-dir', appDir],
  ] as const) {
    const problem = folderProblem(flag, dir);
    if (problem !== null) throw new StepError(WRONG, [problem]);
  }
  const missing = [
    win32.join(appDir, 'node', 'node.exe'),
    win32.join(appDir, 'setup', 'restore.ts'),
  ].filter((path) => !existsSync(path));
  if (missing.length > 0) {
    throw new StepError(
      NOT_SET_UP,
      missing.map((path) => `${path} is missing`),
    );
  }
  const sid = deps.rampartSid();
  if (!/^S-1-5-80(?:-\d+){5}$/.test(sid) || NEVER_GRANTED.has(sid)) {
    throw new StepError(NOT_SET_UP, [`${sid} is not a service account's SID`]);
  }

  const folder = mkdtempSync(join(tmpdir(), 'rampart-setup-task-'));
  try {
    const xml = join(folder, 'rampart-restore.xml');
    writeFileSync(xml, utf16(taskXml({ appDir, dataDir, rampartSid: sid })), { flag: 'wx' });
    const made = deps.run(systemTool('schtasks.exe'), [
      '/create',
      '/tn',
      TASK_NAME,
      '/xml',
      xml,
      '/f',
    ]);
    if (made.status !== 0) {
      throw new StepError(NOT_SET_UP, [`making ${TASK_NAME}: ${toolFailure('schtasks', made)}`]);
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
  deps.out(`rampart-setup ${FILE} register: made the task ${TASK_NAME}`);
}

function unregister(argv: readonly string[], deps: TasksDeps): void {
  if (argv.length > 0) throw new StepError(WRONG, [USAGE]);
  const schtasks = systemTool('schtasks.exe');
  const removed = deps.run(schtasks, ['/delete', '/tn', TASK_NAME, '/f']);
  if (removed.status === 0) {
    deps.out(`rampart-setup ${FILE} unregister: removed the task ${TASK_NAME}`);
  } else {
    // schtasks answers 1 for a task that isn't there, in the PC's language: ask whether it is.
    const found = deps.run(schtasks, ['/query', '/tn', TASK_NAME]);
    if (found.status === 0) {
      throw new StepError(`Setup couldn't remove Rampart's restore; ${ASK_HELPER}`, [
        `deleting ${TASK_NAME}: ${toolFailure('schtasks', removed)}`,
      ]);
    }
    deps.out(`rampart-setup ${FILE} unregister: the task ${TASK_NAME} wasn't there`);
  }
  removeFolder(deps);
}

/** The task folder, once the task has gone: only when nothing else is in it. */
function removeFolder(deps: TasksDeps): void {
  const result = runScript(deps.run, FOLDER_SCRIPT);
  const said = linesOf(result);
  const answer = result.status === 0 && said.length === 1 ? said[0] : undefined;
  if (answer === 'deleted') {
    deps.out(`rampart-setup ${FILE} unregister: removed the task folder ${TASK_FOLDER}`);
  } else if (answer === 'kept') {
    deps.out(
      `rampart-setup ${FILE} unregister: kept the task folder ${TASK_FOLDER}: it holds tasks Setup didn't make`,
    );
  } else if (answer === 'absent') {
    deps.out(`rampart-setup ${FILE} unregister: the task folder ${TASK_FOLDER} wasn't there`);
  } else {
    throw new StepError(NOT_ALL_REMOVED, [
      `deleting the task folder ${TASK_FOLDER}: ${toolFailure('powershell', result)}`,
    ]);
  }
}

/** What forget-accounts found of one account: done, a profile Windows holds, or a problem. */
type Forgotten = 'done' | 'held' | { problem: string };

/**
 * One account's script, run once: its event source and its profile gone, or the profile Windows
 * still holds, said so and left.
 */
function forgetAccount(service: Service, deps: TasksDeps): Forgotten {
  const account = `NT SERVICE\\${service}`;
  const query = deps.run(systemTool('sc.exe'), ['query', service]);
  if (query.status !== NO_SUCH_SERVICE) {
    return {
      problem: `${account}: kept, since the ${service} service is still there (${toolFailure('sc', query)})`,
    };
  }
  const result = runScript(deps.run, accountScript(service));
  const said = linesOf(result);
  const source = /^source (removed|absent)$/.exec(said[0] ?? '')?.[1];
  const profile = /^profile (removed .+|absent|loaded)$/.exec(said[1] ?? '')?.[1];
  if (result.status !== 0 || said.length !== 2 || source === undefined || profile === undefined) {
    return { problem: `${account}: ${toolFailure('powershell', result)}` };
  }
  const prefix = `rampart-setup ${FILE} forget-accounts: ${account}: event source ${source}`;
  if (profile === 'loaded') {
    deps.out(
      `${prefix}; Windows still holds ${account}'s profile (${virtualAccountSid(service)}); it stays, and is Windows' own record of a removed service account`,
    );
    return 'held';
  }
  deps.out(`${prefix}, profile ${profile}`);
  return 'done';
}

function forgetAccounts(argv: readonly string[], deps: TasksDeps): void {
  if (argv.length > 0) throw new StepError(WRONG, [USAGE]);
  const results = SERVICES.map((service) => forgetAccount(service, deps));
  const problems = results.flatMap((each) => (typeof each === 'object' ? [each.problem] : []));
  if (problems.length > 0) throw new StepError(NOT_ALL_REMOVED, problems);
  deps.out(
    results.includes('held')
      ? `rampart-setup ${FILE} forget-accounts: nothing else was left of Rampart's service accounts`
      : `rampart-setup ${FILE} forget-accounts: nothing was left of Rampart's service accounts`,
  );
}

/** Runs one command; the exit code. */
export function runTasks(argv: readonly string[], deps: TasksDeps): Promise<number> {
  const [command = '', ...rest] = argv;
  try {
    if (command === 'register') register(rest, deps);
    else if (command === 'unregister') unregister(rest, deps);
    else if (command === 'forget-accounts') forgetAccounts(rest, deps);
    else throw new StepError(WRONG, [USAGE]);
    return Promise.resolve(0);
  } catch (error) {
    const name = (COMMANDS as readonly string[]).includes(command) ? command : 'command';
    if (error instanceof StepError) {
      deps.err(`rampart-setup ${FILE} ${name}: ${error.message}`);
      for (const detail of error.details) deps.err(`Details: ${detail}`);
    } else {
      deps.err(
        `rampart-setup ${FILE} ${name}: Setup hit a problem it didn't expect; ${ASK_HELPER}`,
      );
      deps.err(`Details: ${error instanceof Error ? `${error.name} ${codeOf(error)}` : 'unknown'}`);
    }
    return Promise.resolve(1);
  }
}

const isMain =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  if (process.platform !== 'win32') {
    process.stderr.write(`rampart-setup ${FILE}: This step runs only on Windows\n`);
    process.exitCode = 1;
  } else {
    void runTasks(process.argv.slice(2), {
      run: runTool,
      rampartSid,
      out: (line) => {
        process.stdout.write(`${line}\n`);
      },
      err: (line) => {
        process.stderr.write(`${line}\n`);
      },
    }).then((code) => {
      process.exitCode = code;
    });
  }
}
