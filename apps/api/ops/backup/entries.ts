import { createHash, type Hash } from 'node:crypto';
import { BackupError, manifestSchema, type BackupManifest } from './format';

/**
 * The plaintext inside a backup: its entries, in a fixed order.
 *
 * `manifest.json`, `database.dump`, each file (named by its SHA-256, in the manifest's order),
 * `rampart-secret.key`, then `end`. Each entry is a u8 kind, a u16 BE name length and the name,
 * its bytes as pieces (a u32 BE length above 0, then the bytes) ended by a u32 0, and the 32-byte
 * SHA-256 of its bytes. The end entry's bytes are `{"entries":<n>}`, n counting the entries
 * before it. A reader refuses anything else as `backup_damaged`.
 */

export const ENTRY_KINDS = { manifest: 1, database: 2, file: 3, key: 4, end: 5 } as const;
export type EntryKind = keyof typeof ENTRY_KINDS;

const KIND_BY_CODE = new Map<number, EntryKind>(
  Object.entries(ENTRY_KINDS).map(([kind, code]) => [code, kind as EntryKind]),
);

const FIXED_NAMES: Record<Exclude<EntryKind, 'file'>, string> = {
  manifest: 'manifest.json',
  database: 'database.dump',
  key: 'rampart-secret.key',
  end: 'end',
};

/** The largest piece a writer makes; a reader streams pieces of any size. */
export const MAX_PIECE_BYTES = 1048576;
/** Entries a reader holds whole: the manifest (it lists every file) and the end. */
const MAX_MANIFEST_BYTES = 64 * 1024 * 1024;
const MAX_END_BYTES = 64;

export type EntrySource = Uint8Array | Iterable<Uint8Array> | AsyncIterable<Uint8Array>;

/** What a backup holds, as its writer hands it over. */
export interface BackupContent {
  manifest: BackupManifest;
  /** pg_dump's custom-format output. */
  database: EntrySource;
  /** A file's bytes, asked for by its SHA-256, in the manifest's order. */
  file: (sha256: string) => EntrySource;
  /** `rampart-secret.key` as it is on disk. */
  key: Uint8Array;
}

/** One step of reading the entries: a start, its bytes in parts, then its end once checked. */
export type EntryEvent =
  | { type: 'start'; kind: EntryKind; name: string }
  | { type: 'data'; kind: EntryKind; bytes: Buffer }
  | { type: 'end'; kind: EntryKind; name: string; sha256: string; bytes: number }
  /** Right after the manifest's end: the manifest, checked against its schema. */
  | { type: 'manifest'; manifest: BackupManifest };

function u8(value: number): Buffer {
  return Buffer.from([value]);
}
function u16(value: number): Buffer {
  const bytes = Buffer.alloc(2);
  bytes.writeUInt16BE(value);
  return bytes;
}
function u32(value: number): Buffer {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(value);
  return bytes;
}

async function* pieces(source: EntrySource): AsyncIterable<Uint8Array> {
  if (source instanceof Uint8Array) {
    yield source;
    return;
  }
  yield* source;
}

/**
 * The bytes of one entry. Each piece is at most `MAX_PIECE_BYTES`; empty input pieces are
 * skipped, since a zero length ends the entry. `check` sees the entry's SHA-256 and size before
 * the hash is written, and throws to stop a backup whose input changed while it was read.
 */
async function* encodeEntry(
  kind: EntryKind,
  name: string,
  source: EntrySource,
  check?: (sha256: string, bytes: number) => void,
): AsyncIterable<Buffer> {
  const nameBytes = Buffer.from(name, 'utf8');
  yield Buffer.concat([u8(ENTRY_KINDS[kind]), u16(nameBytes.length), nameBytes]);
  const hash = createHash('sha256');
  let total = 0;
  for await (const piece of pieces(source)) {
    for (let at = 0; at < piece.length; at += MAX_PIECE_BYTES) {
      const part = Buffer.from(
        piece.buffer,
        piece.byteOffset + at,
        Math.min(MAX_PIECE_BYTES, piece.length - at),
      );
      hash.update(part);
      total += part.length;
      yield Buffer.concat([u32(part.length), part]);
    }
  }
  const digest = hash.digest();
  check?.(digest.toString('hex'), total);
  yield Buffer.concat([u32(0), digest]);
}

/**
 * A backup's plaintext, entry by entry. The manifest's JSON is written as given; each file must
 * hash to its name and be the manifest's size, or the writer throws (the file changed on disk).
 */
export async function* encodeEntries(content: BackupContent): AsyncIterable<Buffer> {
  const manifest = manifestSchema.parse(content.manifest);
  yield* encodeEntry(
    'manifest',
    FIXED_NAMES.manifest,
    Buffer.from(JSON.stringify(manifest), 'utf8'),
  );
  yield* encodeEntry('database', FIXED_NAMES.database, content.database);
  for (const file of manifest.files) {
    yield* encodeEntry('file', file.sha256, content.file(file.sha256), (sha256, bytes) => {
      if (sha256 !== file.sha256 || bytes !== file.bytes) {
        throw new Error(`The file ${file.sha256} changed while it was backed up`);
      }
    });
  }
  yield* encodeEntry('key', FIXED_NAMES.key, content.key);
  const count = 3 + manifest.files.length;
  yield* encodeEntry('end', FIXED_NAMES.end, Buffer.from(`{"entries":${String(count)}}`, 'utf8'));
}

/** Pulls exact byte counts from a stream of parts. */
class ByteReader {
  private readonly parts: Buffer[] = [];
  private buffered = 0;
  private done = false;
  private readonly iterator: AsyncIterator<Uint8Array>;

  constructor(source: AsyncIterable<Uint8Array>) {
    this.iterator = source[Symbol.asyncIterator]();
  }

  /** Reads more into the buffer; false at the end of the stream. */
  private async fill(): Promise<boolean> {
    if (this.done) return false;
    const next = await this.iterator.next();
    if (next.done === true) {
      this.done = true;
      return false;
    }
    const part = Buffer.from(next.value.buffer, next.value.byteOffset, next.value.length);
    if (part.length > 0) {
      this.parts.push(part);
      this.buffered += part.length;
    }
    return true;
  }

  private take(count: number): Buffer {
    const out = Buffer.allocUnsafe(count);
    let at = 0;
    while (at < count) {
      const part = this.parts[0];
      if (part === undefined) break;
      const used = Math.min(part.length, count - at);
      part.copy(out, at, 0, used);
      at += used;
      if (used === part.length) this.parts.shift();
      else this.parts[0] = part.subarray(used);
    }
    this.buffered -= count;
    return out;
  }

  /** Exactly `count` bytes; the stream ending first is a damaged backup. */
  async exactly(count: number): Promise<Buffer> {
    while (this.buffered < count) {
      if (!(await this.fill())) throw new BackupError('backup_damaged', 'the entries end early');
    }
    return this.take(count);
  }

  /** Between 1 and `max` bytes, whatever is at hand; the stream ending first is damage. */
  async some(max: number): Promise<Buffer> {
    while (this.buffered === 0) {
      if (!(await this.fill())) throw new BackupError('backup_damaged', 'the entries end early');
    }
    return this.take(Math.min(max, this.buffered));
  }

  async atEnd(): Promise<boolean> {
    while (this.buffered === 0) {
      if (!(await this.fill())) return true;
    }
    return false;
  }
}

/** The kind that may come after `previous`, given how many files are still owed. */
function nextKind(previous: EntryKind | null, filesLeft: number): EntryKind {
  switch (previous) {
    case null:
      return 'manifest';
    case 'manifest':
      return 'database';
    case 'database':
    case 'file':
      return filesLeft > 0 ? 'file' : 'key';
    case 'key':
      return 'end';
    case 'end':
      throw new BackupError('backup_damaged', 'there is data after the end entry');
  }
}

/**
 * Reads a backup's plaintext as events. Each entry's bytes are passed on as they arrive; its end
 * comes only once its SHA-256 matches. The order, the names, the files against the manifest, the
 * end's count and nothing after it are all checked, and anything else throws `backup_damaged`. A
 * caller that writes bytes out must treat a throw as the whole backup failing.
 */
export async function* decodeEntries(
  plaintext: AsyncIterable<Uint8Array>,
): AsyncIterable<EntryEvent> {
  const reader = new ByteReader(plaintext);
  let previous: EntryKind | null = null;
  let manifest: BackupManifest | null = null;
  let fileIndex = 0;
  let count = 0;

  while (previous !== 'end') {
    const filesLeft = manifest === null ? 0 : manifest.files.length - fileIndex;
    const expected = nextKind(previous, filesLeft);
    const head = await reader.exactly(3);
    const kind = KIND_BY_CODE.get(head.readUInt8(0));
    if (kind !== expected) {
      throw new BackupError('backup_damaged', `entry ${String(count + 1)} is out of order`);
    }
    const name = (await reader.exactly(head.readUInt16BE(1))).toString('utf8');
    const expectedName = kind === 'file' ? manifest?.files[fileIndex]?.sha256 : FIXED_NAMES[kind];
    if (name !== expectedName) {
      throw new BackupError('backup_damaged', `entry ${String(count + 1)} has the wrong name`);
    }
    yield { type: 'start', kind, name };

    const hash: Hash = createHash('sha256');
    const kept: Buffer[] = [];
    const keep = kind === 'manifest' || kind === 'end';
    const limit = kind === 'manifest' ? MAX_MANIFEST_BYTES : MAX_END_BYTES;
    let total = 0;
    for (;;) {
      let left = (await reader.exactly(4)).readUInt32BE(0);
      if (left === 0) break;
      if (keep && total + left > limit) {
        throw new BackupError('backup_damaged', `the ${kind} entry is too large`);
      }
      while (left > 0) {
        const bytes = await reader.some(Math.min(left, MAX_PIECE_BYTES));
        left -= bytes.length;
        total += bytes.length;
        hash.update(bytes);
        if (keep) kept.push(bytes);
        else yield { type: 'data', kind, bytes };
      }
    }
    const sha256 = hash.digest('hex');
    const stated = (await reader.exactly(32)).toString('hex');
    if (stated !== sha256) {
      throw new BackupError('backup_damaged', `entry ${String(count + 1)} fails its hash`);
    }
    if (kind === 'file') {
      const listed = manifest?.files[fileIndex];
      if (listed === undefined || sha256 !== name || total !== listed.bytes) {
        throw new BackupError(
          'backup_damaged',
          `file entry ${String(fileIndex + 1)} is not its manifest's`,
        );
      }
      fileIndex += 1;
    }
    if (keep) {
      const bytes = Buffer.concat(kept);
      yield { type: 'data', kind, bytes };
      if (kind === 'end' && bytes.toString('utf8') !== `{"entries":${String(count)}}`) {
        throw new BackupError('backup_damaged', 'the end entry has the wrong count');
      }
      if (kind === 'manifest') manifest = parseManifest(bytes);
    }
    yield { type: 'end', kind, name, sha256, bytes: total };
    if (kind === 'manifest' && manifest !== null) yield { type: 'manifest', manifest };
    previous = kind;
    count += 1;
  }
  if (!(await reader.atEnd())) {
    throw new BackupError('backup_damaged', 'there is data after the end entry');
  }
}

function parseManifest(bytes: Buffer): BackupManifest {
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new BackupError('backup_damaged', 'the manifest is not JSON');
  }
  const manifest = manifestSchema.safeParse(parsed);
  if (!manifest.success) throw new BackupError('backup_damaged', 'the manifest is not format 1');
  return manifest.data;
}
