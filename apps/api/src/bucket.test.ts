import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { join } from 'node:path';
import { crc32 } from 'node:zlib';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { createS3Store, sha256Hex } from '../storage';
import { s3TestGate } from '../storage/testing/s3-env';
import { getRawObject, putRawObject } from '../storage/testing/s3-objects';
import { buildApp } from './app';
import { loadConfig, type S3Config } from './config';
import {
  FILE_INTEGRITY_MESSAGE,
  auditPageSchema,
  errorEnvelopeSchema,
  evidenceItemResponseSchema,
  evidenceListSchema,
  policyListSchema,
  policyResponseSchema,
} from './contract';
import {
  ADMIN,
  HARNESS_SECRET_KEY,
  signInThroughApi,
  type SessionHeaders,
} from './testing/harness';
import { createHarnessDb, type HarnessDb } from './testing/pg/harness-db';
import { samplePdf, samplePng } from './uploads/testing/samples';
import { suiteTempDir } from './testing/temp-dir';

const tempDir = suiteTempDir();

// The app on its bucket. Each app is built as server.ts builds it, with no store passed, so it
// keeps its files where its config says: the bucket whenever the S3_ settings are set. On RustFS
// (TEST_S3_*: ubuntu CI, or the compose RustFS locally) files go through the bucket byte for byte
// and every read is hash-checked; without the variables those cases skip, and with
// TEST_S3_REQUIRED=true each fails naming the one missing. The outage case needs no RustFS: its
// bucket is a stand-in on a local port that stops answering anything but 503.

const gate = s3TestGate(process.env);

/** The run's RustFS bucket. */
function rustfs(): S3Config {
  if (gate.state === 'fail') throw new Error(gate.message);
  if (gate.state === 'skip') throw new Error('TEST_S3_* are not set');
  return gate.config;
}

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const encoder = new TextEncoder();

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.byteLength, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.byteLength;
  }
  return out;
}

function u32(value: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value);
  return out;
}

const randomHex = () => randomBytes(16).toString('hex');

/** `samplePdf()` with a comment of random hex after its end: a PDF no other test or run sends. */
function uniquePdf(): Uint8Array {
  return concat([samplePdf(), encoder.encode(`%${randomHex()}\n`)]);
}

/** `samplePng()` with a tEXt chunk of random hex before IEND: a PNG no other test or run sends. */
function uniquePng(): Uint8Array {
  const png = samplePng();
  // IEND is the last 12 bytes: its length (0), its type and its CRC.
  const end = png.byteLength - 12;
  const data = concat([encoder.encode('Comment'), Uint8Array.of(0), encoder.encode(randomHex())]);
  const typed = concat([encoder.encode('tEXt'), data]);
  return concat([
    png.subarray(0, end),
    u32(data.byteLength),
    typed,
    u32(crc32(typed)),
    png.subarray(end),
  ]);
}

/** The five S3_ settings for `bucket`, as an operator sets them. */
function s3Env(bucket: S3Config): Record<string, string> {
  return {
    S3_ENDPOINT: bucket.endpoint,
    S3_BUCKET: bucket.bucket,
    S3_ACCESS_KEY_ID: bucket.accessKeyId,
    S3_SECRET_ACCESS_KEY: bucket.secretAccessKey,
    S3_REGION: bucket.region,
  };
}

/** One install: a leased database, and a STORAGE_PATH that nothing has made. */
interface Install {
  base: HarnessDb;
  storagePath: string;
}

async function install(): Promise<Install> {
  const base = await createHarnessDb();
  cleanups.push(() => base.close());
  const dir = tempDir('bucket');
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return { base, storagePath: join(dir, 'files') };
}

/**
 * An app on `target`'s database, built with no store, on the bucket when `bucket` is given and
 * otherwise without the S3_ settings. Every log line it writes is kept in `logs`.
 */
function appOn(target: Install, bucket: S3Config | null) {
  const logs: string[] = [];
  const config = loadConfig({
    DATABASE_URL: target.base.url,
    RAMPART_SECRET_KEY: HARNESS_SECRET_KEY,
    RATE_LIMIT_MULTIPLIER: '1000',
    STORAGE_PATH: target.storagePath,
    ...(bucket === null ? {} : s3Env(bucket)),
  });
  const app = buildApp({
    config,
    db: target.base.db,
    now: () => target.base.clock.now(),
    logStream: {
      write(line: string) {
        logs.push(line);
      },
    },
  });
  cleanups.push(() => app.close());
  return { app, logs };
}

/** First-run setup through the api, two-step sign-in included: the admin's session. */
function setUp(target: Install, app: FastifyInstance): Promise<SessionHeaders> {
  return signInThroughApi(app, '/api/setup', ADMIN, {
    at: target.base.clock.now(),
    secrets: new Map(),
  });
}

function call(
  app: FastifyInstance,
  headers: SessionHeaders,
  method: 'GET' | 'POST',
  url: string,
  body?: unknown,
): Promise<LightMyRequestResponse> {
  return app.inject({
    method,
    url,
    headers: { ...headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
  });
}

function upload(
  app: FastifyInstance,
  headers: SessionHeaders,
  url: string,
  bytes: Uint8Array,
  fileName: string,
): Promise<LightMyRequestResponse> {
  return app.inject({
    method: 'POST',
    url,
    headers: {
      ...headers,
      'content-type': 'application/octet-stream',
      'x-file-name': encodeURIComponent(fileName),
    },
    payload: Buffer.from(bytes),
  });
}

async function newEvidence(app: FastifyInstance, headers: SessionHeaders, title: string) {
  const response = await call(app, headers, 'POST', '/api/evidence', {
    title,
    description: null,
    containsCui: false,
  });
  expect(response.statusCode, response.body).toBe(201);
  return evidenceItemResponseSchema.parse(response.json()).item.id;
}

async function newPolicy(app: FastifyInstance, headers: SessionHeaders, title: string) {
  const response = await call(app, headers, 'POST', '/api/policies', { title, description: null });
  expect(response.statusCode, response.body).toBe(201);
  return policyResponseSchema.parse(response.json()).item.id;
}

const evidenceVersions = (id: string) => `/api/evidence/${id}/versions`;
const policyVersions = (id: string) => `/api/policies/${id}/versions`;
const fileOf = (versions: string, version = 1) => `${versions}/${String(version)}/file`;

function errorOf(response: LightMyRequestResponse) {
  return errorEnvelopeSchema.parse(response.json()).error;
}

function expectBytes(response: LightMyRequestResponse, bytes: Uint8Array, label: string) {
  expect(response.statusCode, `${label}: ${response.body.slice(0, 200)}`).toBe(200);
  expect(new Uint8Array(response.rawPayload), label).toEqual(bytes);
}

function expectIntegrityFailure(response: LightMyRequestResponse, label: string) {
  expect(response.statusCode, label).toBe(500);
  expect(errorOf(response), label).toMatchObject({
    code: 'file_integrity_failed',
    message: FILE_INTEGRITY_MESSAGE,
  });
}

describe.skipIf(gate.state === 'skip')('the app on RustFS', () => {
  it('files go through the bucket byte-identical', async () => {
    const bucket = rustfs();
    const target = await install();
    const { app } = appOn(target, bucket);
    const headers = await setUp(target, app);
    const pdf = uniquePdf();
    const png = uniquePng();

    const evidenceId = await newEvidence(app, headers, 'Firewall export');
    const sent = await upload(app, headers, evidenceVersions(evidenceId), pdf, 'firewall.pdf');
    expect(sent.statusCode, sent.body).toBe(201);
    expect(evidenceItemResponseSchema.parse(sent.json()).item.versions[0]).toMatchObject({
      kind: 'file',
      sha256: sha256Hex(pdf),
      size: pdf.byteLength,
    });
    const policyId = await newPolicy(app, headers, 'Network diagram');
    const posted = await upload(app, headers, policyVersions(policyId), png, 'network.png');
    expect(posted.statusCode, posted.body).toBe(201);
    expect(policyResponseSchema.parse(posted.json()).item.versions[0]).toMatchObject({
      sha256: sha256Hex(png),
      size: png.byteLength,
    });

    // Each download is the upload, byte for byte...
    expectBytes(await call(app, headers, 'GET', fileOf(evidenceVersions(evidenceId))), pdf, 'pdf');
    expectBytes(await call(app, headers, 'GET', fileOf(policyVersions(policyId))), png, 'png');
    // ...kept in the bucket at files/<sha256>, with the same bytes, and STORAGE_PATH never made.
    for (const bytes of [pdf, png]) {
      expect(await getRawObject(bucket, `files/${sha256Hex(bytes)}`)).toEqual({
        status: 200,
        bytes,
      });
    }
    expect(existsSync(target.storagePath)).toBe(false);
  });

  it('a tampered or missing object is file_integrity_failed', async () => {
    const bucket = rustfs();
    const target = await install();
    const { app } = appOn(target, bucket);
    const headers = await setUp(target, app);
    const pdf = uniquePdf();
    const png = uniquePng();
    const evidenceId = await newEvidence(app, headers, 'Scan results');
    expect(
      (await upload(app, headers, evidenceVersions(evidenceId), pdf, 'scan.pdf')).statusCode,
    ).toBe(201);
    const policyId = await newPolicy(app, headers, 'Floor plan');
    expect(
      (await upload(app, headers, policyVersions(policyId), png, 'floor.png')).statusCode,
    ).toBe(201);
    const urls = [fileOf(evidenceVersions(evidenceId)), fileOf(policyVersions(policyId))];
    expectBytes(await call(app, headers, 'GET', urls[0] ?? ''), pdf, 'pdf before');
    expectBytes(await call(app, headers, 'GET', urls[1] ?? ''), png, 'png before');

    // Someone holding the bucket's keys writes other bytes at each object: every read refuses it.
    await putRawObject(bucket, `files/${sha256Hex(pdf)}`, uniquePdf());
    await putRawObject(bucket, `files/${sha256Hex(png)}`, uniquePng());
    for (const url of urls) expectIntegrityFailure(await call(app, headers, 'GET', url), url);

    // A version whose object was never put: its bytes went into another store, never the bucket.
    const lost = encoder.encode(`never in the bucket ${randomHex()}`);
    const lostId = await newEvidence(app, headers, 'Lost file');
    const version = await target.base.seedFileVersion({
      evidenceItemId: lostId,
      bytes: lost,
      fileName: 'lost.txt',
    });
    expect((await getRawObject(bucket, `files/${sha256Hex(lost)}`)).status).toBe(404);
    expectIntegrityFailure(
      await call(app, headers, 'GET', fileOf(evidenceVersions(lostId), version)),
      'never put',
    );
  });

  it('files left in STORAGE_PATH read as missing from the bucket until they are put there', async () => {
    const bucket = rustfs();
    const target = await install();
    // An install that kept its files in the folder...
    const folder = appOn(target, null).app;
    const headers = await setUp(target, folder);
    const pdf = uniquePdf();
    const png = uniquePng();
    const evidenceId = await newEvidence(folder, headers, 'Kept in the folder');
    expect(
      (await upload(folder, headers, evidenceVersions(evidenceId), pdf, 'a.pdf')).statusCode,
    ).toBe(201);
    const policyId = await newPolicy(folder, headers, 'Kept in the folder');
    expect((await upload(folder, headers, policyVersions(policyId), png, 'b.png')).statusCode).toBe(
      201,
    );
    expect(existsSync(target.storagePath)).toBe(true);
    const files: [string, Uint8Array][] = [
      [fileOf(evidenceVersions(evidenceId)), pdf],
      [fileOf(policyVersions(policyId)), png],
    ];

    // ...starts with the S3_ settings: it never reads STORAGE_PATH, so those files are missing.
    const onBucket = appOn(target, bucket).app;
    for (const [url] of files)
      expectIntegrityFailure(await call(onBucket, headers, 'GET', url), url);
    // Nothing was deleted: without the S3_ settings they read as before.
    for (const [url, bytes] of files)
      expectBytes(await call(folder, headers, 'GET', url), bytes, url);
    // Once each file is put in the bucket, as the data-migration tool will, it reads from there.
    const store = createS3Store(bucket);
    for (const [, bytes] of files) await store.put(bytes);
    for (const [url, bytes] of files) {
      expectBytes(await call(onBucket, headers, 'GET', url), bytes, url);
    }
  });
});

const OUTAGE_KEY = 'AKOUTAGEKEY';
// nosemgrep: generic.secrets.security.detected-generic-secret.detected-generic-secret — a made-up test value, not a secret
const OUTAGE_SECRET = 'outage-test-s3-secret-value'; // gitleaks:allow

interface BucketRequest {
  method: string;
  url: string;
  signed: boolean;
  answered: number;
}

/**
 * A stand-in bucket on a local port. While up it takes every PUT (200, storing nothing); once
 * `down()` it answers 503 SlowDown to everything, with an error body that echoes the request's
 * Authorization header and the access key id, as no real bucket should: if any of it reached a
 * log line or an answer, the checks would see it.
 */
async function startOutageBucket() {
  const seen: BucketRequest[] = [];
  let up = true;
  const sockets = new Set<Socket>();
  const server = createServer((request, response) => {
    request.resume();
    request.on('end', () => {
      const authorization = request.headers.authorization ?? '';
      const answered = up && request.method === 'PUT' ? 200 : 503;
      seen.push({
        method: request.method ?? '',
        url: request.url ?? '',
        signed: authorization.startsWith(`AWS4-HMAC-SHA256 Credential=${OUTAGE_KEY}/`),
        answered,
      });
      const body =
        answered === 200
          ? ''
          : `<Error><Code>SlowDown</Code><Message>Reduce your request rate. You sent ${authorization}</Message><AWSAccessKeyId>${OUTAGE_KEY}</AWSAccessKeyId></Error>`;
      response.writeHead(answered, {
        'content-type': 'application/xml',
        'content-length': String(Buffer.byteLength(body)),
      });
      response.end(body);
    });
  });
  server.on('connection', (socket: Socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  cleanups.push(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((done) => {
      server.close(() => {
        done();
      });
    });
  });
  const { port } = server.address() as AddressInfo;
  return {
    bucket: {
      endpoint: `http://127.0.0.1:${String(port)}`,
      bucket: 'rampart-outage',
      accessKeyId: OUTAGE_KEY,
      secretAccessKey: OUTAGE_SECRET,
      region: 'us-east-1',
    } satisfies S3Config,
    seen,
    down() {
      up = false;
    },
  };
}

async function auditTrail(app: FastifyInstance, headers: SessionHeaders) {
  const response = await call(app, headers, 'GET', '/api/audit?limit=200');
  expect(response.statusCode, response.body).toBe(200);
  return auditPageSchema.parse(response.json()).events.map(({ id, action }) => ({ id, action }));
}

describe('the app when its bucket is down', () => {
  it('an unavailable bucket is a 500 that stores nothing', { timeout: 60_000 }, async () => {
    const outage = await startOutageBucket();
    const target = await install();
    const { app, logs } = appOn(target, outage.bucket);
    const headers = await setUp(target, app);

    // While the bucket answers, an evidence file and a policy file are stored.
    const evidenceId = await newEvidence(app, headers, 'Stored while up');
    expect(
      (await upload(app, headers, evidenceVersions(evidenceId), uniquePdf(), 'up.pdf')).statusCode,
    ).toBe(201);
    const policyId = await newPolicy(app, headers, 'Stored while up');
    expect(
      (await upload(app, headers, policyVersions(policyId), uniquePng(), 'up.png')).statusCode,
    ).toBe(201);
    const trail = await auditTrail(app, headers);
    expect(trail.map(({ action }) => action)).toEqual(
      expect.arrayContaining(['evidence.version_added', 'policy.version_added']),
    );
    const stored = outage.seen.length;

    outage.down();
    // An upload: 500 internal_error once the store has tried 3 times. No version and no audit
    // event is written, since the file goes to the bucket before the transaction.
    const uploads = [
      await upload(app, headers, evidenceVersions(evidenceId), uniquePdf(), 'down.pdf'),
      await upload(app, headers, policyVersions(policyId), uniquePng(), 'down.png'),
    ];
    // A download: 500 internal_error, never file_integrity_failed, since the file isn't changed
    // or missing: the bucket is down.
    const downloads = [
      await call(app, headers, 'GET', fileOf(evidenceVersions(evidenceId))),
      await call(app, headers, 'GET', fileOf(policyVersions(policyId))),
    ];
    const failed = [...uploads, ...downloads];
    for (const response of failed) {
      expect(response.statusCode, response.body).toBe(500);
      expect(errorOf(response).code).toBe('internal_error');
    }
    const evidence = evidenceListSchema.parse(
      (await call(app, headers, 'GET', '/api/evidence')).json(),
    );
    expect(evidence.items.find((item) => item.id === evidenceId)?.versions).toHaveLength(1);
    const policies = policyListSchema.parse(
      (await call(app, headers, 'GET', '/api/policies')).json(),
    );
    expect(policies.items.find((item) => item.id === policyId)?.versions).toHaveLength(1);
    expect(await auditTrail(app, headers)).toEqual(trail);

    // Each failure was 3 signed requests the bucket answered 503: two PUTs, then two GETs.
    const tries = outage.seen.slice(stored);
    expect(
      tries.map(
        ({ method, answered, signed }) => `${method} ${String(answered)} ${String(signed)}`,
      ),
    ).toEqual([...Array<string>(6).fill('PUT 503 true'), ...Array<string>(6).fill('GET 503 true')]);

    // The logs name each failure as an ObjectStoreError of the bucket, with its answer, and no
    // line, like no answer, holds the secret, the access key id or a signature, though the bucket
    // echoed them back.
    const logged = logs.filter((line) => line.includes('"type":"ObjectStoreError"'));
    expect(logged).toHaveLength(4);
    for (const line of logged) {
      expect(line).toContain(
        'in bucket rampart-outage failed: HTTP 503 (SlowDown) after 3 attempts',
      );
    }
    for (const text of [...logs, ...failed.map((response) => response.body)]) {
      expect(text).not.toContain(OUTAGE_SECRET);
      expect(text).not.toContain(OUTAGE_KEY);
      expect(text).not.toContain('Signature=');
    }
    expect(existsSync(target.storagePath)).toBe(false);
  });
});
