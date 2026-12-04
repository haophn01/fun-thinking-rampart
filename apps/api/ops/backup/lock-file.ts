import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { open, readFile, rename, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import { lockKeyFile } from '../../src/security/key-acl';
import {
  BackupError,
  HEX_16,
  HEX_64,
  ISO_TIME,
  UUID,
  kdfProblem,
  kdfSchema,
  type KdfParams,
} from './format';
import { deriveSlotKey, newKdf } from './slots';
import {
  SHEET_WORD_COUNT,
  backupPasswordId,
  normalizeBackupPassword,
  parseSheetWords,
  sheetSecret,
  sheetWordChecks,
  sheetWordMatches,
} from './sheet';

/**
 * `key\backup-lock.json`: the keys this computer locks backups with, so nobody types anything for
 * a daily backup or a re-lock.
 *
 * It keeps the backup password's id and KEK, the active Recovery Sheet's (with a check per word,
 * never the words), and a sheet waiting to be confirmed. One salt per sheet and one per password.
 * It is written by K1's rule: an empty file, locked to the running account and Administrators,
 * then written, then renamed over the old one. A file that can't be read or isn't schema 1 is
 * `lock_unreadable`, never taken as empty: a new lock would leave old backups behind.
 */

const storedKdf = kdfSchema.refine((kdf) => kdfProblem(kdf) === null, {
  message: 'scrypt settings out of bounds',
});

const position = z.number().int().min(1).max(SHEET_WORD_COUNT);

const sheetShape = {
  id: z.string().regex(UUID),
  createdAt: z.string().regex(ISO_TIME),
  kdf: storedKdf,
  kek: z.string().regex(HEX_64),
  checks: z.array(z.string().regex(HEX_64)).length(SHEET_WORD_COUNT),
};

export const lockFileSchema = z.strictObject({
  schema: z.literal(1),
  installId: z.string().regex(UUID),
  password: z.strictObject({
    id: z.string().regex(HEX_16),
    kdf: storedKdf,
    kek: z.string().regex(HEX_64),
  }),
  sheet: z.strictObject(sheetShape).nullable(),
  pending: z
    .strictObject({
      ...sheetShape,
      confirm: z.tuple([position, position]).refine(([a, b]) => a < b, {
        message: 'two different positions, in order',
      }),
    })
    .nullable(),
});
export type BackupLock = z.infer<typeof lockFileSchema>;

function errorCode(error: unknown): string | undefined {
  return error instanceof Error && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined;
}

/** The lock file at `path`, or null when there is none. Anything unusable is `lock_unreadable`. */
export async function readLockFile(path: string): Promise<BackupLock | null> {
  let bytes: Buffer;
  try {
    bytes = await readFile(path);
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return null;
    throw new BackupError('lock_unreadable', `it can't be read (${errorCode(error) ?? 'unknown'})`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new BackupError('lock_unreadable', 'it is not JSON');
  }
  const lock = lockFileSchema.safeParse(parsed);
  if (!lock.success) throw new BackupError('lock_unreadable', 'it is not a schema 1 lock file');
  return lock.data;
}

export interface WriteLockOptions {
  /** Locks an empty file to this account and Administrators, or throws (`key-acl.ts`'s). */
  lockFile?: (path: string) => void;
}

/** Windows refuses a rename over a file another process is reading for a moment: try again. */
async function renameOver(from: string, to: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      const busy = errorCode(error) === 'EPERM' || errorCode(error) === 'EBUSY';
      if (!busy || attempt === 5) throw error;
      await sleep(20 * attempt);
    }
  }
}

/**
 * Writes `lock` to `path` by K1's rule: a new empty file beside it (`wx`, 0600) is locked to this
 * account and Administrators, then written and synced, then renamed over `path`, so the file at
 * `path` always holds a whole lock and was locked before it held a key. A failure leaves `path`
 * as it was and removes the new file.
 */
export async function writeLockFile(
  path: string,
  lock: BackupLock,
  options: WriteLockOptions = {},
): Promise<void> {
  const checked = lockFileSchema.parse(lock);
  const temp = join(
    dirname(path),
    `.${basename(path)}.${String(process.pid)}.${randomBytes(6).toString('hex')}.tmp`,
  );
  const handle = await open(temp, 'wx', 0o600);
  let closed = false;
  let placed = false;
  try {
    (options.lockFile ?? lockKeyFile)(temp);
    await handle.write(`${JSON.stringify(checked, null, 2)}\n`);
    await handle.sync();
    await handle.close();
    closed = true;
    await renameOver(temp, path);
    placed = true;
  } finally {
    if (!closed) await handle.close();
    if (!placed) await rm(temp, { force: true });
  }
}

/** scrypt's cost for new keys; tests lower N, the product keeps the defaults. */
export type KeyCost = Partial<Pick<KdfParams, 'N' | 'r' | 'p'>>;

/** A new lock for an install: its backup password's key, and no sheet yet. */
export async function newBackupLock(
  input: { installId: string; password: string },
  cost: KeyCost = {},
): Promise<BackupLock> {
  const password = normalizeBackupPassword(input.password);
  if (password === null) throw new RangeError('The backup password is not 32 of its characters');
  const kdf = newKdf(cost);
  return lockFileSchema.parse({
    schema: 1,
    installId: input.installId,
    password: {
      id: backupPasswordId(password),
      kdf,
      kek: (await deriveSlotKey(password, kdf)).toString('hex'),
    },
    sheet: null,
    pending: null,
  });
}

/** Two different positions, 1–6, in order: the words a new sheet's owner types back. */
function confirmPositions(): [number, number] {
  const first = randomInt(1, SHEET_WORD_COUNT + 1);
  let second = randomInt(1, SHEET_WORD_COUNT);
  if (second >= first) second += 1;
  return first < second ? [first, second] : [second, first];
}

export interface StartedSheet {
  /** The lock with the new sheet pending; the active sheet, if any, is unchanged. */
  lock: BackupLock;
  sheetId: string;
  /** The two positions to type back. */
  confirm: [number, number];
}

/**
 * A new Recovery Sheet for `words` (from `newSheetWords`), pending until two of its words are
 * typed back: its id, salt, KEK and word checks. It replaces any sheet already pending, and the
 * words themselves are not kept.
 */
export async function startSheet(
  lock: BackupLock,
  masterKey: Buffer,
  words: readonly string[],
  options: { now?: Date; cost?: KeyCost } = {},
): Promise<StartedSheet> {
  const parsed = parseSheetWords(words);
  if (!parsed.ok) throw new RangeError('A Recovery Sheet is six words from the list');
  const sheetId = randomUUID();
  const kdf = newKdf(options.cost);
  const confirm = confirmPositions();
  const pending = {
    id: sheetId,
    createdAt: (options.now ?? new Date()).toISOString(),
    kdf,
    kek: (await deriveSlotKey(sheetSecret(parsed.words), kdf)).toString('hex'),
    checks: sheetWordChecks(masterKey, sheetId, parsed.words),
    confirm,
  };
  return { lock: lockFileSchema.parse({ ...lock, pending }), sheetId, confirm };
}

export type ConfirmSheetResult =
  | { ok: true; lock: BackupLock }
  | { ok: false; reason: 'not_pending' }
  /** The positions answered wrong (or not at all); never the words. */
  | { ok: false; reason: 'words_wrong'; positions: number[] };

/**
 * Makes the pending sheet the active one, dropping the old, once the words at its two confirm
 * positions are typed back right (`answers` maps "<position>" to the word). Anything else changes
 * nothing.
 */
export function confirmSheet(
  lock: BackupLock,
  masterKey: Buffer,
  sheetId: string,
  answers: Readonly<Record<string, string>>,
): ConfirmSheetResult {
  const { pending } = lock;
  if (pending?.id !== sheetId) return { ok: false, reason: 'not_pending' };
  const wrong = pending.confirm.filter((at) => {
    const typed = Object.hasOwn(answers, String(at)) ? answers[String(at)] : undefined;
    return (
      typed === undefined || !sheetWordMatches(masterKey, pending.id, pending.checks, at, typed)
    );
  });
  if (wrong.length > 0) return { ok: false, reason: 'words_wrong', positions: wrong };
  const sheet = {
    id: pending.id,
    createdAt: pending.createdAt,
    kdf: pending.kdf,
    kek: pending.kek,
    checks: pending.checks,
  };
  return { ok: true, lock: lockFileSchema.parse({ ...lock, sheet, pending: null }) };
}

/** Whether `typed` is the active sheet's word at `position`: the yearly check. */
export function checkSheetWord(
  lock: BackupLock,
  masterKey: Buffer,
  position: number,
  typed: string,
): boolean {
  const { sheet } = lock;
  return sheet !== null && sheetWordMatches(masterKey, sheet.id, sheet.checks, position, typed);
}
