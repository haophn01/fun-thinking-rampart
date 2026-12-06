/** What a bench run records and the report reads (`results.json` is one `BenchRun`). */
import type { OllamaErrorKind } from '../src/ai/ollama';
import type { RubricResult } from '../src/ai/rubric';

/** The computer a run was made on. Never a host name, a user name or a path. */
export interface MachineInfo {
  /** `os.cpus()[0].model`-shaped text. */
  cpu: string;
  threads: number;
  memoryGb: number;
  os: string;
  /** The `--label` text, free words such as "GPU box". */
  label: string | null;
}

export interface SkippedDraft {
  requirementId: string;
  kind: 'skipped';
  reason: 'nothing-to-say';
}

export interface DraftedDraft {
  requirementId: string;
  kind: 'drafted';
  /** The model's text as received. */
  text: string;
  /** Wall clock around the generate call. */
  seconds: number;
  /** `evalTokens / evalSeconds`; null when Ollama didn't say. */
  tokensPerSecond: number | null;
  loadSeconds: number | null;
  evalTokens: number | null;
  rubric: RubricResult;
}

export interface FailedDraft {
  requirementId: string;
  kind: 'failed';
  error: OllamaErrorKind | 'other';
  /** Plain words, never the prompt or the body. */
  message: string;
  seconds: number;
}

export type DraftResult = SkippedDraft | DraftedDraft | FailedDraft;

export interface ModelRun {
  tag: string;
  sizeBytes: number | null;
  drafts: DraftResult[];
}

export interface BenchRun {
  schema: 1;
  startedAt: string;
  machine: MachineInfo;
  ollamaVersion: string;
  promptVersion: string;
  models: ModelRun[];
}
