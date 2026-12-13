import {
  CSRF_HEADER,
  FILE_NAME_HEADER,
  UPLOAD_EXTENSIONS,
  errorEnvelopeSchema,
  uploadProblem,
  type UploadProblem,
} from '@rampart/api/contract';

/** `network_error` and `invalid_response` come from the client; every other code is the api's. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly requestId?: string;
  /** The envelope's `details`, such as `{ retryAfterSeconds }` on `too_many_attempts`. */
  readonly details?: unknown;

  constructor(init: {
    status: number;
    code: string;
    message: string;
    requestId?: string | undefined;
    details?: unknown;
  }) {
    super(init.message);
    this.name = 'ApiError';
    this.status = init.status;
    this.code = init.code;
    if (init.requestId !== undefined) this.requestId = init.requestId;
    if (init.details !== undefined) this.details = init.details;
  }
}

/** What `apiGet` and `apiSend` need from a contract schema (zod's `safeParse` fits). */
export interface ResponseSchema<T> {
  safeParse(data: unknown): { success: true; data: T } | { success: false };
}

export type SendMethod = 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/** How the client reaches the session store. The session provider registers them. */
export interface ApiSessionHooks {
  /** The current session's CSRF token, or `null` when signed out. */
  csrfToken: () => string | null;
  /**
   * Called on a 401 from any call except sign-in and setup, unless its code is
   * `invalid_credentials` (a wrong password on unlock or change) or `invalid_mfa_code` (a wrong
   * two-step code): those are refusals, not an ended session.
   */
  onUnauthenticated: () => void;
  /** Called on a 423 `session_locked` from any call. */
  onLocked: () => void;
  /** Called on a 403 `mfa_required` from any call: the session still needs two-step sign-in. */
  onMfaRequired: () => void;
}

let sessionHooks: ApiSessionHooks | null = null;

/** Registers (or, with `null`, removes) the session store's hooks. */
export function setApiSessionHooks(hooks: ApiSessionHooks | null): void {
  sessionHooks = hooks;
  clearGetCache();
}

/** A 401 from these means the credentials were wrong, not that a session ended. */
const CREDENTIAL_CALLS = new Set(['POST /api/session', 'POST /api/setup']);

/** 401 codes that refuse what was typed, and leave the session as it was. */
const REFUSAL_CODES = new Set(['invalid_credentials', 'invalid_mfa_code']);

/** Tells the session store that a call found its session ended, locked or awaiting MFA. */
function runSessionHooks(status: number, code: string | undefined, call: string): void {
  // A session that ended, locked or needs two-step sign-in shows nothing read before it.
  if (status === 423 && code === 'session_locked') clearGetCache();
  if (status === 403 && code === 'mfa_required') clearGetCache();
  if (status === 423 && code === 'session_locked') sessionHooks?.onLocked();
  if (status === 403 && code === 'mfa_required') sessionHooks?.onMfaRequired();
  const refusal = code !== undefined && REFUSAL_CODES.has(code);
  if (status === 401 && !refusal && !CREDENTIAL_CALLS.has(call)) {
    clearGetCache();
    sessionHooks?.onUnauthenticated();
  }
}

async function readJson(response: Response): Promise<{ ok: true; value: unknown } | { ok: false }> {
  try {
    return { ok: true, value: (await response.json()) as unknown };
  } catch {
    return { ok: false };
  }
}

async function request<T>(
  method: 'GET' | SendMethod,
  path: string,
  init: RequestInit,
  schema: ResponseSchema<T> | undefined,
): Promise<T | undefined> {
  let response: Response;
  try {
    response = await fetch(path, init);
  } catch {
    throw new ApiError({
      status: 0,
      code: 'network_error',
      message: 'The request could not reach the API.',
    });
  }

  if (response.status === 204) return undefined;

  const body = await readJson(response);
  const invalid = (message: string) =>
    new ApiError({ status: response.status, code: 'invalid_response', message });

  if (!response.ok) {
    const envelope = body.ok ? errorEnvelopeSchema.safeParse(body.value) : undefined;
    runSessionHooks(
      response.status,
      envelope?.success ? envelope.data.error.code : undefined,
      `${method} ${path}`,
    );
    if (envelope?.success) {
      const { code, message, requestId, details } = envelope.data.error;
      throw new ApiError({ status: response.status, code, message, requestId, details });
    }
    throw invalid(`The API answered ${String(response.status)} without an error envelope.`);
  }

  if (schema === undefined) return undefined;
  if (!body.ok) throw invalid('The API response was not JSON.');
  const parsed = schema.safeParse(body.value);
  if (!parsed.success) throw invalid('The API response did not match its contract.');
  return parsed.data;
}

/*
 * The read cache, so a page change shows the new page whole instead of "Loading…" first.
 * - A GET's JSON is kept in memory by path. `peekGet` reads it at once (a page's first render);
 *   the page still asks the api again on arrival, and shows the answer in place.
 * - `prefetchGet` starts a GET early (a nav link under the pointer or the focus); the page's own
 *   first GET of that path takes that answer instead of asking twice. Any later GET asks afresh.
 * - Any write (apiSend, apiUpload) and any change of session empties it, and a GET that set off
 *   before a write never fills it: nothing from before your own change is ever shown.
 * Only in this tab's memory; nothing is written to disk.
 */
const CACHE_MAX_AGE_MS = 5 * 60_000;
const PREFETCH_FRESH_MS = 10_000;
const cache = new Map<string, { value: unknown; at: number }>();
const inflight = new Map<string, Promise<unknown>>();
let generation = 0;

/** Empties the read cache: after a write, on a change of session, and between tests. */
export function clearGetCache(): void {
  generation += 1;
  cache.clear();
  inflight.clear();
}

/** One GET, its answer kept in the cache unless a write or a new session came in meanwhile. */
function fetchRaw(path: string): Promise<unknown> {
  const started = generation;
  return request('GET', path, { headers: { accept: 'application/json' } }, rawSchema).then(
    (value) => {
      if (generation === started) cache.set(path, { value, at: Date.now() });
      return value;
    },
  );
}

/**
 * A page's GET. An early read of the same path on its way is taken, once: the next GET of that
 * path (a retry, a "check now") always asks the api afresh.
 */
function getRaw(path: string): Promise<unknown> {
  const early = inflight.get(path);
  if (early !== undefined) {
    inflight.delete(path);
    return early;
  }
  return fetchRaw(path);
}

const rawSchema: ResponseSchema<unknown> = {
  safeParse: (data) => ({ success: true, data }),
};

function parse<T>(schema: ResponseSchema<T>, value: unknown, status: number): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new ApiError({
      status,
      code: 'invalid_response',
      message: 'The API response did not match its contract.',
    });
  }
  return parsed.data;
}

/** GET a path from the api and parse the body with its contract schema. Throws `ApiError`. */
export async function apiGet<T>(path: string, schema: ResponseSchema<T>): Promise<T> {
  return parse(schema, await getRaw(path), 200);
}

/** The last answer to a GET of `path`, if one is in the cache and fits the schema; no request. */
export function peekGet<T>(path: string, schema: ResponseSchema<T>): T | undefined {
  const hit = cache.get(path);
  if (hit === undefined || Date.now() - hit.at > CACHE_MAX_AGE_MS) return undefined;
  const parsed = schema.safeParse(hit.value);
  return parsed.success ? parsed.data : undefined;
}

/** Starts a GET of each path now, unless a fresh answer is cached or one is on its way. */
export function prefetchGet(paths: readonly string[]): void {
  for (const path of paths) {
    const hit = cache.get(path);
    if (hit !== undefined && Date.now() - hit.at < PREFETCH_FRESH_MS) continue;
    if (inflight.has(path)) continue;
    const early = fetchRaw(path);
    inflight.set(path, early);
    // A failed early read is shown nowhere: the page that takes it shows its error, and one
    // never taken is dropped once it settles.
    early.catch(() => undefined);
    void early
      .finally(() => {
        setTimeout(() => {
          if (inflight.get(path) === early) inflight.delete(path);
        }, PREFETCH_FRESH_MS);
      })
      .catch(() => undefined);
  }
}

/**
 * Send a write to the api: a JSON body (when given) and the session's CSRF token. A 204, or a
 * call without a schema, resolves to `undefined`; pass a schema only for routes that answer with
 * a body. Throws `ApiError`.
 */
export function apiSend<T>(
  method: SendMethod,
  path: string,
  body: unknown,
  schema: ResponseSchema<T>,
): Promise<T>;
export function apiSend(method: SendMethod, path: string, body?: unknown): Promise<undefined>;
export async function apiSend<T>(
  method: SendMethod,
  path: string,
  body?: unknown,
  schema?: ResponseSchema<T>,
): Promise<T | undefined> {
  const headers = new Headers({ accept: 'application/json' });
  const token = sessionHooks?.csrfToken() ?? null;
  if (token !== null) headers.set(CSRF_HEADER, token);
  const init: RequestInit = { method, headers };
  if (body !== undefined) {
    headers.set('content-type', 'application/json');
    init.body = JSON.stringify(body);
  }
  clearGetCache();
  return request(method, path, init, schema).finally(clearGetCache);
}

const UPLOAD_PROBLEMS: Record<UploadProblem, { code: string; message: string }> = {
  invalid_file_name: {
    code: 'validation_failed',
    message: "The file name isn't valid. Rename the file and try again.",
  },
  unsupported_file_type: {
    code: 'unsupported_file_type',
    message: `This file type can't be uploaded. Allowed: ${UPLOAD_EXTENSIONS.join(' ')}`,
  },
  empty: { code: 'validation_failed', message: 'The file is empty.' },
  too_large: { code: 'payload_too_large', message: 'The file is larger than 25 MiB.' },
};

/**
 * Upload a file to the api: POSTs its bytes as `application/octet-stream`, with its name in
 * `FILE_NAME_HEADER` and the session's CSRF token, and parses the answer like `apiSend`. A file
 * `uploadProblem` refuses is never sent: it throws `ApiError` with status 0 and the code the api
 * would give (`payload_too_large`, `unsupported_file_type` or `validation_failed`), with
 * `details.problem`.
 */
export async function apiUpload<T>(
  path: string,
  file: Blob,
  fileName: string,
  schema: ResponseSchema<T>,
): Promise<T> {
  const problem = uploadProblem(fileName, file.size);
  if (problem !== null) {
    const { code, message } = UPLOAD_PROBLEMS[problem];
    throw new ApiError({
      status: 0,
      code,
      message,
      details:
        problem === 'unsupported_file_type'
          ? { problem, allowed: [...UPLOAD_EXTENSIONS] }
          : { problem },
    });
  }

  const headers = new Headers({
    accept: 'application/json',
    'content-type': 'application/octet-stream',
    [FILE_NAME_HEADER]: encodeURIComponent(fileName),
  });
  const token = sessionHooks?.csrfToken() ?? null;
  if (token !== null) headers.set(CSRF_HEADER, token);
  clearGetCache();
  try {
    return (await request('POST', path, { method: 'POST', headers, body: file }, schema)) as T;
  } finally {
    clearGetCache();
  }
}
