// A temporary password, shared by Settings › Users (an admin types one when adding a user or
// resetting a password) and `pnpm admin:reset-password` (which makes one): the same policy, the
// same hash, and the same row change, so the user must choose their own at the next sign-in.
import { eq } from 'drizzle-orm';
import { randomBytes } from 'node:crypto';
import { user } from '../db/tables';
import { passwordSchema } from '../contract';
import type { Config } from '../config';
import { clearFailures } from '../auth/lockout';
import { drawRecoveryChars, type ByteSource } from '../auth/mfa/recovery-codes';
import { hashPassword, passwordSchemeFor } from '../auth/password';
import { checkNewPassword, pushPasswordHistory } from '../auth/password-policy';
import type { SessionStore } from '../auth/sessions';

const GROUPS = 4;
const GROUP_LENGTH = 5;

/** A made temporary password: four groups of five from the recovery codes' alphabet. */
export const TEMPORARY_PASSWORD_PATTERN = /[0-9a-hjkmnp-tv-z]{5}(?:-[0-9a-hjkmnp-tv-z]{5}){3}/;

/**
 * A new temporary password, `xxxxx-xxxxx-xxxxx-xxxxx`: 20 characters from the recovery codes'
 * alphabet (lowercase letters and digits without i, l, o or u, so it reads aloud and types
 * without a mix-up), 100 random bits in all.
 */
export function generateTemporaryPassword(source: ByteSource = randomBytes): string {
  const raw = drawRecoveryChars(GROUPS * GROUP_LENGTH, source);
  const groups: string[] = [];
  for (let at = 0; at < raw.length; at += GROUP_LENGTH) {
    groups.push(raw.slice(at, at + GROUP_LENGTH));
  }
  return groups.join('-');
}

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
