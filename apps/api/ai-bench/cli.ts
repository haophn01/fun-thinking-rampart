/**
 * The bench command (sprint ai-bench, H1): `ai-bench run | report | models`. In source
 * `pnpm --filter @rampart/api ai-bench -- <subcommand>`; built, `node dist/ai-bench.js`.
 *
 *   run --out <folder> [--models all|a,b] [--prompts live|all|v1,v2] [--base-url <url>]
 *       [--label <text>] [--timeout-seconds <n>]
 *   report --out <folder> --from <results.json> [--from <results.json>]…
 *   models [--models all|a,b]
 *
 * `--prompts` names the prompt arms (`live`, the default, is today's run); one arm writes
 * `results.json`, several `results-<version>.json` each. `report` and `models` refuse it.
 *
 * Exit codes: 0 every asked draft was drafted or skipped; 1 usage or a refused `--out`; 2 Ollama
 * not running, not local, or a tag missing (before any draft); 3 at least one draft failed (the
 * report is still written). Progress goes to stderr; stdout's last line is JSON
 * `{ out, models, drafted, skipped, failed }`. Nothing here reads a database.
 */
import { readFile } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { DEFAULT_OLLAMA_URL } from '../src/ai/ollama';
import { DEFAULT_TIMEOUT_SECONDS, resolveModels, resolvePrompts } from './candidates';
import { writeReport } from './report';
import { parseBenchRun, runBench, summarize, writerUnder } from './run';
import type { BenchRun } from './types';

export const USAGE =
  'usage: ai-bench.js run --out <folder> [--models all|a,b] [--prompts live|all|v1,v2] ' +
  '[--base-url <url>] [--label <text>] [--timeout-seconds <n>] | ' +
  'report --out <folder> --from <results.json>… | models [--models all|a,b]';

/** The rule `--out` is refused by, named in the message. */
const OUT_RULE = "--out must not be under apps/api/data (the app's own data folder)";

export interface CliIo {
  out(line: string): void;
  err(line: string): void;
  /** What a relative `--out` is resolved against. */
  cwd: string;
  /** Default `process.platform`. */
  platform?: NodeJS.Platform;
  /** This api's data folder; default `apps/api/data` beside this file's folder. */
  apiDataDir?: string;
}

/** The api's data folder: `../data` from `ai-bench/` in source and from `dist/` when built. */
const API_DATA_DIR = fileURLToPath(new URL('../data', import.meta.url));

/** Whether `path` is `folder` or under it, by resolved paths, the case ignored on Windows. */
function isUnder(path: string, folder: string, platform: NodeJS.Platform): boolean {
  const fold = (p: string) => (platform === 'win32' ? resolve(p).toLowerCase() : resolve(p));
  const between = relative(fold(folder), fold(path));
  return between === '' || (!between.startsWith('..') && !isAbsolute(between));
}

/** Whether `path` has the segments `apps/api/data` in a row, the case ignored on Windows. */
function hasDataSegments(path: string, platform: NodeJS.Platform): boolean {
  const parts = resolve(path)
    .split(/[\\/]+/)
    .map((part) => (platform === 'win32' ? part.toLowerCase() : part));
  return parts.some(
    (part, i) => part === 'apps' && parts[i + 1] === 'api' && parts[i + 2] === 'data',
  );
}

/**
 * Why a resolved `--out` is refused, or null: a folder under this api's data folder, or any path
 * with `apps/api/data` in it (another checkout's), so the bench never writes among the app's data.
 */
export function outProblem(
  out: string,
  deps: { apiDataDir: string; platform: NodeJS.Platform },
): string | null {
  if (isUnder(out, deps.apiDataDir, deps.platform) || hasDataSegments(out, deps.platform)) {
    return `${OUT_RULE}: ${resolve(out)}`;
  }
  return null;
}

/** The subcommands' flags; `parseArgs` is strict, so an unknown flag or a stray word throws. */
const OPTIONS = {
  out: { type: 'string' },
  models: { type: 'string' },
  prompts: { type: 'string' },
  'base-url': { type: 'string' },
  label: { type: 'string' },
  'timeout-seconds': { type: 'string' },
  from: { type: 'string', multiple: true },
} as const;

type Values = ReturnType<typeof parseArgs<{ options: typeof OPTIONS }>>['values'];

/** A positive number of seconds, or a problem. */
function timeoutSeconds(value: string | undefined): number | string {
  if (value === undefined) return DEFAULT_TIMEOUT_SECONDS;
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return `--timeout-seconds must be a positive number, not ${JSON.stringify(value)}`;
  }
  return seconds;
}

/** The resolved `--out`, or a problem (missing, or refused). */
function outFolder(values: Values, io: Required<CliIo>): string | { problem: string } {
  if (values.out === undefined || values.out === '') return { problem: '--out is required' };
  const out = resolve(io.cwd, values.out);
  const refused = outProblem(out, { apiDataDir: io.apiDataDir, platform: io.platform });
  return refused === null ? out : { problem: refused };
}

async function runCommand(values: Values, io: Required<CliIo>): Promise<number> {
  const out = outFolder(values, io);
  if (typeof out !== 'string') return usage(io, out.problem);
  const seconds = timeoutSeconds(values['timeout-seconds']);
  if (typeof seconds === 'string') return usage(io, seconds);
  const models = resolveModels(values.models);
  const prompts = resolvePrompts(values.prompts);
  const outcome = await runBench({
    models,
    prompts,
    baseUrl: values['base-url'] ?? DEFAULT_OLLAMA_URL,
    out,
    label: values.label ?? null,
    timeoutSeconds: seconds,
    progress: (line) => {
      io.err(line);
    },
  });
  if (!outcome.ok) {
    io.err(outcome.message);
    return outcome.exitCode;
  }
  io.out(JSON.stringify(outcome.summary));
  return outcome.exitCode;
}

async function reportCommand(values: Values, io: Required<CliIo>): Promise<number> {
  const out = outFolder(values, io);
  if (typeof out !== 'string') return usage(io, out.problem);
  const from = values.from ?? [];
  if (from.length === 0) return usage(io, '--from names at least one results.json');
  const runs: BenchRun[] = [];
  for (const file of from) {
    const path = resolve(io.cwd, file);
    let text: string;
    try {
      text = await readFile(path, 'utf8');
    } catch {
      io.err(`${path} can't be read`);
      return 1;
    }
    const run = parseBenchRun(text);
    if (typeof run === 'string') {
      io.err(`${path} ${run}`);
      return 1;
    }
    runs.push(run);
  }
  await writeReport({ runs, out, write: writerUnder() });
  io.out(JSON.stringify(summarize(runs, out)));
  return 0;
}

function modelsCommand(values: Values, io: Required<CliIo>): number {
  for (const model of resolveModels(values.models)) io.out(model.tag);
  return 0;
}

function usage(io: CliIo, problem?: string): number {
  if (problem !== undefined) io.err(problem);
  io.err(USAGE);
  return 1;
}

export async function runCli(argv: readonly string[], io: CliIo): Promise<number> {
  const full: Required<CliIo> = {
    ...io,
    platform: io.platform ?? process.platform,
    apiDataDir: io.apiDataDir ?? API_DATA_DIR,
  };
  // `pnpm --filter @rampart/api ai-bench -- run …` hands the script the `--` as well.
  const [command, ...rest] = argv[0] === '--' ? argv.slice(1) : argv;
  if (command !== 'run' && command !== 'report' && command !== 'models') return usage(io);
  let values: Values;
  try {
    values = parseArgs({
      args: rest,
      options: OPTIONS,
      strict: true,
      allowPositionals: false,
    }).values;
    if (command === 'run') return await runCommand(values, full);
    if (values.prompts !== undefined) return usage(io, `--prompts is for run only, not ${command}`);
    if (command === 'report') return await reportCommand(values, full);
    return modelsCommand(values, full);
  } catch (error) {
    // A flag parseArgs refused, or a `--models` naming nothing.
    return usage(io, error instanceof Error ? error.message : String(error));
  }
}

const invokedDirectly =
  process.argv[1] !== undefined &&
  (process.platform === 'win32'
    ? resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()
    : resolve(process.argv[1]) === fileURLToPath(import.meta.url));

if (invokedDirectly) {
  process.exitCode = await runCli(process.argv.slice(2), {
    out: (line) => {
      process.stdout.write(`${line}\n`);
    },
    err: (line) => {
      process.stderr.write(`${line}\n`);
    },
    cwd: process.cwd(),
  });
}
