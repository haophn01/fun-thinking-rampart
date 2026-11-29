import { setTimeout as wait } from 'node:timers/promises';
import type { S3Config } from '../src/config';
import { UPLOAD_MAX_BYTES } from '../src/contract/files';
import {
  assertIntact,
  assertKey,
  sha256Hex,
  StorageError,
  type FileStore,
  type StoredFile,
} from '.';
import { EMPTY_PAYLOAD_SHA256, signS3Request } from './sigv4';

/** Where the store keeps files in its bucket: each one at `files/<sha256>`. */
export const S3_OBJECT_PREFIX = 'files/';

export type ObjectStoreOperation = 'put' | 'get' | 'check';

/** The S3 store: a `FileStore` on one bucket, plus the startup check and its object names. */
export type S3FileStore = FileStore & {
  /** A signed HEAD of the bucket: resolves on 200, otherwise rejects with an ObjectStoreError. */
  checkBucket(): Promise<void>;
  /** The object a key is kept at, such as `files/<sha256>`. Throws `invalid_key` for a bad key. */
  objectName(key: string): string;
};

/** Test seams. The app never sets them, and none comes from the environment. */
export interface S3StoreOptions {
  /** Node's fetch by default. */
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  /** The clock each attempt is signed with. */
  now?: () => Date;
  /** Waits between attempts. */
  sleep?: (ms: number) => Promise<void>;
  /** Requests per operation, at most. Default 3. */
  attempts?: number;
  /** The limit for each attempt, its response's headers and body together. Default 20,000. */
  timeoutMs?: number;
  /** The largest object a read accepts. Default UPLOAD_MAX_BYTES: no upload was ever larger. */
  maxObjectBytes?: number;
  /** Where objects go in the bucket: lowercase letters, digits, `-` and `/`, ending in `/`. */
  prefix?: string;
}

/** What went wrong on the last attempt. */
interface Failure {
  status: number | null;
  code: string | null;
}

interface FailureDetails extends Failure {
  operation: ObjectStoreOperation;
  bucket: string;
  /** The object's name; null for the bucket check. */
  object: string | null;
  attempts: number;
}

function describeFailure(details: FailureDetails): string {
  const target =
    details.object === null
      ? `bucket ${details.bucket}`
      : `${details.object} in bucket ${details.bucket}`;
  const answer =
    details.status === null
      ? (details.code ?? 'no answer')
      : `HTTP ${String(details.status)}${details.code === null ? '' : ` (${details.code})`}`;
  const tries = `${String(details.attempts)} attempt${details.attempts === 1 ? '' : 's'}`;
  return `S3 ${details.operation} of ${target} failed: ${answer} after ${tries}`;
}

/**
 * The bucket couldn't do what was asked: unreachable, too slow, refusing, or not there. It is not
 * a StorageError, so it reaches the client as 500 `internal_error`, never `file_integrity_failed`:
 * an outage never reads as a changed file. Its message names the operation, the bucket, the
 * object, the status or code, and the attempts; neither the message nor any field holds a
 * credential, a signature or a response body. It has no `cause`, which could.
 */
export class ObjectStoreError extends Error {
  readonly operation: ObjectStoreOperation;
  /** The last attempt's HTTP status, or null when it got none. */
  readonly status: number | null;
  /** The S3 `<Code>` of an error answer, the network error's code, `timeout`, or null. */
  readonly code: string | null;
  readonly attempts: number;

  constructor(details: FailureDetails) {
    super(describeFailure(details));
    this.name = 'ObjectStoreError';
    this.operation = details.operation;
    this.status = details.status;
    this.code = details.code;
    this.attempts = details.attempts;
  }
}

const DEFAULT_ATTEMPTS = 3;
const DEFAULT_TIMEOUT_MS = 20_000;
/** setTimeout fires at once for anything longer. */
const MAX_TIMEOUT_MS = 2_147_483_647;
/** The waits before the 2nd and the 3rd attempt; any later one waits as long as the last. */
const RETRY_DELAYS_MS = [200, 800];
/** Throttling and the server's own failures are worth another try; any other answer is final. */
const RETRY_STATUSES: ReadonlySet<number> = new Set([429, 500, 502, 503, 504]);
/** How much of an error answer's body is read, for its `<Code>`. */
const ERROR_BODY_BYTES = 8 * 1024;
const S3_CODE = /<Code>([A-Za-z0-9.]{1,64})<\/Code>/;
const NETWORK_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
const PREFIX = /^(?:[a-z0-9-]+\/)+$/;
const BUCKET = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const TOO_LARGE = 'The stored file is larger than any upload';

/**
 * One attempt's ending. `done` and `broken` (the bucket answered, and the file is missing or not
 * what was stored) end the operation; so does `refused`, a final answer; `retry` tries again.
 */
type Outcome<T> =
  | { kind: 'done'; value: T }
  | { kind: 'broken'; error: StorageError }
  | { kind: 'refused'; failure: Failure }
  | { kind: 'retry'; failure: Failure };

/** A body read up to a limit: its bytes and whether that was all of it, or how the read failed. */
type BodyRead =
  { kind: 'bytes'; bytes: Uint8Array; whole: boolean } | { kind: 'failed'; code: string | null };

/** What an attempt hands the code that reads its answer. */
interface Answer {
  response: Response;
  /** Reads the body, at most `limit` bytes, within the attempt's time. */
  read: (limit: number) => Promise<BodyRead>;
  /** The S3 `<Code>` in an error body, or null; never one that names a credential. */
  codeIn: (bytes: Uint8Array) => string | null;
}

interface S3Request {
  method: 'GET' | 'HEAD' | 'PUT';
  url: string;
  payloadSha256: string;
  headers?: Record<string, string>;
  body?: Uint8Array;
}

/** True when `text` holds a secret or is part of one, so a Code that is a signature is dropped. */
function namesSecret(text: string, secrets: readonly string[]): boolean {
  return secrets.some(
    (secret) => secret !== '' && (text.includes(secret) || secret.includes(text)),
  );
}

/** The code of a network error, from it or its causes, such as ECONNREFUSED or UND_ERR_SOCKET. */
function networkCode(error: unknown, secrets: readonly string[]): string | null {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && typeof current === 'object' && current !== null; depth += 1) {
    if ('code' in current && typeof current.code === 'string' && NETWORK_CODE.test(current.code)) {
      return namesSecret(current.code, secrets) ? null : current.code;
    }
    current = 'cause' in current ? current.cause : undefined;
  }
  return null;
}

function concat(chunks: readonly Uint8Array[], total: number): Uint8Array {
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/** Lets go of a body nobody will read, so its transfer stops. */
function discard(response: Response): void {
  const { body } = response;
  if (body !== null && !body.locked) body.cancel().catch(() => undefined);
}

/** The `content-length` the answer declares, or null when it has none it can be held to. */
function declaredLength(response: Response): number | null {
  const header = response.headers.get('content-length');
  return header !== null && /^\d+$/.test(header) ? Number(header) : null;
}

function checkedEndpoint(raw: string): string {
  const endpoint = raw.replace(/\/+$/, '');
  const url = URL.canParse(endpoint) ? new URL(endpoint) : null;
  const origin =
    url !== null &&
    (url.protocol === 'http:' || url.protocol === 'https:') &&
    url.username === '' &&
    url.password === '' &&
    url.pathname === '/' &&
    !endpoint.includes('?') &&
    !endpoint.includes('#');
  // Never echoes the value: a mistyped endpoint could hold credentials.
  if (!origin) {
    throw new Error('The S3 endpoint must be an http:// or https:// origin with no path or query');
  }
  return endpoint;
}

function positiveWhole(value: number, name: string): number {
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`${name} must be a whole number of 1 or more`);
  }
  return value;
}

/**
 * The S3 file store: each file is one object, `<endpoint>/<bucket>/<prefix><sha256>`, path-style.
 * `put` is one PUT signed with the body's SHA-256, so S3 refuses a body that changed on the way;
 * it never sends an ACL or a query, so the object takes the bucket's private access, and it
 * overwrites, so a put repairs a changed object. `get` reads at most `maxObjectBytes` and
 * checks the SHA-256 of what it read: a changed or oversized object is `integrity`, a missing one
 * `missing`, and an outage, a timeout or a refusal an ObjectStoreError, never either of those.
 * A failed fetch, a timeout, 429, 500, 502, 503 and 504 are tried again, up to `attempts`, each
 * signed anew; any other answer is final, and redirects are never followed. Creating the store
 * does no I/O.
 */
export function createS3Store(config: S3Config, options: S3StoreOptions = {}): S3FileStore {
  const endpoint = checkedEndpoint(config.endpoint);
  if (!BUCKET.test(config.bucket) || config.bucket.includes('..')) {
    throw new Error('The S3 bucket name is not a valid bucket name');
  }
  const { bucket } = config;
  const attempts = positiveWhole(options.attempts ?? DEFAULT_ATTEMPTS, 'attempts');
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > MAX_TIMEOUT_MS) {
    throw new Error('timeoutMs must be a positive number of milliseconds');
  }
  const maxObjectBytes = options.maxObjectBytes ?? UPLOAD_MAX_BYTES;
  if (!Number.isInteger(maxObjectBytes) || maxObjectBytes < 0) {
    throw new Error('maxObjectBytes must be a whole number of 0 or more');
  }
  const prefix = options.prefix ?? S3_OBJECT_PREFIX;
  if (!PREFIX.test(prefix)) {
    throw new Error('The object prefix must be lowercase letters, digits, - and /, ending in /');
  }
  const fetchFn = options.fetch ?? ((url: string, init: RequestInit) => fetch(url, init));
  const now = options.now ?? (() => new Date());
  const sleep = options.sleep ?? ((ms: number) => wait(ms));

  const objectUrl = (object: string) => `${endpoint}/${bucket}/${object}`;

  /** One request within `timeoutMs`, its body read included, handed to `interpret`. */
  async function attempt<T>(
    request: S3Request,
    interpret: (answer: Answer) => Promise<Outcome<T>>,
  ): Promise<Outcome<T>> {
    // Only this timer aborts the controller, so an aborted signal means the time ran out.
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, timeoutMs);
    // Rejects when time runs out: every wait below races it, so even a fetch that ignores its
    // signal can't hold an attempt longer than timeoutMs.
    const deadline = new Promise<never>((_resolve, reject) => {
      controller.signal.addEventListener(
        'abort',
        () => {
          reject(new Error('timeout'));
        },
        { once: true },
      );
    });
    deadline.catch(() => undefined);
    try {
      const headers = signS3Request({
        method: request.method,
        url: request.url,
        region: config.region,
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
        now: now(),
        payloadSha256: request.payloadSha256,
        ...(request.headers === undefined ? {} : { headers: request.headers }),
      });
      const secrets = [config.accessKeyId, config.secretAccessKey, headers.authorization ?? ''];
      const fetching = Promise.resolve().then(() =>
        fetchFn(request.url, {
          method: request.method,
          headers,
          redirect: 'manual',
          signal: controller.signal,
          ...(request.body === undefined ? {} : { body: request.body }),
        }),
      );
      let response: Response;
      try {
        response = await Promise.race([fetching, deadline]);
      } catch (error) {
        // An answer that comes after the deadline is dropped unread.
        fetching.then(discard, () => undefined).catch(() => undefined);
        return {
          kind: 'retry',
          failure: {
            status: null,
            code: controller.signal.aborted ? 'timeout' : networkCode(error, secrets),
          },
        };
      }
      const read = async (limit: number): Promise<BodyRead> => {
        const { body } = response;
        if (body === null) return { kind: 'bytes', bytes: new Uint8Array(), whole: true };
        const reader: ReadableStreamDefaultReader<Uint8Array> = body.getReader();
        const chunks: Uint8Array[] = [];
        let total = 0;
        try {
          for (;;) {
            const reading = reader.read();
            reading.catch(() => undefined);
            const chunk = await Promise.race([reading, deadline]);
            if (chunk.done) return { kind: 'bytes', bytes: concat(chunks, total), whole: true };
            if (total + chunk.value.byteLength > limit) {
              // Past the limit: keep what fits and never read the rest.
              chunks.push(chunk.value.subarray(0, limit - total));
              reader.cancel().catch(() => undefined);
              return { kind: 'bytes', bytes: concat(chunks, limit), whole: false };
            }
            chunks.push(chunk.value);
            total += chunk.value.byteLength;
          }
        } catch (error) {
          reader.cancel().catch(() => undefined);
          return {
            kind: 'failed',
            code: controller.signal.aborted ? 'timeout' : networkCode(error, secrets),
          };
        }
      };
      const codeIn = (bytes: Uint8Array): string | null => {
        const code = S3_CODE.exec(new TextDecoder().decode(bytes))?.[1];
        return code === undefined || namesSecret(code, secrets) ? null : code;
      };
      return await interpret({ response, read, codeIn });
    } finally {
      clearTimeout(timer);
    }
  }

  /** An error answer: retried or final by its status, with the `<Code>` from its body if any. */
  async function errorAnswer<T>({ response, read, codeIn }: Answer): Promise<Outcome<T>> {
    const body = await read(ERROR_BODY_BYTES);
    const failure: Failure = {
      status: response.status,
      code: body.kind === 'bytes' ? codeIn(body.bytes) : body.code,
    };
    return RETRY_STATUSES.has(response.status)
      ? { kind: 'retry', failure }
      : { kind: 'refused', failure };
  }

  /** Up to `attempts` attempts, waiting 200 ms and then 800 ms between them. */
  async function run<T>(
    operation: ObjectStoreOperation,
    object: string | null,
    request: S3Request,
    interpret: (answer: Answer) => Promise<Outcome<T>>,
  ): Promise<T> {
    let failure: Failure = { status: null, code: null };
    for (let tried = 1; tried <= attempts; tried += 1) {
      if (tried > 1) {
        await sleep(RETRY_DELAYS_MS[Math.min(tried - 2, RETRY_DELAYS_MS.length - 1)] ?? 0);
      }
      const outcome = await attempt(request, interpret);
      if (outcome.kind === 'done') return outcome.value;
      if (outcome.kind === 'broken') throw outcome.error;
      failure = outcome.failure;
      if (outcome.kind === 'refused') {
        throw new ObjectStoreError({ operation, bucket, object, ...failure, attempts: tried });
      }
    }
    throw new ObjectStoreError({ operation, bucket, object, ...failure, attempts });
  }

  return {
    async put(bytes) {
      const sha256 = sha256Hex(bytes);
      const object = `${prefix}${sha256}`;
      const stored: StoredFile = { key: sha256, sha256, size: bytes.byteLength };
      const request: S3Request = {
        method: 'PUT',
        url: objectUrl(object),
        payloadSha256: sha256,
        headers: { 'content-type': 'application/octet-stream' },
        body: bytes,
      };
      return await run('put', object, request, async (answer) => {
        if (answer.response.status >= 200 && answer.response.status < 300) {
          discard(answer.response);
          return { kind: 'done', value: stored };
        }
        return await errorAnswer(answer);
      });
    },

    async get(key, sha256) {
      assertKey(key);
      const object = `${prefix}${key}`;
      const request: S3Request = {
        method: 'GET',
        url: objectUrl(object),
        payloadSha256: EMPTY_PAYLOAD_SHA256,
      };
      return await run('get', object, request, async (answer) => {
        const { response, read, codeIn } = answer;
        if (response.status === 200) {
          const declared = declaredLength(response);
          if (declared !== null && declared > maxObjectBytes) {
            discard(response);
            return { kind: 'broken', error: new StorageError('integrity', TOO_LARGE) };
          }
          const body = await read(maxObjectBytes);
          // A body that broke off or ran out of time is an outage: try again.
          if (body.kind === 'failed') {
            return { kind: 'retry', failure: { status: 200, code: body.code } };
          }
          if (!body.whole) {
            return { kind: 'broken', error: new StorageError('integrity', TOO_LARGE) };
          }
          try {
            assertIntact(body.bytes, sha256);
          } catch (error) {
            if (error instanceof StorageError) return { kind: 'broken', error };
            throw error;
          }
          return { kind: 'done', value: body.bytes };
        }
        if (response.status === 404) {
          const body = await read(ERROR_BODY_BYTES);
          // Without the whole answer, a missing key and a missing bucket can't be told apart.
          if (body.kind === 'failed') {
            return { kind: 'retry', failure: { status: 404, code: body.code } };
          }
          const code = codeIn(body.bytes);
          if (code === 'NoSuchBucket') return { kind: 'refused', failure: { status: 404, code } };
          return {
            kind: 'broken',
            error: new StorageError('missing', 'No stored file at this key'),
          };
        }
        return await errorAnswer(answer);
      });
    },

    async checkBucket() {
      const request: S3Request = {
        method: 'HEAD',
        url: `${endpoint}/${bucket}`,
        payloadSha256: EMPTY_PAYLOAD_SHA256,
      };
      await run('check', null, request, async (answer) => {
        if (answer.response.status === 200) {
          discard(answer.response);
          return { kind: 'done', value: undefined };
        }
        return await errorAnswer(answer);
      });
    },

    objectName(key) {
      assertKey(key);
      return `${prefix}${key}`;
    },
  };
}
