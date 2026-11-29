import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { and, eq, isNull, ne } from 'drizzle-orm';
import { first, writeTx, type AppDb, type Queryable } from '../db';
import { session, user } from '../db/tables';
import {
  SESSION_ABSOLUTE_LIMIT_MS,
  SESSION_IDLE_LIMIT_MS,
  type MfaState,
  type SessionUser,
} from '../contract';

/** A session ends 30 min after its last unlocked request. */
export const IDLE_LIMIT_MS = SESSION_IDLE_LIMIT_MS;
/** A session ends 8 h after sign-in, however busy. */
export const ABSOLUTE_LIMIT_MS = SESSION_ABSOLUTE_LIMIT_MS;
/** The cookie's Max-Age, equal to the absolute limit. */
export const SESSION_MAX_AGE_SECONDS = ABSOLUTE_LIMIT_MS / 1000;

/** The caller's `writeTx` transaction (or, for reads, the database). */
export type SessionStore = Pick<Queryable, 'insert' | 'select' | 'update' | 'delete'>;

/** A valid session with its user as they are now (role changes apply on the next request). */
export interface ActiveSession {
  /** The stored id: SHA-256 hex of the cookie's token. */
  id: string;
  csrfToken: string;
  user: SessionUser;
  /** Locked: only lock, unlock and the public routes answer until the password is entered. */
  locked: boolean;
  /** The password is temporary: only the session routes answer until it is changed. */
  mustChangePassword: boolean;
  /**
   * The session's two-step state, from the user row and the session as they are now: `enroll`
   * until the user is enrolled, `challenge` while an enrolled user's session waits for its code,
   * `none` once it is a full session. Anything but `none` reaches only the MFA and lock routes.
   */
  mfa: MfaState;
}

/** The contract's MFA state of a session, from the user's enrollment and the session's flag. */
export function mfaStateOf(enrolledAt: string | null, mfaPending: boolean): MfaState {
  if (enrolledAt === null) return 'enroll';
  return mfaPending ? 'challenge' : 'none';
}

/** 32 random bytes as base64url: always 43 characters. */
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

function randomToken(): string {
  return randomBytes(32).toString('base64url');
}

/** What the database stores in place of a session token. */
export function tokenDigest(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** Whether a session last seen at `lastSeenAt` and made at `createdAt` has ended at `now`. */
export function isExpired(times: { createdAt: string; lastSeenAt: string }, now: Date): boolean {
  const at = now.getTime();
  return (
    at - Date.parse(times.lastSeenAt) >= IDLE_LIMIT_MS ||
    at - Date.parse(times.createdAt) >= ABSOLUTE_LIMIT_MS
  );
}

/** A new session: the cookie token (never stored), its CSRF token and the stored id. */
export interface NewSession {
  token: string;
  csrfToken: string;
  id: string;
}

export interface CreateSessionOptions {
  /** Defaults to `now`; rotation passes the old one so the 8 h limit still counts from sign-in. */
  createdAt?: string;
  /**
   * Sign-in and setup pass true: the session waits for the user's MFA step. Rotation leaves it
   * false, since confirm and verify rotate to finish that step.
   */
  mfaPending?: boolean;
}

/** Starts a session for `userId`. */
export async function createSession(
  db: SessionStore,
  userId: string,
  now: Date,
  options: CreateSessionOptions = {},
): Promise<NewSession> {
  const token = randomToken();
  const csrfToken = randomToken();
  const id = tokenDigest(token);
  await db.insert(session).values({
    id,
    userId,
    csrfToken,
    createdAt: options.createdAt ?? now.toISOString(),
    lastSeenAt: now.toISOString(),
    mfaPending: options.mfaPending ?? false,
  });
  return { token, csrfToken, id };
}

/**
 * Replaces a session with one for the same user: a new token, a new CSRF token and the same
 * `created_at`, so the 8 h limit still counts from sign-in. The new session is never MFA-pending:
 * only confirm and verify, which finish that step, and change password, which a pending session
 * can't reach, rotate. Null when the session is gone. The caller sets the cookie to the returned
 * token.
 */
export async function rotateSession(
  db: SessionStore,
  sessionId: string,
  now: Date,
): Promise<NewSession | null> {
  const row = first(
    await db
      .select({ userId: session.userId, createdAt: session.createdAt })
      .from(session)
      .where(eq(session.id, sessionId))
      .limit(1),
  );
  if (!row) return null;
  await deleteSession(db, sessionId);
  return await createSession(db, row.userId, now, { createdAt: row.createdAt });
}

/**
 * The session a cookie token names, or null. An expired session, or one whose user is inactive,
 * is deleted. A live, unlocked one has `last_seen_at` moved to `now`; a locked one keeps it, so it
 * ends 30 min after its last unlocked request however often it is polled.
 *
 * A session of an unenrolled user that isn't MFA-pending (one made before MFA was required) is
 * marked pending here, so once the user enrolls (in this session or another) it asks for a code
 * instead of becoming a full session that never passed one.
 */
export async function resolveSession(
  db: AppDb,
  token: string | undefined,
  now: Date,
): Promise<ActiveSession | null> {
  if (token === undefined || !TOKEN.test(token)) return null;
  const id = tokenDigest(token);
  // The read and its delete or touch are one write transaction.
  return writeTx(db, (tx) => resolveSessionIn(tx, id, now));
}

async function resolveSessionIn(
  db: SessionStore,
  id: string,
  now: Date,
): Promise<ActiveSession | null> {
  const row = first(
    await db
      .select({
        id: session.id,
        csrfToken: session.csrfToken,
        createdAt: session.createdAt,
        lastSeenAt: session.lastSeenAt,
        lockedAt: session.lockedAt,
        userId: user.id,
        email: user.email,
        displayName: user.displayName,
        role: user.role,
        active: user.active,
        mustChangePassword: user.mustChangePassword,
        mfaEnrolledAt: user.mfaEnrolledAt,
        mfaPending: session.mfaPending,
      })
      .from(session)
      .innerJoin(user, eq(user.id, session.userId))
      .where(eq(session.id, id))
      .limit(1),
  );
  if (!row) return null;
  if (!row.active || isExpired(row, now)) {
    await deleteSession(db, id);
    return null;
  }
  const locked = row.lockedAt !== null;
  const mfaPending = row.mfaPending || row.mfaEnrolledAt === null;
  const changes = {
    ...(locked ? {} : { lastSeenAt: now.toISOString() }),
    ...(mfaPending && !row.mfaPending ? { mfaPending: true } : {}),
  };
  if (Object.keys(changes).length > 0) {
    await db.update(session).set(changes).where(eq(session.id, id));
  }
  return {
    id,
    csrfToken: row.csrfToken,
    user: { id: row.userId, email: row.email, displayName: row.displayName, role: row.role },
    locked,
    mustChangePassword: row.mustChangePassword,
    mfa: mfaStateOf(row.mfaEnrolledAt, mfaPending),
  };
}

/** Locks a session. Returns true only when it was unlocked, so a repeat records nothing. */
export async function lockSession(db: SessionStore, id: string, now: Date): Promise<boolean> {
  const locked = await db
    .update(session)
    .set({ lockedAt: now.toISOString() })
    .where(and(eq(session.id, id), isNull(session.lockedAt)))
    .returning({ id: session.id });
  return locked.length > 0;
}

/**
 * Unlocks a session and moves `last_seen_at` to `now`. Returns true only when it was locked.
 * The token stays: tabs share the cookie.
 */
export async function unlockSession(db: SessionStore, id: string, now: Date): Promise<boolean> {
  const row = first(
    await db
      .select({ lockedAt: session.lockedAt })
      .from(session)
      .where(eq(session.id, id))
      .limit(1),
  );
  await db
    .update(session)
    .set({ lockedAt: null, lastSeenAt: now.toISOString() })
    .where(eq(session.id, id));
  return row !== undefined && row.lockedAt !== null;
}

/** Deletes the session a cookie token names, if any. */
export async function deleteSessionByToken(
  db: SessionStore,
  token: string | undefined,
): Promise<void> {
  if (token !== undefined && TOKEN.test(token)) await deleteSession(db, tokenDigest(token));
}

export async function deleteSession(db: SessionStore, id: string): Promise<void> {
  await db.delete(session).where(eq(session.id, id));
}

/** Ends every session a user has (deactivation, password reset). */
export async function deleteUserSessions(db: SessionStore, userId: string): Promise<void> {
  await db.delete(session).where(eq(session.userId, userId));
}

/** Ends every session of a user except `keepId` (a password change keeps the caller's). */
export async function deleteOtherSessions(
  db: SessionStore,
  userId: string,
  keepId: string,
): Promise<void> {
  await db.delete(session).where(and(eq(session.userId, userId), ne(session.id, keepId)));
}

/** Compares a request's CSRF header with the session's token in constant time. */
export function csrfMatches(expected: string, given: unknown): boolean {
  if (typeof given !== 'string') return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}
