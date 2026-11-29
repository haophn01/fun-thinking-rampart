import { readFileSync } from 'node:fs';
import type { S3Config } from '../../src/config';
import { sha256Hex, type FileStore } from '../../storage';
import { Refusal } from './refusal';
import { endpointOrigin, type FilesMoved } from './report';
import type { StoredFiles } from './source';

// The files (rule 5): before Postgres is touched, each distinct stored file goes to the bucket,
// as uploads do, and is read back with `get(key, sha256)` and compared byte for byte. Puts are
// idempotent by content address and nothing is ever deleted, so a failed run leaves nothing a
// later run trips on.

/** The bucket the tool writes to: the app's S3 store, which also checks the bucket. */
export type MigrationStore = FileStore & { checkBucket(): Promise<void> };

/** How a failure the tool didn't expect is named: its name and message, with no secret. */
export type Describe = (error: unknown) => string;

/** One signed HEAD of the bucket (phase 3); a failure refuses with the store's own reason. */
export async function checkBucket(
  store: MigrationStore,
  s3: Pick<S3Config, 'bucket' | 'endpoint'>,
  describe: Describe,
): Promise<void> {
  try {
    await store.checkBucket();
  } catch (error) {
    throw new Refusal(
      `the bucket ${s3.bucket} at ${endpointOrigin(s3)} failed its check: ${describe(error)}`,
    );
  }
}

function totals(stored: StoredFiles): FilesMoved {
  return {
    versions: stored.versions.length,
    objects: stored.objects.length,
    bytes: stored.objects.reduce((sum, object) => sum + object.size, 0),
  };
}

/** Reads the object back from the bucket and refuses unless it holds exactly what was put. */
async function readBack(
  store: FileStore,
  object: { sha256: string; size: number },
  describe: Describe,
  when: string,
): Promise<Uint8Array> {
  let back: Uint8Array;
  try {
    back = await store.get(object.sha256, object.sha256);
  } catch (error) {
    throw new Refusal(
      `${when}reading the file ${object.sha256} back from the bucket failed: ${describe(error)}`,
    );
  }
  if (back.byteLength !== object.size || sha256Hex(back) !== object.sha256) {
    throw new Refusal(`${when}the bucket gave back other bytes for the file ${object.sha256}`);
  }
  return back;
}

/**
 * Phase 6: each distinct file is read from the files folder again and checked against its
 * SHA-256 (the old app may have changed it since the source phase), put, then read back and
 * compared. A failed put or a different read-back stops the run before the transaction.
 */
export async function moveFiles(
  store: MigrationStore,
  stored: StoredFiles,
  describe: Describe,
): Promise<FilesMoved> {
  for (const object of stored.objects) {
    let bytes: Buffer;
    try {
      bytes = readFileSync(object.path);
    } catch (error) {
      throw new Refusal(`the stored file ${object.path} can't be read again: ${describe(error)}`);
    }
    if (bytes.byteLength !== object.size || sha256Hex(bytes) !== object.sha256) {
      throw new Refusal(
        `the stored file ${object.path} changed during the run: stop the old app, then run again`,
      );
    }
    let put;
    try {
      put = await store.put(bytes);
    } catch (error) {
      throw new Refusal(`the bucket refused the file ${object.sha256}: ${describe(error)}`);
    }
    if (put.key !== object.sha256 || put.sha256 !== object.sha256) {
      throw new Refusal(`the bucket stored the file ${object.sha256} under another key`);
    }
    const back = await readBack(store, object, describe, '');
    if (!Buffer.from(back.buffer, back.byteOffset, back.byteLength).equals(bytes)) {
      throw new Refusal(`the bucket gave back other bytes for the file ${object.sha256}`);
    }
  }
  return totals(stored);
}

/**
 * After the commit: every object is read back once more and checked against its SHA-256 and
 * size, so the report's Files line holds for the bucket as the new app will find it.
 */
export async function reverifyFiles(
  store: FileStore,
  stored: StoredFiles,
  describe: Describe,
): Promise<FilesMoved> {
  for (const object of stored.objects)
    await readBack(store, object, describe, 'after the commit, ');
  return totals(stored);
}
