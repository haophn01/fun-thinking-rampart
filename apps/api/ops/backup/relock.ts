import { createHash } from 'node:crypto';
import { open, readFile, rename, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
  BackupError,
  HEADER_BYTES,
  decodeHeader,
  encodeHeader,
  fixedHash,
  type BackupHeader,
  type BackupSlot,
  type SlotMethod,
} from './format';
import { storedKeyFits, unlockBackup, wrapDataKey, type StoredSlotKey } from './slots';

/**
 * Re-locking a backup: its slots change, and only bytes 0–4095 are rewritten.
 *
 * 1. The new header block is written, with its SHA-256 after it, to `<file>.relock.tmp`, synced,
 *    and renamed to `<file>.relock` (the journal), so a journal is whole or isn't there.
 * 2. The header is overwritten in place and synced.
 * 3. The journal is deleted.
 *
 * Every reader first finishes a leftover journal (`finishRelockJournal`): a complete one is applied
 * again, and a torn one is deleted, leaving the old header. Either way the payload is untouched,
 * and every slot opens the same data key, so a backup is never half re-locked.
 */

export const JOURNAL_SUFFIX = '.relock';
/** The new header block, then its SHA-256. */
const JOURNAL_BYTES = HEADER_BYTES + 32;

function journalPath(path: string): string {
  return `${path}${JOURNAL_SUFFIX}`;
}

function errorCode(error: unknown): string | undefined {
  return error instanceof Error && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined;
}

/** A folder's new entry is durable once the folder is synced; Windows can't open a folder. */
async function syncFolder(path: string): Promise<void> {
  if (process.platform === 'win32') return;
  const handle = await open(dirname(path), 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** Overwrites bytes 0–4095 of `path` with `block`, then syncs. */
async function writeHeaderInPlace(path: string, block: Buffer): Promise<void> {
  const handle = await open(path, 'r+');
  try {
    await handle.write(block, 0, HEADER_BYTES, 0);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** `path`'s header block, unchecked; null when the file is shorter than one. */
async function readHeaderBlock(path: string): Promise<{ block: Buffer; size: number } | null> {
  const handle = await open(path, 'r');
  try {
    const { size } = await handle.stat();
    const block = Buffer.alloc(HEADER_BYTES);
    const { bytesRead } = await handle.read(block, 0, HEADER_BYTES, 0);
    return bytesRead === HEADER_BYTES ? { block, size } : null;
  } finally {
    await handle.close();
  }
}

/** The header as it is on disk now, or null when it is short or unreadable as format 1. */
async function headerOnDisk(path: string): Promise<BackupHeader | null> {
  const read = await readHeaderBlock(path);
  if (read === null) return null;
  try {
    return decodeHeader(read.block);
  } catch (error) {
    if (error instanceof BackupError) return null;
    throw error;
  }
}

export type JournalOutcome = 'none' | 'applied' | 'discarded';

/**
 * Finishes an interrupted re-lock of `path`. A whole journal (its block's SHA-256 matches, and the
 * block is a format 1 header for this same backup) is applied again; anything else is deleted and
 * the header left as it is.
 */
export async function finishRelockJournal(path: string): Promise<JournalOutcome> {
  let journal: Buffer;
  try {
    journal = await readFile(journalPath(path));
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return 'none';
    throw error;
  }
  const block = journal.subarray(0, HEADER_BYTES);
  let next: BackupHeader | null = null;
  if (
    journal.length === JOURNAL_BYTES &&
    createHash('sha256').update(block).digest().equals(journal.subarray(HEADER_BYTES))
  ) {
    try {
      next = decodeHeader(block);
    } catch {
      next = null;
    }
  }
  if (next !== null) {
    const now = await headerOnDisk(path);
    // A readable header for another backup means the journal isn't this file's: never apply it.
    if (now === null || fixedHash(now.fixed).equals(fixedHash(next.fixed))) {
      await writeHeaderInPlace(path, block);
      await rm(journalPath(path), { force: true });
      return 'applied';
    }
  }
  await rm(journalPath(path), { force: true });
  return 'discarded';
}

export interface RelockHooks {
  /** Runs once the journal is in place, before the header is overwritten: a test's crash point. */
  afterJournal?: () => void | Promise<void>;
}

/**
 * Gives `path` the header `header` by the journal. The new header must be for the same backup
 * (the same fixed part), so only its slots change.
 */
export async function relockHeader(
  path: string,
  header: BackupHeader,
  hooks: RelockHooks = {},
): Promise<void> {
  await finishRelockJournal(path);
  const now = await headerOnDisk(path);
  if (now === null) throw new BackupError('backup_damaged', 'the header to re-lock is unreadable');
  if (!fixedHash(now.fixed).equals(fixedHash(header.fixed))) {
    throw new Error('A re-lock must keep the backup it re-locks');
  }
  const block = encodeHeader(header);
  const temp = `${journalPath(path)}.tmp`;
  const handle = await open(temp, 'w');
  try {
    await handle.write(Buffer.concat([block, createHash('sha256').update(block).digest()]));
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(temp, journalPath(path));
  await syncFolder(path);
  await hooks.afterJournal?.();
  await writeHeaderInPlace(path, block);
  await rm(journalPath(path), { force: true });
}

/** A backup's header as read, with what reading it further needs. */
export interface BackupHeaderRead {
  header: BackupHeader;
  /** SHA-256 of the fixed part as canonical JSON. */
  fixedHash: Buffer;
  /** The file's size. */
  bytes: number;
}

/**
 * Reads only `path`'s header block, after finishing any leftover re-lock journal, and checks it
 * (`decodeHeader`). A file shorter than its header is `backup_damaged`.
 */
export async function readBackupHeader(path: string): Promise<BackupHeaderRead> {
  await finishRelockJournal(path);
  const read = await readHeaderBlock(path);
  if (read === null) throw new BackupError('backup_damaged', 'the file is shorter than its header');
  const header = decodeHeader(read.block);
  return { header, fixedHash: fixedHash(header.fixed), bytes: read.size };
}

/** The keys a re-lock makes current: this computer's password, and its sheet when it has one. */
export interface RelockKeys {
  password: StoredSlotKey;
  sheet: StoredSlotKey | null;
}

/** `method`'s slot when `key` fits it (or there is no key to fit), so it is kept as it is. */
function keptSlot(
  header: BackupHeader,
  method: SlotMethod,
  key: StoredSlotKey | null,
): BackupSlot | undefined {
  const slot = header.slots.find((candidate) => candidate.method === method);
  return key === null || (slot !== undefined && storedKeyFits(slot, key)) ? slot : undefined;
}

/**
 * Makes `path`'s slots current with `keys`: a slot whose id or salt isn't the key's is wrapped
 * again under it, and a slot that fits is kept byte for byte. The backup is opened through
 * whichever of its slots the keys fit, the password's first. A backup they don't open is
 * `unlock_failed` and is left as it is; a current one isn't written at all.
 */
export async function relockBackup(
  path: string,
  keys: RelockKeys,
  hooks: RelockHooks = {},
): Promise<'current' | 'relocked'> {
  const read = await readBackupHeader(path);
  const { header } = read;
  const sheet = keptSlot(header, 'sheet', keys.sheet);
  const password = keptSlot(header, 'password', keys.password);
  if ((keys.sheet === null || sheet !== undefined) && password !== undefined) return 'current';

  const { dataKey } = await unlockBackup(header, read.fixedHash, { method: 'lock', lock: keys });
  const rewrap = (method: SlotMethod, key: StoredSlotKey) =>
    wrapDataKey(
      dataKey,
      { method, id: key.id, kdf: key.kdf, kek: Buffer.from(key.kek, 'hex') },
      read.fixedHash,
    );
  const slots: BackupSlot[] = [];
  const newSheet = sheet ?? (keys.sheet === null ? undefined : rewrap('sheet', keys.sheet));
  if (newSheet !== undefined) slots.push(newSheet);
  slots.push(password ?? rewrap('password', keys.password));
  await relockHeader(path, { ...header, slots }, hooks);
  return 'relocked';
}
