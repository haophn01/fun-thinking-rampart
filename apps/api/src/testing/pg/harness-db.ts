import { randomBytes } from 'node:crypto';
import { and, eq, isNull, max } from 'drizzle-orm';
import type { PgAppDb, PgHandle } from '../../../db/pg/client';
import { evidenceItem, evidenceVersion, session, user } from '../../../db/pg/schema';
import { createMemoryStore, type MemoryFileStore } from '../../../storage';
import { base32Decode } from '../../auth/mfa/base32';
import { totpAt } from '../../auth/mfa/totp';
import { tokenDigest } from '../../auth/sessions';
import { decryptSecret, deriveKeys, encryptSecret, type DerivedKeys } from '../../security/secrets';
import {
  HARNESS_MFA_SECRET,
  HARNESS_SECRET_KEY,
  START,
  type Clock,
  type SeedFileVersion,
} from '../harness';
import { leaseDatabase } from './databases';

export interface HarnessDbOptions {
  /** Where the clock starts; `START` by default. */
  start?: Date;
  /** The file store `seedFileVersion` writes to: a fresh memory store unless one is passed. */
  store?: MemoryFileStore;
  /** The master key, as the app's `RAMPART_SECRET_KEY`. `HARNESS_SECRET_KEY` by default; null is a random key. */
  secretKeyHex?: string | null;
}

/**
 * The database half of `createHarness`, on a leased Postgres database: the same clock, keys and
 * DB helpers, for a harness that wraps `buildApp` around it.
 */
export interface HarnessDb {
  db: PgAppDb;
  handle: PgHandle;
  /** The leased database's URL. */
  url: string;
  store: MemoryFileStore;
  clock: Clock;
  /** The keys MFA secrets and recovery codes are sealed with, derived from `secretKey`. */
  keys: DerivedKeys;
  /** The master key, for `buildApp({ secretKey })`. */
  secretKey: Buffer;
  /** The TOTP code for the user's stored secret at `at` (the clock by default). */
  totp(email: string, at?: Date): Promise<string>;
  /**
   * Stores a file version on an evidence item as an upload from before the content guard did:
   * the bytes go into the store and the row is inserted directly, so no check runs and no audit
   * event is written. It is the item creator's, at the clock. Returns the version number.
   */
  seedFileVersion(input: SeedFileVersion): Promise<number>;
  /** Enrolls the user with `HARNESS_MFA_SECRET` at the clock, unless already enrolled. */
  enrollForHarness(userId: string): Promise<void>;
  /** Makes the session of the cookie value `cookie` not MFA-pending. */
  makeSessionFull(cookie: string): Promise<void>;
  /** Clears `must_change_password` of the user with `email` (trimmed, lowercased). */
  clearMustChangePassword(email: string): Promise<void>;
  /** Closes the pool and releases the database. A second call is a no-op. */
  close(): Promise<void>;
}

/** Emails are stored trimmed and lowercased. */
const storedEmail = (email: string) => email.trim().toLowerCase();

function createClock(start: Date): Clock {
  let current = new Date(start.getTime());
  return {
    now: () => new Date(current.getTime()),
    set: (at) => {
      current = new Date(at.getTime());
    },
    advance: (ms) => {
      current = new Date(current.getTime() + ms);
    },
  };
}

/** A leased, migrated, empty Postgres database with the SQLite harness's DB helpers. */
export async function createHarnessDb(options: HarnessDbOptions = {}): Promise<HarnessDb> {
  const store = options.store ?? createMemoryStore();
  const clock = createClock(options.start ?? START);
  const secretKeyHex =
    options.secretKeyHex === undefined ? HARNESS_SECRET_KEY : options.secretKeyHex;
  const secretKey = secretKeyHex === null ? randomBytes(32) : Buffer.from(secretKeyHex, 'hex');
  const keys = deriveKeys(secretKey);
  const lease = await leaseDatabase();
  const { db } = lease.handle;

  async function totp(email: string, at: Date = clock.now()): Promise<string> {
    const [row] = await db
      .select({ id: user.id, enc: user.mfaSecretEnc })
      .from(user)
      .where(eq(user.email, storedEmail(email)));
    if (row === undefined || row.enc === null) throw new Error(`no stored MFA secret for ${email}`);
    const secret = decryptSecret(keys.mfaSecret, row.enc, `user:${row.id}`);
    return totpAt(base32Decode(secret), at);
  }

  async function enrollForHarness(userId: string): Promise<void> {
    await db
      .update(user)
      .set({
        mfaSecretEnc: encryptSecret(keys.mfaSecret, HARNESS_MFA_SECRET, `user:${userId}`),
        mfaLastStep: null,
        mfaEnrolledAt: clock.now().toISOString(),
      })
      .where(and(eq(user.id, userId), isNull(user.mfaEnrolledAt)));
  }

  async function makeSessionFull(cookie: string): Promise<void> {
    await db
      .update(session)
      .set({ mfaPending: false })
      .where(eq(session.id, tokenDigest(cookie)));
  }

  async function clearMustChangePassword(email: string): Promise<void> {
    await db
      .update(user)
      .set({ mustChangePassword: false })
      .where(eq(user.email, storedEmail(email)));
  }

  async function seedFileVersion({
    evidenceItemId,
    bytes,
    fileName,
  }: SeedFileVersion): Promise<number> {
    const [item] = await db
      .select({ createdBy: evidenceItem.createdBy })
      .from(evidenceItem)
      .where(eq(evidenceItem.id, evidenceItemId));
    if (item === undefined) throw new Error(`no evidence item ${evidenceItemId}`);
    const stored = await store.put(bytes);
    const [newest] = await db
      .select({ version: max(evidenceVersion.version) })
      .from(evidenceVersion)
      .where(eq(evidenceVersion.evidenceId, evidenceItemId));
    const version = (newest?.version ?? 0) + 1;
    await db.insert(evidenceVersion).values({
      evidenceId: evidenceItemId,
      version,
      containsCui: false,
      fileName,
      size: stored.size,
      sha256: stored.sha256,
      storageKey: stored.key,
      createdBy: item.createdBy,
      createdAt: clock.now().toISOString(),
    });
    return version;
  }

  return {
    db,
    handle: lease.handle,
    url: lease.url,
    store,
    clock,
    keys,
    secretKey,
    totp,
    seedFileVersion,
    enrollForHarness,
    makeSessionFull,
    clearMustChangePassword,
    close: () => lease.release(),
  };
}
