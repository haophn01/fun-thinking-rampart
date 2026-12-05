import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { deriveKeys } from '../src/security/secrets';
import {
  createLocalStore,
  createMemoryStore,
  getSealed,
  putSealed,
  SEALED_MAGIC,
  SEALED_VERSION,
  StorageError,
  type FileStore,
} from '.';

const MASTER = Buffer.from('0123456789abcdef'.repeat(4), 'hex');
const OTHER_MASTER = Buffer.from('fedcba9876543210'.repeat(4), 'hex');
const KEY = deriveKeys(MASTER).cuiFile;
const OTHER_KEY = deriveKeys(OTHER_MASTER).cuiFile;
/** Text that must never be found in what the store holds or in an error. */
const PLAINTEXT = new TextEncoder().encode(
  'CUI//SP-CTI drawing 4471-B: bracket, titanium, tolerance 0.002 in. '.repeat(40),
);
/** magic (4) + version (1) + nonce (12) before the ciphertext, then the 16-byte tag. */
const HEADER = 17;
const TAG = 16;

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const scratch: string[] = [];

afterEach(async () => {
  for (const dir of scratch.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function integrityError(promise: Promise<unknown>): Promise<StorageError> {
  const error: unknown = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(StorageError);
  const thrown = error as StorageError;
  expect(thrown.kind).toBe('integrity');
  // A refusal never repeats the file: no plaintext, no ciphertext, in its message or name.
  expect(thrown.message).not.toContain('CUI//SP-CTI');
  expect(thrown.message).not.toMatch(/[0-9a-f]{64}/);
  return thrown;
}

/** The stored bytes under `key`, read the way the store hands them out. */
async function storedBytes(store: FileStore, key: string): Promise<Buffer> {
  return Buffer.from(await store.get(key, key));
}

/** `bytes` put back into `store` as its own object: what a changed copy would look like. */
async function putChanged(store: FileStore, bytes: Uint8Array): Promise<string> {
  return (await store.put(bytes)).key;
}

const stores: { name: string; make: () => Promise<FileStore> }[] = [
  { name: 'the memory store', make: () => Promise.resolve(createMemoryStore()) },
  {
    name: 'the folder store',
    make: async () => {
      const dir = await mkdtemp(join(tmpdir(), 'rampart-sealed-'));
      scratch.push(dir);
      return createLocalStore(dir);
    },
  },
];

describe('the sealed store', () => {
  it('a CUI file is sealed with the master key and read back hash-checked', async () => {
    for (const { name, make } of stores) {
      const store = await make();
      const sealed = await putSealed(store, KEY, PLAINTEXT);

      // What it answers: the stored bytes' key, and the plaintext's hash and length.
      expect(sealed.sha256, name).toBe(sha256(PLAINTEXT));
      expect(sealed.size, name).toBe(PLAINTEXT.byteLength);
      expect(sealed.storageKey, name).toMatch(/^[0-9a-f]{64}$/);
      expect(sealed.storageKey, name).not.toBe(sealed.sha256);

      // The stored bytes: RCUI, version 1, a 12-byte nonce, the ciphertext, the 16-byte tag.
      const held = await storedBytes(store, sealed.storageKey);
      expect(sha256(held), name).toBe(sealed.storageKey);
      expect(held.subarray(0, 4).toString('latin1'), name).toBe('RCUI');
      expect(SEALED_MAGIC).toBe('RCUI');
      expect(held[4], name).toBe(1);
      expect(SEALED_VERSION).toBe(1);
      expect(held.length, name).toBe(HEADER + PLAINTEXT.byteLength + TAG);
      // The plaintext is nowhere in what the store holds, not even a short run of it.
      expect(held.includes(Buffer.from(PLAINTEXT)), name).toBe(false);
      expect(held.includes(Buffer.from('CUI//SP-CTI')), name).toBe(false);
      expect(held.includes(Buffer.from('titanium')), name).toBe(false);

      // Read back whole.
      const opened = await getSealed(store, KEY, sealed.storageKey, sealed.sha256);
      expect(Buffer.from(opened).equals(Buffer.from(PLAINTEXT)), name).toBe(true);

      // Two puts of one plaintext: two nonces, so two storage keys, each opening to the same file.
      const again = await putSealed(store, KEY, PLAINTEXT);
      expect(again.storageKey, name).not.toBe(sealed.storageKey);
      expect(again.sha256, name).toBe(sealed.sha256);
      const nonceOf = async (key: string) => (await storedBytes(store, key)).subarray(5, 17);
      expect((await nonceOf(again.storageKey)).equals(await nonceOf(sealed.storageKey))).toBe(
        false,
      );
      expect(Buffer.from(await getSealed(store, KEY, again.storageKey, again.sha256))).toEqual(
        Buffer.from(PLAINTEXT),
      );

      // A wrong master key, and a wrong sha256 (it is bound in as the AAD, then checked).
      await integrityError(getSealed(store, OTHER_KEY, sealed.storageKey, sealed.sha256));
      await integrityError(getSealed(store, KEY, sealed.storageKey, 'b'.repeat(64)));
      await integrityError(getSealed(store, KEY, sealed.storageKey, sha256(new Uint8Array(0))));

      // A flipped byte anywhere: in the nonce, the ciphertext's first and last byte, the tag.
      for (const at of [5, 16, HEADER, HEADER + PLAINTEXT.byteLength - 1, held.length - 1]) {
        const changed = Buffer.from(held);
        changed[at] = (changed[at] ?? 0) ^ 0x01;
        const key = await putChanged(store, changed);
        await integrityError(getSealed(store, KEY, key, sealed.sha256));
      }

      // A bad magic, a bad version, and bytes too short to hold a header and a tag.
      const badMagic = Buffer.from(held);
      badMagic.write('RCUJ', 0, 'latin1');
      await integrityError(getSealed(store, KEY, await putChanged(store, badMagic), sealed.sha256));
      for (const version of [0, 2, 0xff]) {
        const badVersion = Buffer.from(held);
        badVersion[4] = version;
        await integrityError(
          getSealed(store, KEY, await putChanged(store, badVersion), sealed.sha256),
        );
      }
      for (const length of [0, 4, HEADER, HEADER + TAG - 1]) {
        const short = held.subarray(0, length);
        await integrityError(getSealed(store, KEY, await putChanged(store, short), sealed.sha256));
      }
      // A plain file stored under its own hash is not a sealed one.
      const plain = await store.put(PLAINTEXT);
      await integrityError(getSealed(store, KEY, plain.key, plain.sha256));
    }
  });

  it('a changed stored file is refused by the store before it is opened', async () => {
    const store = createMemoryStore();
    const sealed = await putSealed(store, KEY, PLAINTEXT);
    store.corrupt(sealed.storageKey);
    await integrityError(getSealed(store, KEY, sealed.storageKey, sealed.sha256));
  });

  it('a missing stored file stays missing', async () => {
    const store = createMemoryStore();
    const sealed = await putSealed(createMemoryStore(), KEY, PLAINTEXT);
    const error: unknown = await getSealed(store, KEY, sealed.storageKey, sealed.sha256).then(
      () => null,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(StorageError);
    expect((error as StorageError).kind).toBe('missing');
  });

  it('seals any length, and refuses a key that is not 32 bytes', async () => {
    const store = createMemoryStore();
    for (const bytes of [new Uint8Array(0), Uint8Array.of(0), new Uint8Array(70_000).fill(7)]) {
      const sealed = await putSealed(store, KEY, bytes);
      expect(sealed.size).toBe(bytes.byteLength);
      expect(Buffer.from(await getSealed(store, KEY, sealed.storageKey, sealed.sha256))).toEqual(
        Buffer.from(bytes),
      );
    }
    await expect(putSealed(store, KEY.subarray(0, 31), PLAINTEXT)).rejects.toThrow(/32 bytes/);
    const sealed = await putSealed(store, KEY, PLAINTEXT);
    await integrityError(getSealed(store, KEY.subarray(0, 16), sealed.storageKey, sealed.sha256));
  });
});
