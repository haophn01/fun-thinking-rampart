import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import {
  BACKUP_FILE_NAME,
  BackupError,
  CHUNK_BYTES,
  HEADER_BYTES,
  type BackupHeader,
  type BackupKind,
  type SlotMethod,
} from './format';
import type { BackupLock } from './lock-file';
import { readBackupHeader, relockBackup } from './relock';
import { storedKeyFits, type StoredSlotKey } from './slots';

/**
 * A backup folder, by headers only: listing it, and re-locking this install's backups after a new
 * Recovery Sheet or backup password. Nothing here runs scrypt (the lock file keeps the KEKs) or
 * reads a payload, so a folder of backups takes seconds. Only files named as finished backups are
 * looked at; `.partial` files, journals and everything else are left alone.
 */

/** One file in a backup folder, as `GET /api/ops/backups` and restore list it. */
export interface BackupListing {
  fileName: string;
  /** Null when the header can't be read (`damaged`) or is a newer format's. */
  backupId: string | null;
  installId: string | null;
  createdAt: string | null;
  kind: BackupKind | null;
  rampartVersion: string | null;
  bytes: number;
  /** Its sheet slot is this computer's active sheet. */
  sheetCurrent: boolean;
  /** This computer's stored keys open it, with no typing. */
  opensHere: boolean;
  /** Its header is unreadable, or its size can't be a whole payload. */
  damaged: boolean;
}

const SEALED_CHUNK = CHUNK_BYTES + 16;

/** Whether a payload of `bytes` can be whole chunks and one final chunk of at least 1 byte. */
function payloadSizeFits(bytes: number): boolean {
  const payload = bytes - HEADER_BYTES;
  const tail = payload % SEALED_CHUNK;
  return payload > 16 && (tail === 0 || tail > 16);
}

function slotFits(header: BackupHeader, method: SlotMethod, key: StoredSlotKey | null): boolean {
  const slot = header.slots.find((candidate) => candidate.method === method);
  return slot !== undefined && storedKeyFits(slot, key);
}

/** The finished backups' names in `folder`, newest first (their names hold the UTC time). */
async function backupNames(folder: string): Promise<string[]> {
  const entries = await readdir(folder, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && BACKUP_FILE_NAME.test(entry.name))
    .map(({ name }) => name)
    .sort()
    .reverse();
}

function unreadable(fileName: string, bytes: number, damaged: boolean): BackupListing {
  return {
    fileName,
    backupId: null,
    installId: null,
    createdAt: null,
    kind: null,
    rampartVersion: null,
    bytes,
    sheetCurrent: false,
    opensHere: false,
    damaged,
  };
}

/**
 * Every backup in `folder`, newest first, read from its header alone: whose it is, when and why it
 * was made, and whether this computer's keys (`lock`, null on a computer with none) open it. A
 * file whose header can't be read, or whose size can't be a whole payload, is marked damaged; one
 * from a newer Rampart is listed with its details unknown. A missing folder throws.
 */
export async function listBackups(
  folder: string,
  lock: BackupLock | null,
): Promise<BackupListing[]> {
  const listing: BackupListing[] = [];
  for (const fileName of await backupNames(folder)) {
    const path = join(folder, fileName);
    let read;
    try {
      read = await readBackupHeader(path);
    } catch (error) {
      const bytes = await stat(path).then(
        ({ size }) => size,
        () => 0,
      );
      const newer = error instanceof BackupError && error.code === 'newer_version';
      listing.push(unreadable(fileName, bytes, !newer));
      continue;
    }
    const { header, bytes } = read;
    const sheetCurrent = slotFits(header, 'sheet', lock?.sheet ?? null);
    listing.push({
      fileName,
      backupId: header.fixed.backupId,
      installId: header.fixed.installId,
      createdAt: header.fixed.createdAt,
      kind: header.fixed.kind,
      rampartVersion: header.fixed.rampartVersion,
      bytes,
      sheetCurrent,
      opensHere: sheetCurrent || slotFits(header, 'password', lock?.password ?? null),
      damaged: !payloadSizeFits(bytes),
    });
  }
  return listing;
}

/** What `relockAll` did, by file name. */
export interface RelockAllResult {
  /** Re-wrapped to this computer's keys. */
  relocked: string[];
  /** Already current: not written. */
  current: string[];
  /** This install's, but no stored key opens it: left as it is, to re-lock once one does. */
  pending: string[];
  /** Unreadable: left as it is. */
  damaged: string[];
}

/**
 * Makes both slots of every backup in `folder` with this install's id current with `lock`. Each
 * is opened through whichever slot's id the lock holds (the password first); a stale slot is
 * wrapped again and a current file is left untouched. Other installs' backups, newer formats and
 * anything that isn't a finished backup are never written.
 */
export async function relockAll(folder: string, lock: BackupLock): Promise<RelockAllResult> {
  const result: RelockAllResult = { relocked: [], current: [], pending: [], damaged: [] };
  const keys = { password: lock.password, sheet: lock.sheet };
  for (const fileName of await backupNames(folder)) {
    const path = join(folder, fileName);
    try {
      const { header } = await readBackupHeader(path);
      if (header.fixed.installId !== lock.installId) continue;
      const outcome = await relockBackup(path, keys);
      result[outcome].push(fileName);
    } catch (error) {
      if (!(error instanceof BackupError)) throw error;
      if (error.code === 'unlock_failed') result.pending.push(fileName);
      else if (error.code === 'backup_damaged') result.damaged.push(fileName);
    }
  }
  return result;
}
