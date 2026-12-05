// The move runbook's PowerShell blocks (docs/runbook-move-to-installer.md), as the human pastes
// them, and the one Windows PowerShell 5.1 window the move rehearsal pastes them into
// (tests/repo/installer-move.test.ts, sprint beta-on-my-pc, contract "The move rehearsal").
//
// Parsing is pure and runs anywhere. The window only ever runs on a CI windows runner: the test
// that opens one refuses everywhere else before it gets here.
import { spawn, type ChildProcess } from 'node:child_process';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const RUNBOOK = 'docs/runbook-move-to-installer.md';

/** The placeholders the human sets once at the top of every window. */
export const PLACEHOLDERS = ['$Repo', '$Install', '$Move', '$App'] as const;
export type Placeholder = (typeof PLACEHOLDERS)[number];

export interface Block {
  /** `<file>:<line>` of its opening fence. */
  at: string;
  /** The `## ` heading it sits under; '' before the first one. */
  section: string;
  /** The text between its fences, without them. */
  code: string;
}

/** Every ```powershell block of `text` (LF line ends), in order, with the heading it sits under. */
export function powershellBlocks(text: string, file = RUNBOOK): Block[] {
  const blocks: Block[] = [];
  const lines = text.split('\n');
  let section = '';
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    const heading = /^## (.+)$/.exec(line);
    if (heading) section = heading[1] ?? '';
    if (line.trim() !== '```powershell') continue;
    const end = lines.findIndex((each, j) => j > i && each.trim() === '```');
    if (end === -1) throw new Error(`${file}:${String(i + 1)}: an unclosed block`);
    blocks.push({
      at: `${file}:${String(i + 1)}`,
      section,
      code: lines.slice(i + 1, end).join('\n'),
    });
    i = end;
  }
  return blocks;
}

/** A block of the runbook the rehearsal runs, or skips with its reason. */
export interface PlannedBlock {
  id: string;
  section: string;
  /** Text only this block of its section holds. */
  holds: string;
  /** Why the rehearsal doesn't run it; undefined when it runs. */
  skip?: string;
}

/** Each planned block matched to the one runbook block it names, in the runbook's order. */
export function matchPlan(
  blocks: readonly Block[],
  plan: readonly PlannedBlock[],
): { block: Block; planned: PlannedBlock }[] {
  const matched: { block: Block; planned: PlannedBlock }[] = [];
  const problems: string[] = [];
  for (const block of blocks) {
    const found = plan.filter(
      (planned) => planned.section === block.section && block.code.includes(planned.holds),
    );
    if (found.length !== 1) {
      problems.push(
        `${block.at} (${block.section || 'the top'}) is named by ${String(found.length)} planned blocks: ${found.map((each) => each.id).join(', ')}`,
      );
      continue;
    }
    matched.push({ block, planned: found[0] as PlannedBlock });
  }
  for (const planned of plan) {
    const count = matched.filter((each) => each.planned === planned).length;
    if (count !== 1) problems.push(`${planned.id} names ${String(count)} blocks`);
  }
  if (problems.length > 0) throw new Error(problems.join('\n'));
  return matched;
}

/**
 * `code` as the rehearsal runs it: the runbook's own text, with each placeholder line's
 * `'<...>'` set to its folder and nothing else changed. A folder holding a quote is refused: it
 * would change the line's meaning.
 */
export function withPlaceholders(code: string, folders: Record<Placeholder, string>): string {
  return code
    .split('\n')
    .map((line) => {
      for (const name of PLACEHOLDERS) {
        const prefix = `${name} = '<`;
        if (!line.startsWith(prefix) || !line.endsWith(">'")) continue;
        const folder = folders[name];
        if (folder === '' || /['\r\n]/.test(folder)) {
          throw new Error(`${name} can't be set to ${JSON.stringify(folder)}`);
        }
        return `${name} = '${folder}'`;
      }
      return line;
    })
    .join('\n');
}

// ---------------------------------------------------------------------------------------------
// One Windows PowerShell 5.1 window, as the human's: each block runs in it in turn, with what the
// blocks before it set (variables, the env file's settings, the folder it is in).

/** What a block printed: its output lines, and the errors PowerShell recorded while it ran. */
export interface Printed {
  lines: string[];
  errors: string[];
  /** What went to stderr while it ran (a program's own error lines). */
  stderr: string;
}

const DONE = '<<<rehearsal-block-done>>>';

/**
 * The window's own loop: it reads a block's file name, runs the block in the window's own scope
 * (dot-sourced, so what it sets stays for the next one), prints what it printed, then the errors
 * it recorded (a block that throws stops there, as in the human's window, and its error is
 * recorded too), then DONE. Its variable names are its own, so no block's can clash with them.
 */
const WINDOW_LOOP = [
  'while ($true) {',
  '  $RehearsalBlockFile = [Console]::In.ReadLine()',
  '  if ([string]::IsNullOrEmpty($RehearsalBlockFile)) { break }',
  '  $global:Error.Clear()',
  '  try { . ([ScriptBlock]::Create([IO.File]::ReadAllText($RehearsalBlockFile))) | Out-String -Stream -Width 400 | ForEach-Object { [Console]::Out.WriteLine($_) } } catch { }',
  "  foreach ($RehearsalError in @($global:Error)) { [Console]::Out.WriteLine('ERROR: ' + $RehearsalError) }",
  `  [Console]::Out.WriteLine('${DONE}')`,
  '  [Console]::Out.Flush()',
  '}',
].join('\n');

export interface WindowOptions {
  /** Where the window starts, as a new window would. */
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** A folder for the blocks' files and the window's log. */
  workDir: string;
  /** The log every block and what it printed go to. */
  log: string;
}

export interface PowerShellWindow {
  /** Runs one block's text in the window, until it ends or `ms` pass. */
  run(name: string, code: string, ms: number): Promise<Printed>;
  close(): Promise<void>;
}

/** A Windows PowerShell 5.1 window (`powershell.exe`, not as administrator by its own choice). */
export function openWindow(options: WindowOptions): PowerShellWindow {
  mkdirSync(options.workDir, { recursive: true });
  const child: ChildProcess = spawn(
    'powershell.exe',
    ['-NoProfile', '-NoLogo', '-NonInteractive', '-Command', WINDOW_LOOP],
    { cwd: options.cwd, env: options.env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true },
  );
  let out = '';
  let err = '';
  let waiting: (() => void) | null = null;
  let exited = false;
  child.stdout?.setEncoding('utf8');
  child.stderr?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => {
    out += chunk;
    if (out.includes(DONE)) waiting?.();
  });
  child.stderr?.on('data', (chunk: string) => {
    err += chunk;
  });
  child.on('exit', () => {
    exited = true;
    waiting?.();
  });
  let count = 0;
  return {
    async run(name, code, ms) {
      if (exited) throw new Error(`the window closed before ${name}: ${err.slice(-2_000)}`);
      count += 1;
      const file = join(options.workDir, `${String(count).padStart(2, '0')}-${name}.ps1`);
      writeFileSync(file, code, 'utf8');
      out = '';
      err = '';
      const ended = new Promise<void>((done) => {
        waiting = done;
      });
      child.stdin?.write(`${file}\n`);
      let timer: NodeJS.Timeout | undefined;
      const timedOut = new Promise<'timeout'>((done) => {
        timer = setTimeout(() => {
          done('timeout');
        }, ms);
      });
      const how = await Promise.race([ended, timedOut]);
      clearTimeout(timer);
      waiting = null;
      if (how === 'timeout') throw new Error(`${name} ran past ${String(ms)} ms:\n${out}\n${err}`);
      if (!out.includes(DONE)) throw new Error(`the window closed during ${name}:\n${out}\n${err}`);
      const printed = out.slice(0, out.indexOf(DONE)).replace(/\r/g, '').split('\n');
      while (printed.length > 0 && printed.at(-1)?.trim() === '') printed.pop();
      const result: Printed = {
        lines: printed.filter((line) => !line.startsWith('ERROR: ')),
        errors: printed.filter((line) => line.startsWith('ERROR: ')).map((line) => line.slice(7)),
        stderr: err,
      };
      appendFileSync(
        options.log,
        [`=== ${name}`, code, '--- printed', ...printed, '--- stderr', err, ''].join('\n'),
      );
      return result;
    },
    async close() {
      if (exited) return;
      const gone = new Promise<void>((done) =>
        child.once('exit', () => {
          done();
        }),
      );
      child.stdin?.end('\n');
      const timer = setTimeout(() => child.kill(), 30_000);
      await gone;
      clearTimeout(timer);
    },
  };
}

/** What a run block must print: an `OK:` line, and no `STOP:` anywhere. */
export function saidOk(printed: Printed): boolean {
  const text = printed.lines.join('\n');
  return printed.lines.some((line) => line.startsWith('OK:')) && !text.includes('STOP:');
}
