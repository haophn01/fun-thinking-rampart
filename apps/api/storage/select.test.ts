import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server, type ServerResponse } from 'node:http';
import { createServer as createNetServer, type AddressInfo, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';
import {
  createFileStore,
  describeFileStore,
  ObjectStoreError,
  openFileStore,
  sha256Hex,
  type FileStoreConfig,
} from '.';

// Which store the app gets: the bucket whenever the S3_ settings are set, in any mode, and
// otherwise the folder at STORAGE_PATH. The bucket here is a stand-in on a local port that answers
// one status to everything and records each request, so the tests see where each one goes.

const BUCKET = 'rampart-select';
const ACCESS_KEY = 'AKSELECTKEY';
// nosemgrep: generic.secrets.security.detected-generic-secret.detected-generic-secret — a made-up test value, not a secret
const SECRET = 'select-test-s3-secret'; // gitleaks:allow

/** The five S3_ settings, for a bucket at `endpoint`. */
function s3Env(endpoint: string) {
  return {
    S3_ENDPOINT: endpoint,
    S3_BUCKET: BUCKET,
    S3_ACCESS_KEY_ID: ACCESS_KEY,
    S3_SECRET_ACCESS_KEY: SECRET,
    S3_REGION: 'us-east-1',
  };
}

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function scratch(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'rampart-select-'));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

type Listener = Server | ReturnType<typeof createNetServer>;

async function listen(server: Listener): Promise<number> {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return (server.address() as AddressInfo).port;
}

/** Closes `server` after the test, ending the connections it still holds. */
function closeLater(server: Listener) {
  const sockets = new Set<Socket>();
  server.on('connection', (socket: Socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  cleanups.push(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((done) => {
      server.close(() => {
        done();
      });
    });
  });
}

interface Seen {
  method: string;
  url: string;
  /** Signed with the bucket's access key, AWS SigV4. */
  signed: boolean;
  body: Buffer;
}

/**
 * A stand-in bucket on a local port: every request gets `status` and an empty body, and is
 * recorded once its body is in. With `hold`, answers wait until `release()`.
 */
async function startBucket(status: number, { hold = false } = {}) {
  const seen: Seen[] = [];
  const waiting: ServerResponse[] = [];
  let holding = hold;
  const answer = (response: ServerResponse) => {
    response.writeHead(status, { 'content-length': '0' });
    response.end();
  };
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      seen.push({
        method: request.method ?? '',
        url: request.url ?? '',
        signed: (request.headers.authorization ?? '').startsWith(
          `AWS4-HMAC-SHA256 Credential=${ACCESS_KEY}/`,
        ),
        body: Buffer.concat(chunks),
      });
      if (holding) waiting.push(response);
      else answer(response);
    });
  });
  closeLater(server);
  const port = await listen(server);
  return {
    endpoint: `http://127.0.0.1:${String(port)}`,
    seen,
    release() {
      holding = false;
      for (const response of waiting.splice(0)) answer(response);
    },
  };
}

/** A port nothing listens on: the OS picks it, then it is closed again. */
async function closedPort(): Promise<number> {
  const server = createNetServer();
  const port = await listen(server);
  await new Promise<void>((done) => {
    server.close(() => {
      done();
    });
  });
  return port;
}

/** A listener that takes each connection and never answers it. */
async function silentPort(): Promise<number> {
  const server = createNetServer((socket) => socket.resume());
  closeLater(server);
  return listen(server);
}

async function storeError(promise: Promise<unknown>): Promise<ObjectStoreError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ObjectStoreError) return error;
    throw error;
  }
  return expect.unreachable('expected an ObjectStoreError');
}

/** Whether `promise` settles within `ms`. */
async function settlesWithin(promise: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<false>((done) => {
    timer = setTimeout(() => {
      done(false);
    }, ms);
  });
  const settled = promise.then(
    () => true,
    () => true,
  );
  try {
    return await Promise.race([settled, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Waits up to `ms` for `check` to hold, and returns either way. */
async function waitFor(check: () => boolean, ms = 3_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check() && Date.now() < deadline) {
    await new Promise((done) => setTimeout(done, 10));
  }
}

const BYTES = new TextEncoder().encode('evidence the store choice must place');
const SHA = sha256Hex(BYTES);

describe('choosing the file store', () => {
  it('uses the bucket whenever S3 is set', async () => {
    const root = await scratch();
    const bucket = await startBucket(200);

    // No S3_ settings: the folder at STORAGE_PATH, made only by the first put.
    const folderPath = join(root, 'folder');
    const folder = createFileStore(loadConfig({ STORAGE_PATH: folderPath }));
    expect(existsSync(folderPath)).toBe(false);
    const stored = await folder.put(BYTES);
    expect(stored).toEqual({ key: SHA, sha256: SHA, size: BYTES.byteLength });
    expect(existsSync(join(folderPath, SHA.slice(0, 2), SHA))).toBe(true);
    expect(Array.from(await folder.get(SHA, SHA))).toEqual(Array.from(BYTES));
    expect(bucket.seen).toEqual([]);

    // The S3_ settings set, in local mode (HOSTED unset or false) and in hosted mode: the put is
    // one signed PUT to the bucket, it answers what the folder answered, and STORAGE_PATH is
    // never made. (The startup rules, not the choice, hold hosted mode to https.)
    for (const mode of [{}, { HOSTED: 'false' }, { HOSTED: 'true', SERVE_WEB: 'true' }]) {
      const label = JSON.stringify(mode);
      const storagePath = join(root, `unused-${String(bucket.seen.length)}`);
      const config = loadConfig({ ...mode, ...s3Env(bucket.endpoint), STORAGE_PATH: storagePath });
      const before = bucket.seen.length;
      const store = createFileStore(config);
      // Choosing it sends nothing.
      expect(bucket.seen, label).toHaveLength(before);
      expect(await store.put(BYTES), label).toEqual(stored);
      expect(bucket.seen.slice(before), label).toEqual([
        { method: 'PUT', url: `/${BUCKET}/files/${SHA}`, signed: true, body: Buffer.from(BYTES) },
      ]);
      expect(existsSync(storagePath), label).toBe(false);
    }
  });

  it('openFileStore checks the bucket first', { timeout: 60_000 }, async () => {
    const root = await scratch();

    // S3: one signed HEAD of the bucket, and the store only once it is answered.
    const held = await startBucket(200, { hold: true });
    const storagePath = join(root, 'unused');
    const opening = openFileStore(
      loadConfig({ ...s3Env(held.endpoint), STORAGE_PATH: storagePath }),
    );
    await waitFor(() => held.seen.length > 0);
    expect(held.seen.map((seen) => `${seen.method} ${seen.url}`)).toEqual([`HEAD /${BUCKET}`]);
    expect(await settlesWithin(opening, 200)).toBe(false);
    held.release();
    const store = await opening;
    expect(held.seen).toEqual([
      { method: 'HEAD', url: `/${BUCKET}`, signed: true, body: Buffer.alloc(0) },
    ]);
    // It is the bucket's store: a put goes there, and STORAGE_PATH stays unmade.
    await store.put(BYTES);
    expect(held.seen.map((seen) => `${seen.method} ${seen.url}`)).toEqual([
      `HEAD /${BUCKET}`,
      `PUT /${BUCKET}/files/${SHA}`,
    ]);
    expect(existsSync(storagePath)).toBe(false);

    // A refusal rejects at once, after one HEAD: 403 (the keys) and 404 (no such bucket).
    for (const status of [403, 404]) {
      const refusing = await startBucket(status);
      const error = await storeError(openFileStore(loadConfig(s3Env(refusing.endpoint))));
      expect(error, String(status)).toMatchObject({ operation: 'check', status, attempts: 1 });
      expect(error.message, String(status)).toContain(`bucket ${BUCKET}`);
      expect(refusing.seen, String(status)).toHaveLength(1);
    }

    // Nothing answers: a closed port, tried 3 times, and a listener that never answers, which
    // times out. Neither error carries a credential.
    const refused = await storeError(
      openFileStore(loadConfig(s3Env(`http://127.0.0.1:${String(await closedPort())}`))),
    );
    expect(refused).toMatchObject({
      operation: 'check',
      status: null,
      code: 'ECONNREFUSED',
      attempts: 3,
    });
    const silent = await storeError(
      openFileStore(loadConfig(s3Env(`http://127.0.0.1:${String(await silentPort())}`)), {
        timeoutMs: 200,
        attempts: 2,
      }),
    );
    expect(silent).toMatchObject({
      operation: 'check',
      status: null,
      code: 'timeout',
      attempts: 2,
    });
    for (const error of [refused, silent]) {
      const text = `${error.message} ${JSON.stringify(error)} ${error.stack ?? ''}`;
      expect(text).not.toContain(SECRET);
      expect(text).not.toContain(ACCESS_KEY);
      expect(text).not.toContain('Signature=');
    }

    // The folder: nothing is sent and nothing is made; the first put makes it.
    const calls: string[] = [];
    const folderPath = join(root, 'folder');
    const folder = await openFileStore(loadConfig({ STORAGE_PATH: folderPath }), {
      fetch: (url) => {
        calls.push(url);
        return Promise.reject(new Error('the folder store sent a request'));
      },
    });
    expect(calls).toEqual([]);
    expect(existsSync(folderPath)).toBe(false);
    await folder.put(BYTES);
    expect(existsSync(join(folderPath, SHA.slice(0, 2), SHA))).toBe(true);
    expect(calls).toEqual([]);
  });
});

describe('describing the file store', () => {
  /** `apps/api`, which a relative STORAGE_PATH resolves against. */
  const apiRoot = resolve(import.meta.dirname, '..');

  /** A config `loadConfig` would refuse, as a caller could still build one by hand. */
  function handBuilt(endpoint: string): FileStoreConfig {
    return {
      s3: {
        endpoint,
        bucket: BUCKET,
        accessKeyId: ACCESS_KEY,
        secretAccessKey: SECRET,
        region: 'us-east-1',
      },
      storagePath: '/unused',
    };
  }

  it('describes the store without credentials', async () => {
    const root = await scratch();

    // The bucket: its name and the endpoint's origin. Nothing else from the S3_ settings, and
    // neither key, even with STORAGE_PATH set beside them.
    const s3 = loadConfig({ ...s3Env('http://127.0.0.1:5452'), STORAGE_PATH: join(root, 'x') });
    expect(describeFileStore(s3)).toStrictEqual({
      store: 's3',
      bucket: BUCKET,
      endpoint: 'http://127.0.0.1:5452',
    });
    const json = JSON.stringify(describeFileStore(s3));
    expect(json).not.toContain(ACCESS_KEY);
    expect(json).not.toContain(SECRET);

    // The origin is the one the store sends to: case, a default port and a trailing slash
    // normalized, any other port kept, IPv6 in brackets.
    const origins = [
      ['HTTPS://Objects.Example.TEST:443/', 'https://objects.example.test'],
      ['http://objects.example.test:80', 'http://objects.example.test'],
      ['https://objects.example.test:8443', 'https://objects.example.test:8443'],
      ['http://[::1]:9000', 'http://[::1]:9000'],
    ] as const;
    for (const [endpoint, origin] of origins) {
      expect(describeFileStore(loadConfig(s3Env(endpoint))), endpoint).toStrictEqual({
        store: 's3',
        bucket: BUCKET,
        endpoint: origin,
      });
    }

    // An endpoint the config would refuse is never echoed: credentials, a path, a query and a
    // hash are dropped, and one that isn't an http or https URL is named as unparsable.
    const dropped = handBuilt(
      `http://${ACCESS_KEY}:${SECRET}@objects.example.test:9000/files?X-Amz-Credential=${ACCESS_KEY}#${SECRET}`,
    );
    expect(describeFileStore(dropped)).toStrictEqual({
      store: 's3',
      bucket: BUCKET,
      endpoint: 'http://objects.example.test:9000',
    });
    for (const endpoint of [
      `${ACCESS_KEY}:${SECRET}`,
      `s3://${ACCESS_KEY}:${SECRET}@objects.example.test`,
      `ftp://${ACCESS_KEY}:${SECRET}@objects.example.test`,
      'http://objects.example.test:99999',
    ]) {
      expect(describeFileStore(handBuilt(endpoint)), endpoint).toStrictEqual({
        store: 's3',
        bucket: BUCKET,
        endpoint: 'an unparsable URL',
      });
    }

    // A key id that is also the bucket's name, as in the dev settings: the bucket is still named
    // whole, and the description holds nothing more.
    const sameName = loadConfig({ ...s3Env('http://127.0.0.1:5452'), S3_ACCESS_KEY_ID: BUCKET });
    expect(describeFileStore(sameName)).toStrictEqual({
      store: 's3',
      bucket: BUCKET,
      endpoint: 'http://127.0.0.1:5452',
    });

    // The folder: the absolute path the folder store writes under, normalized, and describing it
    // makes nothing. A relative STORAGE_PATH resolves against apps/api; a relative path in a
    // hand-built config against the working directory, as the folder store resolves it.
    expect(
      describeFileStore(loadConfig({ STORAGE_PATH: `${root}/nested/../files` })),
    ).toStrictEqual({ store: 'folder', path: resolve(root, 'files') });
    expect(existsSync(resolve(root, 'files'))).toBe(false);
    expect(describeFileStore(loadConfig({ STORAGE_PATH: 'data/files' }))).toStrictEqual({
      store: 'folder',
      path: resolve(apiRoot, 'data', 'files'),
    });
    expect(describeFileStore({ s3: null, storagePath: 'relative/files' })).toStrictEqual({
      store: 'folder',
      path: resolve('relative/files'),
    });
  });
});
