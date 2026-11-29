// The MFA rows: the user's sealed TOTP secret, last accepted step and enrollment time, the
// session's `mfa_pending` flag, and the recovery-code hashes. Every write that must happen once
// (a step, a code) is a conditional UPDATE whose returned rows are the answer, so two requests
// racing for the same step or code can't both win.
import { and, count, eq, isNull, lt, or } from 'drizzle-orm';
import { mfaRecoveryCode, session, user } from '../../db/tables';
import type { SessionStore } from '../sessions';
import { first } from '../../db';

/** The caller's MFA state as stored now. */
export interface MfaAccount {
  id: string;
  email: string;
  mustChangePassword: boolean;
  lockedUntil: string | null;
  /** `v1.` ciphertext of the base32 secret (aad `user:<id>`), or null. */
  secretEnc: string | null;
  lastStep: number | null;
  enrolledAt: string | null;
}

export async function findMfaAccount(
  db: SessionStore,
  userId: string,
): Promise<MfaAccount | undefined> {
  return first(
    await db
      .select({
        id: user.id,
        email: user.email,
        mustChangePassword: user.mustChangePassword,
        lockedUntil: user.lockedUntil,
        secretEnc: user.mfaSecretEnc,
        lastStep: user.mfaLastStep,
        enrolledAt: user.mfaEnrolledAt,
      })
      .from(user)
      .where(eq(user.id, userId))
      .limit(1),
  );
}

/** Whether the session is waiting for its MFA step; undefined when the session is gone. */
export async function sessionMfaPending(
  db: SessionStore,
  sessionId: string,
): Promise<boolean | undefined> {
  return first(
    await db
      .select({ pending: session.mfaPending })
      .from(session)
      .where(eq(session.id, sessionId))
      .limit(1),
  )?.pending;
}

/**
 * Stores a new pending secret in place of any earlier one and clears the last step. Only while
 * the user isn't enrolled: returns false (and changes nothing) once they are.
 */
export async function storePendingSecret(
  db: SessionStore,
  userId: string,
  secretEnc: string,
  now: Date,
): Promise<boolean> {
  const result = await db
    .update(user)
    .set({ mfaSecretEnc: secretEnc, mfaLastStep: null, updatedAt: now.toISOString() })
    .where(and(eq(user.id, userId), isNull(user.mfaEnrolledAt)))
    .returning({ id: user.id });
  return result.length > 0;
}

/**
 * Finishes enrollment with the matched step. Only when the user is still unenrolled and the
 * pending secret is still `secretEnc` (no newer enroll replaced it): returns false otherwise.
 */
export async function markEnrolled(
  db: SessionStore,
  userId: string,
  secretEnc: string,
  step: number,
  now: Date,
): Promise<boolean> {
  const at = now.toISOString();
  const result = await db
    .update(user)
    .set({ mfaEnrolledAt: at, mfaLastStep: step, updatedAt: at })
    .where(and(eq(user.id, userId), isNull(user.mfaEnrolledAt), eq(user.mfaSecretEnc, secretEnc)))
    .returning({ id: user.id });
  return result.length > 0;
}

/**
 * The replay guard: moves `mfa_last_step` to `step` only when it is higher than the last step
 * accepted. False means the step (or a later one) was already used: refuse the code.
 */
export async function acceptStep(db: SessionStore, userId: string, step: number): Promise<boolean> {
  const result = await db
    .update(user)
    .set({ mfaLastStep: step })
    .where(and(eq(user.id, userId), or(isNull(user.mfaLastStep), lt(user.mfaLastStep, step))))
    .returning({ id: user.id });
  return result.length > 0;
}

/** Replaces the user's recovery codes with these hashes. */
export async function replaceRecoveryCodes(
  db: SessionStore,
  userId: string,
  hashes: readonly string[],
  now: Date,
): Promise<void> {
  await db.delete(mfaRecoveryCode).where(eq(mfaRecoveryCode.userId, userId));
  const createdAt = now.toISOString();
  await db
    .insert(mfaRecoveryCode)
    .values(hashes.map((codeHash) => ({ userId, codeHash, createdAt })));
}

/** Marks one unused code of this user used. False: no such unused code (wrong, used or not theirs). */
export async function spendRecoveryCode(
  db: SessionStore,
  userId: string,
  codeHash: string,
  now: Date,
): Promise<boolean> {
  const result = await db
    .update(mfaRecoveryCode)
    .set({ usedAt: now.toISOString() })
    .where(
      and(
        eq(mfaRecoveryCode.userId, userId),
        eq(mfaRecoveryCode.codeHash, codeHash),
        isNull(mfaRecoveryCode.usedAt),
      ),
    )
    .returning({ id: mfaRecoveryCode.id });
  return result.length > 0;
}

/** The user's recovery codes not yet used. */
export async function unusedRecoveryCodes(db: SessionStore, userId: string): Promise<number> {
  const row = first(
    await db
      .select({ n: count() })
      .from(mfaRecoveryCode)
      .where(and(eq(mfaRecoveryCode.userId, userId), isNull(mfaRecoveryCode.usedAt)))
      .limit(1),
  );
  return row?.n ?? 0;
}

/** Every recovery code the user has, used or not. */
export async function recoveryCodeCount(db: SessionStore, userId: string): Promise<number> {
  const row = first(
    await db
      .select({ n: count() })
      .from(mfaRecoveryCode)
      .where(eq(mfaRecoveryCode.userId, userId))
      .limit(1),
  );
  return row?.n ?? 0;
}

/** Clears the secret, the step and the enrollment, and deletes every recovery code. */
export async function clearMfa(db: SessionStore, userId: string, now: Date): Promise<void> {
  await db
    .update(user)
    .set({
      mfaSecretEnc: null,
      mfaLastStep: null,
      mfaEnrolledAt: null,
      updatedAt: now.toISOString(),
    })
    .where(eq(user.id, userId));
  await db.delete(mfaRecoveryCode).where(eq(mfaRecoveryCode.userId, userId));
}
