import { createHash } from 'node:crypto';
import { z } from 'zod';

/**
 * Backup file format 1: the header block and the shapes it holds.
 *
 * A backup is one file. Bytes 0–4095 are the header block: the 12 ASCII bytes `RAMPARTBKUP1`, a
 * u32 BE length L (at most 4080), L bytes of UTF-8 JSON, then zeros. The payload follows from byte
 * 4096 (`stream.ts`), and the plaintext it carries is a list of entries (`entries.ts`).
 *
 * Every later Rampart must read every file written to this format, for as long as a shop keeps a
 * backup, so the shapes here are pinned with explicit patterns rather than a library's notion of
 * a uuid or a date. A change to anything here is a new format number.
 */

export const BACKUP_FORMAT = 1;
export const BACKUP_MAGIC = 'RAMPARTBKUP1';
export const HEADER_BYTES = 4096;
/** The most JSON a header block can hold: 4096 − 12 (magic) − 4 (length). */
export const MAX_HEADER_JSON_BYTES = 4080;
/** The plaintext in each payload chunk but the last. */
export const CHUNK_BYTES = 1048576;
export const CIPHER = 'aes-256-gcm';

/** Why a backup can't be read. The engine's error codes of the same names. */
export type BackupErrorCode =
  'backup_damaged' | 'newer_version' | 'unlock_failed' | 'lock_unreadable';

const MESSAGES: Record<BackupErrorCode, string> = {
  backup_damaged: 'The backup file is damaged or was changed.',
  newer_version: 'The backup was made by a newer Rampart.',
  unlock_failed: "The backup can't be opened with what was given.",
  lock_unreadable: "The backup keys file can't be read.",
};

/**
 * A backup, or the lock file, can't be used. The message is fixed per code, and `detail` says
 * where it went wrong for a log; neither ever holds a secret, a key or the file's contents.
 */
export class BackupError extends Error {
  constructor(
    readonly code: BackupErrorCode,
    readonly detail: string = MESSAGES[code],
  ) {
    super(MESSAGES[code]);
    this.name = 'BackupError';
  }
}

export const HEX_16 = /^[0-9a-f]{16}$/;
export const HEX_24 = /^[0-9a-f]{24}$/;
export const HEX_32 = /^[0-9a-f]{32}$/;
export const HEX_64 = /^[0-9a-f]{64}$/;
export const HEX_96 = /^[0-9a-f]{96}$/;
/** A lower-case uuid of any version. */
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** An ISO 8601 UTC time as `Date.toISOString` writes it, the milliseconds optional. */
export const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
/** Rampart's version as `install.json` names it. */
const VERSION = /^\d{1,9}(?:\.\d{1,9}){0,2}$/;

/** scrypt's settings, checked before it ever runs (`kdfProblem` in `slots.ts`). */
export const kdfSchema = z.strictObject({
  name: z.literal('scrypt'),
  N: z.number().int(),
  r: z.number().int(),
  p: z.number().int(),
  salt: z.string().regex(HEX_32),
});
export type KdfParams = z.infer<typeof kdfSchema>;

export const BACKUP_KINDS = ['daily', 'manual', 'update'] as const;
export type BackupKind = (typeof BACKUP_KINDS)[number];

const schemaLevel = z.strictObject({
  applied: z.number().int().nonnegative(),
  hash: z.string().regex(HEX_64),
});

export const fixedSchema = z.strictObject({
  backupId: z.string().regex(UUID),
  installId: z.string().regex(UUID),
  createdAt: z.string().regex(ISO_TIME),
  kind: z.enum(BACKUP_KINDS),
  rampartVersion: z.string().regex(VERSION),
  schema: schemaLevel,
  cipher: z.literal(CIPHER),
  chunkBytes: z.literal(CHUNK_BYTES),
  noncePrefix: z.string().regex(HEX_16),
});
/** The part of the header every slot and chunk is bound to, by `fixedHash`. */
export type BackupFixed = z.infer<typeof fixedSchema>;
/** What a writer chooses; the cipher, chunk size and nonce prefix are the format's. */
export type BackupFixedInput = Omit<BackupFixed, 'cipher' | 'chunkBytes' | 'noncePrefix'>;

export const SLOT_METHODS = ['sheet', 'password'] as const;
export type SlotMethod = (typeof SLOT_METHODS)[number];

export const slotSchema = z
  .strictObject({
    method: z.enum(SLOT_METHODS),
    /** The sheet's uuid, or the password's 16-hex id. */
    id: z
      .string()
      .regex(/^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{16})$/),
    kdf: kdfSchema,
    nonce: z.string().regex(HEX_24),
    /** The 32-byte data key's ciphertext, then its 16-byte tag. */
    wrapped: z.string().regex(HEX_96),
  })
  .refine(({ method, id }) => (method === 'sheet' ? UUID : HEX_16).test(id), {
    message: "a sheet slot's id is a uuid, a password slot's 16 hex",
  });
export type BackupSlot = z.infer<typeof slotSchema>;

export const headerSchema = z.strictObject({
  format: z.literal(BACKUP_FORMAT),
  fixed: fixedSchema,
  slots: z
    .array(slotSchema)
    .min(1)
    .max(SLOT_METHODS.length)
    .refine((slots) => new Set(slots.map(({ method }) => method)).size === slots.length, {
      message: 'one slot per method',
    }),
});
export type BackupHeader = z.infer<typeof headerSchema>;

export const manifestSchema = z.strictObject({
  format: z.literal(BACKUP_FORMAT),
  backupId: z.string().regex(UUID),
  rampartVersion: z.string().regex(VERSION),
  schema: schemaLevel,
  tables: z.record(z.string().min(1).max(128), z.number().int().nonnegative()),
  files: z.array(
    z.strictObject({ sha256: z.string().regex(HEX_64), bytes: z.number().int().nonnegative() }),
  ),
  database: z.strictObject({ tool: z.literal('pg_dump'), format: z.literal('custom') }),
});
/** The first entry: what the backup holds, so a reader can check it all. */
export type BackupManifest = z.infer<typeof manifestSchema>;

/** JSON with every object's keys sorted and no spaces. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

/** SHA-256 of the fixed part as canonical JSON: what every slot and chunk is bound to. */
export function fixedHash(fixed: BackupFixed): Buffer {
  return createHash('sha256').update(canonicalJson(fixed), 'utf8').digest();
}

/** The 4096-byte header block for `header`. Throws if it isn't a valid format 1 header. */
export function encodeHeader(header: BackupHeader): Buffer {
  const checked = headerSchema.parse(header);
  const json = Buffer.from(JSON.stringify(checked), 'utf8');
  if (json.length > MAX_HEADER_JSON_BYTES) {
    throw new RangeError(`The backup header is ${String(json.length)} bytes, over 4080`);
  }
  const block = Buffer.alloc(HEADER_BYTES);
  block.write(BACKUP_MAGIC, 0, 'ascii');
  block.writeUInt32BE(json.length, BACKUP_MAGIC.length);
  json.copy(block, BACKUP_MAGIC.length + 4);
  return block;
}

/**
 * The header in a 4096-byte block, checked before any slow step: a bad magic, L over 4080, bytes
 * after the JSON that aren't zeros, bad JSON, a shape that isn't format 1's, or scrypt settings out
 * of bounds are `backup_damaged`; a `format` above 1 is `newer_version`.
 */
export function decodeHeader(block: Buffer): BackupHeader {
  if (block.length !== HEADER_BYTES) {
    throw new BackupError('backup_damaged', 'the file is shorter than its header');
  }
  if (block.subarray(0, BACKUP_MAGIC.length).toString('latin1') !== BACKUP_MAGIC) {
    throw new BackupError('backup_damaged', 'the file does not start as a Rampart backup');
  }
  const length = block.readUInt32BE(BACKUP_MAGIC.length);
  if (length > MAX_HEADER_JSON_BYTES) {
    throw new BackupError('backup_damaged', 'the header states a length over 4080');
  }
  const start = BACKUP_MAGIC.length + 4;
  if (!block.subarray(start + length).every((byte) => byte === 0)) {
    throw new BackupError('backup_damaged', 'the header block has bytes after its JSON');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(block.subarray(start, start + length)),
    );
  } catch {
    throw new BackupError('backup_damaged', 'the header is not JSON');
  }
  const format = (parsed as { format?: unknown } | null)?.format;
  if (typeof format === 'number' && Number.isInteger(format) && format > BACKUP_FORMAT) {
    throw new BackupError('newer_version', `the backup is format ${String(format)}`);
  }
  const header = headerSchema.safeParse(parsed);
  if (!header.success) {
    throw new BackupError('backup_damaged', 'the header is not a format 1 header');
  }
  for (const slot of header.data.slots) {
    const problem = kdfProblem(slot.kdf);
    if (problem !== null) {
      throw new BackupError(
        'backup_damaged',
        `a slot's scrypt settings are out of bounds (${problem})`,
      );
    }
  }
  return header.data;
}

/** scrypt's memory cap; OpenSSL counts 128·r·(N+2) for V plus 128·r·p for B. */
export const SCRYPT_MAXMEM = 256 * 1024 * 1024;

/**
 * What is wrong with scrypt settings read from a file, or null: N a power of two from 2^14 to
 * 2^20, r 1–32, p 1–16, a 16-byte salt (by the schema), and memory within `SCRYPT_MAXMEM`.
 */
export function kdfProblem(kdf: KdfParams): string | null {
  const { N, r, p } = kdf;
  if (!Number.isInteger(N) || N < 2 ** 14 || N > 2 ** 20 || (N & (N - 1)) !== 0) return 'N';
  if (!Number.isInteger(r) || r < 1 || r > 32) return 'r';
  if (!Number.isInteger(p) || p < 1 || p > 16) return 'p';
  if (!HEX_32.test(kdf.salt)) return 'salt';
  if (128 * r * (N + 2) + 128 * r * p > SCRYPT_MAXMEM) return 'memory';
  return null;
}

/** `Rampart-backup-<YYYYMMDDTHHmmss>Z.rampart`, in UTC. */
export function backupFileName(createdAt: Date): string {
  const stamp = createdAt
    .toISOString()
    .replace(/\.\d{3}Z$/, 'Z')
    .replace(/[-:]/g, '');
  return `Rampart-backup-${stamp}.rampart`;
}

/** A finished backup's file name; anything else in a folder is not one. */
export const BACKUP_FILE_NAME = /^Rampart-backup-\d{8}T\d{6}Z\.rampart$/;
