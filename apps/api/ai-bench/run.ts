/**
 * The bench run loop (sprint ai-bench, H1; prompt arms, help-in-prompt A1): one `BenchRun` per
 * prompt arm from the fixtures and the client. Version, then the tag check (every asked tag
 * listed, or nothing is drafted), then for each model, each sample, each arm: `buildPrompt` →
 * skip, or `generate` → `scoreDraft` against the sample's objectives, their statuses and its help.
 * One arm writes `results.json` under `out`, several write `results-<version>.json` each; then
 * the runs go to the report writer, which writes the report, the ratings sheet and every draft.
 * Nothing here reads a database; the only I/O is the client and `out`.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { cpus, release, totalmem, type as osType, version as osVersion } from 'node:os';
import { dirname } from 'node:path';
import { getHelp, loadCatalog } from '@rampart/catalog';
import {
  OllamaError,
  createOllamaClient,
  type OllamaClient,
  type OllamaErrorKind,
  type OllamaModel,
} from '../src/ai/ollama';
import { LIVE_PROMPT_VERSION, buildPrompt, type PromptVersion } from '../src/ai/prompt';
import { scoreDraft } from '../src/ai/rubric';
import { AI_CHECK_KEYS } from '../src/contract/ai';
import type { Candidate } from './candidates';
import { sampleRequirements } from './fixtures';
import { writeReport } from './report';
import type { PromptInput } from '../src/ai/types';
import type { BenchRun, DraftResult, MachineInfo, ModelRun } from './types';

export interface RunBenchInput {
  models: readonly Candidate[];
  /**
   * The prompt arms, each run once in the order given; default the live version alone. None at
   * all is a caller's mistake (a RangeError before any request).
   */
  prompts?: readonly PromptVersion[];
  baseUrl: string;
  /** The folder every file goes under; made when missing. */
  out: string;
  label: string | null;
  /** The limit on one draft. */
  timeoutSeconds: number;
  /** A test seam: the client to use instead of one on `baseUrl`. */
  client?: OllamaClient;
  /** A test seam: the clock, milliseconds since the epoch. */
  now?: () => number;
  /** One line per sample as it finishes, and one as each model starts (the CLI's stderr). */
  progress?: (line: string) => void;
}

/** The CLI's last stdout line. */
export interface BenchSummary {
  out: string;
  /** The tags, each once, in order. */
  models: string[];
  drafted: number;
  skipped: number;
  failed: number;
}

export type BenchOutcome =
  /** Every asked tag was tried; exit 3 when any draft failed, else 0. */
  | { ok: true; exitCode: 0 | 3; runs: BenchRun[]; summary: BenchSummary }
  /** Refused before any draft: Ollama not running, not local, or a tag missing (exit 2). */
  | { ok: false; exitCode: 2; error: OllamaErrorKind | 'other'; message: string };

/** The computer, in the shapes the report shows: never a host name, a user name or a path. */
export function machineInfo(label: string | null): MachineInfo {
  const cores = cpus();
  let os: string;
  try {
    os = osVersion();
  } catch {
    os = `${osType()} ${release()}`;
  }
  return {
    cpu: cores[0]?.model ?? 'unknown CPU',
    threads: cores.length,
    memoryGb: Math.round(totalmem() / 2 ** 30),
    os,
    label,
  };
}

/** The counts over every model of every run, and the tags each once. */
export function summarize(runs: readonly BenchRun[], out: string): BenchSummary {
  const summary: BenchSummary = { out, models: [], drafted: 0, skipped: 0, failed: 0 };
  for (const run of runs) {
    for (const model of run.models) {
      if (!summary.models.includes(model.tag)) summary.models.push(model.tag);
      for (const draft of model.drafts) summary[draft.kind]++;
    }
  }
  return summary;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * A `BenchRun` read from a results file, or a plain-words problem. A shape check, not a schema:
 * `schema: 1`, the strings, the machine, and each model's tag and drafts; the drafts themselves
 * are taken as written (the report writer reads only their kind and fields).
 */
export function parseBenchRun(text: string): BenchRun | string {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return "isn't JSON";
  }
  if (!isRecord(value)) return "isn't a JSON object";
  if (value.schema !== 1) return `has schema ${JSON.stringify(value.schema)}, not 1`;
  for (const key of ['startedAt', 'ollamaVersion', 'promptVersion']) {
    if (typeof value[key] !== 'string') return `has no ${key}`;
  }
  const machine = value.machine;
  if (
    !isRecord(machine) ||
    typeof machine.cpu !== 'string' ||
    typeof machine.threads !== 'number' ||
    typeof machine.memoryGb !== 'number' ||
    typeof machine.os !== 'string' ||
    (machine.label !== null && typeof machine.label !== 'string')
  ) {
    return 'has no machine (cpu, threads, memoryGb, os, label)';
  }
  if (!Array.isArray(value.models)) return 'has no models list';
  for (const [i, model] of value.models.entries()) {
    const at = `model ${String(i + 1)}`;
    if (!isRecord(model) || typeof model.tag !== 'string') return `${at} has no tag`;
    if (model.sizeBytes !== null && typeof model.sizeBytes !== 'number') {
      return `${at} (${model.tag}) has no sizeBytes`;
    }
    if (!Array.isArray(model.drafts)) return `${at} (${model.tag}) has no drafts list`;
    for (const draft of model.drafts) {
      if (
        !isRecord(draft) ||
        typeof draft.requirementId !== 'string' ||
        (draft.kind !== 'skipped' && draft.kind !== 'drafted' && draft.kind !== 'failed')
      ) {
        return `${at} (${model.tag}) has a draft without a requirementId and kind`;
      }
    }
  }
  return value as unknown as BenchRun;
}

/** A `write(path, text)` for the report writer: makes the parent folder, then writes the file. */
export function writerUnder(): (path: string, text: string) => Promise<void> {
  return async (path, text) => {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, text, 'utf8');
  };
}

/** Whether `tag` is listed: as written, or as `<tag>:latest` when it names no tag. */
function listed(listing: readonly OllamaModel[], tag: string): OllamaModel | undefined {
  const full = tag.includes(':') ? tag : `${tag}:latest`;
  return listing.find((model) => model.name === tag || model.name === full);
}

function errorOf(error: unknown): { kind: OllamaErrorKind | 'other'; message: string } {
  if (error instanceof OllamaError) return { kind: error.kind, message: error.message };
  return { kind: 'other', message: error instanceof Error ? error.message : String(error) };
}

/** The draft's words split on whitespace: the count the rubric's 300-word check reads. */
export function wordCount(text: string): number {
  return text.split(/\s+/).filter((word) => word !== '').length;
}

/** Where an arm's run is written: `results.json` alone, else one file per arm. */
export function resultsFile(version: string, several: boolean): string {
  return several ? `results-${version}.json` : 'results.json';
}

function round(seconds: number): number {
  return Math.round(seconds * 1000) / 1000;
}

function describe(draft: DraftResult): string {
  if (draft.kind === 'skipped') return 'skipped: nothing to say yet';
  if (draft.kind === 'failed')
    return `failed after ${draft.seconds.toFixed(1)} s: ${draft.message}`;
  const rate =
    draft.tokensPerSecond === null ? '' : `, ${draft.tokensPerSecond.toFixed(1)} tokens/s`;
  return `drafted in ${draft.seconds.toFixed(1)} s, score ${String(draft.rubric.score)} of ${String(AI_CHECK_KEYS.length)}${rate}`;
}

export async function runBench(input: RunBenchInput): Promise<BenchOutcome> {
  const prompts = [...new Set(input.prompts ?? [LIVE_PROMPT_VERSION])];
  if (prompts.length === 0) throw new RangeError('runBench needs at least one prompt version');
  const several = prompts.length > 1;
  const now = input.now ?? Date.now;
  const progress = input.progress ?? (() => undefined);
  const timeoutMs = input.timeoutSeconds * 1000;

  // The client, Ollama's version and its models: any failure here refuses the run (exit 2).
  let client: OllamaClient;
  let ollamaVersion: string;
  let listing: OllamaModel[];
  try {
    client = input.client ?? createOllamaClient({ baseUrl: input.baseUrl });
    ollamaVersion = await client.version();
    listing = await client.models();
  } catch (error) {
    const { kind, message } = errorOf(error);
    return { ok: false, exitCode: 2, error: kind, message };
  }
  for (const model of input.models) {
    if (listed(listing, model.tag) === undefined) {
      return {
        ok: false,
        exitCode: 2,
        error: 'model_missing',
        message: `The model ${model.tag} isn't in Ollama on this computer; pull it first`,
      };
    }
  }

  const samples = sampleRequirements(loadCatalog());
  const startedAt = new Date(now()).toISOString();
  const machine = machineInfo(input.label);
  const runs: BenchRun[] = prompts.map((promptVersion) => ({
    schema: 1,
    startedAt,
    machine,
    ollamaVersion,
    promptVersion,
    models: [],
  }));
  progress(
    `Ollama ${ollamaVersion}: ${String(input.models.length)} model(s), prompt ${prompts.join(', ')}, ${String(samples.length)} samples each, ${String(input.timeoutSeconds)} s per draft`,
  );

  for (const model of input.models) {
    const modelRuns: ModelRun[] = runs.map((run) => {
      const modelRun: ModelRun = {
        tag: model.tag,
        sizeBytes: listed(listing, model.tag)?.sizeBytes ?? null,
        drafts: [],
      };
      run.models.push(modelRun);
      return modelRun;
    });
    for (const { id, input: promptInput } of samples) {
      for (const [arm, version] of prompts.entries()) {
        const draft = await draftOne({
          client,
          model,
          id,
          promptInput,
          version,
          timeoutMs,
          now,
        });
        modelRuns[arm]?.drafts.push(draft);
        const where = several ? `${id} ${version}` : id;
        progress(`[${model.tag}] ${where}: ${describe(draft)}`);
      }
    }
  }

  // The files, all under `out`: each arm's results, then the report writer's own (the report in
  // both forms, the ratings sheet, and every draft as plain text).
  const write = writerUnder();
  await mkdir(input.out, { recursive: true });
  for (const run of runs) {
    await write(
      `${input.out}/${resultsFile(run.promptVersion, several)}`,
      `${JSON.stringify(run, null, 2)}\n`,
    );
  }
  await writeReport({ runs, out: input.out, write });

  const summary = summarize(runs, input.out);
  return { ok: true, exitCode: summary.failed > 0 ? 3 : 0, runs, summary };
}

interface DraftOneInput {
  client: OllamaClient;
  model: Candidate;
  id: string;
  promptInput: PromptInput;
  version: PromptVersion;
  timeoutMs: number;
  now: () => number;
}

/** One sample under one arm: skipped, drafted and scored, or failed with the client's words. */
async function draftOne(input: DraftOneInput): Promise<DraftResult> {
  const { client, model, id, promptInput, now } = input;
  const prompt = buildPrompt(promptInput, input.version);
  if (prompt.kind === 'nothing-to-say') {
    return { requirementId: id, kind: 'skipped', reason: 'nothing-to-say' };
  }
  const started = now();
  try {
    const answer = await client.generate({
      model: model.tag,
      prompt: prompt.text,
      timeoutMs: input.timeoutMs,
      ...(model.think === undefined ? {} : { think: model.think }),
    });
    const seconds = round((now() - started) / 1000);
    const rate =
      answer.evalTokens !== null && answer.evalSeconds !== null && answer.evalSeconds > 0
        ? answer.evalTokens / answer.evalSeconds
        : null;
    return {
      requirementId: id,
      kind: 'drafted',
      text: answer.text,
      seconds,
      tokensPerSecond: rate,
      loadSeconds: answer.loadSeconds,
      evalTokens: answer.evalTokens,
      words: wordCount(answer.text),
      promptTokens: answer.promptTokens,
      rubric: scoreDraft({
        draft: answer.text,
        prompt: prompt.text,
        objectiveIds: promptInput.requirement.objectives.map((o) => o.id),
        statuses: Object.fromEntries(
          promptInput.requirement.objectives.map((o) => [o.id, o.status]),
        ),
        help: getHelp(id) ?? null,
      }),
    };
  } catch (error) {
    const { kind, message } = errorOf(error);
    return {
      requirementId: id,
      kind: 'failed',
      error: kind,
      message,
      seconds: round((now() - started) / 1000),
    };
  }
}
