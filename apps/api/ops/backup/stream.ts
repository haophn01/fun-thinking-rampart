import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open, rm } from 'node:fs/promises';
import {
  BACKUP_FORMAT,
  BackupError,
  CHUNK_BYTES,
  CIPHER,
  HEADER_BYTES,
  encodeHeader,
  fixedHash,
  fixedSchema,
  type BackupFixed,
  type BackupFixedInput,
  type BackupHeader,
  type BackupManifest,
  type BackupSlot,
} from './format';
import {
  decodeEntries,
  encodeEntries,
  type BackupContent,
  type EntryEvent,
  type EntryKind,
} from './entries';
import { readBackupHeader, type BackupHeaderRead } from './relock';
import {
  unlockBackup,
  wrapDataKey,
  type BackupUnlock,
  type SlotKey,
  type UnlockOptions,
} from './slots';

/**
 * Writing and reading a whole backup as streams.
 *
 * The payload, from byte 4096, is the plaintext in 1 MiB chunks, each AES-256-GCM under the
 * backup's data key and written as ciphertext ‖ 16-byte tag. Chunk i's nonce is
 * `noncePrefix (8 bytes) ‖ u32 BE i`, and its AAD `"rampart-chunk-v1" ‖ fixedHash ‖ u8 last`.
 * Exactly one chunk, the final one, has last = 1, and the file ends right after it, so a dropped,
 * swapped, cut or extra chunk fails a tag.
 */

const TAG_BYTES = 16;
const CHUNK_AAD = 'rampart-chunk-v1';
const MAX_CHUNKS = 2 ** 32;

export function chunkNonce(noncePrefix: Buffer, index: number): Buffer {
  if (noncePrefix.length !== 8) throw new RangeError('A nonce prefix is 8 bytes');
  if (!Number.isInteger(index) || index < 0 || index >= MAX_CHUNKS) {
    throw new RangeError('A backup holds at most 2^32 chunks');
  }
  const nonce = Buffer.alloc(12);
  noncePrefix.copy(nonce);
  nonce.writeUInt32BE(index, 8);
  return nonce;
}

export function chunkAad(fixedHash: Buffer, last: boolean): Buffer {
  return Buffer.concat([Buffer.from(CHUNK_AAD, 'utf8'), fixedHash, Buffer.from([last ? 1 : 0])]);
}

function sealChunk(
  key: Buffer,
  prefix: Buffer,
  hash: Buffer,
  index: number,
  plain: Buffer,
  last: boolean,
): Buffer {
  const cipher = createCipheriv(CIPHER, key, chunkNonce(prefix, index), {
    authTagLength: TAG_BYTES,
  });
  cipher.setAAD(chunkAad(hash, last));
  return Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
}

function openChunk(
  key: Buffer,
  prefix: Buffer,
  hash: Buffer,
  index: number,
  sealed: Buffer,
  last: boolean,
): Buffer {
  try {
    const decipher = createDecipheriv(CIPHER, key, chunkNonce(prefix, index), {
      authTagLength: TAG_BYTES,
    });
    decipher.setAAD(chunkAad(hash, last));
    decipher.setAuthTag(sealed.subarray(sealed.length - TAG_BYTES));
    return Buffer.concat([
      decipher.update(sealed.subarray(0, sealed.length - TAG_BYTES)),
      decipher.final(),
    ]);
  } catch {
    throw new BackupError('backup_damaged', `chunk ${String(index)} fails its check`);
  }
}

/** Collects parts and hands back exact-size runs of bytes. */
class Gather {
  private parts: Buffer[] = [];
  length = 0;

  push(part: Uint8Array): void {
    if (part.length === 0) return;
    this.parts.push(Buffer.from(part.buffer, part.byteOffset, part.length));
    this.length += part.length;
  }

  /** The first `count` bytes (at most what is held). */
  shift(count: number): Buffer {
    const all =
      this.parts.length === 1 ? (this.parts[0] ?? Buffer.alloc(0)) : Buffer.concat(this.parts);
    const out = all.subarray(0, count);
    const rest = all.subarray(count);
    this.parts = rest.length > 0 ? [rest] : [];
    this.length = rest.length;
    return Buffer.from(out);
  }
}

/**
 * The payload for `plaintext`: full chunks of `CHUNK_BYTES`, then the final one (1 to
 * `CHUNK_BYTES` bytes) marked last. A full chunk is held until it is known whether more follows.
 * Empty plaintext is refused: a backup always holds its entries.
 */
export async function* encryptChunks(
  plaintext: AsyncIterable<Uint8Array>,
  dataKey: Buffer,
  noncePrefix: string,
  hash: Buffer,
): AsyncIterable<Buffer> {
  const prefix = Buffer.from(noncePrefix, 'hex');
  const pending = new Gather();
  let index = 0;
  for await (const part of plaintext) {
    pending.push(part);
    // Keep at least one byte back, so the chunk that is last is known when the input ends.
    while (pending.length > CHUNK_BYTES) {
      yield sealChunk(dataKey, prefix, hash, index++, pending.shift(CHUNK_BYTES), false);
    }
  }
  if (pending.length === 0) throw new Error('A backup payload holds at least one byte');
  yield sealChunk(dataKey, prefix, hash, index, pending.shift(pending.length), true);
}

/**
 * The plaintext in `payload`, chunk by chunk, each released only after its tag checks. A chunk
 * that fails, a final chunk that is missing or followed by anything, or a payload too short for a
 * chunk is `backup_damaged`.
 */
export async function* decryptChunks(
  payload: AsyncIterable<Uint8Array>,
  dataKey: Buffer,
  noncePrefix: string,
  hash: Buffer,
): AsyncIterable<Buffer> {
  const prefix = Buffer.from(noncePrefix, 'hex');
  const sealedBytes = CHUNK_BYTES + TAG_BYTES;
  const pending = new Gather();
  let index = 0;
  for await (const part of payload) {
    pending.push(part);
    // A whole chunk with more after it isn't the last.
    while (pending.length > sealedBytes) {
      yield openChunk(dataKey, prefix, hash, index++, pending.shift(sealedBytes), false);
    }
  }
  if (pending.length <= TAG_BYTES) {
    throw new BackupError('backup_damaged', 'the backup ends without its final chunk');
  }
  yield openChunk(dataKey, prefix, hash, index, pending.shift(pending.length), true);
}

export interface WriteBackupInput {
  fixed: BackupFixedInput;
  /** One key per slot, from the lock file: the sheet's and the password's. */
  keys: readonly SlotKey[];
  content: BackupContent;
  /** Random bytes, swappable only so a test can pin the output: data key, nonce prefix, nonces. */
  random?: (bytes: number) => Buffer;
}

/** The slots' order in a header: the sheet's, then the password's. */
const SLOT_ORDER = { sheet: 0, password: 1 } as const;

/**
 * A whole backup file, as a stream: the header block, then the payload. A fresh data key and
 * nonce prefix are drawn for every backup, and each slot gets its own nonce.
 */
export async function* backupBytes(input: WriteBackupInput): AsyncIterable<Buffer> {
  const random = input.random ?? randomBytes;
  const dataKey = random(32);
  const fixed: BackupFixed = fixedSchema.parse({
    ...input.fixed,
    cipher: CIPHER,
    chunkBytes: CHUNK_BYTES,
    noncePrefix: random(8).toString('hex'),
  });
  const hash = fixedHash(fixed);
  const keys = [...input.keys].sort((a, b) => SLOT_ORDER[a.method] - SLOT_ORDER[b.method]);
  const slots: BackupSlot[] = keys.map((key) => wrapDataKey(dataKey, key, hash, random(12)));
  if (input.content.manifest.backupId !== fixed.backupId) {
    throw new Error('The manifest is for another backup');
  }
  const header: BackupHeader = { format: BACKUP_FORMAT, fixed, slots };
  yield encodeHeader(header);
  yield* encryptChunks(encodeEntries(input.content), dataKey, fixed.noncePrefix, hash);
}

/**
 * Writes a backup to `path`, which must not exist yet, and syncs it. A failure removes what it
 * wrote, so the name can be tried again; a file already at `path` is never touched (`EEXIST`). The
 * engine writes to `<name>.partial` and renames it only after `verifyBackup`. Returns the size.
 */
export async function writeBackupFile(
  path: string,
  input: WriteBackupInput,
): Promise<{ bytes: number }> {
  const handle = await open(path, 'wx', 0o600);
  let bytes = 0;
  let written = false;
  try {
    for await (const part of backupBytes(input)) {
      await handle.write(part);
      bytes += part.length;
    }
    await handle.sync();
    written = true;
  } finally {
    await handle.close();
    if (!written) await rm(path, { force: true });
  }
  return { bytes };
}

/** An unlocked backup, ready to read. */
export interface OpenedBackup extends BackupHeaderRead {
  /** The slot that opened it. */
  slot: BackupSlot;
  /**
   * Its entries as events (`decodeEntries`), checked against the header as they come. Read it
   * once, to the end: a throw part way means the whole backup failed.
   */
  entries: AsyncIterable<EntryEvent>;
}

/**
 * Opens the backup at `path`: finishes any leftover re-lock, checks the header, and unlocks a slot,
 * all before any payload byte is read. A wrong secret is `unlock_failed` and yields nothing.
 */
export async function openBackup(
  path: string,
  unlock: BackupUnlock,
  options: UnlockOptions = {},
): Promise<OpenedBackup> {
  const read = await readBackupHeader(path);
  const { dataKey, slot } = await unlockBackup(read.header, read.fixedHash, unlock, options);
  return { ...read, slot, entries: readEntries(path, read, dataKey) };
}

async function* readEntries(
  path: string,
  read: BackupHeaderRead,
  dataKey: Buffer,
): AsyncIterable<EntryEvent> {
  const payload = createReadStream(path, { start: HEADER_BYTES, highWaterMark: CHUNK_BYTES });
  try {
    const plaintext = decryptChunks(
      payload,
      dataKey,
      read.header.fixed.noncePrefix,
      read.fixedHash,
    );
    for await (const event of decodeEntries(plaintext)) {
      if (event.type === 'manifest') checkManifest(event.manifest, read.header);
      yield event;
    }
  } finally {
    payload.destroy();
  }
}

/** The manifest must name the backup its header does. */
function checkManifest(manifest: BackupManifest, header: BackupHeader): void {
  const { fixed } = header;
  if (
    manifest.backupId !== fixed.backupId ||
    manifest.rampartVersion !== fixed.rampartVersion ||
    manifest.schema.applied !== fixed.schema.applied ||
    manifest.schema.hash !== fixed.schema.hash
  ) {
    throw new BackupError('backup_damaged', 'the manifest is for another backup');
  }
}

/** What reading a whole backup found. */
export interface BackupSummary extends BackupHeaderRead {
  slot: BackupSlot;
  manifest: BackupManifest;
  entries: { kind: EntryKind; name: string; sha256: string; bytes: number }[];
}

/**
 * Opens and reads the whole backup, keeping nothing but each entry's name, hash and size: the
 * check before a `.partial` becomes a backup, and before a restore is trusted.
 */
export async function verifyBackup(
  path: string,
  unlock: BackupUnlock,
  options: UnlockOptions = {},
): Promise<BackupSummary> {
  const opened = await openBackup(path, unlock, options);
  let manifest: BackupManifest | null = null;
  const entries: BackupSummary['entries'] = [];
  for await (const event of opened.entries) {
    if (event.type === 'manifest') manifest = event.manifest;
    if (event.type === 'end') {
      entries.push({
        kind: event.kind,
        name: event.name,
        sha256: event.sha256,
        bytes: event.bytes,
      });
    }
  }
  if (manifest === null) throw new BackupError('backup_damaged', 'the backup has no manifest');
  return {
    header: opened.header,
    fixedHash: opened.fixedHash,
    bytes: opened.bytes,
    slot: opened.slot,
    manifest,
    entries,
  };
}
