// Setup's restore task (sprint backup-update, contract "The staged restore and the restore task"):
//
//   node tasks.ts register --data-dir <dir> --app-dir <app>
//   node tasks.ts unregister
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
// `unregister` deletes it; a task that isn't there is fine.
//
// schtasks.exe runs from System32 by absolute path, with an argument array and no shell. Node 24
// runs this file directly (type stripping): `node:` imports only. Exit 0 is done; exit 1 prints
// `rampart-setup tasks.ts <command>: <plain words>` on stderr, then `Details:` lines.
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  NEVER_GRANTED,
  StepError,
  codeOf,
  dataDirProblem,
  runTool,
  systemTool,
  toolFailure,
  virtualAccountSid,
  type RunTool,
} from './data-folder.ts';

export const FILE = 'tasks.ts';

/** The task's full name: the folder `\Rampart`, the task `Rampart restore`. */
export const TASK_NAME = '\\Rampart\\Rampart restore';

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

export const USAGE = 'usage: node tasks.ts register --data-dir <dir> --app-dir <app> | unregister';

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
    return;
  }
  // schtasks answers 1 for a task that isn't there, in the PC's language: ask whether it is.
  const found = deps.run(schtasks, ['/query', '/tn', TASK_NAME]);
  if (found.status === 0) {
    throw new StepError(`Setup couldn't remove Rampart's restore; ${ASK_HELPER}`, [
      `deleting ${TASK_NAME}: ${toolFailure('schtasks', removed)}`,
    ]);
  }
  deps.out(`rampart-setup ${FILE} unregister: the task ${TASK_NAME} wasn't there`);
}

/** Runs one command; the exit code. */
export function runTasks(argv: readonly string[], deps: TasksDeps): Promise<number> {
  const [command = '', ...rest] = argv;
  try {
    if (command === 'register') register(rest, deps);
    else if (command === 'unregister') unregister(rest, deps);
    else throw new StepError(WRONG, [USAGE]);
    return Promise.resolve(0);
  } catch (error) {
    const name = command === 'register' || command === 'unregister' ? command : 'command';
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
