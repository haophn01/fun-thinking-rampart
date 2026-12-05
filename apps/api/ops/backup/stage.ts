import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, open, readFile, rename, rm, stat, type FileHandle } from 'node:fs/promises';
import { isAbsolute, join, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stagedRestoreSchema, type EngineResult, type EngineSecret } from '../../src/contract';
import { lockKeyFile } from '../../src/security/key-acl';
import { rememberKeyFile } from '../../src/security/secret-values';
import {
  EngineError,
  MESSAGES,
  WORDS,
  detailOf,
  readLock,
  stopIfAborted,
  type EngineJob,
} from './engine';
import { BackupError, type BackupManifest } from './format';
import { lockFileSchema, writeLockFile, type BackupLock } from './lock-file';
import {
  backupPasswordId,
  normalizeBackupPassword,
  parseSheetWords,
  sheetSecret,
  sheetWordChecks,
} from './sheet';
import { deriveSlotKey, newKdf, type BackupUnlock } from './slots';
import { openBackup } from './stream';

/**
 * `stage-restore --file <path>` (contract "The staged restore and the restore task"): unpacks a
 * backup into `<dataDir>\restore\staged\` for R1's restore step, which the restore task runs as
 * SYSTEM. The secret comes on stdin: the Recovery Sheet's six words, the backup password, or this
 * computer's own keys.
 *
 * Before anything is written: the file must be there, its header format 1, the secret must open
 * it, and its data must be no newer than this build's migrations (`newer_version`). Only then is
 * `{"phase":"unlocked"}` printed, and the backup decrypted into a temp folder beside `staged\`,
 * which replaces any older `staged\` only once it is whole:
 *
 *   staged.json          what R1 checks (`stagedRestoreSchema`)
 *   database.dump        the pg_dump archive
 *   files\<2 hex>\<sha>  each file
 *   key\rampart-secret.key
 *   key\backup-lock.json  with the words: the backup's sheet adopted, with this computer's
 *                         password slot, so the restored Rampart locks backups with both
 *   key\backup-password   with the password: it is adopted as this computer's, and
 *   key\backup-lock.json  beside it: the backup's install, locked by that password, with no
 *                         sheet, so this computer's old lock (another password's, another
 *                         install's) never outlives the restore. The sheet's words were never
 *                         typed here, so the shop makes a new sheet; the next backup, and the
 *                         re-lock of the old ones, then use the restored password and that sheet.
 *
 * Each key file is made empty, locked to this account and Administrators, then written.
 */

/**
 * How many migrations this build has: the journal beside the bundle, or in the source tree. The
 * one copy a restore and an export both stamp and check against.
 */
export function buildMigrations(): number {
  for (const relative of ['../db/pg/migrations/', '../../db/pg/migrations/']) {
    const journal = fileURLToPath(new URL(`${relative}meta/_journal.json`, import.meta.url));
    if (!existsSync(journal)) continue;
    const entries = (JSON.parse(readFileSync(journal, 'utf8')) as { entries?: unknown }).entries;
    if (Array.isArray(entries)) return entries.length;
  }
  throw new EngineError('internal', MESSAGES.internal, ["this build's migrations can't be found"]);
}

function absolute(path: string): boolean {
  return process.platform === 'win32' ? win32.isAbsolute(path) : isAbsolute(path);
}

/** The backup's master key from its key entry: 64 hex characters and one optional newline. */
function masterKeyOf(bytes: Buffer): Buffer {
  const hex = /^([0-9a-fA-F]{64})\r?\n?$/.exec(bytes.toString('latin1'))?.[1];
  if (hex === undefined) {
    throw new EngineError('backup_damaged', MESSAGES.backup_damaged, [
      "the backup's key entry is not a key",
    ]);
  }
  return Buffer.from(hex, 'hex');
}

/** A new file at `path` holding `bytes`: made empty, locked, then written and synced. */
async function writeLockedFile(path: string, bytes: Buffer): Promise<void> {
  const handle = await open(path, 'wx', 0o600);
  try {
    lockKeyFile(path);
    await handle.write(bytes);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** How `secret` opens a backup, and what it needs from this computer. */
async function unlockFor(
  job: EngineJob,
  secret: EngineSecret,
): Promise<{ unlock: BackupUnlock; words: string[] | null; pcPassword: string | null }> {
  if (secret.method === 'sheet') {
    const parsed = parseSheetWords(secret.words);
    if (!parsed.ok) {
      throw new EngineError(
        'unlock_failed',
        parsed.reason === 'unknown_word'
          ? `Word ${String(parsed.position)} isn't one of the Recovery Sheet's words. Check it and try again.`
          : 'Type all six words from the Recovery Sheet.',
        [parsed.reason],
      );
    }
    // The restored Rampart keeps locking backups with this computer's own password.
    let pcPassword: string | null = null;
    try {
      pcPassword = normalizeBackupPassword(await readFile(job.paths.backupPassword, 'utf8'));
    } catch (error) {
      job.details.push(`key\\backup-password: ${detailOf(error)}`);
    }
    if (pcPassword === null) throw new EngineError('not_set_up', WORDS.noPassword);
    job.secrets.push(pcPassword);
    return {
      unlock: { method: 'sheet', words: parsed.words },
      words: parsed.words,
      pcPassword,
    };
  }
  if (secret.method === 'password') {
    return {
      unlock: { method: 'password', password: secret.password },
      words: null,
      pcPassword: null,
    };
  }
  const lock = await readLock(job.paths);
  if (lock === null)
    throw new EngineError('unlock_failed', WORDS.thisComputer, ['no backup-lock.json']);
  return {
    unlock: { method: 'lock', lock: { password: lock.password, sheet: lock.sheet } },
    words: null,
    pcPassword: null,
  };
}

export async function stageRestore(
  job: EngineJob,
  file: string,
  secret: EngineSecret,
): Promise<EngineResult<'stage-restore'>> {
  // The file, its header, the secret and the schema, before anything is written.
  let found: boolean;
  try {
    found = absolute(file) && (await stat(file)).isFile();
  } catch {
    found = false;
  }
  if (!found) throw new EngineError('not_found', MESSAGES.not_found, [`${file} is not a file`]);
  const { unlock, words, pcPassword } = await unlockFor(job, secret);
  let opened;
  try {
    opened = await openBackup(file, unlock);
  } catch (error) {
    if (
      error instanceof BackupError &&
      error.code === 'unlock_failed' &&
      secret.method === 'this-computer'
    ) {
      throw new EngineError('unlock_failed', WORDS.thisComputer, [error.detail]);
    }
    throw error;
  }
  const { header, slot } = opened;
  const expected = buildMigrations();
  if (header.fixed.schema.applied > expected) {
    throw new EngineError('newer_version', MESSAGES.newer_version, [
      `the backup's data has ${String(header.fixed.schema.applied)} migrations; this version has ${String(expected)}`,
    ]);
  }

  // The keys the restored Rampart adopts, made now: scrypt runs before anything is written.
  let adopt: ((master: Buffer) => BackupLock) | null = null;
  if (words !== null && pcPassword !== null && slot.method === 'sheet') {
    const sheetKek = (await deriveSlotKey(sheetSecret(words), slot.kdf)).toString('hex');
    const passwordKdf = newKdf(job.ctx.keyCost);
    const passwordKek = (await deriveSlotKey(pcPassword, passwordKdf)).toString('hex');
    job.secrets.push(sheetKek, passwordKek);
    adopt = (master) =>
      lockFileSchema.parse({
        schema: 1,
        installId: header.fixed.installId,
        password: { id: backupPasswordId(pcPassword), kdf: passwordKdf, kek: passwordKek },
        sheet: {
          id: slot.id,
          createdAt: header.fixed.createdAt,
          kdf: slot.kdf,
          kek: sheetKek,
          checks: sheetWordChecks(master, slot.id, words),
        },
        pending: null,
      });
  }
  const password = secret.method === 'password' ? normalizeBackupPassword(secret.password) : null;
  if (password !== null && slot.method === 'password') {
    // The slot's own salt: the backup's install locked every backup with it, so this lock opens
    // them all (a restore on this computer, the re-lock of each to the new sheet).
    const passwordKek = (await deriveSlotKey(password, slot.kdf)).toString('hex');
    job.secrets.push(passwordKek);
    adopt = () =>
      lockFileSchema.parse({
        schema: 1,
        installId: header.fixed.installId,
        password: { id: slot.id, kdf: slot.kdf, kek: passwordKek },
        sheet: null,
        pending: null,
      });
  }
  stopIfAborted(job);
  await job.phase('unlocked');

  // Unpacked whole into a temp folder, which then replaces `staged\`.
  const staging = join(job.paths.restore, `.staging-${randomBytes(6).toString('hex')}`);
  await mkdir(join(staging, 'key'), { recursive: true });
  try {
    let manifest: BackupManifest | null = null;
    let key: Buffer | null = null;
    let out: FileHandle | null = null;
    const keyParts: Buffer[] = [];
    try {
      for await (const event of opened.entries) {
        stopIfAborted(job);
        if (event.type === 'manifest') manifest = event.manifest;
        if (event.type === 'start' && (event.kind === 'database' || event.kind === 'file')) {
          const path =
            event.kind === 'database'
              ? join(staging, 'database.dump')
              : join(staging, 'files', event.name.slice(0, 2), event.name);
          if (event.kind === 'file')
            await mkdir(join(staging, 'files', event.name.slice(0, 2)), { recursive: true });
          out = await open(path, 'wx');
        }
        if (event.type === 'data' && out !== null) await out.write(event.bytes);
        if (event.type === 'data' && event.kind === 'key') keyParts.push(event.bytes);
        if (event.type === 'end' && out !== null) {
          await out.sync();
          await out.close();
          out = null;
        }
        if (event.type === 'end' && event.kind === 'key') {
          key = Buffer.concat(keyParts);
          // The backup's master key: the log guard hides it from every line written after this.
          rememberKeyFile(key);
        }
      }
    } finally {
      await out?.close();
    }
    if (manifest === null || key === null) {
      throw new EngineError('backup_damaged', MESSAGES.backup_damaged, [
        'the backup is missing an entry',
      ]);
    }

    await writeLockedFile(join(staging, 'key', 'rampart-secret.key'), key);
    if (adopt !== null) {
      await writeLockFile(join(staging, 'key', 'backup-lock.json'), adopt(masterKeyOf(key)));
    }
    if (password !== null) {
      await writeLockedFile(join(staging, 'key', 'backup-password'), Buffer.from(password));
    }

    const stagedAt = job.now().toISOString();
    const record = stagedRestoreSchema.safeParse({
      backupId: manifest.backupId,
      createdAt: header.fixed.createdAt,
      rampartVersion: header.fixed.rampartVersion,
      schema: manifest.schema,
      tables: manifest.tables,
      files: manifest.files,
      stagedAt,
      unlockedWith: secret.method,
    });
    if (!record.success) {
      throw new EngineError('backup_damaged', MESSAGES.backup_damaged, [
        "the backup's manifest can't be staged",
      ]);
    }
    const handle = await open(join(staging, 'staged.json'), 'wx');
    try {
      await handle.write(`${JSON.stringify(record.data, null, 2)}\n`);
      await handle.sync();
    } finally {
      await handle.close();
    }
    stopIfAborted(job);
    await rm(job.paths.staged, { recursive: true, force: true });
    await rename(staging, job.paths.staged);
    return {
      backupId: manifest.backupId,
      rampartVersion: header.fixed.rampartVersion,
      stagedAt,
    };
  } catch (error) {
    await rm(staging, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}
