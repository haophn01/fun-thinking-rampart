// What every Setup step in this folder shares (sprint installer, contract "Setup's steps"). Setup
// installs these files to {app}\setup\ and runs each as
//
//   {app}\node\node.exe {app}\setup\<file>.ts <command> --data-dir <dir> …
//
// Exit 0 is done. Exit 1 prints one line on stderr, `rampart-setup <file> <command>: <plain words
// for the shop>`, then `Details: …` lines for the log. Windows tools run from
// %SystemRoot%\System32 by absolute path, and bundled tools from {app}, always with an argument
// array and no shell. Node 24 runs these files directly (type stripping): `node:` imports only.
import { spawnSync } from 'node:child_process';
import { isAbsolute, resolve, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface ToolResult {
  /** The exit code, or null when the program didn't run or was stopped. */
  status: number | null;
  stdout: string;
  stderr: string;
  error?: Error;
}

/** Runs a program by its absolute path with an argument array and no shell, and waits for it. */
export type RunTool = (file: string, args: readonly string[]) => ToolResult;

export interface Io {
  out: (line: string) => void;
  err: (line: string) => void;
}

/** A refusal: `plain` is for the shop, each detail line for the log. */
export class StepError extends Error {
  override name = 'StepError';
  readonly details: readonly string[];

  constructor(plain: string, details: readonly string[] = []) {
    super(plain);
    this.details = details;
  }
}

/** How every tool is started. Never a shell: arguments reach the program as they are. */
export const SPAWN_OPTIONS = {
  shell: false,
  windowsHide: true,
  encoding: 'utf8',
  timeout: 10 * 60_000,
} as const;

/** A Windows path that starts at a drive: `C:\…`. */
export function isWindowsAbsolute(file: string): boolean {
  return /^[A-Za-z]:\\/.test(file) && win32.isAbsolute(file);
}

/**
 * An absolute path on this platform: on Windows, one that starts at a drive (never a bare
 * `\folder`, which means a different folder on each drive).
 */
export function isAbsolutePath(file: string): boolean {
  return process.platform === 'win32' ? isWindowsAbsolute(file) : isAbsolute(file);
}

/** The default RunTool. A file that isn't an absolute path is refused, never searched. */
export function runTool(file: string, args: readonly string[]): ToolResult {
  if (!isAbsolutePath(file)) {
    return {
      status: null,
      stdout: '',
      stderr: '',
      error: new Error(`refused to run ${file}: not an absolute path`),
    };
  }
  const result = spawnSync(file, [...args], SPAWN_OPTIONS);
  const ran: ToolResult = {
    status: result.status,
    stdout: typeof result.stdout === 'string' ? result.stdout : '',
    stderr: typeof result.stderr === 'string' ? result.stderr : '',
  };
  if (result.error !== undefined) ran.error = result.error;
  return ran;
}

/** `%SystemRoot%`, when it is a plain absolute folder; `C:\Windows` otherwise. */
export function systemRoot(env: NodeJS.ProcessEnv = process.env): string {
  const value = env.SystemRoot ?? env.SYSTEMROOT ?? '';
  return isWindowsAbsolute(value) && !/["<>|?*\r\n]/.test(value) ? value : 'C:\\Windows';
}

/** A Windows tool by its absolute path: `%SystemRoot%\System32\<name>`. */
export function systemTool(name: string, env: NodeJS.ProcessEnv = process.env): string {
  return win32.join(systemRoot(env), 'System32', name);
}

/** A tool's result as log lines: its exit code and the last lines it printed. */
export function toolDetails(file: string, result: ToolResult): string[] {
  const lines = [
    result.error === undefined
      ? `${file} exited with ${String(result.status)}`
      : `${file} didn't run: ${result.error.message}`,
  ];
  const printed = `${result.stdout}\n${result.stderr}`
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '');
  for (const line of printed.slice(-6)) lines.push(`${file}: ${line}`);
  return lines;
}

/**
 * The values `reg.exe query <key>` prints, by name: `    <name>    <REG_TYPE>    <data>`. A
 * REG_DWORD's data is its `0x…` text, and an empty REG_SZ is ''.
 */
export function parseRegValues(text: string): Map<string, { type: string; data: string }> {
  const values = new Map<string, { type: string; data: string }>();
  for (const line of text.split(/\r?\n/)) {
    const match = /^ {4}(\S(?:.*?\S)?) {4}(REG_[A-Z_]+)(?: {4}(.*))?$/.exec(line);
    if (match === null) continue;
    values.set((match[1] as string).toLowerCase(), {
      type: match[2] as string,
      data: (match[3] ?? '').trim(),
    });
  }
  return values;
}

/** Text that holds no control character: no newline, tab or NUL can reach a file or a tool. */
export function hasControl(value: string): boolean {
  for (let at = 0; at < value.length; at += 1) {
    const code = value.charCodeAt(at);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/** The plain words every refusal of the command line uses. */
const STARTED_WRONG = 'Setup started this step the wrong way. Run Setup again.';

/** An absolute folder from a flag, resolved. */
export function folderFlag(flags: ReadonlyMap<string, string>, flag: string): string {
  const value = requiredFlag(flags, flag);
  if (!isAbsolute(value) || hasControl(value)) {
    throw new StepError(STARTED_WRONG, [`${flag} must be an absolute folder, not ${value}`]);
  }
  return resolve(value);
}

export function requiredFlag(flags: ReadonlyMap<string, string>, flag: string): string {
  const value = flags.get(flag);
  if (value === undefined) throw new StepError(STARTED_WRONG, [`${flag} is missing`]);
  return value;
}

export interface Command {
  /** The flags it takes, each with one value. */
  flags: readonly string[];
  /** Does the work; the lines it answers go to stdout. */
  run: (flags: ReadonlyMap<string, string>) => Promise<readonly string[]>;
}

/** `<command> --flag value …`, or a usage line naming what is wrong. */
function parse(
  argv: readonly string[],
  commands: Readonly<Record<string, Command>>,
): { name: string; command: Command; flags: Map<string, string> } | string {
  const [name, ...rest] = argv;
  if (name === undefined || !Object.hasOwn(commands, name)) {
    return `the command must be one of ${Object.keys(commands).join(', ')}`;
  }
  const command = commands[name] as Command;
  const flags = new Map<string, string>();
  for (let at = 0; at < rest.length; at += 2) {
    const flag = rest[at] as string;
    const value = rest[at + 1];
    if (!command.flags.includes(flag)) return `${name} takes no ${flag}`;
    if (value === undefined) return `${flag} needs a value`;
    if (flags.has(flag)) return `${flag} is given twice`;
    flags.set(flag, value);
  }
  return { name, command, flags };
}

/** Runs one step's command line; the exit code. */
export async function runStep(
  file: string,
  argv: readonly string[],
  commands: Readonly<Record<string, Command>>,
  io: Io,
): Promise<number> {
  const parsed = parse(argv, commands);
  if (typeof parsed === 'string') {
    io.err(`rampart-setup ${file} ${argv[0] ?? '-'}: ${STARTED_WRONG}`);
    io.err(`Details: ${parsed}`);
    return 1;
  }
  try {
    for (const line of await parsed.command.run(parsed.flags)) io.out(line);
    return 0;
  } catch (error) {
    const plain =
      error instanceof StepError
        ? error.message
        : 'Something went wrong. Run Setup again, and ask your IT helper if it happens again.';
    io.err(`rampart-setup ${file} ${parsed.name}: ${plain}`);
    const details =
      error instanceof StepError
        ? error.details
        : [error instanceof Error ? error.message : String(error)];
    for (const detail of details) io.err(`Details: ${detail}`);
    return 1;
  }
}

/** True when `metaUrl`'s file is the script node was started with. */
export function invokedDirectly(metaUrl: string): boolean {
  const script = process.argv[1];
  return script !== undefined && resolve(script) === fileURLToPath(metaUrl);
}

/** The Io a step started from the command line uses. */
export const consoleIo: Io = {
  out: (line) => {
    process.stdout.write(`${line}\n`);
  },
  err: (line) => {
    process.stderr.write(`${line}\n`);
  },
};

/** Waits `ms`. */
export function sleep(ms: number): Promise<void> {
  return new Promise((done) => {
    setTimeout(done, ms);
  });
}
