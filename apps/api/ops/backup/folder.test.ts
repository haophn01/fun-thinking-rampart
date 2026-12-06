import { createHash, randomUUID } from 'node:crypto';
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { listBackups, relockAll } from './folder';
import {
  BackupError,
  HEADER_BYTES,
  backupFileName,
  newBackupLock,
  readBackupHeader,
  startSheet,
  confirmSheet,
  verifyBackup,
  writeBackupFile,
  type BackupContent,
  type BackupLock,
  type SlotKey,
} from './index';
import { suiteTempDir } from '../../src/testing/temp-dir';

const tempDir = suiteTempDir();

const PASSWORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // gitleaks:allow (a made-up test value)
const OTHER_PASSWORD = 'ZYXWVTSRQPNMKJHGFEDCBA9876543210'; // gitleaks:allow (a made-up test value)
const WORDS = ['wizard', 'oxygen', 'unwrapped', 'tulip', 'jockey', 'yo-yo'];
const NEW_WORDS = ['oxygen', 'wizard', 'tulip', 'unwrapped', 'yo-yo', 'jockey'];
/** Made up for the tests: never a real master key. */
const MASTER = Buffer.alloc(32, 0x11);
const INSTALL = '22222222-2222-4222-8222-222222222222';
const OTHER_INSTALL = '55555555-5555-4555-8555-555555555555';

let root: string;
/** This install's lock with its sheet, at the product's scrypt cost. */
let lock: BackupLock;
/** The same lock after a new sheet is confirmed. */
let newLock: BackupLock;
let otherLock: BackupLock;

async function activeLock(
  installId: string,
  password: string,
  words: string[],
): Promise<BackupLock> {
  const base = await newBackupLock({ installId, password });
  return withSheet(base, words);
}

async function withSheet(base: BackupLock, words: string[]): Promise<BackupLock> {
  const started = await startSheet(base, MASTER, words);
  const [a, b] = started.confirm;
  const confirmed = confirmSheet(started.lock, MASTER, started.sheetId, {
    [String(a)]: words[a - 1] ?? '',
    [String(b)]: words[b - 1] ?? '',
  });
  if (!confirmed.ok) throw new Error('could not confirm the test sheet');
  return confirmed.lock;
}

function keysOf(from: BackupLock): SlotKey[] {
  const { sheet, password } = from;
  if (sheet === null) throw new Error('no sheet');
  return [
    { method: 'sheet', id: sheet.id, kdf: sheet.kdf, kek: Buffer.from(sheet.kek, 'hex') },
    {
      method: 'password',
      id: password.id,
      kdf: password.kdf,
      kek: Buffer.from(password.kek, 'hex'),
    },
  ];
}

function smallContent(backupId: string): BackupContent {
  return {
    manifest: {
      format: 1,
      backupId,
      rampartVersion: '1.0.0',
      schema: { applied: 3, hash: 'cd'.repeat(32) },
      tables: { user: 1 },
      files: [],
      database: { tool: 'pg_dump', format: 'custom' },
    },
    database: Buffer.from('a small dump'),
    file: () => Buffer.alloc(0),
    key: Buffer.from('made-up key\n'),
  };
}

/** A backup in `folder` made at `minute` past noon, locked with `from`'s keys. */
async function backupAt(
  folder: string,
  minute: number,
  from: BackupLock,
  kind: 'daily' | 'manual' | 'update' = 'daily',
): Promise<string> {
  const createdAt = new Date(Date.UTC(2026, 11, 3, 12, minute, 0));
  const backupId = randomUUID();
  const name = backupFileName(createdAt);
  await writeBackupFile(join(folder, name), {
    fixed: {
      backupId,
      installId: from.installId,
      createdAt: createdAt.toISOString(),
      kind,
      rampartVersion: '1.0.0',
      schema: { applied: 3, hash: 'cd'.repeat(32) },
    },
    keys: keysOf(from),
    content: smallContent(backupId),
  });
  return name;
}

function snapshot(folder: string): Map<string, string> {
  const files = new Map<string, string>();
  for (const name of readdirSync(folder)) {
    const path = join(folder, name);
    if (!statSync(path).isFile()) continue;
    files.set(name, createHash('sha256').update(readFileSync(path)).digest('hex'));
  }
  return files;
}

beforeAll(async () => {
  root = tempDir('folder');
  // The product's cost: re-locking must not run scrypt at all, or 14 files would take minutes.
  lock = await activeLock(INSTALL, PASSWORD, WORDS);
  newLock = await withSheet(lock, NEW_WORDS);
  otherLock = await activeLock(OTHER_INSTALL, OTHER_PASSWORD, WORDS);
}, 60_000);

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("re-locking a folder takes seconds and touches only this install's backups", () => {
  it('re-wraps 14 backups in under 5 s, and only those', async () => {
    const folder = join(root, 'relock-all');
    mkdirSync(folder);
    const ours: string[] = [];
    for (let minute = 0; minute < 14; minute++) ours.push(await backupAt(folder, minute, lock));
    const theirs = await backupAt(folder, 30, otherLock);
    // One of ours still being written: a .partial is never a backup.
    const unfinished = await backupAt(folder, 31, lock);
    renameSync(join(folder, unfinished), join(folder, `${unfinished}.partial`));
    writeFileSync(join(folder, 'notes.txt'), 'not a backup');
    writeFileSync(join(folder, 'Rampart-backup-20261203T130000Z.rampart'), 'not a backup either');
    writeFileSync(join(folder, 'Rampart-backup-old.rampart'), 'another name');
    mkdirSync(join(folder, 'Rampart-backup-20261203T140000Z.rampart'));

    const before = snapshot(folder);
    const started = performance.now();
    const result = await relockAll(folder, newLock);
    const took = performance.now() - started;

    expect(took).toBeLessThan(5000);
    expect([...result.relocked].sort()).toEqual([...ours].sort());
    expect(result.current).toEqual([]);
    expect(result.pending).toEqual([]);
    expect(result.damaged).toEqual(['Rampart-backup-20261203T130000Z.rampart']);

    const after = snapshot(folder);
    for (const [name, hash] of before) {
      if (ours.includes(name)) {
        expect(after.get(name)).not.toBe(hash);
        const bytes = readFileSync(join(folder, name));
        expect(bytes.length).toBe(statSync(join(folder, name)).size);
      } else {
        expect(after.get(name), name).toBe(hash);
      }
    }
    expect(after.get(theirs)).toBe(before.get(theirs));
    expect([...after.keys()].sort()).toEqual([...before.keys()].sort());

    // The new words open them, the old ones don't, and the password still does.
    const sample = join(folder, ours[0] ?? '');
    await expect(
      verifyBackup(sample, { method: 'sheet', words: NEW_WORDS }),
    ).resolves.toBeDefined();
    await expect(
      verifyBackup(sample, { method: 'password', password: PASSWORD }),
    ).resolves.toBeDefined();
    const refused: unknown = await verifyBackup(sample, { method: 'sheet', words: WORDS }).catch(
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(BackupError);

    // Now every file is current, and a second run writes nothing.
    const settled = snapshot(folder);
    const again = await relockAll(folder, newLock);
    expect(again.relocked).toEqual([]);
    expect([...again.current].sort()).toEqual([...ours].sort());
    expect(snapshot(folder)).toEqual(settled);
  });

  it('leaves a backup its keys cannot open pending and unchanged', async () => {
    const folder = join(root, 'relock-pending');
    mkdirSync(folder);
    const name = await backupAt(folder, 0, lock);
    // Both of this computer's keys are new: the old backup can't be opened without typing.
    const stranger = await activeLock(INSTALL, OTHER_PASSWORD, NEW_WORDS);
    const before = snapshot(folder);
    const result = await relockAll(folder, stranger);
    expect(result.pending).toEqual([name]);
    expect(result.relocked).toEqual([]);
    expect(snapshot(folder)).toEqual(before);
  }, 30_000);

  it('lists headers only, newest first, and marks a damaged file', async () => {
    const folder = join(root, 'list');
    mkdirSync(folder);
    const first = await backupAt(folder, 0, lock, 'daily');
    const second = await backupAt(folder, 1, lock, 'manual');
    const theirs = await backupAt(folder, 2, otherLock, 'update');
    const zeroed = await backupAt(folder, 3, lock);
    const cut = await backupAt(folder, 4, lock);
    const garbage = 'Rampart-backup-20261203T120500Z.rampart';
    writeFileSync(join(folder, garbage), 'not a backup at all');
    writeFileSync(join(folder, 'notes.txt'), 'not a backup');

    // Its payload zeroed: a header-only read can't tell, and doesn't try.
    const zeroedPath = join(folder, zeroed);
    const bytes = readFileSync(zeroedPath);
    bytes.fill(0, HEADER_BYTES);
    writeFileSync(zeroedPath, bytes);
    await expect(
      verifyBackup(zeroedPath, { method: 'password', password: PASSWORD }),
    ).rejects.toBeInstanceOf(BackupError);
    // Cut short: a payload no chunk can end, so damaged by its size alone.
    writeFileSync(
      join(folder, cut),
      readFileSync(join(folder, cut)).subarray(0, HEADER_BYTES + 10),
    );

    const listing = await listBackups(folder, newLock);
    expect(listing.map(({ fileName }) => fileName)).toEqual([
      garbage,
      cut,
      zeroed,
      theirs,
      second,
      first,
    ]);
    const byName = new Map(listing.map((entry) => [entry.fileName, entry]));
    const { header } = await readBackupHeader(join(folder, first));
    expect(byName.get(first)).toEqual({
      fileName: first,
      backupId: header.fixed.backupId,
      installId: INSTALL,
      createdAt: '2026-12-03T12:00:00.000Z',
      kind: 'daily',
      rampartVersion: '1.0.0',
      bytes: statSync(join(folder, first)).size,
      // Made with the old sheet: not current, but this computer's password opens it.
      sheetCurrent: false,
      opensHere: true,
      damaged: false,
    });
    expect(byName.get(second)).toMatchObject({
      kind: 'manual',
      sheetCurrent: false,
      opensHere: true,
    });
    expect(byName.get(theirs)).toMatchObject({
      installId: OTHER_INSTALL,
      kind: 'update',
      sheetCurrent: false,
      opensHere: false,
      damaged: false,
    });
    expect(byName.get(zeroed)).toMatchObject({ damaged: false, opensHere: true });
    expect(byName.get(cut)).toMatchObject({ damaged: true, bytes: HEADER_BYTES + 10 });
    expect(byName.get(garbage)).toEqual({
      fileName: garbage,
      backupId: null,
      installId: null,
      createdAt: null,
      kind: null,
      rampartVersion: null,
      bytes: 'not a backup at all'.length,
      sheetCurrent: false,
      opensHere: false,
      damaged: true,
    });

    // A backup from a newer Rampart is listed, its details unknown, and not called damaged.
    const newer = 'Rampart-backup-20261203T120600Z.rampart';
    const block = Buffer.alloc(HEADER_BYTES);
    block.write('RAMPARTBKUP1', 0, 'ascii');
    const json = Buffer.from('{"format":2}');
    block.writeUInt32BE(json.length, 12);
    json.copy(block, 16);
    writeFileSync(join(folder, newer), Buffer.concat([block, Buffer.alloc(100)]));
    expect((await listBackups(folder, newLock))[0]).toMatchObject({
      fileName: newer,
      backupId: null,
      opensHere: false,
      damaged: false,
    });

    // With the lock the backups were made under, the sheet is current; with none, nothing opens.
    expect(
      (await listBackups(folder, lock)).find(({ fileName }) => fileName === first),
    ).toMatchObject({
      sheetCurrent: true,
      opensHere: true,
    });
    expect(
      (await listBackups(folder, null)).find(({ fileName }) => fileName === first),
    ).toMatchObject({
      sheetCurrent: false,
      opensHere: false,
      damaged: false,
    });
  });

  it('says a missing folder is missing', async () => {
    await expect(listBackups(join(root, 'not-there'), lock)).rejects.toMatchObject({
      code: 'ENOENT',
    });
    await expect(relockAll(join(root, 'not-there'), lock)).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });
});
