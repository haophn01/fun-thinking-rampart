import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  CHUNK_BYTES,
  backupBytes,
  backupPasswordId,
  deriveSlotKey,
  formatBackupPassword,
  sheetSecret,
  BACKUP_PASSWORD_ALPHABET,
  type BackupContent,
  type BackupFixedInput,
  type KdfParams,
  type SlotKey,
} from '../index';

/**
 * Makes backup file format 1's pinned sample, `format-1-sample.rampart`, and its record,
 * `format-1-sample.json`: the words, the password and every entry's name, size and SHA-256.
 * Every later Rampart must open the sample (`format.test.ts › the format 1 sample still opens`).
 *
 * Everything in it is made up for the sample and derived from fixed labels, so the same build
 * makes the same bytes: the words, the password, the ids, the salts, the data key, the nonces,
 * the dump, the files and the key. Its words and password open nothing else. Its slots use the
 * product's scrypt settings (N 2^17, r 8, p 1), as a shop's backups do.
 *
 * Run it only to make a new format's sample; format 1's is committed and never remade:
 *   corepack pnpm exec tsx apps/api/ops/backup/testing/make-sample.ts
 */

/** Deterministic stand-in bytes: SHA-256 of a label and a counter, as many as asked. */
export function sampleBytes(label: string): (bytes: number) => Buffer {
  let counter = 0;
  return (bytes) => {
    const parts: Buffer[] = [];
    let have = 0;
    while (have < bytes) {
      const part = createHash('sha256')
        .update(`rampart format-1 sample:${label}:${String(counter++)}`)
        .digest();
      parts.push(part);
      have += part.length;
    }
    return Buffer.concat(parts).subarray(0, bytes);
  };
}

export const SAMPLE_WORDS = ['harbor', 'pelican', 'sprinkler', 'outback', 'velvet', 'quarry'];

/** 32 Crockford characters from the sample's own label. */
export const SAMPLE_PASSWORD = [...sampleBytes('password')(32)]
  .map((byte) => BACKUP_PASSWORD_ALPHABET[byte % 32] ?? '')
  .join('');

const SHEET_ID = 'a0a0a0a0-0000-4000-8000-000000000001';

export const SAMPLE_FIXED: BackupFixedInput = {
  backupId: 'a0a0a0a0-0000-4000-8000-000000000002',
  installId: 'a0a0a0a0-0000-4000-8000-000000000003',
  createdAt: '2026-12-03T00:00:00.000Z',
  kind: 'manual',
  rampartVersion: '1.0.0',
  schema: { applied: 3, hash: createHash('sha256').update('sample schema').digest('hex') },
};

function sampleKdf(label: string): KdfParams {
  return { name: 'scrypt', N: 131072, r: 8, p: 1, salt: sampleBytes(label)(16).toString('hex') };
}

/** The sample's content: a dump just over one chunk, two files and a made-up key. */
export function sampleContent(): BackupContent & { files: Map<string, Buffer>; dump: Buffer } {
  const dump = Buffer.concat([Buffer.from('PGDMP'), sampleBytes('dump')(CHUNK_BYTES + 4321)]);
  const fileBytes = [Buffer.from('A policy, version 1.\n'), sampleBytes('evidence')(5000)];
  const files = new Map(
    fileBytes.map((bytes) => [createHash('sha256').update(bytes).digest('hex'), bytes] as const),
  );
  return {
    dump,
    files,
    manifest: {
      format: 1,
      backupId: SAMPLE_FIXED.backupId,
      rampartVersion: SAMPLE_FIXED.rampartVersion,
      schema: SAMPLE_FIXED.schema,
      tables: { assessment: 1, audit_event: 12, evidence: 2, user: 1 },
      files: [...files].map(([sha256, bytes]) => ({ sha256, bytes: bytes.length })),
      database: { tool: 'pg_dump', format: 'custom' },
    },
    database: dump,
    file: (sha256) => files.get(sha256) ?? Buffer.alloc(0),
    key: Buffer.from(`${sampleBytes('key')(32).toString('hex')}\n`),
  };
}

/** The sample's bytes, as format 1's writer makes them. */
export async function buildSample(): Promise<Buffer> {
  const sheetKdf = sampleKdf('sheet salt');
  const passwordKdf = sampleKdf('password salt');
  const keys: SlotKey[] = [
    {
      method: 'sheet',
      id: SHEET_ID,
      kdf: sheetKdf,
      kek: await deriveSlotKey(sheetSecret(SAMPLE_WORDS), sheetKdf),
    },
    {
      method: 'password',
      id: backupPasswordId(SAMPLE_PASSWORD),
      kdf: passwordKdf,
      kek: await deriveSlotKey(SAMPLE_PASSWORD, passwordKdf),
    },
  ];
  const parts: Buffer[] = [];
  for await (const part of backupBytes({
    fixed: SAMPLE_FIXED,
    keys,
    content: sampleContent(),
    random: sampleBytes('random'),
  })) {
    parts.push(part);
  }
  return Buffer.concat(parts);
}

/** The record committed beside the sample. */
export interface SampleRecord {
  about: string;
  file: string;
  bytes: number;
  sha256: string;
  words: string[];
  /** The password as printed, a group per item. */
  passwordGroups: string[];
  fixed: BackupFixedInput;
  entries: { kind: string; name: string; bytes: number; sha256: string }[];
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export function sampleRecord(file: Buffer): SampleRecord {
  const content = sampleContent();
  const manifest = Buffer.from(JSON.stringify(content.manifest));
  const entry = (kind: string, name: string, bytes: Buffer) => ({
    kind,
    name,
    bytes: bytes.length,
    sha256: sha256(bytes),
  });
  const count = 3 + content.manifest.files.length;
  return {
    about:
      "Backup file format 1's pinned sample, made by make-sample.ts. Every later Rampart must open it. Its words and password are made up for it and open nothing else.",
    file: 'format-1-sample.rampart',
    bytes: file.length,
    sha256: sha256(file),
    words: SAMPLE_WORDS,
    passwordGroups: formatBackupPassword(SAMPLE_PASSWORD).split('-'),
    fixed: SAMPLE_FIXED,
    entries: [
      entry('manifest', 'manifest.json', manifest),
      entry('database', 'database.dump', content.dump),
      ...[...content.files].map(([name, bytes]) => entry('file', name, bytes)),
      entry('key', 'rampart-secret.key', Buffer.from(content.key)),
      entry('end', 'end', Buffer.from(`{"entries":${String(count)}}`)),
    ],
  };
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = await buildSample();
  writeFileSync(fileURLToPath(new URL('./format-1-sample.rampart', import.meta.url)), file);
  writeFileSync(
    fileURLToPath(new URL('./format-1-sample.json', import.meta.url)),
    `${JSON.stringify(sampleRecord(file), null, 2)}\n`,
  );
  console.log(`format-1-sample.rampart: ${String(file.length)} bytes, sha256 ${sha256(file)}`);
}
