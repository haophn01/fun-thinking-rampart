import { readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkKeyFileLocked, lockKeyFile } from '../../src/security/key-acl';
import { BackupError } from './format';
import {
  newBackupLock,
  readLockFile,
  startSheet,
  writeLockFile,
  type BackupLock,
} from './lock-file';
import { backupPasswordId, deriveSlotKey } from './index';
import { suiteTempDir } from '../../src/testing/temp-dir';

const tempDir = suiteTempDir();

const PASSWORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // gitleaks:allow (a made-up test value)
const INSTALL_ID = '22222222-2222-4222-8222-222222222222';
const MASTER = Buffer.alloc(32, 0x11);
const WORDS = ['wizard', 'oxygen', 'unwrapped', 'tulip', 'jockey', 'yo-yo'];
const FAST = { N: 2 ** 14 };
const onWindows = process.platform === 'win32';

let folder: string;
let path: string;

beforeEach(() => {
  folder = tempDir('lock');
  path = join(folder, 'backup-lock.json');
});

afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

async function sampleLock(): Promise<BackupLock> {
  const lock = await newBackupLock({ installId: INSTALL_ID, password: PASSWORD }, FAST);
  return (await startSheet(lock, MASTER, WORDS, { cost: FAST })).lock;
}

async function expectUnreadable(): Promise<void> {
  const error: unknown = await readLockFile(path).then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(BackupError);
  expect((error as BackupError).code).toBe('lock_unreadable');
}

describe('the lock file is locked before it holds a key', () => {
  it('makes an empty file, locks it, writes it, then puts it in place', async () => {
    const lock = await sampleLock();
    const seen: { path: string; bytes: number }[] = [];
    const spy = (temp: string) => {
      seen.push({ path: temp, bytes: statSync(temp).size });
      lockKeyFile(temp);
    };
    await writeLockFile(path, lock, { lockFile: spy });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.bytes).toBe(0);
    expect(dirname(seen[0]?.path ?? '')).toBe(folder);
    expect(seen[0]?.path).not.toBe(path);
    expect(await readLockFile(path)).toEqual(lock);

    // A replace goes the same way, through a new locked file.
    const next = { ...lock, pending: null };
    await writeLockFile(path, next, { lockFile: spy });
    expect(seen).toHaveLength(2);
    expect(seen[1]?.bytes).toBe(0);
    expect(seen[1]?.path).not.toBe(seen[0]?.path);
    expect(await readLockFile(path)).toEqual(next);
    expect(readdirSync(folder)).toEqual(['backup-lock.json']);
  });

  it('is only this account and Administrators, and stays so when replaced', async () => {
    const lock = await sampleLock();
    await writeLockFile(path, lock);
    expect(checkKeyFileLocked(path)).toEqual({ ok: true });
    await writeLockFile(path, { ...lock, pending: null });
    expect(checkKeyFileLocked(path)).toEqual({ ok: true });
    if (!onWindows) expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readdirSync(folder)).toEqual(['backup-lock.json']);
  });

  it('writes nothing when the lock step fails, and keeps the file it had', async () => {
    const lock = await sampleLock();
    await writeLockFile(path, lock);
    const before = readFileSync(path);
    const failing = () => {
      throw new Error('icacls exit code 5');
    };
    await expect(
      writeLockFile(path, { ...lock, pending: null }, { lockFile: failing }),
    ).rejects.toThrow();
    expect(readFileSync(path).equals(before)).toBe(true);
    expect(readdirSync(folder)).toEqual(['backup-lock.json']);
  });

  it('reads back the contract shape, with the keys that open backups', async () => {
    const lock = await sampleLock();
    await writeLockFile(path, lock);
    const back = await readLockFile(path);
    expect(back).toEqual(lock);
    expect(Object.keys(JSON.parse(readFileSync(path, 'utf8')) as object)).toEqual([
      'schema',
      'installId',
      'password',
      'sheet',
      'pending',
    ]);
    expect(lock).toMatchObject({
      schema: 1,
      installId: INSTALL_ID,
      password: { id: backupPasswordId(PASSWORD) },
      sheet: null,
    });
    expect(lock.password.kek).toBe(
      (await deriveSlotKey(PASSWORD, lock.password.kdf)).toString('hex'),
    );
    expect(lock.pending?.checks).toHaveLength(6);
    expect(lock.pending?.kdf.salt).not.toBe(lock.password.kdf.salt);
  });

  it('is lock_unreadable when garbled or of another schema, never empty', async () => {
    expect(await readLockFile(path)).toBeNull();
    const good = JSON.parse(JSON.stringify(await sampleLock())) as Record<string, unknown>;
    const bad: (string | Buffer)[] = [
      '',
      '{',
      'null',
      '{}',
      Buffer.from([0xff, 0xfe, 0x00]),
      JSON.stringify({ ...good, schema: 2 }),
      JSON.stringify({ ...good, schema: '1' }),
      JSON.stringify({ ...good, installId: 'not-a-uuid' }),
      JSON.stringify({ ...good, password: { ...(good.password as object), kek: 'ab' } }),
      JSON.stringify({ ...good, extra: true }),
      JSON.stringify({ ...good, pending: { ...(good.pending as object), confirm: [3, 3] } }),
    ];
    for (const text of bad) {
      writeFileSync(path, text);
      await expectUnreadable();
    }
    writeFileSync(path, JSON.stringify(good));
    await expect(readLockFile(path)).resolves.toEqual(good);
  });
});
