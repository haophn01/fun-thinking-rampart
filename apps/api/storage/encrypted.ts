import { createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } from 'node:crypto';
import { sha256Hex, StorageError, type FileStore } from '.';

// The sealed store: CUI evidence files kept locked with the install's master key, on top of any
// `FileStore` (the folder, the bucket or the memory store). The store still only sees bytes named
// by their own SHA-256; what it holds for a CUI file is this envelope:
//
//   "RCUI" | 0x01 | nonce (12) | AES-256-GCM ciphertext | tag (16)
//
// The AAD is `rampart-cui-file-v1:` plus the plaintext's SHA-256 in hex, so a sealed file opens
// only as the file its version row names. The key is `deriveKeys(master).cuiFile`.

/** The first four stored bytes of every sealed file. */
export const SEALED_MAGIC = 'RCUI';
/** The format byte after the magic. A new format gets a new number. */
export const SEALED_VERSION = 1;

const ALGORITHM = 'aes-256-gcm';
const KEY_BYTES = 32;
const MAGIC = Buffer.from(SEALED_MAGIC, 'latin1');
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const HEADER_BYTES = MAGIC.length + 1 + NONCE_BYTES;
const AAD_PREFIX = 'rampart-cui-file-v1:';

/** What `putSealed` answers: where the sealed bytes are, and what the plaintext is. */
export interface SealedFile {
  /** The stored (sealed) bytes' SHA-256: the key the store holds them under. */
  storageKey: string;
  /** The plaintext's SHA-256, which users and the SSP see. */
  sha256: string;
  /** The plaintext's length in bytes. */
  size: number;
}

/** One message for every refusal: it never repeats the file, its name or its hash. */
const UNOPENABLE = "The stored CUI file couldn't be opened with this install's key";

const aadFor = (sha256: string) => Buffer.from(`${AAD_PREFIX}${sha256}`, 'latin1');

/** `plaintext` sealed under `key` with a fresh random nonce. */
function seal(key: Buffer, plaintext: Uint8Array, sha256: string): Buffer {
  if (key.length !== KEY_BYTES) throw new RangeError('The CUI file key must be 32 bytes');
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, nonce, { authTagLength: TAG_BYTES });
  cipher.setAAD(aadFor(sha256));
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([MAGIC, Buffer.of(SEALED_VERSION), nonce, ciphertext, cipher.getAuthTag()]);
}

/** Opens `sealed` as the file whose SHA-256 is `sha256`; anything else is `integrity`. */
function open(key: Buffer, sealed: Uint8Array, sha256: string): Buffer {
  const bytes = Buffer.from(sealed.buffer, sealed.byteOffset, sealed.byteLength);
  if (
    key.length !== KEY_BYTES ||
    bytes.length < HEADER_BYTES + TAG_BYTES ||
    !timingSafeEqual(bytes.subarray(0, MAGIC.length), MAGIC) ||
    bytes[MAGIC.length] !== SEALED_VERSION
  ) {
    throw new StorageError('integrity', UNOPENABLE);
  }
  const nonce = bytes.subarray(MAGIC.length + 1, HEADER_BYTES);
  const ciphertext = bytes.subarray(HEADER_BYTES, bytes.length - TAG_BYTES);
  const tag = bytes.subarray(bytes.length - TAG_BYTES);
  let plaintext: Buffer;
  try {
    const decipher = createDecipheriv(ALGORITHM, key, nonce, { authTagLength: TAG_BYTES });
    decipher.setAAD(aadFor(sha256));
    decipher.setAuthTag(tag);
    plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw new StorageError('integrity', UNOPENABLE);
  }
  // The tag already binds the hash through the AAD; the bytes are checked against it anyway.
  if (sha256Hex(plaintext) !== sha256) throw new StorageError('integrity', UNOPENABLE);
  return plaintext;
}

/**
 * Seals `plaintext` under `key` (`deriveKeys(master).cuiFile`) and puts the sealed bytes in
 * `store`. Each call uses a new nonce, so one plaintext put twice gets two storage keys.
 */
export async function putSealed(
  store: FileStore,
  key: Buffer,
  plaintext: Uint8Array,
): Promise<SealedFile> {
  const sha256 = sha256Hex(plaintext);
  const stored = await store.put(seal(key, plaintext, sha256));
  return { storageKey: stored.key, sha256, size: plaintext.byteLength };
}

/**
 * Reads the sealed bytes at `storageKey`, hash-checked by the store, then opens them and checks
 * the plaintext against `sha256`. A missing file stays `missing`; a changed file, a bad magic or
 * version, a failed tag, a wrong key or a wrong hash is `integrity`.
 */
export async function getSealed(
  store: FileStore,
  key: Buffer,
  storageKey: string,
  sha256: string,
): Promise<Uint8Array> {
  const sealed = await store.get(storageKey, storageKey);
  return Uint8Array.from(open(key, sealed, sha256));
}
