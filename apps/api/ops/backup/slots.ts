import { createCipheriv, createDecipheriv, randomBytes, scrypt } from 'node:crypto';
import {
  BackupError,
  CIPHER,
  SCRYPT_MAXMEM,
  kdfProblem,
  type BackupHeader,
  type BackupSlot,
  type KdfParams,
  type SlotMethod,
} from './format';
import { backupPasswordId, normalizeBackupPassword, parseSheetWords, sheetSecret } from './sheet';

/**
 * A backup's slots: its random 32-byte data key, wrapped once per way to open it.
 *
 * Each slot's key (its KEK) is scrypt(secret, salt, 32 bytes) at the slot's recorded settings: the
 * secret is the sheet's six words joined by single spaces, or the normalized backup password. The
 * data key is AES-256-GCM under the KEK, with AAD `"rampart-slot-v1" ‖ fixedHash ‖ method ‖ id`.
 * The lock file keeps each KEK, so the server locks new backups and re-locks old ones without
 * anyone typing, and without running scrypt.
 */

/** The settings new slots get: N 2^17, r 8, p 1 (about 128 MiB and a second). */
export const DEFAULT_KDF = { N: 2 ** 17, r: 8, p: 1 } as const;

const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const SLOT_AAD = 'rampart-slot-v1';

/** New scrypt settings with a fresh 16-byte salt; tests may lower N, never below 2^14. */
export function newKdf(cost: Partial<Pick<KdfParams, 'N' | 'r' | 'p'>> = {}): KdfParams {
  const kdf: KdfParams = {
    name: 'scrypt',
    N: cost.N ?? DEFAULT_KDF.N,
    r: cost.r ?? DEFAULT_KDF.r,
    p: cost.p ?? DEFAULT_KDF.p,
    salt: randomBytes(16).toString('hex'),
  };
  const problem = kdfProblem(kdf);
  if (problem !== null) throw new RangeError(`scrypt settings out of bounds (${problem})`);
  return kdf;
}

/** scrypt itself, 32 bytes out, off the main thread. */
export function scryptKey(
  secret: Buffer,
  salt: Buffer,
  cost: Pick<KdfParams, 'N' | 'r' | 'p'>,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(
      secret,
      salt,
      KEY_BYTES,
      { N: cost.N, r: cost.r, p: cost.p, maxmem: SCRYPT_MAXMEM },
      (error, key) => {
        if (error === null) resolve(key);
        else reject(error);
      },
    );
  });
}

/** A slot's KEK from its secret (the sheet's key input, or the normalized password). */
export function deriveSlotKey(secret: string, kdf: KdfParams): Promise<Buffer> {
  const problem = kdfProblem(kdf);
  if (problem !== null) {
    return Promise.reject(new RangeError(`scrypt settings out of bounds (${problem})`));
  }
  return scryptKey(Buffer.from(secret, 'utf8'), Buffer.from(kdf.salt, 'hex'), kdf);
}

/** A way to open backups, with its KEK in hand. */
export interface SlotKey {
  method: SlotMethod;
  /** The sheet's uuid, or the password's id. */
  id: string;
  kdf: KdfParams;
  kek: Buffer;
}

/** A KEK as the lock file keeps it. */
export interface StoredSlotKey {
  id: string;
  kdf: KdfParams;
  kek: string;
}

export function slotAad(fixedHash: Buffer, method: SlotMethod, id: string): Buffer {
  return Buffer.concat([
    Buffer.from(SLOT_AAD, 'utf8'),
    fixedHash,
    Buffer.from(method, 'utf8'),
    Buffer.from(id, 'utf8'),
  ]);
}

/** The data key wrapped under `key`, as the slot that holds it. */
export function wrapDataKey(
  dataKey: Buffer,
  key: SlotKey,
  fixedHash: Buffer,
  nonce: Buffer = randomBytes(NONCE_BYTES),
): BackupSlot {
  if (dataKey.length !== KEY_BYTES || key.kek.length !== KEY_BYTES) {
    throw new RangeError('A data key and a KEK are 32 bytes');
  }
  if (nonce.length !== NONCE_BYTES) throw new RangeError('A slot nonce is 12 bytes');
  const cipher = createCipheriv(CIPHER, key.kek, nonce, { authTagLength: TAG_BYTES });
  cipher.setAAD(slotAad(fixedHash, key.method, key.id));
  const wrapped = Buffer.concat([cipher.update(dataKey), cipher.final(), cipher.getAuthTag()]);
  return {
    method: key.method,
    id: key.id,
    kdf: { ...key.kdf },
    nonce: nonce.toString('hex'),
    wrapped: wrapped.toString('hex'),
  };
}

/** The data key in `slot` under `kek`, or null when it doesn't open. */
export function unwrapDataKey(slot: BackupSlot, kek: Buffer, fixedHash: Buffer): Buffer | null {
  if (kek.length !== KEY_BYTES) return null;
  const wrapped = Buffer.from(slot.wrapped, 'hex');
  try {
    const decipher = createDecipheriv(CIPHER, kek, Buffer.from(slot.nonce, 'hex'), {
      authTagLength: TAG_BYTES,
    });
    decipher.setAAD(slotAad(fixedHash, slot.method, slot.id));
    decipher.setAuthTag(wrapped.subarray(KEY_BYTES));
    return Buffer.concat([decipher.update(wrapped.subarray(0, KEY_BYTES)), decipher.final()]);
  } catch {
    return null;
  }
}

export function sameKdf(a: KdfParams, b: KdfParams): boolean {
  return a.N === b.N && a.r === b.r && a.p === b.p && a.salt === b.salt;
}

/** A stored key is for `slot` when its id and its scrypt settings (its salt) are the slot's. */
export function storedKeyFits(slot: BackupSlot, key: StoredSlotKey | null): key is StoredSlotKey {
  return key !== null && slot.id === key.id && sameKdf(slot.kdf, key.kdf);
}

/** How a backup is opened. */
export type BackupUnlock =
  /** The Recovery Sheet's six words, as typed. */
  | { method: 'sheet'; words: readonly string[] }
  /** The backup password, as typed. */
  | { method: 'password'; password: string }
  /** This computer's stored KEKs (`backup-lock.json`): the password's first, then the sheet's. */
  | { method: 'lock'; lock: { password: StoredSlotKey; sheet: StoredSlotKey | null } };

export interface UnlockOptions {
  /** scrypt, swappable so a test can see when and how it runs. */
  deriveKey?: (secret: string, kdf: KdfParams) => Promise<Buffer>;
}

export interface Unlocked {
  dataKey: Buffer;
  slot: BackupSlot;
}

/**
 * The data key, through the first slot `unlock` opens. A typed secret that opens no slot is
 * `unlock_failed`, like any wrong secret: a changed header can't be told apart from a wrong word.
 * With this computer's keys, a slot whose id and salt match but won't open can only be a changed
 * file, so it is `backup_damaged`; no matching slot at all is `unlock_failed`.
 */
export async function unlockBackup(
  header: BackupHeader,
  fixedHash: Buffer,
  unlock: BackupUnlock,
  options: UnlockOptions = {},
): Promise<Unlocked> {
  const derive = options.deriveKey ?? deriveSlotKey;
  const slotFor = (method: SlotMethod) => header.slots.find((slot) => slot.method === method);

  if (unlock.method === 'lock') {
    let matched = false;
    for (const [method, key] of [
      ['password', unlock.lock.password],
      ['sheet', unlock.lock.sheet],
    ] as const) {
      const slot = slotFor(method);
      if (slot === undefined || !storedKeyFits(slot, key)) continue;
      matched = true;
      const dataKey = unwrapDataKey(slot, Buffer.from(key.kek, 'hex'), fixedHash);
      if (dataKey !== null) return { dataKey, slot };
    }
    throw matched
      ? new BackupError('backup_damaged', "a slot this computer's key fits did not open")
      : new BackupError('unlock_failed', "no slot is one this computer's keys open");
  }

  let secret: string | null;
  let id: string | null = null;
  if (unlock.method === 'sheet') {
    const parsed = parseSheetWords(unlock.words);
    secret = parsed.ok ? sheetSecret(parsed.words) : null;
  } else {
    secret = normalizeBackupPassword(unlock.password);
    id = secret === null ? null : backupPasswordId(secret);
  }
  const slot = slotFor(unlock.method);
  // A password names its slot by id; a different id can't open it, so scrypt needn't run.
  if (secret === null || slot === undefined || (id !== null && slot.id !== id)) {
    throw new BackupError('unlock_failed');
  }
  const dataKey = unwrapDataKey(slot, await derive(secret, slot.kdf), fixedHash);
  if (dataKey === null) throw new BackupError('unlock_failed');
  return { dataKey, slot };
}
