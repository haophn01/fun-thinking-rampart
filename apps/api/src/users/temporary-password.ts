// A temporary password, as Settings › Users sets one (an admin types it when adding a user or
// resetting a password): its policy, its hash, and the row change, so the user must choose their
// own at the next sign-in.
import { eq } from 'drizzle-orm';
import { user } from '../db/tables';
import { passwordSchema } from '../contract';
import type { Config } from '../config';
import { clearFailures } from '../auth/lockout';
import { hashPassword, passwordSchemeFor } from '../auth/password';
import { checkNewPassword, pushPasswordHistory } from '../auth/password-policy';
import type { SessionStore } from '../auth/sessions';

/**
 * The hash of a temporary password, under the policy every new password meets: 12 to 128
 * characters, and not on the common-password list (`password_too_common`). The scheme is the
 * mode's: Argon2id, or PBKDF2 when FIPS is required.
 */
export async function hashTemporaryPassword(
  password: string,
  config: Pick<Config, 'fipsMode'>,
): Promise<string> {
  passwordSchema.parse(password);
  checkNewPassword(password);
  return hashPassword(password, passwordSchemeFor(config));
}

/**
 * Sets a user's password to a temporary one inside the caller's transaction: the replaced hash
 * goes to history, a lockout lifts so the new password works at once, and the user must choose
 * their own at the next sign-in. Sessions and the audit event are the caller's.
 */
export async function setTemporaryPassword(
  tx: SessionStore,
  userId: string,
  replacedHash: string,
  passwordHash: string,
  now: Date,
): Promise<void> {
  await pushPasswordHistory(tx, userId, replacedHash, now);
  await clearFailures(tx, userId);
  const at = now.toISOString();
  await tx
    .update(user)
    .set({ passwordHash, mustChangePassword: true, passwordChangedAt: at, updatedAt: at })
    .where(eq(user.id, userId));
}
