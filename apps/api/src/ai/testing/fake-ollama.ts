import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { setTimeout as wait } from 'node:timers/promises';

// A stand-in Ollama for tests: an http server on 127.0.0.1 and a port the OS picks, speaking
// `/api/version`, `/api/tags` and `/api/generate` the way Ollama does, scripted by the test. It
// records every request, so a test sees what the client sent. Nothing here reaches a real Ollama.

/** A model the fake holds, with its canned draft and timings. */
export interface FakeModel {
  /** The tag, such as `qwen3:0.6b`. */
  name: string;
  /** Bytes, reported in `/api/tags`. Default 1,000,000. */
  size?: number;
  /** `details.parameter_size`; absent from the listing when not given. */
  parameterSize?: string;
  /** `details.quantization_level`; absent from the listing when not given. */
  quantization?: string;
  /** The canned `response` of every generate for this model. */
  text?: string;
  /**
   * `prompt_eval_count`: a fixed count, or one counted from the prompt asked; absent from the
   * answer when not given (as Ollama leaves it out for a cached prompt).
   */
  promptEvalCount?: number | ((prompt: string) => number);
  /** `eval_count`; absent from the answer when not given. */
  evalCount?: number;
  /** `eval_duration`, nanoseconds; absent when not given. */
  evalDurationNs?: number;
  /** `load_duration`, nanoseconds; absent when not given. */
  loadDurationNs?: number;
  /** `total_duration`, nanoseconds. Default 1,000,000,000 (one second). */
  totalDurationNs?: number;
  /** Generate for this model is never answered: the socket stays open until the fake closes. */
  hang?: boolean;
  /** Wait this long before answering a generate for this model. */
  delayMs?: number;
}

/** A canned answer, used once for whatever request comes next. */
export interface CannedAnswer {
  status: number;
  body: string;
  /** Default `application/json`. */
  contentType?: string;
  /** More headers, such as a `location` on a 302. */
  headers?: Record<string, string>;
}

/** One request the fake received, its body read in full. */
export interface SeenRequest {
  method: string;
  path: string;
  body: string;
  /** The body parsed as JSON, or undefined when it isn't JSON. */
  json: unknown;
}

export interface FakeOllama {
  /** `http://127.0.0.1:<port>`, for `createOllamaClient({ baseUrl })`. */
  readonly baseUrl: string;
  /** Every request so far, oldest first. */
  readonly requests: SeenRequest[];
  /** What `/api/version` answers. */
  version: string;
  /** What `/api/tags` lists and what `/api/generate` knows. */
  models: FakeModel[];
  /** Wait this long before answering any request. */
  delayMs: number;
  /** While true, no request is answered: each socket stays open until the fake closes. */
  hang: boolean;
  /** Answers used before the routes, one per request in order, whatever the path. */
  readonly nextAnswers: CannedAnswer[];
  /** Stops listening and ends every connection, the hanging ones included. */
  close(): Promise<void>;
}

export interface FakeOllamaOptions {
  version?: string;
  models?: FakeModel[];
  /**
   * The port on 127.0.0.1. Default 0: one the OS picks, which every test uses. A fixed one is for
   * a manual check of an installed run (Ollama's own port, with nothing else listening there).
   */
  port?: number;
}

const DEFAULT_VERSION = '0.40.21';
const DEFAULT_SIZE = 1_000_000;
const DEFAULT_TEXT = 'A canned draft.';
const DEFAULT_TOTAL_NS = 1_000_000_000;

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    request.on('error', reject);
  });
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function send(response: ServerResponse, answer: CannedAnswer): void {
  const body = Buffer.from(answer.body, 'utf8');
  response.writeHead(answer.status, {
    ...answer.headers,
    'content-type': answer.contentType ?? 'application/json',
    'content-length': String(body.byteLength),
  });
  response.end(body);
}

function json(status: number, value: unknown): CannedAnswer {
  return { status, body: JSON.stringify(value) };
}

/** The `/api/tags` entry for a model: `details` holds only the fields the model was given. */
function tagEntry(model: FakeModel): Record<string, unknown> {
  const details: Record<string, unknown> = { format: 'gguf' };
  if (model.parameterSize !== undefined) details.parameter_size = model.parameterSize;
  if (model.quantization !== undefined) details.quantization_level = model.quantization;
  return {
    name: model.name,
    model: model.name,
    modified_at: '2026-01-01T00:00:00Z',
    size: model.size ?? DEFAULT_SIZE,
    digest: 'fake',
    details,
  };
}

/** The `/api/generate` answer for a model: the optional timings only when the model has them. */
function generateAnswer(model: FakeModel, prompt: string): Record<string, unknown> {
  const answer: Record<string, unknown> = {
    model: model.name,
    created_at: '2026-01-01T00:00:00Z',
    response: model.text ?? DEFAULT_TEXT,
    done: true,
    done_reason: 'stop',
    total_duration: model.totalDurationNs ?? DEFAULT_TOTAL_NS,
  };
  if (model.loadDurationNs !== undefined) answer.load_duration = model.loadDurationNs;
  if (model.promptEvalCount !== undefined) {
    answer.prompt_eval_count =
      typeof model.promptEvalCount === 'function'
        ? model.promptEvalCount(prompt)
        : model.promptEvalCount;
  }
  if (model.evalCount !== undefined) answer.eval_count = model.evalCount;
  if (model.evalDurationNs !== undefined) answer.eval_duration = model.evalDurationNs;
  return answer;
}

/** What a generate request asked for, or null when it isn't the shape Ollama takes. */
function generateRequest(body: unknown): { model: string; prompt: string; stream: unknown } | null {
  if (typeof body !== 'object' || body === null) return null;
  const { model, prompt, stream } = body as { model?: unknown; prompt?: unknown; stream?: unknown };
  if (typeof model !== 'string') return null;
  return { model, prompt: typeof prompt === 'string' ? prompt : '', stream };
}

/**
 * Starts the fake on `127.0.0.1` and a free port (or `options.port`). Close it in `afterAll` or
 * `afterEach`.
 */
export async function startFakeOllama(options: FakeOllamaOptions = {}): Promise<FakeOllama> {
  const requests: SeenRequest[] = [];
  const nextAnswers: CannedAnswer[] = [];
  const sockets = new Set<Socket>();
  let closed = false;
  // `fake` is made once the server listens, below; requests reach the routes only after that.

  // Routes a request once its body is in: a scripted answer first, then the three paths. The
  // scripted answer is taken as the request arrives, before any delay, so the queue is used in
  // arrival order even when a client stops waiting for a slow answer.
  async function answer(seen: SeenRequest): Promise<CannedAnswer | null> {
    const canned = nextAnswers.shift();
    if (fake.hang) return null;
    if (fake.delayMs > 0) await wait(fake.delayMs);
    if (canned !== undefined) return canned;

    if (seen.method === 'GET' && seen.path === '/api/version') {
      return json(200, { version: fake.version });
    }
    if (seen.method === 'GET' && seen.path === '/api/tags') {
      return json(200, { models: fake.models.map(tagEntry) });
    }
    if (seen.method === 'POST' && seen.path === '/api/generate') {
      const asked = generateRequest(seen.json);
      if (asked === null) return json(400, { error: 'invalid request' });
      if (asked.stream !== false)
        return json(400, { error: 'the fake answers only stream: false' });
      // As Ollama does, a tag without a `:` means `:latest`.
      const wanted = asked.model.includes(':') ? asked.model : `${asked.model}:latest`;
      const model = fake.models.find((entry) => entry.name === wanted);
      if (model === undefined) return json(404, { error: `model '${asked.model}' not found` });
      if (model.hang === true) return null;
      if (model.delayMs !== undefined && model.delayMs > 0) await wait(model.delayMs);
      return json(200, generateAnswer(model, asked.prompt));
    }
    return { status: 404, body: '404 page not found', contentType: 'text/plain' };
  }

  const server: Server = createServer((request, response) => {
    void (async () => {
      const body = await readBody(request);
      const seen: SeenRequest = {
        method: request.method ?? '',
        path: request.url ?? '',
        body,
        json: parseJson(body),
      };
      requests.push(seen);
      const reply = await answer(seen);
      if (reply === null || closed) return; // a hang: the socket stays open until close()
      send(response, reply);
    })().catch(() => {
      if (!response.headersSent) send(response, { status: 500, body: 'fake failed' });
    });
  });
  server.on('connection', (socket: Socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });

  await new Promise<void>((done, fail) => {
    server.once('error', fail);
    server.listen(options.port ?? 0, '127.0.0.1', () => {
      server.off('error', fail);
      done();
    });
  });
  const { port } = server.address() as AddressInfo;

  const fake: FakeOllama = {
    baseUrl: `http://127.0.0.1:${String(port)}`,
    requests,
    nextAnswers,
    version: options.version ?? DEFAULT_VERSION,
    models: options.models ?? [],
    delayMs: 0,
    hang: false,
    async close() {
      closed = true;
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((done) => {
        server.close(() => {
          done();
        });
      });
    },
  };
  return fake;
}
