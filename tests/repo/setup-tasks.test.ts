// Setup's restore task (installer/setup/tasks.ts): the task XML it registers and the schtasks
// calls it makes. schtasks never runs here: every call goes to a fake that records it (and reads
// the XML file it was given before tasks.ts deletes it), and the SID of NT SERVICE\Rampart comes
// from an injected lookup. Registering the real task as SYSTEM is proven only on CI's windows
// runner (sprint backup-update, N4), never on a developer's machine.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { RunTool, ToolResult } from '../../installer/setup/data-folder.ts';
import { TASK_NAME, rampartSid, runTasks, taskSddl, taskXml } from '../../installer/setup/tasks.ts';

const RAMPART_SID = 'S-1-5-80-1434577199-3492376752-224043170-21764410-2736751054';
const STAND_IN_SID = 'S-1-5-80-1-2-3-4-5';
const systemRoot = process.env.SystemRoot ?? 'C:\\Windows';
const SCHTASKS = win32.join(systemRoot, 'System32', 'schtasks.exe');

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

function tempDir(label: string): string {
  const dir = mkdtempSync(join(tmpdir(), `rampart-r1-${label}-`));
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

/** A schtasks that answers `answer` for each call and records it. */
function fakeSchtasks(answer: (args: readonly string[]) => ToolResult) {
  const calls: Call[] = [];
  const run: RunTool = (file, args) => {
    const at = args.indexOf('/xml');
    const path = at === -1 ? undefined : args[at + 1];
    calls.push({ file, args: [...args], xml: path === undefined ? null : readFileSync(path) });
    return answer(args);
  };
  return { calls, run };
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

    // unregister deletes it by name; a task that isn't there is fine.
    const removed = fakeSchtasks(() => ok());
    expect(
      await runTasks(['unregister'], { run: removed.run, rampartSid: () => RAMPART_SID, ...io() }),
    ).toBe(0);
    expect(removed.calls.map(({ file, args }) => [file, ...args])).toEqual([
      [SCHTASKS, '/delete', '/tn', TASK_NAME, '/f'],
    ]);
    const gone = fakeSchtasks(missing);
    const goneIo = io();
    expect(
      await runTasks(['unregister'], { run: gone.run, rampartSid: () => RAMPART_SID, ...goneIo }),
    ).toBe(0);
    expect(gone.calls.map(({ args }) => args[0])).toEqual(['/delete', '/query']);
    expect(goneIo.lines.join('\n')).toMatch(/wasn't there/);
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
