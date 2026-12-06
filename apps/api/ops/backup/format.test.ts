import { createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  readFileSync,
  rmSync,
  statSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  BACKUP_FILE_NAME,
  BACKUP_MAGIC,
  BackupError,
  CHUNK_BYTES,
  HEADER_BYTES,
  backupFileName,
  backupPasswordId,
  deriveSlotKey,
  encodeHeader,
  encryptChunks,
  fixedHash,
  newKdf,
  scryptKey,
  sheetSecret,
  verifyBackup,
  wrapDataKey,
  writeBackupFile,
  type BackupContent,
  type BackupFixedInput,
  type BackupHeader,
  type BackupUnlock,
  type KdfParams,
  type SlotKey,
} from './index';
import { openBackup, readBackupHeader, relockBackup, type StoredSlotKey } from './index';
import { suiteTempDir } from '../../src/testing/temp-dir';

const tempDir = suiteTempDir();

const WORDS = ['wizard', 'oxygen', 'unwrapped', 'tulip', 'jockey', 'yo-yo'];
const OTHER_WORDS = ['wizard', 'oxygen', 'unwrapped', 'tulip', 'jockey', 'zoom'];
const PASSWORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // gitleaks:allow (a made-up test value)
const OTHER_PASSWORD = '0123456789ABCDEFGHJKMNPQRSTVWXY0'; // gitleaks:allow (a made-up test value)
/** Tests may use scrypt's smallest allowed cost; the sample and the product use the defaults. */
const FAST = { N: 2 ** 14 };

let folder: string;
let keys: { sheet: SlotKey; password: SlotKey };

/** Deterministic stand-in bytes: SHA-256 of a label and a counter, as long as asked. */
function seeded(label: string): (bytes: number) => Buffer {
  let counter = 0;
  return (bytes) => {
    const parts: Buffer[] = [];
    let have = 0;
    while (have < bytes) {
      const part = createHash('sha256')
        .update(`${label}:${String(counter++)}`)
        .digest();
      parts.push(part);
      have += part.length;
    }
    return Buffer.concat(parts).subarray(0, bytes);
  };
}

async function slotKey(
  method: 'sheet' | 'password',
  id: string,
  secret: string,
  kdf: KdfParams,
): Promise<SlotKey> {
  return { method, id, kdf, kek: await deriveSlotKey(secret, kdf) };
}

function fixedInput(overrides: Partial<BackupFixedInput> = {}): BackupFixedInput {
  return {
    backupId: randomUUID(),
    installId: '22222222-2222-4222-8222-222222222222',
    createdAt: '2026-12-03T12:34:56.000Z',
    kind: 'manual',
    rampartVersion: '1.0.0',
    schema: { applied: 3, hash: 'ab'.repeat(32) },
    ...overrides,
  };
}

interface Plain {
  manifest: BackupContent['manifest'];
  database: Buffer;
  files: Map<string, Buffer>;
  key: Buffer;
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** A content whose database spans more than two chunks, with two files and a made-up key. */
function makePlain(backupId: string, random: (bytes: number) => Buffer = randomBytes): Plain {
  const database = random(2 * CHUNK_BYTES + 12_345);
  const fileBytes = [random(70_000), Buffer.from('a short evidence file\n')];
  const files = new Map(fileBytes.map((bytes) => [sha256(bytes), bytes] as const));
  return {
    manifest: {
      format: 1,
      backupId,
      rampartVersion: '1.0.0',
      schema: { applied: 3, hash: 'ab'.repeat(32) },
      tables: { assessment: 1, audit_event: 42, user: 2 },
      files: [...files].map(([hash, bytes]) => ({ sha256: hash, bytes: bytes.length })),
      database: { tool: 'pg_dump', format: 'custom' },
    },
    database,
    files,
    // Made up for the test: the shape of rampart-secret.key, never a real key.
    key: Buffer.from(`${random(32).toString('hex')}\n`),
  };
}

function content(plain: Plain): BackupContent {
  return {
    manifest: plain.manifest,
    // In pieces, as a dump arrives from pg_dump's stdout.
    database: (async function* () {
      for (let at = 0; at < plain.database.length; at += 300_000) {
        await Promise.resolve();
        yield plain.database.subarray(at, at + 300_000);
      }
    })(),
    file: (hash) => {
      const bytes = plain.files.get(hash);
      if (bytes === undefined) throw new Error(`no file ${hash}`);
      return bytes;
    },
    key: plain.key,
  };
}

async function writeSample(
  name: string,
  options: { fixed?: Partial<BackupFixedInput>; plain?: Plain } = {},
): Promise<{ path: string; plain: Plain; fixed: BackupFixedInput }> {
  const fixed = fixedInput(options.fixed);
  const plain = options.plain ?? makePlain(fixed.backupId);
  const path = join(folder, name);
  await writeBackupFile(path, {
    fixed,
    keys: [keys.sheet, keys.password],
    content: content(plain),
  });
  return { path, plain, fixed };
}

interface ReadEntry {
  kind: string;
  name: string;
  data: Buffer;
  sha256: string;
}

/** Every entry, its bytes gathered: only for small test backups. */
async function readAll(path: string, unlock: BackupUnlock): Promise<ReadEntry[]> {
  const opened = await openBackup(path, unlock);
  const entries: ReadEntry[] = [];
  let parts: Buffer[] = [];
  for await (const event of opened.entries) {
    if (event.type === 'start') parts = [];
    if (event.type === 'data') parts.push(event.bytes);
    if (event.type === 'end') {
      entries.push({
        kind: event.kind,
        name: event.name,
        data: Buffer.concat(parts),
        sha256: event.sha256,
      });
    }
  }
  return entries;
}

function expectedEntries(plain: Plain): { kind: string; name: string; data: Buffer }[] {
  const manifest = Buffer.from(JSON.stringify(plain.manifest));
  return [
    { kind: 'manifest', name: 'manifest.json', data: manifest },
    { kind: 'database', name: 'database.dump', data: plain.database },
    ...plain.manifest.files.map(({ sha256: hash }) => ({
      kind: 'file',
      name: hash,
      data: plain.files.get(hash) ?? Buffer.alloc(0),
    })),
    { kind: 'key', name: 'rampart-secret.key', data: plain.key },
  ];
}

const sheetUnlock: BackupUnlock = { method: 'sheet', words: WORDS };
const passwordUnlock: BackupUnlock = { method: 'password', password: PASSWORD };

beforeAll(async () => {
  folder = tempDir('format');
  const sheetId = '33333333-3333-4333-8333-333333333333';
  keys = {
    sheet: await slotKey('sheet', sheetId, sheetSecret(WORDS), newKdf(FAST)),
    password: await slotKey('password', backupPasswordId(PASSWORD), PASSWORD, newKdf(FAST)),
  };
});

afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});

async function expectRefused(promise: Promise<unknown>, code: string): Promise<void> {
  const error: unknown = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(BackupError);
  expect((error as BackupError).code).toBe(code);
}

describe('a backup opens with either unlock method', () => {
  it('gives back every entry byte for byte with the words and with the password', async () => {
    const { path, plain } = await writeSample('either.rampart');
    const expected = expectedEntries(plain);
    for (const unlock of [
      sheetUnlock,
      {
        method: 'sheet',
        words: ['1. WIZARD', 'Oxygen,', ' unwrapped', 'tulip', 'jockey', 'yo-yo'],
      },
      passwordUnlock,
      { method: 'password', password: 'O123-4567-89ab-cdef-ghjk-mnpq-rstv-wxyz' }, // gitleaks:allow (made up)
    ] satisfies BackupUnlock[]) {
      const entries = await readAll(path, unlock);
      expect(entries.map(({ kind, name }) => ({ kind, name }))).toEqual(
        [...expected, { kind: 'end', name: 'end' }].map(({ kind, name }) => ({ kind, name })),
      );
      expected.forEach((entry, at) => {
        expect(entries[at]?.data.equals(entry.data)).toBe(true);
        expect(entries[at]?.sha256).toBe(sha256(entry.data));
      });
      expect(entries.at(-1)?.data.toString()).toBe('{"entries":5}');
    }
  });

  it('opens with the keys this computer keeps, the password first', async () => {
    const { path, plain } = await writeSample('this-computer.rampart');
    const lock = {
      password: {
        id: keys.password.id,
        kdf: keys.password.kdf,
        kek: keys.password.kek.toString('hex'),
      },
      sheet: { id: keys.sheet.id, kdf: keys.sheet.kdf, kek: keys.sheet.kek.toString('hex') },
    };
    const opened = await openBackup(path, { method: 'lock', lock });
    expect(opened.slot.method).toBe('password');
    const sheetOnly = await openBackup(path, {
      method: 'lock',
      lock: { ...lock, password: { ...lock.password, id: 'ffffffffffffffff' } },
    });
    expect(sheetOnly.slot.method).toBe('sheet');
    const summary = await verifyBackup(path, { method: 'lock', lock });
    expect(summary.manifest).toEqual(plain.manifest);
    expect(summary.entries).toHaveLength(6);
  });

  it('writes the header the contract describes', async () => {
    const { path, fixed } = await writeSample('header.rampart');
    const { header, bytes } = await readBackupHeader(path);
    expect(bytes).toBe(statSync(path).size);
    expect(header.format).toBe(1);
    expect(header.fixed).toEqual({
      ...fixed,
      cipher: 'aes-256-gcm',
      chunkBytes: 1048576,
      noncePrefix: expect.stringMatching(/^[0-9a-f]{16}$/) as unknown,
    });
    expect(header.slots.map(({ method, id }) => ({ method, id }))).toEqual([
      { method: 'sheet', id: keys.sheet.id },
      { method: 'password', id: keys.password.id },
    ]);
    for (const slot of header.slots) {
      expect(slot.nonce).toMatch(/^[0-9a-f]{24}$/);
      expect(slot.wrapped).toMatch(/^[0-9a-f]{96}$/);
    }
  });
});

describe('a wrong secret opens nothing', () => {
  it('is unlock_failed for the wrong words, the wrong password or another computer', async () => {
    const { path } = await writeSample('wrong.rampart');
    const wrong: BackupUnlock[] = [
      { method: 'sheet', words: OTHER_WORDS },
      { method: 'sheet', words: ['not', 'six', 'list', 'words', 'at', 'all'] },
      { method: 'sheet', words: WORDS.slice(0, 5) },
      { method: 'password', password: OTHER_PASSWORD },
      { method: 'password', password: 'not a backup password' },
      {
        method: 'lock',
        lock: {
          password: { id: 'ffffffffffffffff', kdf: keys.password.kdf, kek: 'ab'.repeat(32) },
          sheet: null,
        },
      },
    ];
    for (const unlock of wrong) {
      const error: unknown = await openBackup(path, unlock).then(
        () => null,
        (caught: unknown) => caught,
      );
      expect(error).toBeInstanceOf(BackupError);
      expect((error as BackupError).code).toBe('unlock_failed');
      const said = `${String(error)} ${JSON.stringify(error)}`;
      for (const secret of [...OTHER_WORDS, OTHER_PASSWORD]) expect(said).not.toContain(secret);
    }
  });

  it('is unlock_failed when the words open another sheet', async () => {
    const otherSheet = await slotKey('sheet', randomUUID(), sheetSecret(OTHER_WORDS), newKdf(FAST));
    const fixed = fixedInput();
    const path = join(folder, 'other-sheet.rampart');
    await writeBackupFile(path, {
      fixed,
      keys: [otherSheet, keys.password],
      content: content(makePlain(fixed.backupId)),
    });
    await expectRefused(openBackup(path, sheetUnlock), 'unlock_failed');
    await expect(openBackup(path, { method: 'sheet', words: OTHER_WORDS })).resolves.toBeDefined();
  });
});

/** A byte of `path` flipped in place. */
function flipByte(path: string, at: number): void {
  const bytes = readFileSync(path);
  bytes[at] = (bytes[at] ?? 0) ^ 0x01;
  writeFileSync(path, bytes);
}

/** The offset of `text` in the file's header JSON. */
function headerOffset(path: string, text: string): number {
  const at = readFileSync(path).subarray(0, HEADER_BYTES).indexOf(text);
  expect(at).toBeGreaterThan(0);
  return at;
}

const CIPHER_CHUNK = CHUNK_BYTES + 16;

describe('any change to a backup is refused', () => {
  /** A fresh backup, changed by `change`, then read to the end with `unlock`. */
  async function refusedAfter(
    name: string,
    change: (path: string) => void,
    unlock: BackupUnlock,
    code: string,
  ): Promise<void> {
    const { path } = await writeSample(`${name}.rampart`);
    change(path);
    await expectRefused(verifyBackup(path, unlock), code);
  }

  it('refuses a flipped byte in the fixed part', async () => {
    // A digit of createdAt: still a valid header, so only the bound hash can notice.
    const change = (path: string) => {
      flipByte(path, headerOffset(path, '2026-12-03T12:34:56') + 3);
    };
    await refusedAfter('fixed-words', change, sheetUnlock, 'unlock_failed');
    await refusedAfter('fixed-password', change, passwordUnlock, 'unlock_failed');
    const lock = {
      password: {
        id: keys.password.id,
        kdf: keys.password.kdf,
        kek: keys.password.kek.toString('hex'),
      },
      sheet: { id: keys.sheet.id, kdf: keys.sheet.kdf, kek: keys.sheet.kek.toString('hex') },
    };
    // With the exact keys, a slot that won't open can only be a changed file.
    await refusedAfter('fixed-lock', change, { method: 'lock', lock }, 'backup_damaged');
  });

  it('refuses a flipped byte in a slot', async () => {
    const { path } = await writeSample('slot.rampart');
    const { header } = await readBackupHeader(path);
    const sheetSlot = header.slots[0]?.wrapped ?? '';
    const passwordSlot = header.slots[1]?.wrapped ?? '';
    // One hex digit of each wrapped key changed, keeping the header valid JSON.
    const bytes = readFileSync(path);
    for (const wrapped of [sheetSlot, passwordSlot]) {
      const at = bytes.indexOf(wrapped) + 10;
      bytes[at] = bytes[at] === 0x30 ? 0x31 : 0x30;
    }
    writeFileSync(path, bytes);
    await expectRefused(verifyBackup(path, sheetUnlock), 'unlock_failed');
    await expectRefused(verifyBackup(path, passwordUnlock), 'unlock_failed');
  });

  it('refuses a flipped byte in any chunk or in a tag', async () => {
    const offsets = [
      HEADER_BYTES, // the first chunk's first byte
      HEADER_BYTES + CIPHER_CHUNK + 500, // inside the second chunk
      HEADER_BYTES + CIPHER_CHUNK - 1, // the first chunk's tag
      -1, // the final chunk's tag
      -30, // inside the final chunk
    ];
    for (const [index, offset] of offsets.entries()) {
      await refusedAfter(
        `chunk-${String(index)}`,
        (path) => {
          flipByte(path, offset >= 0 ? offset : statSync(path).size + offset);
        },
        passwordUnlock,
        'backup_damaged',
      );
    }
  });

  it('refuses a truncated file, a dropped final chunk and a trailing byte', async () => {
    const cuts: [string, (path: string) => void][] = [
      [
        'short-by-one',
        (path) => {
          truncateSync(path, statSync(path).size - 1);
        },
      ],
      [
        'header-only',
        (path) => {
          truncateSync(path, HEADER_BYTES);
        },
      ],
      [
        'inside-header',
        (path) => {
          truncateSync(path, 2000);
        },
      ],
      [
        'no-final-chunk',
        (path) => {
          truncateSync(path, HEADER_BYTES + 2 * CIPHER_CHUNK);
        },
      ],
      [
        'trailing-byte',
        (path) => {
          appendFileSync(path, Buffer.from([0]));
        },
      ],
      [
        'trailing-chunk',
        (path) => {
          appendFileSync(path, randomBytes(CIPHER_CHUNK));
        },
      ],
    ];
    for (const [name, cut] of cuts) {
      await refusedAfter(name, cut, passwordUnlock, 'backup_damaged');
    }
  });

  it('refuses two chunks swapped', async () => {
    await refusedAfter(
      'swapped',
      (path) => {
        const bytes = readFileSync(path);
        const first = Buffer.from(bytes.subarray(HEADER_BYTES, HEADER_BYTES + CIPHER_CHUNK));
        const second = Buffer.from(
          bytes.subarray(HEADER_BYTES + CIPHER_CHUNK, HEADER_BYTES + 2 * CIPHER_CHUNK),
        );
        second.copy(bytes, HEADER_BYTES);
        first.copy(bytes, HEADER_BYTES + CIPHER_CHUNK);
        writeFileSync(path, bytes);
      },
      passwordUnlock,
      'backup_damaged',
    );
  });

  /** One entry's bytes as format 1 lays them out. */
  function entryBytes(kind: number, name: string, data: Buffer): Buffer {
    const nameBytes = Buffer.from(name);
    const head = Buffer.alloc(3);
    head.writeUInt8(kind, 0);
    head.writeUInt16BE(nameBytes.length, 1);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const pieces = data.length > 0 ? [length, data] : [];
    return Buffer.concat([
      head,
      nameBytes,
      ...pieces,
      Buffer.alloc(4),
      createHash('sha256').update(data).digest(),
    ]);
  }

  /** A correctly encrypted backup around `plaintext`, whatever it holds. */
  async function writeRaw(name: string, plaintext: Buffer, backupId: string): Promise<string> {
    const fixed = fixedInput({ backupId });
    const random = seeded(name);
    const header: BackupHeader = {
      format: 1,
      fixed: {
        ...fixed,
        cipher: 'aes-256-gcm',
        chunkBytes: CHUNK_BYTES,
        noncePrefix: random(8).toString('hex'),
      },
      slots: [],
    };
    const hash = fixedHash(header.fixed);
    const dataKey = random(32);
    header.slots = [wrapDataKey(dataKey, keys.password, hash, random(12))];
    const chunks: Buffer[] = [];
    const plain = (async function* () {
      await Promise.resolve();
      yield plaintext;
    })();
    for await (const chunk of encryptChunks(plain, dataKey, header.fixed.noncePrefix, hash)) {
      chunks.push(chunk);
    }
    const path = join(folder, name);
    writeFileSync(path, Buffer.concat([encodeHeader(header), ...chunks]));
    return path;
  }

  it('refuses entries out of order, missing, extra, or with a bad hash', async () => {
    const backupId = randomUUID();
    const fileData = Buffer.from('one evidence file');
    const fileHash = sha256(fileData);
    const manifest = Buffer.from(
      JSON.stringify({
        format: 1,
        backupId,
        rampartVersion: '1.0.0',
        schema: { applied: 3, hash: 'ab'.repeat(32) },
        tables: { user: 1 },
        files: [{ sha256: fileHash, bytes: fileData.length }],
        database: { tool: 'pg_dump', format: 'custom' },
      }),
    );
    const m = entryBytes(1, 'manifest.json', manifest);
    const d = entryBytes(2, 'database.dump', Buffer.from('a dump'));
    const f = entryBytes(3, fileHash, fileData);
    const k = entryBytes(4, 'rampart-secret.key', Buffer.from('made-up key\n'));
    const end = (count: number) =>
      entryBytes(5, 'end', Buffer.from(`{"entries":${String(count)}}`));
    const badHash = Buffer.from(f);
    badHash[badHash.length - 1] = (badHash.at(-1) ?? 0) ^ 1;
    const wrongName = entryBytes(3, 'ab'.repeat(32), fileData);

    // The control: in order, it opens.
    const good = await writeRaw('raw-good.rampart', Buffer.concat([m, d, f, k, end(4)]), backupId);
    await expect(verifyBackup(good, passwordUnlock)).resolves.toBeDefined();

    const bad: [string, Buffer[]][] = [
      ['database-first', [d, m, f, k, end(4)]],
      ['key-before-file', [m, d, k, f, end(4)]],
      ['no-database', [m, f, k, end(3)]],
      ['no-file', [m, d, k, end(3)]],
      ['file-twice', [m, d, f, f, k, end(5)]],
      ['no-key', [m, d, f, end(3)]],
      ['no-end', [m, d, f, k]],
      ['wrong-count', [m, d, f, k, end(5)]],
      ['after-end', [m, d, f, k, end(4), Buffer.from([0])]],
      ['bad-hash', [m, d, badHash, k, end(4)]],
      ['file-not-its-hash', [m, d, wrongName, k, end(4)]],
    ];
    // A manifest naming another backup.
    const otherManifest = entryBytes(
      1,
      'manifest.json',
      Buffer.from(manifest.toString().replace(backupId, randomUUID())),
    );
    bad.push(['other-manifest', [otherManifest, d, f, k, end(4)]]);
    for (const [name, parts] of bad) {
      const path = await writeRaw(`raw-${name}.rampart`, Buffer.concat(parts), backupId);
      await expectRefused(verifyBackup(path, passwordUnlock), 'backup_damaged');
    }
  });
});

/** A header block for `json`, laid out as format 1 says, `length` overriding the stated L. */
function headerBlock(json: string, options: { magic?: string; length?: number } = {}): Buffer {
  const block = Buffer.alloc(HEADER_BYTES);
  block.write(options.magic ?? BACKUP_MAGIC, 0, 'ascii');
  const body = Buffer.from(json);
  block.writeUInt32BE(options.length ?? body.length, 12);
  body.copy(block, 16, 0, Math.min(body.length, HEADER_BYTES - 16));
  return block;
}

describe('the header is checked before any slow step', () => {
  it('refuses a bad header without running scrypt', async () => {
    const { path } = await writeSample('bounds.rampart');
    const bytes = readFileSync(path);
    const length = bytes.readUInt32BE(12);
    const good = JSON.parse(bytes.subarray(16, 16 + length).toString()) as BackupHeader;
    const payload = bytes.subarray(HEADER_BYTES);

    const withKdf = (kdf: Partial<KdfParams>) =>
      JSON.stringify({
        ...good,
        slots: good.slots.map((slot) => ({ ...slot, kdf: { ...slot.kdf, ...kdf } })),
      });
    const cases: [string, Buffer, string][] = [
      ['L over 4080', headerBlock(JSON.stringify(good), { length: 4081 }), 'backup_damaged'],
      [
        'a bad magic',
        headerBlock(JSON.stringify(good), { magic: 'RAMPARTBKUP2' }),
        'backup_damaged',
      ],
      ['not JSON', headerBlock('{"format":1,'), 'backup_damaged'],
      ['format 2', headerBlock(JSON.stringify({ ...good, format: 2 })), 'newer_version'],
      ['format 2, any shape', headerBlock('{"format":2,"anything":true}'), 'newer_version'],
      ['N 2^21', headerBlock(withKdf({ N: 2 ** 21 })), 'backup_damaged'],
      ['N 2^13', headerBlock(withKdf({ N: 2 ** 13 })), 'backup_damaged'],
      ['N not a power of two', headerBlock(withKdf({ N: 3 * 2 ** 14 })), 'backup_damaged'],
      ['r 0', headerBlock(withKdf({ r: 0 })), 'backup_damaged'],
      ['r 33', headerBlock(withKdf({ r: 33 })), 'backup_damaged'],
      ['p 17', headerBlock(withKdf({ p: 17 })), 'backup_damaged'],
      ['p 0', headerBlock(withKdf({ p: 0 })), 'backup_damaged'],
      ['a 15-byte salt', headerBlock(withKdf({ salt: '00'.repeat(15) })), 'backup_damaged'],
      ['over 256 MiB', headerBlock(withKdf({ N: 2 ** 20, r: 32 })), 'backup_damaged'],
      ['another KDF', headerBlock(withKdf({ name: 'argon2id' } as never)), 'backup_damaged'],
      ['format 0', headerBlock(JSON.stringify({ ...good, format: 0 })), 'backup_damaged'],
      ['no format', headerBlock(JSON.stringify({ ...good, format: undefined })), 'backup_damaged'],
      [
        'two password slots',
        headerBlock(JSON.stringify({ ...good, slots: [good.slots[1], good.slots[1]] })),
        'backup_damaged',
      ],
      [
        'a sheet slot with a password id',
        headerBlock(
          JSON.stringify({
            ...good,
            slots: [{ ...good.slots[0], id: keys.password.id }, good.slots[1]],
          }),
        ),
        'backup_damaged',
      ],
      [
        'another chunk size',
        headerBlock(JSON.stringify({ ...good, fixed: { ...good.fixed, chunkBytes: 65536 } })),
        'backup_damaged',
      ],
      [
        'an unknown field',
        headerBlock(JSON.stringify({ ...good, fixed: { ...good.fixed, extra: 1 } })),
        'backup_damaged',
      ],
      [
        'bytes after the JSON',
        (() => {
          const block = headerBlock(JSON.stringify(good));
          block[HEADER_BYTES - 1] = 1;
          return block;
        })(),
        'backup_damaged',
      ],
      [
        'not UTF-8',
        (() => {
          const block = headerBlock(JSON.stringify(good));
          block[16 + 5] = 0xff;
          return block;
        })(),
        'backup_damaged',
      ],
    ];
    const runs: KdfParams[] = [];
    const deriveKey = async (secret: string, kdf: KdfParams) => {
      runs.push(kdf);
      return deriveSlotKey(secret, kdf);
    };
    for (const [name, block, code] of cases) {
      const changed = join(folder, `bounds-${name.replace(/\W+/g, '-')}.rampart`);
      writeFileSync(changed, Buffer.concat([block, payload]));
      await expectRefused(openBackup(changed, passwordUnlock, { deriveKey }), code);
    }
    expect(runs).toEqual([]);
    // The control: the same file unchanged runs scrypt once, at the slot's settings.
    await openBackup(path, passwordUnlock, { deriveKey });
    expect(runs).toEqual([keys.password.kdf]);
  });
});

describe('a backup is written whole or not at all', () => {
  it('never overwrites a file, and stops and cleans up when a file changes while it is read', async () => {
    const { path, fixed, plain } = await writeSample('once.rampart');
    const before = readFileSync(path);
    await expect(
      writeBackupFile(path, { fixed, keys: [keys.sheet, keys.password], content: content(plain) }),
    ).rejects.toMatchObject({ code: 'EEXIST' });
    expect(readFileSync(path).equals(before)).toBe(true);

    const changed = makePlain(fixed.backupId);
    const [first] = changed.manifest.files;
    if (first === undefined) throw new Error('no file');
    changed.files.set(first.sha256, Buffer.from('changed on disk since it was counted'));
    await expect(
      writeBackupFile(join(folder, 'changed.rampart'), {
        fixed,
        keys: [keys.sheet, keys.password],
        content: content(changed),
      }),
    ).rejects.toThrow(/changed while it was backed up/);
    // What it had written is gone, so the same name can be tried again.
    expect(existsSync(join(folder, 'changed.rampart'))).toBe(false);

    await expect(
      writeBackupFile(join(folder, 'other-manifest.rampart'), {
        fixed: { ...fixed, backupId: randomUUID() },
        keys: [keys.sheet, keys.password],
        content: content(plain),
      }),
    ).rejects.toThrow(/another backup/);
    expect(existsSync(join(folder, 'other-manifest.rampart'))).toBe(false);
  });

  it('names a backup by its UTC time', () => {
    expect(backupFileName(new Date('2026-12-03T04:05:06.789Z'))).toBe(
      'Rampart-backup-20261203T040506Z.rampart',
    );
    expect(BACKUP_FILE_NAME.test('Rampart-backup-20261203T040506Z.rampart')).toBe(true);
    for (const name of [
      'Rampart-backup-20261203T040506Z.rampart.partial',
      'Rampart-backup-20261203T040506Z.rampart.relock',
      'rampart-backup-20261203T040506Z.rampart',
    ]) {
      expect(BACKUP_FILE_NAME.test(name)).toBe(false);
    }
  });
});

describe('the slot key comes from scrypt with the recorded settings', () => {
  it('is scrypt as RFC 7914 defines it', async () => {
    // RFC 7914 section 12, the fourth vector: its first 32 bytes, since scrypt's last step is
    // PBKDF2 and a shorter output is a prefix of a longer one.
    const key = await scryptKey(Buffer.from('pleaseletmein'), Buffer.from('SodiumChloride'), {
      N: 16384,
      r: 8,
      p: 1,
    });
    expect(key.toString('hex')).toBe(
      '7023bdcb3afd7348461c06cd81fd38ebfda8fbba904f8e3ea9b543f6545da1f2',
    );
  });

  it('matches known vectors at the defaults, N 2^17, r 8, p 1', async () => {
    const kdf: KdfParams = {
      name: 'scrypt',
      N: 131072,
      r: 8,
      p: 1,
      salt: '000102030405060708090a0b0c0d0e0f',
    };
    // Both from Python's hashlib.scrypt with the same inputs.
    expect((await deriveSlotKey(sheetSecret(WORDS), kdf)).toString('hex')).toBe(
      '43d1c969fc27a9c39120e7635243e00b88a022156c8723ebd552a0d87241c1e4',
    );
    expect((await deriveSlotKey(PASSWORD, kdf)).toString('hex')).toBe(
      'b1f82d7879805899cd50a6e4ec542f9991af8e832dc0598773451a78cdf653ee',
    );
  });

  it('makes new settings at the defaults with a fresh 16-byte salt', () => {
    const one = newKdf();
    const two = newKdf();
    expect(one).toMatchObject({ name: 'scrypt', N: 131072, r: 8, p: 1 });
    expect(one.salt).toMatch(/^[0-9a-f]{32}$/);
    expect(two.salt).not.toBe(one.salt);
  });

  it('opens each slot at the settings its header records', async () => {
    const slow = await slotKey(
      'password',
      backupPasswordId(PASSWORD),
      PASSWORD,
      newKdf({ N: 2 ** 15, r: 4, p: 2 }),
    );
    const fixed = fixedInput();
    const path = join(folder, 'recorded.rampart');
    await writeBackupFile(path, {
      fixed,
      keys: [keys.sheet, slow],
      content: content(makePlain(fixed.backupId)),
    });
    const runs: KdfParams[] = [];
    await openBackup(path, passwordUnlock, {
      deriveKey: async (secret, kdf) => {
        runs.push(kdf);
        return deriveSlotKey(secret, kdf);
      },
    });
    expect(runs).toEqual([slow.kdf]);
    expect(runs[0]).toMatchObject({ N: 32768, r: 4, p: 2 });
  });
});

describe('the file is laid out exactly as format 1 says', () => {
  /**
   * An independent reader, written from the contract's words alone: the header block, the slot
   * and chunk AADs and nonces, and the entry framing. It shares no code with the module.
   */
  function readByTheContract(file: Buffer, kek: Buffer, method: string): ReadEntry[] {
    expect(file.subarray(0, 12).toString('ascii')).toBe('RAMPARTBKUP1');
    const length = file.readUInt32BE(12);
    expect(length).toBeLessThanOrEqual(4080);
    const json = file.subarray(16, 16 + length).toString('utf8');
    expect(file.subarray(16 + length, 4096).every((byte) => byte === 0)).toBe(true);
    const header = JSON.parse(json) as BackupHeader;
    const canonical = (value: unknown): string =>
      Array.isArray(value)
        ? `[${value.map(canonical).join(',')}]`
        : typeof value === 'object' && value !== null
          ? `{${Object.keys(value)
              .sort()
              .map(
                (key) =>
                  `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`,
              )
              .join(',')}}`
          : JSON.stringify(value);
    const hash = createHash('sha256').update(canonical(header.fixed)).digest();

    const slot = header.slots.find((candidate) => candidate.method === method);
    if (slot === undefined) throw new Error('no slot');
    const wrapped = Buffer.from(slot.wrapped, 'hex');
    const unwrap = createDecipheriv('aes-256-gcm', kek, Buffer.from(slot.nonce, 'hex'), {
      authTagLength: 16,
    });
    unwrap.setAAD(
      Buffer.concat([
        Buffer.from('rampart-slot-v1'),
        hash,
        Buffer.from(slot.method),
        Buffer.from(slot.id),
      ]),
    );
    unwrap.setAuthTag(wrapped.subarray(32));
    const dataKey = Buffer.concat([unwrap.update(wrapped.subarray(0, 32)), unwrap.final()]);

    const plain: Buffer[] = [];
    const payload = file.subarray(4096);
    const size = header.fixed.chunkBytes + 16;
    for (let index = 0, at = 0; at < payload.length; index++, at += size) {
      const chunk = payload.subarray(at, at + size);
      const last = at + size >= payload.length;
      const nonce = Buffer.alloc(12);
      Buffer.from(header.fixed.noncePrefix, 'hex').copy(nonce);
      nonce.writeUInt32BE(index, 8);
      const decipher = createDecipheriv('aes-256-gcm', dataKey, nonce, { authTagLength: 16 });
      decipher.setAAD(
        Buffer.concat([Buffer.from('rampart-chunk-v1'), hash, Buffer.from([last ? 1 : 0])]),
      );
      decipher.setAuthTag(chunk.subarray(chunk.length - 16));
      plain.push(decipher.update(chunk.subarray(0, chunk.length - 16)), decipher.final());
    }
    const bytes = Buffer.concat(plain);
    const kinds = ['', 'manifest', 'database', 'file', 'key', 'end'];
    const entries: ReadEntry[] = [];
    let at = 0;
    while (at < bytes.length) {
      const kind = kinds[bytes.readUInt8(at)] ?? '?';
      const nameLength = bytes.readUInt16BE(at + 1);
      const name = bytes.subarray(at + 3, at + 3 + nameLength).toString('utf8');
      at += 3 + nameLength;
      const pieces: Buffer[] = [];
      for (;;) {
        const pieceLength = bytes.readUInt32BE(at);
        at += 4;
        if (pieceLength === 0) break;
        pieces.push(bytes.subarray(at, at + pieceLength));
        at += pieceLength;
      }
      const data = Buffer.concat(pieces);
      const digest = bytes.subarray(at, at + 32).toString('hex');
      at += 32;
      expect(digest).toBe(sha256(data));
      entries.push({ kind, name, data, sha256: digest });
    }
    return entries;
  }

  it('reads back by the contract alone, with either slot', async () => {
    const { path, plain } = await writeSample('layout.rampart');
    const file = readFileSync(path);
    for (const [kek, method] of [
      [keys.sheet.kek, 'sheet'],
      [keys.password.kek, 'password'],
    ] as const) {
      const entries = readByTheContract(file, kek, method);
      const expected = expectedEntries(plain);
      expect(entries.map(({ kind, name }) => `${kind}:${name}`)).toEqual([
        ...expected.map(({ kind, name }) => `${kind}:${name}`),
        'end:end',
      ]);
      expected.forEach((entry, index) => {
        expect(entries[index]?.data.equals(entry.data)).toBe(true);
      });
      expect(entries.at(-1)?.data.toString()).toBe('{"entries":5}');
    }
    // 2 MiB of dump and the rest: three chunks, the last one short.
    expect((file.length - HEADER_BYTES) % CIPHER_CHUNK).toBeGreaterThan(16);
    expect(Math.ceil((file.length - HEADER_BYTES) / CIPHER_CHUNK)).toBe(3);
  });

  it('hashes the fixed part as canonical JSON', () => {
    // From Python: json.dumps(fixed, sort_keys=True, separators=(',', ':')), then SHA-256.
    expect(
      fixedHash({
        backupId: '11111111-1111-4111-8111-111111111111',
        installId: '22222222-2222-4222-8222-222222222222',
        createdAt: '2026-12-03T12:34:56.000Z',
        kind: 'daily',
        rampartVersion: '1.0.0',
        schema: { applied: 3, hash: 'ab'.repeat(32) },
        cipher: 'aes-256-gcm',
        chunkBytes: 1048576,
        noncePrefix: '0001020304050607',
      }).toString('hex'),
    ).toBe('c06da215809b429b36638fb56734195d227622a8440185ea13d3a7945b18c160');
  });

  it('writes the same bytes for the same inputs, pinned by their SHA-256', async () => {
    const random = seeded('golden');
    const fixed = fixedInput({ backupId: '11111111-1111-4111-8111-111111111111', kind: 'daily' });
    const plain = makePlain(fixed.backupId, seeded('golden content'));
    const kdf: KdfParams = {
      name: 'scrypt',
      N: 16384,
      r: 8,
      p: 1,
      salt: '000102030405060708090a0b0c0d0e0f',
    };
    const golden = {
      sheet: await slotKey(
        'sheet',
        '33333333-3333-4333-8333-333333333333',
        sheetSecret(WORDS),
        kdf,
      ),
      password: await slotKey('password', backupPasswordId(PASSWORD), PASSWORD, kdf),
    };
    const path = join(folder, 'golden.rampart');
    await writeBackupFile(path, {
      fixed,
      keys: [golden.password, golden.sheet],
      content: content(plain),
      random,
    });
    const file = readFileSync(path);
    const length = file.readUInt32BE(12);
    expect(file.subarray(16, 16 + length).toString()).toBe(GOLDEN_HEADER_JSON);
    expect(sha256(file)).toBe(GOLDEN_FILE_SHA256);
  });
});

const SAMPLE = new URL('./testing/format-1-sample.rampart', import.meta.url);
const SAMPLE_RECORD = new URL('./testing/format-1-sample.json', import.meta.url);

interface SampleRecord {
  bytes: number;
  sha256: string;
  words: string[];
  passwordGroups: string[];
  fixed: BackupFixedInput;
  entries: { kind: string; name: string; bytes: number; sha256: string }[];
}

describe('the format 1 sample still opens', () => {
  it('opens with its words and with its password and gives its recorded entries', async () => {
    const record = JSON.parse(readFileSync(SAMPLE_RECORD, 'utf8')) as SampleRecord;
    const path = fileURLToPath(SAMPLE);
    const file = readFileSync(path);
    expect(file.length).toBe(record.bytes);
    expect(sha256(file)).toBe(record.sha256);
    expect(record.entries.length).toBeGreaterThanOrEqual(5);

    const { header } = await readBackupHeader(path);
    expect(header.fixed).toMatchObject(record.fixed);
    // The product's scrypt settings, as a shop's backups have.
    for (const slot of header.slots) expect(slot.kdf).toMatchObject({ N: 131072, r: 8, p: 1 });

    for (const unlock of [
      { method: 'sheet', words: record.words },
      { method: 'password', password: record.passwordGroups.join('-') },
    ] satisfies BackupUnlock[]) {
      const summary = await verifyBackup(path, unlock);
      expect(summary.slot.method).toBe(unlock.method);
      expect(summary.entries).toEqual(record.entries);
    }
  });

  it('is what the writer still makes from its inputs, byte for byte', async () => {
    const { buildSample } = await import('./testing/make-sample');
    expect(sha256(await buildSample())).toBe(sha256(readFileSync(SAMPLE)));
  });
});

function stored(key: SlotKey): StoredSlotKey {
  return { id: key.id, kdf: key.kdf, kek: key.kek.toString('hex') };
}

const NEW_WORDS = ['oxygen', 'wizard', 'tulip', 'unwrapped', 'yo-yo', 'jockey'];

/** A fresh backup and the lock of a new sheet: the same password, the new words. */
async function relockCase(name: string): Promise<{
  path: string;
  lock: { password: StoredSlotKey; sheet: StoredSlotKey };
}> {
  const { path } = await writeSample(`${name}.rampart`);
  const newSheet = await slotKey('sheet', randomUUID(), sheetSecret(NEW_WORDS), newKdf(FAST));
  return { path, lock: { password: stored(keys.password), sheet: stored(newSheet) } };
}

const newSheetUnlock: BackupUnlock = { method: 'sheet', words: NEW_WORDS };

describe('re-locking changes only the header', () => {
  it('moves the backup to the new sheet and keeps every payload byte', async () => {
    const { path, lock } = await relockCase('relock');
    const before = readFileSync(path);
    expect(await relockBackup(path, lock)).toBe('relocked');
    const after = readFileSync(path);

    expect(after.length).toBe(before.length);
    expect(sha256(after.subarray(HEADER_BYTES))).toBe(sha256(before.subarray(HEADER_BYTES)));
    expect(after.subarray(0, HEADER_BYTES).equals(before.subarray(0, HEADER_BYTES))).toBe(false);
    expect(existsSync(`${path}.relock`)).toBe(false);
    expect(existsSync(`${path}.relock.tmp`)).toBe(false);

    await expectRefused(openBackup(path, sheetUnlock), 'unlock_failed');
    await expect(verifyBackup(path, newSheetUnlock)).resolves.toMatchObject({
      slot: { method: 'sheet', id: lock.sheet.id },
    });
    await expect(verifyBackup(path, passwordUnlock)).resolves.toMatchObject({
      slot: { method: 'password' },
    });

    // The password's slot was current, so it is kept as it was, byte for byte.
    const { header } = await readBackupHeader(path);
    const beforeHeader = JSON.parse(
      before.subarray(16, 16 + before.readUInt32BE(12)).toString(),
    ) as BackupHeader;
    expect(header.fixed).toEqual(beforeHeader.fixed);
    expect(header.slots[1]).toEqual(beforeHeader.slots[1]);
    expect(header.slots[0]?.id).toBe(lock.sheet.id);
    expect(header.slots[0]?.kdf).toEqual(lock.sheet.kdf);
  });

  it('leaves a current backup untouched', async () => {
    const { path, lock } = await relockCase('relock-twice');
    expect(await relockBackup(path, lock)).toBe('relocked');
    const once = readFileSync(path);
    expect(await relockBackup(path, lock)).toBe('current');
    expect(readFileSync(path).equals(once)).toBe(true);
  });

  it('opens through the sheet when the password changed, and moves the password', async () => {
    const { path } = await writeSample('relock-password.rampart');
    const newPassword = await slotKey(
      'password',
      backupPasswordId(OTHER_PASSWORD),
      OTHER_PASSWORD,
      newKdf(FAST),
    );
    const lock = { password: stored(newPassword), sheet: stored(keys.sheet) };
    expect(await relockBackup(path, lock)).toBe('relocked');
    await expectRefused(openBackup(path, passwordUnlock), 'unlock_failed');
    await expect(
      verifyBackup(path, { method: 'password', password: OTHER_PASSWORD }),
    ).resolves.toBeDefined();
    await expect(verifyBackup(path, sheetUnlock)).resolves.toBeDefined();
  });

  it('keeps the sheet slot as it is when this computer has no sheet', async () => {
    const { path } = await writeSample('relock-no-sheet.rampart');
    const newPassword = await slotKey(
      'password',
      backupPasswordId(OTHER_PASSWORD),
      OTHER_PASSWORD,
      newKdf(FAST),
    );
    // With no sheet, only the password's slot is made current; a password key that opens
    // nothing leaves the file as it was, and the sheet's slot is never touched.
    const lock = { password: stored(keys.password), sheet: null };
    expect(await relockBackup(path, lock)).toBe('current');
    await expectRefused(
      relockBackup(path, { password: stored(newPassword), sheet: null }),
      'unlock_failed',
    );
    await expect(verifyBackup(path, sheetUnlock)).resolves.toBeDefined();
  });

  it('refuses a backup none of its keys open, and changes nothing', async () => {
    const { path } = await writeSample('relock-stranger.rampart');
    const before = readFileSync(path);
    const stranger = await slotKey('password', 'ffffffffffffffff', OTHER_PASSWORD, newKdf(FAST));
    const otherSheet = await slotKey('sheet', randomUUID(), sheetSecret(NEW_WORDS), newKdf(FAST));
    await expectRefused(
      relockBackup(path, { password: stored(stranger), sheet: stored(otherSheet) }),
      'unlock_failed',
    );
    expect(readFileSync(path).equals(before)).toBe(true);
  });
});

describe('an interrupted re-lock is finished or undone, never half-done', () => {
  it('applies a journal left after step 1 on the next open', async () => {
    const { path, lock } = await relockCase('crash-after-journal');
    const before = readFileSync(path);
    await expect(
      relockBackup(path, lock, {
        afterJournal: () => {
          throw new Error('the power went out');
        },
      }),
    ).rejects.toThrow('the power went out');
    // Step 1 happened and nothing else: the header on disk is still the old one.
    expect(existsSync(`${path}.relock`)).toBe(true);
    expect(readFileSync(path).equals(before)).toBe(true);

    await expect(verifyBackup(path, newSheetUnlock)).resolves.toBeDefined();
    expect(existsSync(`${path}.relock`)).toBe(false);
    await expectRefused(openBackup(path, sheetUnlock), 'unlock_failed');
    expect(sha256(readFileSync(path).subarray(HEADER_BYTES))).toBe(
      sha256(before.subarray(HEADER_BYTES)),
    );
  });

  it('applies the journal over a header torn in step 2', async () => {
    const { path, lock } = await relockCase('crash-mid-header');
    await expect(
      relockBackup(path, lock, {
        afterJournal: () => {
          // Half of the in-place write landed, then the power went out.
          const bytes = readFileSync(path);
          bytes.fill(0x7b, 0, 2000);
          writeFileSync(path, bytes);
          throw new Error('the power went out');
        },
      }),
    ).rejects.toThrow('the power went out');
    await expect(verifyBackup(path, newSheetUnlock)).resolves.toBeDefined();
    await expect(verifyBackup(path, passwordUnlock)).resolves.toBeDefined();
  });

  it('deletes a torn or foreign journal and keeps the old header', async () => {
    // A whole journal to tear: kept from a re-lock stopped after step 1.
    const { path: source, lock } = await relockCase('journal-source');
    let journal = Buffer.alloc(0);
    await expect(
      relockBackup(source, lock, {
        afterJournal: () => {
          journal = readFileSync(`${source}.relock`);
          throw new Error('stop');
        },
      }),
    ).rejects.toThrow('stop');
    expect(journal.length).toBeGreaterThan(HEADER_BYTES);

    const flipped = Buffer.from(journal);
    flipped[100] = (flipped[100] ?? 0) ^ 1;
    const torn: [string, Buffer][] = [
      ['short', journal.subarray(0, 3000)],
      ['empty', Buffer.alloc(0)],
      ['no-hash', journal.subarray(0, HEADER_BYTES)],
      ['flipped', flipped],
    ];
    for (const [name, bytes] of torn) {
      const { path } = await writeSample(`torn-${name}.rampart`);
      const before = readFileSync(path);
      writeFileSync(`${path}.relock`, bytes);
      await expect(verifyBackup(path, sheetUnlock)).resolves.toBeDefined();
      expect(existsSync(`${path}.relock`)).toBe(false);
      expect(readFileSync(path).equals(before)).toBe(true);
    }

    // A whole journal, but for another backup: never applied.
    const { path } = await writeSample('foreign-journal.rampart');
    const before = readFileSync(path);
    writeFileSync(`${path}.relock`, journal);
    await expect(verifyBackup(path, sheetUnlock)).resolves.toBeDefined();
    expect(existsSync(`${path}.relock`)).toBe(false);
    expect(readFileSync(path).equals(before)).toBe(true);
  });

  it('finishes the journal before a header is listed or re-locked again', async () => {
    const { path, lock } = await relockCase('journal-then-header');
    await expect(
      relockBackup(path, lock, {
        afterJournal: () => {
          throw new Error('stop');
        },
      }),
    ).rejects.toThrow('stop');
    const { header } = await readBackupHeader(path);
    expect(header.slots[0]?.id).toBe(lock.sheet.id);
    expect(existsSync(`${path}.relock`)).toBe(false);
    expect(await relockBackup(path, lock)).toBe('current');
  });
});

/** Pinned on 2026-12-03 from the first build of format 1; a change here breaks every shop. */
const GOLDEN_HEADER_JSON =
  '{"format":1,"fixed":{"backupId":"11111111-1111-4111-8111-111111111111","installId":"22222222-2222-4222-8222-222222222222","createdAt":"2026-12-03T12:34:56.000Z","kind":"daily","rampartVersion":"1.0.0","schema":{"applied":3,"hash":"abababababababababababababababababababababababababababababababab"},"cipher":"aes-256-gcm","chunkBytes":1048576,"noncePrefix":"84c677828385229e"},"slots":[{"method":"sheet","id":"33333333-3333-4333-8333-333333333333","kdf":{"name":"scrypt","N":16384,"r":8,"p":1,"salt":"000102030405060708090a0b0c0d0e0f"},"nonce":"e4c8008c0df984f0aa036d5d","wrapped":"c67f8ac707fbe880958c047efc10efc27aa120c3f69612869e50eda0732b4030b56d3089be288ed0a6a8a9573a3cf9a8"},{"method":"password","id":"4bd27bcb8b7e988e","kdf":{"name":"scrypt","N":16384,"r":8,"p":1,"salt":"000102030405060708090a0b0c0d0e0f"},"nonce":"2eceb5a1b7ad930aa43463fd","wrapped":"ffab9e384e8cd2220a894742b8738fe4ebb76ed0a5c0126477cc46fc9d77b44d5c83ad9b7cfa540d9cb31f9153790d0c"}]}';
const GOLDEN_FILE_SHA256 = '3a51d6e7737f2018485bcd0fca001476c67f0322ef1243457dec2c42bdd7ab94';
