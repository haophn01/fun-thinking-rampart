import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { inspect } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import type { S3Config } from '../src/config';
import { UPLOAD_MAX_BYTES } from '../src/contract/files';
import { createLocalStore, sha256Hex, StorageError } from '.';
import {
  createS3Store,
  ObjectStoreError,
  S3_OBJECT_PREFIX,
  type S3FileStore,
  type S3StoreOptions,
} from './s3';
import { EMPTY_PAYLOAD_SHA256, signS3Request } from './sigv4';

// The S3 store's logic against a fake S3 behind an injected fetch, so it runs on every OS. The
// same store against RustFS is in s3-live.test.ts and store.test.ts.

const CONFIG: S3Config = {
  endpoint: 'http://127.0.0.1:9000',
  bucket: 'rampart',
  accessKeyId: 'RAMPARTTESTKEYID0001', // gitleaks:allow
  // nosemgrep: generic.secrets.security.detected-generic-secret.detected-generic-secret — a made-up test value, not a secret
  secretAccessKey: 'rampart-s3-test-secret-9f8e7d6c5b4a', // gitleaks:allow
  region: 'us-east-1',
};

/** The NIST FIPS 180-2 SHA-256 test vector for "abc". */
const ABC = new TextEncoder().encode('abc');
const ABC_SHA256 = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const OBJECT_URL = `http://127.0.0.1:9000/rampart/files/${ABC_SHA256}`;
/** The store's clock starts here and moves a second each time it is read. */
const T0 = Date.parse('2026-11-29T10:00:00Z');

const scratch: string[] = [];

afterEach(async () => {
  for (const dir of scratch.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function scratchDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'rampart-s3-test-'));
  scratch.push(dir);
  return dir;
}

/** One request as the fake S3 saw it. */
interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: Uint8Array | null;
  redirect: RequestInit['redirect'];
  signal: AbortSignal | null;
}

/** What a Response can be made from. */
type ResponseBody = ConstructorParameters<typeof Response>[0];

/** One scripted answer to one request. */
type Reply = (call: Call) => Response | Promise<Response>;

/** A fake S3: request n gets reply n, and every request is recorded. Unscripted ones get 418. */
function fakeS3(...replies: Reply[]) {
  const calls: Call[] = [];
  const fetch = (url: string, init: RequestInit): Promise<Response> => {
    const call: Call = {
      url,
      method: init.method ?? 'GET',
      headers: Object.fromEntries(new Headers(init.headers).entries()),
      body: init.body instanceof Uint8Array ? Uint8Array.from(init.body) : null,
      redirect: init.redirect,
      signal: init.signal ?? null,
    };
    calls.push(call);
    const reply = replies[calls.length - 1] ?? (() => new Response('unscripted', { status: 418 }));
    return Promise.resolve().then(() => reply(call));
  };
  return { fetch, calls };
}

/** The store on a fake S3, with a clock that ticks and a sleep that only records. */
function storeWith(s3: ReturnType<typeof fakeS3>, options: S3StoreOptions = {}) {
  const sleeps: number[] = [];
  let tick = 0;
  const store = createS3Store(CONFIG, {
    fetch: s3.fetch,
    now: () => new Date(T0 + 1000 * tick++),
    sleep: (ms) => {
      sleeps.push(ms);
      return Promise.resolve();
    },
    ...options,
  });
  return { store, sleeps };
}

/** An answer with this status, body and headers, made new for each request. */
const answer =
  (status: number, body: ResponseBody = null, headers: Record<string, string> = {}): Reply =>
  () =>
    new Response(body, { status, headers });

/** S3's XML error body, with any further elements. */
function s3Error(code: string, more = ''): string {
  return `<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code><Message>No.</Message>${more}</Error>`;
}

/** A rejection as Node's fetch gives one: "fetch failed", with the socket error as its cause. */
const refused =
  (code = 'ECONNREFUSED', message = `connect ${code} 127.0.0.1:9000`): Reply =>
  () =>
    Promise.reject(
      new TypeError('fetch failed', { cause: Object.assign(new Error(message), { code }) }),
    );

/** No answer: it rejects only when the attempt's signal aborts, as fetch does. */
const hang: Reply = (call) =>
  new Promise((_, reject) => {
    call.signal?.addEventListener(
      'abort',
      () => {
        reject(new DOMException('This operation was aborted', 'AbortError'));
      },
      { once: true },
    );
  });

/** A fetch that ignores its signal and never settles. */
const hangForever: Reply = () => new Promise<Response>(() => undefined);

/** The headers arrive, then the body sends one byte and stalls. */
const stall =
  (status: number): Reply =>
  () =>
    new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(Uint8Array.of(0x61));
        },
      }),
      { status },
    );

/** A body that counts its pulls and whether it was cancelled; endless gives 10 bytes a pull. */
function countedBody(chunks: Uint8Array[], endless = false) {
  const seen = { pulls: 0, cancelled: false };
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        const chunk = chunks[seen.pulls] ?? (endless ? new Uint8Array(10).fill(0x62) : undefined);
        seen.pulls += 1;
        if (chunk === undefined) controller.close();
        else controller.enqueue(chunk);
      },
      cancel() {
        seen.cancelled = true;
      },
    },
    { highWaterMark: 0 },
  );
  return { stream, seen };
}

/** The Authorization a request should carry for its own x-amz-date and payload hash. */
function resign(call: Call | undefined): string | undefined {
  const date = call?.headers['x-amz-date'] ?? '';
  const iso = `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}T${date.slice(9, 11)}:${date.slice(11, 13)}:${date.slice(13, 15)}Z`;
  const contentType = call?.headers['content-type'];
  return signS3Request({
    method: call?.method ?? '',
    url: call?.url ?? '',
    region: CONFIG.region,
    accessKeyId: CONFIG.accessKeyId,
    secretAccessKey: CONFIG.secretAccessKey,
    now: new Date(iso),
    payloadSha256: call?.headers['x-amz-content-sha256'] ?? '',
    headers: contentType === undefined ? {} : { 'content-type': contentType },
  }).authorization;
}

async function storageError(promise: Promise<unknown>): Promise<StorageError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof StorageError) return error;
    throw error;
  }
  return expect.unreachable('expected a StorageError');
}

async function objectStoreError(promise: Promise<unknown>): Promise<ObjectStoreError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ObjectStoreError) return error;
    throw error;
  }
  return expect.unreachable('expected an ObjectStoreError');
}

/** Everything a log line or an error report could print about an error. */
function everythingIn(error: Error): string[] {
  return [
    error.message,
    String(error),
    error.stack ?? '',
    JSON.stringify(error),
    inspect(error, { showHidden: true, depth: 10 }),
  ];
}

interface Operation {
  name: 'put' | 'get' | 'checkBucket';
  operation: ObjectStoreError['operation'];
  run: (store: S3FileStore) => Promise<unknown>;
  ok: () => Reply;
}

const OPERATIONS: Operation[] = [
  { name: 'put', operation: 'put', run: (store) => store.put(ABC), ok: () => answer(200) },
  {
    name: 'get',
    operation: 'get',
    run: (store) => store.get(ABC_SHA256, ABC_SHA256),
    ok: () => answer(200, ABC),
  },
  {
    name: 'checkBucket',
    operation: 'check',
    run: (store) => store.checkBucket(),
    ok: () => answer(200),
  },
];

it('put is one signed path-style PUT', async () => {
  const s3 = fakeS3(answer(200), answer(200), answer(200), answer(200));
  const { store } = storeWith(s3);
  const stored = await store.put(ABC);
  expect(stored).toEqual({ key: ABC_SHA256, sha256: ABC_SHA256, size: 3 });
  expect(s3.calls).toHaveLength(1);
  const call = s3.calls[0];
  expect(call?.method).toBe('PUT');
  expect(call?.url).toBe(OBJECT_URL);
  // No query string, so no ACL subresource and no presigned URL.
  expect(new URL(call?.url ?? '').search).toBe('');
  expect(call?.redirect).toBe('manual');
  // Exactly these headers: no x-amz-acl, no grant, signed with the body's own SHA-256.
  expect(call?.headers).toEqual({
    'content-type': 'application/octet-stream',
    'x-amz-content-sha256': ABC_SHA256,
    'x-amz-date': '20261129T100000Z',
    authorization: resign(call),
  });
  expect(Array.from(call?.body ?? [])).toEqual(Array.from(ABC));

  // The same answer the local store gives for the same bytes.
  const local = createLocalStore(join(await scratchDir(), 'files'));
  expect(stored).toEqual(await local.put(ABC));

  // Repeated and concurrent puts of the same bytes: one PUT each, the same answer.
  const again = await Promise.all([
    store.put(ABC),
    store.put(Uint8Array.from(ABC)),
    store.put(ABC),
  ]);
  expect(again).toEqual([stored, stored, stored]);
  expect(s3.calls.map((each) => `${each.method} ${each.url}`)).toEqual(
    new Array<string>(4).fill(`PUT ${OBJECT_URL}`),
  );
});

describe('get checks the hash and maps 404', () => {
  it('returns the bytes when they match, from one signed GET of the object', async () => {
    const s3 = fakeS3(answer(200, ABC, { 'content-length': '3' }));
    const bytes = await storeWith(s3).store.get(ABC_SHA256, ABC_SHA256);
    expect(bytes).toBeInstanceOf(Uint8Array);
    expect(Array.from(bytes)).toEqual(Array.from(ABC));
    expect(s3.calls).toHaveLength(1);
    const call = s3.calls[0];
    expect(call).toMatchObject({ method: 'GET', url: OBJECT_URL, body: null, redirect: 'manual' });
    expect(call?.headers).toEqual({
      'x-amz-content-sha256': EMPTY_PAYLOAD_SHA256,
      'x-amz-date': '20261129T100000Z',
      authorization: resign(call),
    });
  });

  it('other bytes, or a wrong expected sha256, are integrity and never retried', async () => {
    const other = fakeS3(answer(200, 'abd'));
    const changed = await storageError(storeWith(other).store.get(ABC_SHA256, ABC_SHA256));
    expect(changed.kind).toBe('integrity');
    expect(other.calls).toHaveLength(1);

    const s3 = fakeS3(answer(200, ABC), answer(200, ABC));
    const { store } = storeWith(s3);
    expect((await storageError(store.get(ABC_SHA256, EMPTY_SHA256))).kind).toBe('integrity');
    expect((await storageError(store.get(ABC_SHA256, 'not-a-hash'))).kind).toBe('integrity');
    expect(s3.calls).toHaveLength(2);
  });

  it('a 404 with NoSuchKey or no body is missing', async () => {
    const replies = [
      answer(404, s3Error('NoSuchKey')),
      answer(404),
      answer(404, ''),
      answer(404, '<html><body>Not Found</body></html>'),
    ];
    for (const reply of replies) {
      const s3 = fakeS3(reply);
      const error = await storageError(storeWith(s3).store.get(ABC_SHA256, ABC_SHA256));
      expect(error.kind).toBe('missing');
      expect(s3.calls).toHaveLength(1);
    }
  });

  it('a 404 with NoSuchBucket is an ObjectStoreError, never missing', async () => {
    const s3 = fakeS3(answer(404, s3Error('NoSuchBucket')));
    const error = await objectStoreError(storeWith(s3).store.get(ABC_SHA256, ABC_SHA256));
    expect(error).not.toBeInstanceOf(StorageError);
    expect(error).toMatchObject({
      name: 'ObjectStoreError',
      operation: 'get',
      status: 404,
      code: 'NoSuchBucket',
      attempts: 1,
    });
    expect(s3.calls).toHaveLength(1);
  });

  it("store.test.ts's bad keys are invalid_key, with no request", async () => {
    const s3 = fakeS3();
    const { store } = storeWith(s3);
    const bad = ['../x', ABC_SHA256.toUpperCase(), ABC_SHA256.slice(0, 63), `${ABC_SHA256}0`, ''];
    for (const key of [...bad, '..\\x', `../${ABC_SHA256}`]) {
      expect((await storageError(store.get(key, ABC_SHA256))).kind, key).toBe('invalid_key');
      expect(() => store.objectName(key), key).toThrow(StorageError);
    }
    expect(s3.calls).toEqual([]);
  });
});

describe('refuses an object larger than any upload', () => {
  const SIXTEEN = new TextEncoder().encode('sixteen bytes!!!');
  const SEVENTEEN = new TextEncoder().encode('seventeen bytes!!');

  it('with maxObjectBytes 16, a 16-byte object reads', async () => {
    expect(SIXTEEN.byteLength).toBe(16);
    const s3 = fakeS3(answer(200, SIXTEEN, { 'content-length': '16' }));
    const sha = sha256Hex(SIXTEEN);
    const bytes = await storeWith(s3, { maxObjectBytes: 16 }).store.get(sha, sha);
    expect(Array.from(bytes)).toEqual(Array.from(SIXTEEN));
  });

  it('a content-length of 17 is integrity, with the body unread', async () => {
    expect(SEVENTEEN.byteLength).toBe(17);
    const { stream, seen } = countedBody([SEVENTEEN]);
    const s3 = fakeS3(
      () => new Response(stream, { status: 200, headers: { 'content-length': '17' } }),
    );
    const sha = sha256Hex(SEVENTEEN);
    const error = await storageError(storeWith(s3, { maxObjectBytes: 16 }).store.get(sha, sha));
    expect(error.kind).toBe('integrity');
    expect(seen).toEqual({ pulls: 0, cancelled: true });
    expect(s3.calls).toHaveLength(1);
  });

  it('a 17-byte body with no content-length is integrity', async () => {
    const { stream, seen } = countedBody([SEVENTEEN.slice(0, 10), SEVENTEEN.slice(10)]);
    const s3 = fakeS3(() => new Response(stream, { status: 200 }));
    const sha = sha256Hex(SEVENTEEN);
    const error = await storageError(storeWith(s3, { maxObjectBytes: 16 }).store.get(sha, sha));
    expect(error.kind).toBe('integrity');
    expect(seen.cancelled).toBe(true);
    expect(s3.calls).toHaveLength(1);
  });

  it('a body that keeps growing is cut off once it passes the limit', async () => {
    const { stream, seen } = countedBody([], true);
    const s3 = fakeS3(() => new Response(stream, { status: 200 }));
    const error = await storageError(
      storeWith(s3, { maxObjectBytes: 16 }).store.get(ABC_SHA256, ABC_SHA256),
    );
    expect(error.kind).toBe('integrity');
    // 10 bytes, then 20: the second chunk passes 16, and nothing more is read.
    expect(seen).toEqual({ pulls: 2, cancelled: true });
  });

  it('the default is UPLOAD_MAX_BYTES', async () => {
    expect(UPLOAD_MAX_BYTES).toBe(26_214_400);
    const largest = new Uint8Array(UPLOAD_MAX_BYTES).fill(0x61);
    const sha = sha256Hex(largest);
    const atLimit = fakeS3(answer(200, largest, { 'content-length': String(UPLOAD_MAX_BYTES) }));
    expect((await storeWith(atLimit).store.get(sha, sha)).byteLength).toBe(UPLOAD_MAX_BYTES);

    const { stream, seen } = countedBody([largest, Uint8Array.of(0x61)]);
    const over = fakeS3(
      () =>
        new Response(stream, {
          status: 200,
          headers: { 'content-length': String(UPLOAD_MAX_BYTES + 1) },
        }),
    );
    expect((await storageError(storeWith(over).store.get(sha, sha))).kind).toBe('integrity');
    expect(seen).toEqual({ pulls: 0, cancelled: true });
  });
});

describe('retries at most 3 times', () => {
  describe.each(OPERATIONS)('$name', ({ name, operation, run, ok }) => {
    it('503, 503, 200 succeeds on the 3rd request after sleeps of 200 and 800 ms', async () => {
      const s3 = fakeS3(answer(503, s3Error('SlowDown')), answer(503), ok(), ok());
      const { store, sleeps } = storeWith(s3);
      await run(store);
      expect(s3.calls).toHaveLength(3);
      expect(sleeps).toEqual([200, 800]);
    });

    it('three 503s give an ObjectStoreError after 3 requests, with no 4th', async () => {
      const s3 = fakeS3(answer(503), answer(503), answer(503, s3Error('SlowDown')), ok());
      const { store, sleeps } = storeWith(s3);
      const error = await objectStoreError(run(store));
      expect(error).toMatchObject({ operation, status: 503, code: 'SlowDown', attempts: 3 });
      expect(s3.calls).toHaveLength(3);
      expect(sleeps).toEqual([200, 800]);
    });

    it('three fetch rejections give an ObjectStoreError with the network code', async () => {
      const s3 = fakeS3(
        refused('ECONNRESET'),
        refused('ECONNRESET'),
        refused('ECONNREFUSED'),
        ok(),
      );
      const error = await objectStoreError(run(storeWith(s3).store));
      expect(error).toMatchObject({ operation, status: null, code: 'ECONNREFUSED', attempts: 3 });
      expect(s3.calls).toHaveLength(3);
    });

    it('three attempts whose headers outlast timeoutMs end with code timeout', async () => {
      const s3 = fakeS3(hang, hangForever, hang, ok());
      const { store, sleeps } = storeWith(s3, { timeoutMs: 40 });
      const error = await objectStoreError(run(store));
      expect(error).toMatchObject({ operation, status: null, code: 'timeout', attempts: 3 });
      expect(s3.calls).toHaveLength(3);
      // Each attempt's request was aborted when its time ran out, even the one that ignored it.
      expect(s3.calls.map((call) => call.signal?.aborted)).toEqual([true, true, true]);
      expect(sleeps).toEqual([200, 800]);
    });

    it('three attempts whose body outlasts timeoutMs end with code timeout', async () => {
      // A read waits for the object's bytes; a put or a check waits for an error's body.
      const status = name === 'get' ? 200 : 503;
      const s3 = fakeS3(stall(status), stall(status), stall(status), ok());
      const error = await objectStoreError(run(storeWith(s3, { timeoutMs: 40 }).store));
      expect(error).toMatchObject({ operation, status, code: 'timeout', attempts: 3 });
      expect(s3.calls).toHaveLength(3);
    });

    it('an attempt that timed out is followed by a fresh one that can succeed', async () => {
      const s3 = fakeS3(hang, stall(name === 'get' ? 200 : 503), ok());
      const { store, sleeps } = storeWith(s3, { timeoutMs: 40 });
      await run(store);
      expect(s3.calls).toHaveLength(3);
      expect(sleeps).toEqual([200, 800]);
    });

    it('each attempt is signed again with its own x-amz-date', async () => {
      const s3 = fakeS3(answer(500), refused(), ok());
      await run(storeWith(s3).store);
      const dates = s3.calls.map((call) => call.headers['x-amz-date']);
      expect(new Set(dates).size).toBe(3);
      for (const call of s3.calls) expect(call.headers.authorization).toBe(resign(call));
    });

    it.each([429, 500, 502, 504])('%i is retried as 503 is', async (status) => {
      const s3 = fakeS3(answer(status), ok());
      const { store, sleeps } = storeWith(s3);
      await run(store);
      expect(s3.calls).toHaveLength(2);
      expect(sleeps).toEqual([200]);
    });
  });

  it('attempts: 1 sends one request and never sleeps', async () => {
    const s3 = fakeS3(answer(503), answer(200));
    const { store, sleeps } = storeWith(s3, { attempts: 1 });
    expect((await objectStoreError(store.checkBucket())).attempts).toBe(1);
    expect(s3.calls).toHaveLength(1);
    expect(sleeps).toEqual([]);
  });
});

describe('a final answer is never retried', () => {
  const CODES: Record<number, string> = {
    400: 'InvalidRequest',
    403: 'AccessDenied',
    404: 'NoSuchBucket',
    409: 'OperationAborted',
  };

  describe.each(OPERATIONS)('$name', ({ name, operation, run }) => {
    const statuses = name === 'get' ? [400, 403, 409, 301] : [400, 403, 409, 301, 404];
    it.each(statuses)(
      '%i is one request and an ObjectStoreError with that status',
      async (status) => {
        const reply =
          status === 301
            ? answer(301, null, { location: 'http://elsewhere.test/rampart' })
            : answer(status, s3Error(CODES[status] ?? 'Unknown'));
        const s3 = fakeS3(reply, answer(200), answer(200));
        const { store, sleeps } = storeWith(s3);
        const error = await objectStoreError(run(store));
        expect(error).toMatchObject({
          operation,
          status,
          code: CODES[status] ?? null,
          attempts: 1,
        });
        expect(s3.calls).toHaveLength(1);
        expect(sleeps).toEqual([]);
      },
    );
  });

  it("fetch always gets redirect 'manual'", async () => {
    const s3 = fakeS3(
      answer(301, null, { location: 'http://elsewhere.test/' }),
      answer(302, null, { location: 'http://elsewhere.test/' }),
      answer(307, null, { location: 'http://elsewhere.test/' }),
      answer(503),
      answer(200),
      answer(200, ABC),
      answer(200),
    );
    const { store } = storeWith(s3);
    await objectStoreError(store.put(ABC));
    await objectStoreError(store.get(ABC_SHA256, ABC_SHA256));
    await objectStoreError(store.checkBucket());
    await store.put(ABC);
    await store.get(ABC_SHA256, ABC_SHA256);
    await store.checkBucket();
    expect(s3.calls.map((call) => call.redirect)).toEqual(new Array<string>(7).fill('manual'));
  });
});

describe('checkBucket is a signed HEAD', () => {
  it('sends one signed HEAD of <endpoint>/<bucket>, and a 200 resolves', async () => {
    const s3 = fakeS3(answer(200));
    await expect(storeWith(s3).store.checkBucket()).resolves.toBeUndefined();
    expect(s3.calls).toHaveLength(1);
    const call = s3.calls[0];
    expect(call).toMatchObject({
      method: 'HEAD',
      url: 'http://127.0.0.1:9000/rampart',
      body: null,
      redirect: 'manual',
    });
    expect(call?.headers).toEqual({
      'x-amz-content-sha256': EMPTY_PAYLOAD_SHA256,
      'x-amz-date': '20261129T100000Z',
      authorization: resign(call),
    });
  });

  it('403 and 404 reject with that status, naming the bucket', async () => {
    for (const status of [403, 404]) {
      const s3 = fakeS3(answer(status));
      const error = await objectStoreError(storeWith(s3).store.checkBucket());
      expect(error).toMatchObject({ operation: 'check', status, code: null, attempts: 1 });
      expect(error.message).toContain('bucket rampart');
      expect(error.message).toContain(String(status));
    }
  });
});

describe('errors never carry a credential', () => {
  it('a 403 whose body holds the access key id, a StringToSign and a signature gives only its Code', async () => {
    let authorization = '';
    let signature = '';
    const s3 = fakeS3((call) => {
      authorization = call.headers.authorization ?? '';
      signature = /Signature=([0-9a-f]{64})/.exec(authorization)?.[1] ?? '';
      const echoed = [
        `<AWSAccessKeyId>${CONFIG.accessKeyId}</AWSAccessKeyId>`,
        `<StringToSign>AWS4-HMAC-SHA256\n${call.headers['x-amz-date'] ?? ''}\n20261129/us-east-1/s3/aws4_request\n${'ab'.repeat(32)}</StringToSign>`,
        `<SignatureProvided>${signature}</SignatureProvided>`,
        `<CanonicalRequest>GET\n/rampart/files/${ABC_SHA256}</CanonicalRequest>`,
      ].join('');
      return new Response(s3Error('SignatureDoesNotMatch', echoed), { status: 403 });
    });
    const error = await objectStoreError(storeWith(s3).store.get(ABC_SHA256, ABC_SHA256));
    expect(error).toMatchObject({ status: 403, code: 'SignatureDoesNotMatch', attempts: 1 });
    expect('cause' in error).toBe(false);
    expect(signature).toMatch(/^[0-9a-f]{64}$/);
    const forbidden = [
      CONFIG.accessKeyId,
      CONFIG.secretAccessKey,
      authorization,
      signature,
      'StringToSign',
      'SignatureProvided',
      'AWS4-HMAC-SHA256',
      'CanonicalRequest',
      '<Error>',
    ];
    for (const text of everythingIn(error)) {
      for (const secret of forbidden) expect(text).not.toContain(secret);
    }
    expect(Object.keys(error).sort()).toEqual(['attempts', 'code', 'name', 'operation', 'status']);
  });

  it.each(OPERATIONS)(
    '$name: a network error that names a credential gives only its code',
    async ({ run }) => {
      const leak = refused(
        'ECONNRESET',
        `socket hang up ${CONFIG.secretAccessKey} ${CONFIG.accessKeyId}`,
      );
      const s3 = fakeS3(leak, leak, leak);
      const error = await objectStoreError(run(storeWith(s3).store));
      expect(error).toMatchObject({ status: null, code: 'ECONNRESET', attempts: 3 });
      expect('cause' in error).toBe(false);
      for (const text of everythingIn(error)) {
        expect(text).not.toContain(CONFIG.secretAccessKey);
        expect(text).not.toContain(CONFIG.accessKeyId);
        expect(text).not.toContain('socket hang up');
      }
    },
  );

  it('a Code that names a credential, is no S3 code, or lies past 8 KiB is dropped', async () => {
    const codes: [Reply, string | null][] = [
      [answer(403, s3Error('AccessDenied')), 'AccessDenied'],
      [answer(403, s3Error('A'.repeat(64))), 'A'.repeat(64)],
      [answer(403, s3Error('A'.repeat(65))), null],
      [answer(403, s3Error('Not-A_Code!')), null],
      [answer(403, s3Error(CONFIG.accessKeyId)), null],
      [answer(403, `${' '.repeat(8192)}${s3Error('AccessDenied')}`), null],
      [
        (call) => {
          const echoed = /Signature=([0-9a-f]{64})/.exec(call.headers.authorization ?? '')?.[1];
          return new Response(s3Error(echoed ?? 'none'), { status: 403 });
        },
        null,
      ],
    ];
    for (const [reply, code] of codes) {
      const s3 = fakeS3(reply);
      const error = await objectStoreError(storeWith(s3).store.put(ABC));
      expect(error.code).toBe(code);
      expect(error.status).toBe(403);
    }
  });
});

describe('an outage never looks like tampering', () => {
  /** A 200 whose body breaks off after one byte, as a reset connection does. */
  const brokenOff =
    (status: number): Reply =>
    () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(Uint8Array.of(0x61));
            controller.error(
              new TypeError('terminated', {
                cause: Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' }),
              }),
            );
          },
        }),
        { status, headers: { 'content-length': '3' } },
      );

  it('a body that breaks off is retried, and three breaks are an ObjectStoreError', async () => {
    const s3 = fakeS3(brokenOff(200), brokenOff(200), brokenOff(200));
    const error = await objectStoreError(storeWith(s3).store.get(ABC_SHA256, ABC_SHA256));
    expect(error).not.toBeInstanceOf(StorageError);
    expect(error).toMatchObject({
      operation: 'get',
      status: 200,
      code: 'UND_ERR_SOCKET',
      attempts: 3,
    });

    const flaky = fakeS3(brokenOff(200), answer(200, ABC));
    const bytes = await storeWith(flaky).store.get(ABC_SHA256, ABC_SHA256);
    expect(Array.from(bytes)).toEqual(Array.from(ABC));
  });

  it('a 404 whose body breaks off is retried, never missing', async () => {
    const s3 = fakeS3(brokenOff(404), brokenOff(404), brokenOff(404));
    const error = await objectStoreError(storeWith(s3).store.get(ABC_SHA256, ABC_SHA256));
    expect(error).toMatchObject({ status: 404, code: 'UND_ERR_SOCKET', attempts: 3 });

    const flaky = fakeS3(brokenOff(404), answer(404, s3Error('NoSuchKey')));
    expect((await storageError(storeWith(flaky).store.get(ABC_SHA256, ABC_SHA256))).kind).toBe(
      'missing',
    );
  });

  it('a body that trickles past timeoutMs times out, though each chunk is quick', async () => {
    const trickle: Reply = () =>
      new Response(
        new ReadableStream<Uint8Array>(
          {
            async pull(controller) {
              await delay(5);
              controller.enqueue(Uint8Array.of(0x61));
            },
          },
          { highWaterMark: 0 },
        ),
        { status: 200 },
      );
    const s3 = fakeS3(trickle, trickle, trickle);
    const { store } = storeWith(s3, { timeoutMs: 60, maxObjectBytes: 1_000_000 });
    const error = await objectStoreError(store.get(ABC_SHA256, ABC_SHA256));
    expect(error).toMatchObject({ status: 200, code: 'timeout', attempts: 3 });
  });

  it('a 2xx other than 200 on a read is no file', async () => {
    for (const [reply, status] of [
      [answer(206, ABC), 206],
      [answer(204), 204],
    ] as const) {
      const s3 = fakeS3(reply, answer(200, ABC));
      const error = await objectStoreError(storeWith(s3).store.get(ABC_SHA256, ABC_SHA256));
      expect(error).toMatchObject({ operation: 'get', status, attempts: 1 });
      expect(s3.calls).toHaveLength(1);
    }
  });
});

describe('options and object names', () => {
  it('objects live at files/<sha256> unless another prefix is given', () => {
    expect(S3_OBJECT_PREFIX).toBe('files/');
    expect(createS3Store(CONFIG).objectName(ABC_SHA256)).toBe(`files/${ABC_SHA256}`);
    const custom = createS3Store(CONFIG, { prefix: 'run-1a2b/files/' });
    expect(custom.objectName(ABC_SHA256)).toBe(`run-1a2b/files/${ABC_SHA256}`);
  });

  it('a prefix is lowercase letters, digits, - and /, ending in /', () => {
    const bad = ['', '/', 'files', '/files/', 'files//', 'Files/', 'files/../', 'a b/', 'a_b/'];
    for (const prefix of [...bad, 'files/./', 'files%2F']) {
      expect(() => createS3Store(CONFIG, { prefix }), JSON.stringify(prefix)).toThrow();
    }
    for (const prefix of ['a/', 'files/', 'run-2026/files/', '0/']) {
      expect(() => createS3Store(CONFIG, { prefix }), prefix).not.toThrow();
    }
  });

  it('attempts, timeoutMs and maxObjectBytes must be sensible numbers', () => {
    const bad: S3StoreOptions[] = [
      { attempts: 0 },
      { attempts: 1.5 },
      { attempts: Number.NaN },
      { timeoutMs: 0 },
      { timeoutMs: -1 },
      { timeoutMs: Number.POSITIVE_INFINITY },
      { maxObjectBytes: -1 },
      { maxObjectBytes: 1.5 },
      { maxObjectBytes: Number.NaN },
    ];
    for (const options of bad) {
      expect(() => createS3Store(CONFIG, options), JSON.stringify(options)).toThrow();
    }
    expect(() =>
      createS3Store(CONFIG, { attempts: 1, timeoutMs: 1, maxObjectBytes: 0 }),
    ).not.toThrow();
  });

  it('an endpoint may end with slashes; one that is more than an http(s) origin is refused unnamed', async () => {
    const s3 = fakeS3(answer(200));
    const store = createS3Store(
      { ...CONFIG, endpoint: 'http://127.0.0.1:9000//' },
      { fetch: s3.fetch },
    );
    await store.checkBucket();
    expect(s3.calls[0]?.url).toBe('http://127.0.0.1:9000/rampart');

    const endpoints = [
      `http://user:${CONFIG.secretAccessKey}@127.0.0.1:9000`,
      'ftp://127.0.0.1:9000',
      'http://127.0.0.1:9000/path',
      'http://127.0.0.1:9000?x=1',
      'not a url',
    ];
    for (const endpoint of endpoints) {
      let thrown: unknown = null;
      try {
        createS3Store({ ...CONFIG, endpoint });
      } catch (error) {
        thrown = error;
      }
      expect(thrown, endpoint).toBeInstanceOf(Error);
      expect(String(thrown), endpoint).not.toContain(CONFIG.secretAccessKey);
    }
  });

  it('a put of empty bytes signs the empty hash and sends an empty body', async () => {
    const s3 = fakeS3(answer(200));
    const stored = await storeWith(s3).store.put(new Uint8Array());
    expect(stored).toEqual({ key: EMPTY_SHA256, sha256: EMPTY_SHA256, size: 0 });
    expect(s3.calls[0]?.headers['x-amz-content-sha256']).toBe(EMPTY_SHA256);
    expect(s3.calls[0]?.url).toBe(`http://127.0.0.1:9000/rampart/files/${EMPTY_SHA256}`);
    expect(s3.calls[0]?.body?.byteLength).toBe(0);
  });
});
