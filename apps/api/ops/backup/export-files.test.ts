import { randomBytes } from 'node:crypto';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { S3Config } from '../../src/config';
import {
  createLocalStore,
  createMemoryStore,
  createS3Store,
  sha256Hex,
  type FileStore,
} from '../../storage';
import { s3TestGate } from '../../storage/testing/s3-env';
import { putRawObject } from '../../storage/testing/s3-objects';
import { EngineError } from './engine';
import { storedFileReader } from './export';
import { suiteTempDir } from '../../src/testing/temp-dir';

const tempDir = suiteTempDir();

// `export`'s file reader: it takes the app's own file store (the folder or the bucket, as the
// install's settings choose it) and reads each file a row names by its storage key, checked
// against that key. A file that is missing or changed refuses the whole export, naming it,
// where a daily backup would leave it out. The bucket's case runs against RustFS at TEST_S3_*
// (ubuntu CI, or the compose RustFS locally) and skips without it, as s3-live.test.ts does.

const gate = s3TestGate(process.env);

function bucket(): S3Config {
  if (gate.state === 'fail') throw new Error(gate.message);
  if (gate.state === 'skip') throw new Error('TEST_S3_* are not set');
  return gate.config;
}

/** Bytes no other test or run writes, so runs sharing a bucket never collide. */
function fresh(label: string): Uint8Array {
  return new TextEncoder().encode(`${label} ${randomBytes(16).toString('hex')}`);
}

async function readAllOf(source: AsyncIterable<Uint8Array>): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const part of source) parts.push(Buffer.from(part));
  return Buffer.concat(parts);
}

async function refusal(promise: Promise<unknown>): Promise<EngineError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof EngineError) return error;
    throw error;
  }
  return expect.unreachable('expected the export to refuse');
}

/**
 * The reader's whole contract on one store: `change(key)` changes the bytes held at `key`, as
 * someone with access to the store could.
 */
async function readsHashChecked(
  store: FileStore,
  change: (key: string) => Promise<void>,
): Promise<void> {
  const first = fresh('first');
  const second = fresh('second');
  const a = await store.put(first);
  const b = await store.put(second);
  const reader = storedFileReader(store);

  // Each file is there and whole: its size, by its key, in the order asked; then its bytes.
  expect(await reader.check([a.key, b.key])).toEqual([
    { sha256: a.key, bytes: first.byteLength },
    { sha256: b.key, bytes: second.byteLength },
  ]);
  expect((await readAllOf(reader.read(a.key))).equals(Buffer.from(first))).toBe(true);

  // A changed one refuses, named by its key, and the whole one isn't named.
  await change(b.key);
  const changed = await refusal(reader.check([a.key, b.key]));
  expect(changed.code).toBe('not_found');
  expect(changed.message).toContain(b.key);
  expect(changed.message).not.toContain(a.key);
  expect(changed.details).toEqual([`a stored file has changed: ${b.key}`]);
  expect((await refusal(readAllOf(reader.read(b.key)))).code).toBe('not_found');

  // A missing one refuses too, and every bad file is named, not just the first.
  const never = sha256Hex(fresh('never stored'));
  const both = await refusal(reader.check([never, a.key, b.key]));
  expect(both.code).toBe('not_found');
  expect(both.details).toEqual([
    `a stored file is missing: ${never}`,
    `a stored file has changed: ${b.key}`,
  ]);
  expect(both.message).toContain(never);
  expect(both.message).toContain(b.key);
}

const temps: string[] = [];
afterEach(async () => {
  for (const dir of temps.splice(0)) await rm(dir, { recursive: true, force: true });
});

describe("export's file reader", () => {
  it('an export reads each file from any store, hash-checked', async () => {
    const memory = createMemoryStore();
    await readsHashChecked(memory, (key) => {
      memory.corrupt(key);
      return Promise.resolve();
    });

    const root = tempDir('m1-reader');
    temps.push(root);
    await readsHashChecked(createLocalStore(root), async (key) => {
      await writeFile(join(root, key.slice(0, 2), key), fresh('tampered'));
    });
  });

  it('nothing to read is nothing to check', async () => {
    expect(await storedFileReader(createMemoryStore()).check([])).toEqual([]);
  });
});

describe.skipIf(gate.state === 'skip')("export's file reader on RustFS", () => {
  it('an export reads each file from the bucket, hash-checked', async () => {
    const config = bucket();
    const store = createS3Store(config);
    await readsHashChecked(store, async (key) => {
      await putRawObject(config, store.objectName(key), fresh('tampered'));
    });
  });
});
