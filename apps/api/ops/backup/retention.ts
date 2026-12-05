import { readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { listBackups } from './folder';
import type { BackupLock } from './lock-file';
import { readBackupHeader } from './relock';

/**
 * Keeping 14 (contract "The engine" › run): after each good backup, the newest 14 good backups
 * with this install's id are kept and older ones of this install's are deleted, and this
 * install's own `.partial` files older than 24 h (left by a run that stopped) are removed.
 * Nothing else in the place is ever deleted: another install's backups, a damaged file, a
 * `.partial` whose header can't be read or that is fresh, and every other name stay. The backup
 * just made is always kept, even when a wrong clock dated others after it.
 *
 * This deletes a shop's backups for good, so each file is checked by its own header first.
 */

export const KEEP_BACKUPS = 14;
export const PARTIAL_MAX_AGE_MS = 24 * 3_600_000;

/** A `.partial` a run writes: a backup's name, then `.partial`. */
const PARTIAL_NAME = /^Rampart-backup-\d{8}T\d{6}Z\.rampart\.partial$/;

export interface RetentionResult {
  removed: string[];
  partialsRemoved: string[];
}

/** Applies the rule to `place` for `lock`'s install; `made` is the backup just made. */
export async function keepNewest(
  place: string,
  lock: BackupLock,
  made: string,
  now: Date,
): Promise<RetentionResult> {
  const ours = (await listBackups(place, lock))
    .filter(
      (backup) =>
        backup.installId === lock.installId && !backup.damaged && backup.createdAt !== null,
    )
    .sort(
      (a, b) =>
        Date.parse(b.createdAt ?? '') - Date.parse(a.createdAt ?? '') ||
        b.fileName.localeCompare(a.fileName),
    );
  const others = ours.filter((backup) => backup.fileName !== made);
  const room = ours.length === others.length ? KEEP_BACKUPS : KEEP_BACKUPS - 1;
  const removed: string[] = [];
  for (const backup of others.slice(Math.max(room, 0))) {
    await rm(join(place, backup.fileName), { force: true });
    removed.push(backup.fileName);
  }

  const partialsRemoved: string[] = [];
  for (const entry of await readdir(place, { withFileTypes: true })) {
    if (!entry.isFile() || !PARTIAL_NAME.test(entry.name)) continue;
    const path = join(place, entry.name);
    try {
      const { mtime } = await stat(path);
      if (now.getTime() - mtime.getTime() <= PARTIAL_MAX_AGE_MS) continue;
      const { header } = await readBackupHeader(path);
      if (header.fixed.installId !== lock.installId) continue;
    } catch {
      // Unreadable, or gone: not provably this install's, so it stays.
      continue;
    }
    await rm(path, { force: true });
    partialsRemoved.push(entry.name);
  }
  return { removed, partialsRemoved };
}
