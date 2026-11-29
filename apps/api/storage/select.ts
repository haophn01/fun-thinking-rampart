import { resolve } from 'node:path';
import type { Config } from '../src/config';
import type { FileStore } from '.';
import { createLocalStore } from './local';
import { createS3Store, type S3StoreOptions } from './s3';

/** What choosing the file store reads from the config. */
export type FileStoreConfig = Pick<Config, 's3' | 'storagePath'>;

/**
 * The app's file store: the bucket whenever the S3_ settings are set, in any mode, and otherwise
 * the folder at STORAGE_PATH (local mode only, since hosted mode needs the S3_ settings). With
 * the bucket, nothing reads or writes STORAGE_PATH. It does no I/O. `options` are the S3 store's
 * test seams; the folder takes none.
 */
export function createFileStore(config: FileStoreConfig, options?: S3StoreOptions): FileStore {
  return config.s3 === null
    ? createLocalStore(config.storagePath)
    : createS3Store(config.s3, options);
}

/**
 * `createFileStore` for a starting server. The bucket is checked first, with one signed HEAD: a
 * wrong key, bucket, region or endpoint rejects here with an ObjectStoreError that names the
 * bucket and the answer, never on the first upload. The folder needs no check, and it still
 * appears only on the first put.
 */
export async function openFileStore(
  config: FileStoreConfig,
  options?: S3StoreOptions,
): Promise<FileStore> {
  if (config.s3 === null) return createLocalStore(config.storagePath);
  const store = createS3Store(config.s3, options);
  await store.checkBucket();
  return store;
}

/**
 * What the startup line `file store opened` says: where the files live, and nothing that opens
 * them. No S3 key, secret or region.
 */
export type FileStoreDescription =
  { store: 's3'; bucket: string; endpoint: string } | { store: 'folder'; path: string };

/** What an endpoint that isn't an http or https URL is called: its text could hold a key. */
const UNPARSABLE_ENDPOINT = 'an unparsable URL';

/**
 * The endpoint's origin (scheme, host and port, as the store's requests reach it), never its
 * text: credentials, a path, a query or a hash in a hand-built config are dropped.
 */
function endpointOrigin(endpoint: string): string {
  const url = URL.canParse(endpoint) ? new URL(endpoint) : null;
  return url !== null && (url.protocol === 'http:' || url.protocol === 'https:')
    ? url.origin
    : UNPARSABLE_ENDPOINT;
}

/**
 * Where `createFileStore(config)` keeps files, for the operator to check at startup: the bucket
 * and the endpoint's origin, or the folder as the absolute path the folder store writes under
 * (resolved as it resolves it). It does no I/O.
 */
export function describeFileStore(config: FileStoreConfig): FileStoreDescription {
  if (config.s3 === null) return { store: 'folder', path: resolve(config.storagePath) };
  return { store: 's3', bucket: config.s3.bucket, endpoint: endpointOrigin(config.s3.endpoint) };
}
