import { randomBytes } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import type { S3Config } from '../src/config';
import { createLocalStore, sha256Hex, StorageError } from '.';
import { createS3Store, ObjectStoreError, S3_OBJECT_PREFIX } from './s3';
import { s3TestGate } from './testing/s3-env';
import { anonymousStatus, getRawObject, putRawObject } from './testing/s3-objects';
import { suiteTempDir } from '../src/testing/temp-dir';

const tempDir = suiteTempDir();

// The S3 store against a real bucket: RustFS, at TEST_S3_* (ubuntu CI, or the compose RustFS
// locally). Without the variables the suite is skipped; with TEST_S3_REQUIRED=true and one
// missing, each case fails naming it. Every case writes objects only it can name: their bytes
// are random, so their SHA-256 keys are too, and runs sharing a bucket never collide.

const gate = s3TestGate(process.env);

function bucket(): S3Config {
  if (gate.state === 'fail') throw new Error(gate.message);
  if (gate.state === 'skip') throw new Error('TEST_S3_* are not set');
  return gate.config;
}

/** Bytes no other test or run writes. */
function fresh(label: string): Uint8Array {
  return new TextEncoder().encode(`${label} ${randomBytes(16).toString('hex')}`);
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

describe.skipIf(gate.state === 'skip')('S3 store on RustFS', () => {
  it('objects in the bucket are checked on every read', async () => {
    const config = bucket();
    const store = createS3Store(config);
    const bytes = fresh('evidence');
    const stored = await store.put(bytes);

    // The put lands at files/<sha256>, holding exactly the bytes.
    const name = store.objectName(stored.key);
    expect(name).toBe(`${S3_OBJECT_PREFIX}${sha256Hex(bytes)}`);
    expect(name).toBe(`files/${stored.sha256}`);
    expect(await getRawObject(config, name)).toEqual({ status: 200, bytes });

    // Someone holding the keys writes other bytes there: every read catches it.
    await putRawObject(config, name, fresh('tampered'));
    expect((await storageError(store.get(stored.key, stored.sha256))).kind).toBe('integrity');

    // The next put of the file repairs the object.
    expect(await store.put(bytes)).toEqual(stored);
    expect(Array.from(await store.get(stored.key, stored.sha256))).toEqual(Array.from(bytes));
    expect(await getRawObject(config, name)).toEqual({ status: 200, bytes });

    // An object bigger than any upload is refused, and an unknown key is missing.
    const small = createS3Store(config, { maxObjectBytes: 16 });
    const big = fresh('more than sixteen bytes');
    const bigSha = sha256Hex(big);
    await putRawObject(config, small.objectName(bigSha), big);
    expect((await storageError(small.get(bigSha, bigSha))).kind).toBe('integrity');
    const unknown = sha256Hex(fresh('never stored'));
    expect((await storageError(store.get(unknown, unknown))).kind).toBe('missing');
  });

  it('the bucket is private', async () => {
    const config = bucket();
    const store = createS3Store(config);
    const bytes = fresh('private');
    const stored = await store.put(bytes);
    const name = `files/${sha256Hex(bytes)}`;
    // The object is there for anyone holding the keys...
    expect(await getRawObject(config, name)).toEqual({ status: 200, bytes });
    // ...and for no one else, nor can anyone else see the bucket.
    expect(await anonymousStatus(config, `${config.bucket}/${name}`)).toBe(403);
    expect(await anonymousStatus(config, config.bucket, 'HEAD')).toBe(403);
    expect(Array.from(await store.get(stored.key, stored.sha256))).toEqual(Array.from(bytes));
  });

  it('checkBucket tells the problems apart', async () => {
    const config = bucket();
    await expect(createS3Store(config).checkBucket()).resolves.toBeUndefined();

    const missingBucket = `rampart-missing-${randomBytes(4).toString('hex')}`;
    const missing = await objectStoreError(
      createS3Store({ ...config, bucket: missingBucket }).checkBucket(),
    );
    expect(missing).toMatchObject({ operation: 'check', status: 404, attempts: 1 });
    expect(missing.message).toContain(missingBucket);

    const wrongSecret = `wrong-${randomBytes(12).toString('hex')}`;
    const denied = await objectStoreError(
      createS3Store({ ...config, secretAccessKey: wrongSecret }).checkBucket(),
    );
    expect(denied).toMatchObject({ operation: 'check', status: 403, attempts: 1 });
    const texts = [
      denied.message,
      String(denied),
      denied.stack ?? '',
      JSON.stringify(denied),
      inspect(denied, { showHidden: true, depth: 10 }),
    ];
    for (const text of texts) {
      expect(text).not.toContain(wrongSecret);
      expect(text).not.toContain(config.secretAccessKey);
      expect(text).not.toContain('Signature=');
    }
  });

  it("keys match the local store's", async () => {
    const config = bucket();
    const root = tempDir('s3-live');
    try {
      const local = createLocalStore(join(root, 'files'));
      const s3 = createS3Store(config);
      const bytes = fresh('same answer');
      const fromS3 = await s3.put(bytes);
      expect(fromS3).toEqual(await local.put(bytes));
      expect(Array.from(await s3.get(fromS3.key, fromS3.sha256))).toEqual(Array.from(bytes));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
