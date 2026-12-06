// Setup's restore task (installer/setup/tasks.ts): the task XML it registers and the schtasks
// calls it makes. schtasks never runs here: every call goes to a fake that records it (and reads
// the XML file it was given before tasks.ts deletes it), and the SID of NT SERVICE\Rampart comes
// from an injected lookup. Registering the real task as SYSTEM is proven only on CI's windows
// runner (sprint backup-update, N4), never on a developer's machine.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, win32 } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { bannedWordsIn } from '../../apps/api/src/contract/ops.ts';
import {
  SERVICES,
  virtualAccountSid,
  type RunTool,
  type ToolResult,
} from '../../installer/setup/data-folder.ts';
import {
  FOLDER_SCRIPT,
  TASK_FOLDER,
  TASK_NAME,
  accountScript,
  rampartSid,
  runTasks,
  taskSddl,
  taskXml,
  type TasksDeps,
} from '../../installer/setup/tasks.ts';
import { suiteTempDir } from './helpers/temp-dir.ts';

const newTempDir = suiteTempDir();

const RAMPART_SID = 'S-1-5-80-1434577199-3492376752-224043170-21764410-2736751054';
const STAND_IN_SID = 'S-1-5-80-1-2-3-4-5';
const systemRoot = process.env.SystemRoot ?? 'C:\\Windows';
const SCHTASKS = win32.join(systemRoot, 'System32', 'schtasks.exe');
const POWERSHELL = win32.join(
  systemRoot,
  'System32',
  'WindowsPowerShell',
  'v1.0',
  'powershell.exe',
);
const SC = win32.join(systemRoot, 'System32', 'sc.exe');

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

function tempDir(label: string): string {
  const dir = newTempDir(`r1-${label}`);
  cleanups.push(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

/** A program folder with the two files the task runs. */
function appFolder(): string {
  const app = tempDir('app');
  mkdirSync(join(app, 'node'), { recursive: true });
  mkdirSync(join(app, 'setup'), { recursive: true });
  writeFileSync(join(app, 'node', 'node.exe'), '');
  writeFileSync(join(app, 'setup', 'restore.ts'), '');
  return app;
}

interface Call {
  file: string;
  args: readonly string[];
  /** The XML file's bytes, read while the call ran. */
  xml: Buffer | null;
}

/**
 * The tools tasks.ts runs (schtasks, and PowerShell for the task folder), each answering
 * `answer` and recorded. PowerShell gets the folder's own answer, `deleted`, unless `answer`
 * gives one for it.
 */
function fakeSchtasks(answer: (args: readonly string[], file: string) => ToolResult | undefined) {
  const calls: Call[] = [];
  const run: RunTool = (file, args) => {
    const at = args.indexOf('/xml');
    const path = at === -1 ? undefined : args[at + 1];
    calls.push({ file, args: [...args], xml: path === undefined ? null : readFileSync(path) });
    return answer(args, file) ?? (file === POWERSHELL ? ok('deleted\r\n') : ok());
  };
  return { calls, run };
}

/** The script a PowerShell call ran, from its -EncodedCommand. */
function scriptOf(args: readonly string[]): string {
  expect(args.slice(0, 3)).toEqual(['-NoProfile', '-NonInteractive', '-EncodedCommand']);
  expect(args).toHaveLength(4);
  return Buffer.from(args[3] ?? '', 'base64').toString('utf16le');
}

const ok = (stdout = ''): ToolResult => ({ status: 0, stdout, stderr: '' });
const missing = (): ToolResult => ({
  status: 1,
  stdout: '',
  stderr: 'ERROR: The system cannot find the file specified.\r\n',
});

function io() {
  const lines: string[] = [];
  return {
    lines,
    out: (line: string) => lines.push(line),
    err: (line: string) => lines.push(line),
  };
}

/** One element's text in the XML, by its tag (the task XML nests none of these twice). */
function element(xml: string, tag: string): string | null {
  return new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(xml)?.[1] ?? null;
}

describe.runIf(process.platform === 'win32')('tasks.ts', () => {
  it('the restore task runs one fixed command as SYSTEM and only Rampart may start it', async () => {
    const app = appFolder();
    const dataDir = tempDir('data');
    const schtasks = fakeSchtasks(() =>
      ok('SUCCESS: The scheduled task "Rampart restore" has successfully been created.'),
    );
    const out = io();
    const code = await runTasks(['register', '--data-dir', dataDir, '--app-dir', app], {
      run: schtasks.run,
      rampartSid: () => STAND_IN_SID,
      ...out,
    });
    expect(code, out.lines.join('\n')).toBe(0);

    // One call: System32's schtasks by its absolute path, creating from the XML, replacing any.
    expect(schtasks.calls).toHaveLength(1);
    const [create] = schtasks.calls;
    expect(create?.file).toBe(SCHTASKS);
    const args = create?.args ?? [];
    expect(args[0]).toBe('/create');
    expect(args.slice(1, 3)).toEqual(['/tn', TASK_NAME]);
    expect(TASK_NAME).toBe('\\Rampart\\Rampart restore');
    expect(args[3]).toBe('/xml');
    expect(win32.isAbsolute(args[4] ?? '')).toBe(true);
    expect(args.slice(5)).toEqual(['/f']);
    // The XML file was a temporary one, gone once the task was made.
    expect(existsSync(args[4] ?? '')).toBe(false);

    // UTF-16 little-endian with its BOM, saying so in its declaration.
    const bytes = create?.xml ?? Buffer.alloc(0);
    expect([...bytes.subarray(0, 2)]).toEqual([0xff, 0xfe]);
    const xml = bytes.subarray(2).toString('utf16le');
    expect(xml).toMatch(/^<\?xml version="1\.0" encoding="UTF-16"\?>/);
    expect(xml).toBe(taskXml({ appDir: app, dataDir, rampartSid: STAND_IN_SID }));

    // SYSTEM, at the highest level, and no trigger: it runs only when started.
    expect(element(xml, 'UserId')).toBe('S-1-5-18');
    expect(element(xml, 'RunLevel')).toBe('HighestAvailable');
    expect(xml).not.toMatch(/<Triggers>|Trigger>/);
    expect(xml).not.toMatch(/<(LogonTrigger|BootTrigger|TimeTrigger|CalendarTrigger)/);
    expect(element(xml, 'URI')).toBe(TASK_NAME);

    // One action: the bundled node on restore.ts, by absolute paths, with the fixed flags.
    expect(xml.match(/<Exec>/g)).toHaveLength(1);
    expect(xml).not.toMatch(/<(ComHandler|SendEmail|ShowMessage)>/);
    expect(element(xml, 'Command')).toBe(win32.join(app, 'node', 'node.exe'));
    expect(element(xml, 'Arguments')).toBe(
      `"${win32.join(app, 'setup', 'restore.ts')}" apply --data-dir "${dataDir}" --app-dir "${app}"`,
    );
    expect(element(xml, 'WorkingDirectory')).toBe(win32.join(app, 'setup'));

    // At most 2 h, and a second start while it runs is ignored.
    expect(element(xml, 'ExecutionTimeLimit')).toBe('PT2H');
    expect(element(xml, 'MultipleInstancesPolicy')).toBe('IgnoreNew');
    expect(element(xml, 'AllowStartOnDemand')).toBe('true');
    expect(element(xml, 'Enabled')).toBe('true');

    // Only SYSTEM and Administrators may change it; Rampart's account may read and start it.
    expect(element(xml, 'SecurityDescriptor')).toBe(
      `D:P(A;;FA;;;SY)(A;;FA;;;BA)(A;;GRGX;;;${STAND_IN_SID})`,
    );
    expect(taskSddl(STAND_IN_SID)).toBe(`D:P(A;;FA;;;SY)(A;;FA;;;BA)(A;;GRGX;;;${STAND_IN_SID})`);
    // The lookup Setup uses gives NT SERVICE\Rampart's own SID (what `sc.exe showsid` prints).
    expect(rampartSid()).toBe(RAMPART_SID);

    // unregister deletes it by name, then its folder; a task that isn't there is fine.
    const removed = fakeSchtasks(() => undefined);
    expect(
      await runTasks(['unregister'], { run: removed.run, rampartSid: () => RAMPART_SID, ...io() }),
    ).toBe(0);
    expect(removed.calls.map(({ file, args }) => [file, ...args]).slice(0, 1)).toEqual([
      [SCHTASKS, '/delete', '/tn', TASK_NAME, '/f'],
    ]);
    expect(removed.calls.map(({ file }) => file)).toEqual([SCHTASKS, POWERSHELL]);
    const gone = fakeSchtasks((args, file) => (file === SCHTASKS ? missing() : undefined));
    const goneIo = io();
    expect(
      await runTasks(['unregister'], { run: gone.run, rampartSid: () => RAMPART_SID, ...goneIo }),
    ).toBe(0);
    expect(gone.calls.filter(({ file }) => file === SCHTASKS).map(({ args }) => args[0])).toEqual([
      '/delete',
      '/query',
    ]);
    expect(goneIo.lines.join('\n')).toMatch(/wasn't there/);
  });

  it('unregister removes the task folder too, only when nothing else is in it', async () => {
    const attempt = async (folder: ToolResult, task: ToolResult = ok(), query = missing()) => {
      const tools = fakeSchtasks((args, file) =>
        file === POWERSHELL ? folder : args[0] === '/delete' ? task : query,
      );
      const out = io();
      const code = await runTasks(['unregister'], {
        run: tools.run,
        rampartSid: () => RAMPART_SID,
        ...out,
      });
      return { code, calls: tools.calls, text: out.lines.join('\n') };
    };

    // The task goes first, then its folder, by its one exact name, from System32's PowerShell.
    const done = await attempt(ok('deleted\r\n'));
    expect(done.code, done.text).toBe(0);
    expect(done.calls.map(({ file }) => file)).toEqual([SCHTASKS, POWERSHELL]);
    expect(TASK_FOLDER).toBe('\\Rampart');
    expect(TASK_NAME.startsWith(`${TASK_FOLDER}\\`)).toBe(true);
    const script = scriptOf(done.calls[1]?.args ?? []);
    expect(script).toBe(FOLDER_SCRIPT);
    // It reads the folder by its exact path, deletes it from the root folder by its exact name,
    // and only once it holds no task (hidden ones too) and no folder.
    expect(script).toContain("$scheduler.GetFolder('\\Rampart')");
    expect(script).toContain("$scheduler.GetFolder('\\').DeleteFolder('Rampart', 0)");
    expect(script.match(/DeleteFolder\(/g)).toHaveLength(1);
    expect(script).toMatch(
      /if \(\$folder\.GetTasks\(1\)\.Count -gt 0 -or \$folder\.GetFolders\(0\)\.Count -gt 0\) \{ 'kept'; exit 0 \}[^]*DeleteFolder/,
    );
    expect(script).not.toMatch(/[*?]|-like|-match|Remove-Item|DeleteTask|RegisterTask/i);
    expect(done.text).toMatch(/removed the task folder \\Rampart/);

    // A folder with someone else's task in it stays, and that is no failure.
    const kept = await attempt(ok('kept\r\n'));
    expect(kept.code, kept.text).toBe(0);
    expect(kept.text).toMatch(/kept the task folder \\Rampart/);
    // No folder (an earlier uninstall's, or a PC Rampart never set it up on) is done.
    const absent = await attempt(ok('absent\r\n'));
    expect(absent.code, absent.text).toBe(0);
    expect(absent.text).toMatch(/task folder \\Rampart wasn't there/);
    // A task that wasn't there still has its folder removed: an older uninstall left it.
    const noTask = await attempt(ok('deleted\r\n'), missing());
    expect(noTask.code, noTask.text).toBe(0);
    expect(noTask.calls.map(({ file }) => file)).toEqual([SCHTASKS, SCHTASKS, POWERSHELL]);

    // PowerShell failing, or answering anything else, is a failure in plain words.
    for (const answer of [
      { status: 1, stdout: '', stderr: 'Access is denied.' },
      ok(''),
      ok('removed?\r\n'),
      { status: null, stdout: '', stderr: '', error: new Error('spawnSync ETIMEDOUT') },
    ]) {
      const failed = await attempt(answer);
      expect(failed.code, JSON.stringify(answer)).toBe(1);
      expect(failed.text).toMatch(
        /^rampart-setup tasks\.ts unregister: Setup couldn't remove all/m,
      );
      expect(failed.text).toMatch(/Details: /);
    }

    // A task that stays is never followed by its folder.
    const stuck = await attempt(
      ok('deleted\r\n'),
      { status: 1, stdout: '', stderr: 'ERROR: Access is denied.' },
      ok(),
    );
    expect(stuck.code).toBe(1);
    expect(stuck.calls.map(({ file }) => file)).not.toContain(POWERSHELL);
  });

  it('forget-accounts removes what Windows kept for each service account, by its SID alone', async () => {
    /** The tools forget-accounts runs, answering by program; every call recorded. */
    const attempt = async (
      answer: (file: string, args: readonly string[], script: string) => ToolResult | undefined,
      argv: string[] = ['forget-accounts'],
    ) => {
      const calls: { file: string; args: readonly string[]; script: string }[] = [];
      const out = io();
      const deps: TasksDeps = {
        run: (file, args) => {
          const script = file === POWERSHELL ? scriptOf(args) : '';
          calls.push({ file, args: [...args], script });
          return (
            answer(file, args, script) ??
            (file === SC
              ? { status: 1060, stdout: '', stderr: 'The specified service does not exist.' }
              : ok('source removed\r\nprofile removed C:\\Windows\\ServiceProfiles\\X\r\n'))
          );
        },
        rampartSid: () => RAMPART_SID,
        ...out,
      };
      const code = await runTasks(argv, deps);
      return { code, calls, text: out.lines.join('\n') };
    };

    // Each of the three accounts: its service is gone, then one script, for its own SID and its
    // own event source, each by its exact name.
    const done = await attempt(() => undefined);
    expect(done.code, done.text).toBe(0);
    expect(done.calls.map(({ file, args }) => [file, ...(file === SC ? args : [])])).toEqual(
      SERVICES.flatMap((id) => [[SC, 'query', id], [POWERSHELL]]),
    );
    const scripts = done.calls
      .filter(({ file }) => file === POWERSHELL)
      .map(({ script }) => script);
    for (const [index, id] of SERVICES.entries()) {
      const script = scripts[index] ?? '';
      const sid = virtualAccountSid(id);
      expect(script).toBe(accountScript(id));
      // The profile Windows made, found by its SID alone, with an equals: never a pattern.
      expect(script).toContain(
        `Get-CimInstance -ClassName Win32_UserProfile -Filter "SID = '${sid}'"`,
      );
      expect(new Set(script.match(/S-1-5-80(?:-\d+){5}/g))).toEqual(new Set([sid]));
      // Windows keeps a removed service's profile loaded: the script asks System32's reg.exe to
      // let go of that SID's two hives, by their exact names, which Windows refuses while
      // anything has them open, then looks again.
      const reg = win32.join(systemRoot, 'System32', 'reg.exe');
      expect(script).toContain(
        [
          'if ($found.Count -gt 0 -and $found[0].Loaded) {',
          "  $ErrorActionPreference = 'Continue'",
          `  foreach ($hive in @('HKU\\${sid}_Classes', 'HKU\\${sid}')) {`,
          `    $said = & '${reg}' unload $hive 2>&1`,
        ].join('\r\n'),
      );
      expect(script).toContain(
        `  $ErrorActionPreference = 'Stop'\r\n  $found = @(Get-CimInstance -ClassName Win32_UserProfile -Filter "SID = '${sid}'")\r\n}`,
      );
      expect(script.match(/ unload \$/g)).toHaveLength(1);
      expect(script.match(/HKU\\/g)).toHaveLength(2);
      // The event source, by its exact key, never with what is under it.
      expect(script).toContain(
        `$source = 'HKLM:\\SYSTEM\\CurrentControlSet\\Services\\EventLog\\Application\\${id}'`,
      );
      expect(script).toContain('Remove-Item -LiteralPath $source');
      expect(script).not.toMatch(/[*?%]|-Recurse|-Force|-like|-match|LIKE|DelTree|rmdir/i);
      // A loaded profile is never removed: the script says so and stops first.
      expect(script).toMatch(
        /if \(\$found\[0\]\.Loaded\) \{ 'profile loaded'; exit 0 \}[^]*Remove-CimInstance -InputObject \$found\[0\]/,
      );
    }
    expect(done.text).toMatch(/NT SERVICE\\RampartCaddy/);
    expect(done.text).toMatch(/nothing was left of Rampart's service accounts$/);

    // A service that is still there keeps everything of its account; the others go on.
    const still = await attempt((file, args) =>
      file === SC && args[1] === 'RampartPostgres'
        ? ok('SERVICE_NAME: RampartPostgres\r\n        STATE              : 4  RUNNING\r\n')
        : undefined,
    );
    expect(still.code).toBe(1);
    expect(still.calls.filter(({ file }) => file === POWERSHELL)).toHaveLength(2);
    expect(
      still.calls.some(({ script }) => script.includes(virtualAccountSid('RampartPostgres'))),
    ).toBe(false);
    expect(still.text).toMatch(
      /^rampart-setup tasks\.ts forget-accounts: Setup couldn't remove all/m,
    );
    expect(still.text).toMatch(/Details: .*RampartPostgres/);
    // sc failing any other way is no proof the service is gone: its account is left alone too.
    const unsure = await attempt((file) =>
      file === SC ? { status: 5, stdout: '', stderr: 'Access is denied.' } : undefined,
    );
    expect(unsure.code).toBe(1);
    expect(unsure.calls.filter(({ file }) => file === POWERSHELL)).toEqual([]);

    // A profile Windows still holds is tried once, unloaded and looked up again by the script
    // itself, then left: one line names the account and its SID, and that is no failure.
    const caddy = virtualAccountSid('RampartCaddy');
    const held = await attempt((file, _args, script) =>
      file === POWERSHELL && script.includes(caddy)
        ? { status: 0, stdout: 'source removed\r\nprofile loaded\r\n', stderr: 'reg unload: 1' }
        : undefined,
    );
    expect(held.code, held.text).toBe(0);
    expect(held.calls.filter(({ script }) => script.includes(caddy))).toHaveLength(1);
    expect(held.text.split('\n').filter((line) => line.includes('Windows still holds'))).toEqual([
      `rampart-setup tasks.ts forget-accounts: NT SERVICE\\RampartCaddy: event source removed; Windows still holds NT SERVICE\\RampartCaddy's profile (${caddy}); it stays, and is Windows' own record of a removed service account`,
    ]);
    expect(held.text).toMatch(/NT SERVICE\\Rampart: event source removed, profile removed/);
    expect(held.text).toMatch(/nothing else was left of Rampart's service accounts$/);
    expect(held.text).not.toMatch(/nothing was left/);
    // All three held: still no failure, three lines; held beside a real failure: still a failure.
    const allHeld = await attempt((file) =>
      file === POWERSHELL ? ok('source absent\r\nprofile loaded\r\n') : undefined,
    );
    expect(allHeld.code, allHeld.text).toBe(0);
    expect(allHeld.text.match(/Windows still holds/g)).toHaveLength(3);
    const heldAndStill = await attempt((file, args, script) => {
      if (file === SC && args[1] === 'RampartPostgres') return ok('STATE : 4  RUNNING\r\n');
      return file === POWERSHELL && script.includes(caddy)
        ? ok('source absent\r\nprofile loaded\r\n')
        : undefined;
    });
    expect(heldAndStill.code).toBe(1);
    expect(heldAndStill.text).toMatch(/Windows still holds NT SERVICE\\RampartCaddy's profile/);
    expect(heldAndStill.text).toMatch(/Details: .*RampartPostgres/);

    // Nothing to remove is done; PowerShell failing or saying something else is a failure.
    const nothing = await attempt((file) =>
      file === POWERSHELL ? ok('source absent\r\nprofile absent\r\n') : undefined,
    );
    expect(nothing.code, nothing.text).toBe(0);
    expect(nothing.text).toMatch(/nothing was left/);
    for (const answer of [
      { status: 1, stdout: 'source removed\r\n', stderr: 'Remove-CimInstance: Access denied' },
      ok('source removed\r\n'),
      ok('profile removed C:\\x\r\n'),
    ]) {
      const failed = await attempt((file) => (file === POWERSHELL ? answer : undefined));
      expect(failed.code, JSON.stringify(answer)).toBe(1);
    }
    // It takes no arguments.
    const extra = await attempt(() => undefined, ['forget-accounts', '--data-dir', 'C:\\x']);
    expect(extra.code).toBe(1);
    expect(extra.calls).toEqual([]);

    // The words the shop sees are plain.
    const words = /^rampart-setup tasks\.ts forget-accounts: (Setup .*)$/m.exec(still.text)?.[1];
    expect(words).toMatch(/^Setup couldn't remove all of Rampart/);
    expect(bannedWordsIn(words ?? '')).toEqual([]);
    // Only Rampart's own three accounts have a script at all.
    expect(() => accountScript('Rampart2' as never)).toThrow();
  });

  it('a task that stays after unregister, or a refused create, fails in plain words', async () => {
    // delete fails and the task is still there: exit 1.
    const stuck = fakeSchtasks((args) =>
      args[0] === '/delete' ? { status: 1, stdout: '', stderr: 'ERROR: Access is denied.' } : ok(),
    );
    const stuckIo = io();
    expect(
      await runTasks(['unregister'], { run: stuck.run, rampartSid: () => RAMPART_SID, ...stuckIo }),
    ).toBe(1);
    expect(stuckIo.lines[0]).toMatch(/^rampart-setup tasks\.ts unregister: /);
    expect(stuckIo.lines.some((line) => line.startsWith('Details: '))).toBe(true);

    // schtasks refuses the XML: exit 1, and the temporary file is still removed.
    const app = appFolder();
    const dataDir = tempDir('data');
    const refused = fakeSchtasks(() => ({ status: 1, stdout: '', stderr: 'ERROR: bad XML' }));
    const refusedIo = io();
    expect(
      await runTasks(['register', '--data-dir', dataDir, '--app-dir', app], {
        run: refused.run,
        rampartSid: () => RAMPART_SID,
        ...refusedIo,
      }),
    ).toBe(1);
    expect(refusedIo.lines[0]).toMatch(/^rampart-setup tasks\.ts register: /);
    expect(existsSync(refused.calls[0]?.args[4] ?? '')).toBe(false);
  });

  it('register refuses folders a task command could misread, and a missing restore step', async () => {
    const app = appFolder();
    const dataDir = tempDir('data');
    const attempt = async (argv: string[], sid = RAMPART_SID) => {
      const schtasks = fakeSchtasks(() => ok());
      const out = io();
      const code = await runTasks(argv, { run: schtasks.run, rampartSid: () => sid, ...out });
      return { code, calls: schtasks.calls.length, lines: out.lines };
    };
    for (const argv of [
      ['register', '--data-dir', 'data', '--app-dir', app],
      ['register', '--data-dir', dataDir, '--app-dir', `${app}\\..\\x`],
      ['register', '--data-dir', `${dataDir}%TEMP%`, '--app-dir', app],
      ['register', '--data-dir', `${dataDir}"x`, '--app-dir', app],
      ['register', '--data-dir', dataDir],
      ['register', '--data-dir', dataDir, '--app-dir', app, '--extra', 'x'],
      ['nothing'],
    ]) {
      const result = await attempt(argv);
      expect(result.code, argv.join(' ')).toBe(1);
      expect(result.calls, argv.join(' ')).toBe(0);
    }
    // A program folder without restore.ts would register a task that runs nothing.
    rmSync(join(app, 'setup', 'restore.ts'));
    const noStep = await attempt(['register', '--data-dir', dataDir, '--app-dir', app]);
    expect(noStep.code).toBe(1);
    expect(noStep.calls).toBe(0);
    // A SID lookup that gives something else than a service SID.
    writeFileSync(join(app, 'setup', 'restore.ts'), '');
    const badSid = await attempt(['register', '--data-dir', dataDir, '--app-dir', app], 'S-1-1-0');
    expect(badSid.code).toBe(1);
    expect(badSid.calls).toBe(0);
    // And the same folders, given rightly, register.
    const good = await attempt(['register', '--data-dir', dataDir, '--app-dir', app]);
    expect(good.code, good.lines.join('\n')).toBe(0);
    expect(good.calls).toBe(1);
  });
});
