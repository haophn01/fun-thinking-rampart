// The Ollama client: the one place the app talks to a model, and the one place its port is
// written. It speaks only to this computer (`src/ai/boundary.test.ts` holds the rest of the repo
// to that), uses Node's own `fetch`, and turns every failure into an `OllamaError` whose message
// is plain words: never the prompt, the body, or anything Ollama wrote.

/** Where Ollama listens by default. The only `.ts` file that writes the port. */
export const DEFAULT_OLLAMA_URL = 'http://127.0.0.1:11434';

/** What every generate asks for: a steady draft, at most 600 tokens. */
export const GENERATE_OPTIONS = { temperature: 0.2, num_predict: 600 } as const;

/** The limit on `version()` and `models()`. */
export const SHORT_TIMEOUT_MS = 5_000;

export type OllamaErrorKind =
  /** The base URL isn't this computer: nothing leaves it. */
  | 'not_local'
  /** The connection failed: Ollama isn't listening there. */
  | 'not_running'
  /** Ollama has no such model. */
  | 'model_missing'
  /** The time limit passed and the request was stopped. */
  | 'timed_out'
  /** Any other status, or a body that isn't the shape expected. */
  | 'unexpected_answer';

/** A failure of the client, in plain words. It has no `cause`: one could carry the body. */
export class OllamaError extends Error {
  readonly kind: OllamaErrorKind;

  constructor(kind: OllamaErrorKind, message: string) {
    super(message);
    this.name = 'OllamaError';
    this.kind = kind;
  }
}

/** One model Ollama holds, from `/api/tags`. */
export interface OllamaModel {
  name: string;
  sizeBytes: number;
  parameterSize: string | null;
  quantization: string | null;
}

export interface GenerateRequest {
  model: string;
  prompt: string;
  /** How long the model may take; past it the request is stopped (`timed_out`). */
  timeoutMs: number;
  /** Sent only when given: some models reason first when it is unset. */
  think?: boolean;
  /** Read `/api/tags` first and fail `model_missing` when the tag isn't there. */
  checkFirst?: boolean;
  /**
   * Sent as `keep_alive` only when given: how long Ollama keeps the model loaded after this
   * answer, as a duration (`'5m'`) or seconds (`0` unloads it at once). Unset, Ollama's own
   * default holds; Rampart never changes Ollama's settings, only asks per request.
   */
  keepAlive?: string | number;
}

export interface GenerateResult {
  text: string;
  evalTokens: number | null;
  evalSeconds: number | null;
  loadSeconds: number | null;
  totalSeconds: number;
  /** Ollama's `prompt_eval_count`, the tokens the prompt took; null when absent or not a count. */
  promptTokens: number | null;
}

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface OllamaClientOptions {
  /** Default `DEFAULT_OLLAMA_URL`; its host must be `127.0.0.1`, `localhost` or `::1`. */
  baseUrl?: string;
  /** Node's `fetch` by default; tests inject one. */
  fetch?: FetchLike;
  /** A test seam: the limit on `version()` and `models()`. Default `SHORT_TIMEOUT_MS`. */
  shortTimeoutMs?: number;
}

export interface OllamaClient {
  /** The base URL as given, without its trailing slash. */
  readonly baseUrl: string;
  /** `GET /api/version`. */
  version(): Promise<string>;
  /** `GET /api/tags`. */
  models(): Promise<OllamaModel[]>;
  /** `POST /api/generate` with streaming off. */
  generate(request: GenerateRequest): Promise<GenerateResult>;
}

function unexpected(what: string): OllamaError {
  return new OllamaError('unexpected_answer', `Ollama answered something unexpected (${what})`);
}

function notRunning(): OllamaError {
  return new OllamaError('not_running', "Ollama isn't running on this computer");
}

function timedOut(timeoutMs: number): OllamaError {
  const seconds = String(timeoutMs / 1000);
  return new OllamaError('timed_out', `The model took longer than ${seconds} s and was stopped`);
}

function modelMissing(tag: string): OllamaError {
  return new OllamaError(
    'model_missing',
    `The model ${tag} isn't in Ollama on this computer; pull it first`,
  );
}

/** The hosts that are this computer, as the URL parser writes them. */
const LOCAL_HOSTS: ReadonlySet<string> = new Set(['127.0.0.1', 'localhost', '[::1]']);

/**
 * The base URL without its trailing slashes, or a `not_local` throw: an http or https address
 * whose host is `127.0.0.1`, `localhost` or `::1`. Anything else, a hostname or another address
 * included, is refused before any request, so nothing leaves this computer.
 */
function localBaseUrl(baseUrl: string): string {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new OllamaError(
      'not_local',
      `The Ollama address isn't a web address such as ${DEFAULT_OLLAMA_URL}`,
    );
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !LOCAL_HOSTS.has(url.hostname)) {
    throw new OllamaError(
      'not_local',
      'The Ollama address must be on this computer (127.0.0.1, localhost or ::1); nothing leaves it',
    );
  }
  return baseUrl.replace(/\/+$/, '');
}

/** Whether `error` is the signal firing (`AbortSignal.timeout` rejects with a TimeoutError). */
function isTimeout(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const { name } = error as { name?: unknown };
  return name === 'TimeoutError' || name === 'AbortError';
}

/** A JSON object parsed from `text`, or undefined for anything else. */
function parseObject(text: string): Record<string, unknown> | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** A finite number of zero or more, else null. */
function countOrNull(value: unknown): number | null {
  const count = finiteNumber(value);
  return count !== null && count >= 0 ? count : null;
}

/** Nanoseconds to seconds, or null when the value isn't a number. */
function secondsOrNull(nanoseconds: unknown): number | null {
  const value = finiteNumber(nanoseconds);
  return value === null ? null : value / 1e9;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

interface Answer {
  status: number;
  text: string;
}

/**
 * One request with its time limit. A rejection of fetch or of the body read is `not_running`,
 * unless the signal fired: then `timed_out`. Redirects are never followed: one could leave this
 * computer, so a 3xx comes back as its status.
 */
async function request(
  fetchImpl: FetchLike,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Answer> {
  try {
    const response = await fetchImpl(url, {
      ...init,
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'manual',
    });
    return { status: response.status, text: await response.text() };
  } catch (error) {
    // No cause: it could carry what Ollama wrote.
    throw isTimeout(error) ? timedOut(timeoutMs) : notRunning();
  }
}

/** The answer's JSON object, after a 200. */
function parseAnswer(answer: Answer): Record<string, unknown> {
  if (answer.status !== 200) throw unexpected(`HTTP ${String(answer.status)}`);
  const body = parseObject(answer.text);
  if (body === undefined) throw unexpected("the answer wasn't JSON");
  return body;
}

function parseModel(entry: unknown): OllamaModel {
  if (typeof entry !== 'object' || entry === null)
    throw unexpected('a model that is not an object');
  const { name, size, details } = entry as { name?: unknown; size?: unknown; details?: unknown };
  if (typeof name !== 'string') throw unexpected('a model without a name');
  const sizeBytes = finiteNumber(size);
  if (sizeBytes === null) throw unexpected('a model without a size');
  const about =
    typeof details === 'object' && details !== null
      ? (details as { parameter_size?: unknown; quantization_level?: unknown })
      : {};
  return {
    name,
    sizeBytes,
    parameterSize: stringOrNull(about.parameter_size),
    quantization: stringOrNull(about.quantization_level),
  };
}

/**
 * The model `tag` names in the listing, or undefined: as written, or as `<tag>:latest` when it
 * names no tag, the way Ollama reads it. The one lookup the setting's checks and the client share.
 */
export function findModel(listing: readonly OllamaModel[], tag: string): OllamaModel | undefined {
  const full = tag.includes(':') ? tag : `${tag}:latest`;
  return listing.find((model) => model.name === tag || model.name === full);
}

/** The generate answer's shape: `done` true, `response` text, `total_duration` a number. */
function parseGenerate(body: Record<string, unknown>): GenerateResult {
  if (body.done !== true) throw unexpected("done wasn't true");
  if (typeof body.response !== 'string') throw unexpected("response wasn't text");
  const totalSeconds = secondsOrNull(body.total_duration);
  if (totalSeconds === null) throw unexpected('total_duration was missing');
  return {
    text: body.response,
    evalTokens: finiteNumber(body.eval_count),
    evalSeconds: secondsOrNull(body.eval_duration),
    loadSeconds: secondsOrNull(body.load_duration),
    totalSeconds,
    promptTokens: countOrNull(body.prompt_eval_count),
  };
}

export function createOllamaClient(options: OllamaClientOptions = {}): OllamaClient {
  const baseUrl = localBaseUrl(options.baseUrl ?? DEFAULT_OLLAMA_URL);
  const fetchImpl: FetchLike = options.fetch ?? ((url, init) => fetch(url, init));
  const shortTimeoutMs = options.shortTimeoutMs ?? SHORT_TIMEOUT_MS;

  async function version(): Promise<string> {
    const body = parseAnswer(
      await request(fetchImpl, `${baseUrl}/api/version`, { method: 'GET' }, shortTimeoutMs),
    );
    if (typeof body.version !== 'string') throw unexpected('version was missing');
    return body.version;
  }

  async function models(): Promise<OllamaModel[]> {
    const body = parseAnswer(
      await request(fetchImpl, `${baseUrl}/api/tags`, { method: 'GET' }, shortTimeoutMs),
    );
    if (!Array.isArray(body.models)) throw unexpected('models was missing');
    return body.models.map(parseModel);
  }

  async function generate(asked: GenerateRequest): Promise<GenerateResult> {
    if (!Number.isFinite(asked.timeoutMs) || asked.timeoutMs <= 0) {
      throw new RangeError('timeoutMs must be a positive number of milliseconds');
    }
    if (asked.checkFirst === true && findModel(await models(), asked.model) === undefined) {
      throw modelMissing(asked.model);
    }
    const body: Record<string, unknown> = {
      model: asked.model,
      prompt: asked.prompt,
      stream: false,
      options: GENERATE_OPTIONS,
    };
    if (asked.think !== undefined) body.think = asked.think;
    if (asked.keepAlive !== undefined) body.keep_alive = asked.keepAlive;
    const answer = await request(
      fetchImpl,
      `${baseUrl}/api/generate`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      },
      asked.timeoutMs,
    );
    if (answer.status === 404) throw modelMissing(asked.model);
    return parseGenerate(parseAnswer(answer));
  }

  return { baseUrl, version, models, generate };
}
