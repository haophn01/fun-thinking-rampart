import { createHash } from 'node:crypto';
import type { S3Config } from '../../src/config';
import { signS3Request } from '../sigv4';

// Raw bucket access for tests: what anyone holding the bucket's keys, or no keys at all, could
// do, with no store and no checks in between. Plain TypeScript with no vitest import, so e2e can
// use it too. Every request gives up after 10 s, its body included.

const TIMEOUT_MS = 10_000;

function objectUrl(config: S3Config, objectName: string): string {
  return `${config.endpoint}/${config.bucket}/${objectName}`;
}

function signedFetch(
  config: S3Config,
  method: 'GET' | 'PUT',
  url: string,
  body?: Uint8Array,
): Promise<Response> {
  const headers = signS3Request({
    method,
    url,
    region: config.region,
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
    now: new Date(),
    payloadSha256: createHash('sha256')
      .update(body ?? new Uint8Array())
      .digest('hex'),
    headers: body === undefined ? {} : { 'content-type': 'application/octet-stream' },
  });
  return fetch(url, {
    method,
    headers,
    redirect: 'manual',
    signal: AbortSignal.timeout(TIMEOUT_MS),
    // A copy on a plain ArrayBuffer: the DOM's BodyInit, which the root tsconfig sees through
    // e2e, doesn't take a Uint8Array over any ArrayBufferLike.
    ...(body === undefined ? {} : { body: new Uint8Array(body) }),
  });
}

/** Writes `bytes` at `objectName` in the bucket, signed. Throws unless S3 answers 2xx. */
export async function putRawObject(
  config: S3Config,
  objectName: string,
  bytes: Uint8Array,
): Promise<void> {
  const response = await signedFetch(config, 'PUT', objectUrl(config, objectName), bytes);
  await response.arrayBuffer();
  if (!response.ok) {
    throw new Error(`The raw PUT of ${objectName} answered ${String(response.status)}`);
  }
}

/** Reads `objectName` from the bucket, signed: its status and body, whatever they are. */
export async function getRawObject(
  config: S3Config,
  objectName: string,
): Promise<{ status: number; bytes: Uint8Array }> {
  const response = await signedFetch(config, 'GET', objectUrl(config, objectName));
  return { status: response.status, bytes: new Uint8Array(await response.arrayBuffer()) };
}

/** The status of an unsigned request to `<endpoint>/<path>` (path such as `rampart/files/…`). */
export async function anonymousStatus(
  config: S3Config,
  path: string,
  method: 'GET' | 'HEAD' | 'PUT' = 'GET',
): Promise<number> {
  const response = await fetch(`${config.endpoint}/${path.replace(/^\/+/, '')}`, {
    method,
    redirect: 'manual',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  await response.arrayBuffer();
  return response.status;
}
