// `pnpm admin:reset-password <email>`: the way back in for someone who forgot their password and
// has no admin to reset it in Settings › Users (a shop's only admin, say). Rampart sends no
// email, so it runs on the computer Rampart runs on, as `admin:reset-mfa` does: it opens the
// existing database at DATABASE_URL (never creating or migrating one), sets a temporary password
// made here, and prints it once. The password reaches only that message: no log, no event.
import { eq, sql } from 'drizzle-orm';
import { chainAuditLog } from '../audit/chain';
import { recordAudit } from '../audit/record';
import { first, openPgDb, writeTx, type AppDb } from '../db';
import { user } from '../db/tables';
import { signInRequestSchema } from '../contract';
import type { Config } from '../config';
import { describeFailure } from '../security/cli-failure';
import type { ByteSource } from '../auth/mfa/recovery-codes';
import { deleteUserSessions } from '../auth/sessions';
import { describeUrl } from '../security/database-url';
import {
  generateTemporaryPassword,
  hashTemporaryPassword,
  setTemporaryPassword,
} from './temporary-password';

const USAGE = 'Usage: pnpm admin:reset-password <email>';
const NO_URL = 'DATABASE_URL is not set: Rampart keeps its data in Postgres (see the Smoke recipe)';
const NOT_MIGRATED = 'Start Rampart once to update the database, then run this again.';

export interface CliResult {
  code: 0 | 1 | 2;
  message: string;
}

export interface ResetPasswordOptions {
  now?: Date;
  /** Which hash new passwords get: the config's FIPS mode. */
  config?: Pick<Config, 'fipsMode'>;
  /** The random bytes the password is drawn from; `randomBytes` unless a test passes its own. */
  source?: ByteSource;
}

/** Whether the database has the schema this command needs, without changing it. */
async function hasSchema(db: AppDb): Promise<boolean> {
  const rows = await db.execute<{ n: number }>(sql`
    select count(*)::int as n from information_schema.columns
    where table_schema = 'public' and table_name = 'user' and column_name = 'must_change_password'`);
  return first(rows)?.n === 1;
}

/** The email as sign-in reads it (trimmed, lowercased), or null for a blank or overlong one. */
function emailFrom(raw: string): string | null {
  const parsed = signInRequestSchema.shape.email.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

function resetMessage(email: string, password: string): string {
  return [
    `Password reset for ${email}. Their temporary password, shown only this once:`,
    '',
    `    ${password}`,
    '',
    'They sign in with it and then choose a new password. All their sessions have ended, and the account is unlocked.',
    'Two-step sign-in is unchanged: they still need their authenticator app or a recovery code. If they lost those too, run pnpm admin:reset-mfa <email> as well.',
  ].join('\n');
}

/**
 * Resets the password of the user with `args`' one email on the database at `databaseUrl`, in
 * one transaction with its audit event (`user.password_reset_local`, by no signed-in user).
 * Touches nothing else.
 */
export async function runResetPassword(
  args: readonly string[],
  databaseUrl: string | null,
  options: ResetPasswordOptions = {},
): Promise<CliResult> {
  const [rawEmail, ...extra] = args;
  const email = rawEmail === undefined ? null : emailFrom(rawEmail);
  if (email === null || extra.length > 0) return { code: 2, message: USAGE };
  if (databaseUrl === null) return { code: 1, message: NO_URL };
  const now = options.now ?? new Date();

  const password = generateTemporaryPassword(options.source);
  const passwordHash = await hashTemporaryPassword(password, options.config ?? { fipsMode: 'off' });

  const handle = openPgDb(databaseUrl, { max: 1 });
  try {
    let migrated: boolean;
    try {
      migrated = await hasSchema(handle.db);
    } catch (error) {
      return {
        code: 1,
        message: `Could not reach the database at ${describeUrl(databaseUrl)}: ${describeFailure(error, databaseUrl)}`,
      };
    }
    if (!migrated) return { code: 1, message: NOT_MIGRATED };

    // Before the reset's event, so it links into a chain that covers every earlier event.
    await chainAuditLog(handle.db);
    // writeTx takes the write lock: the running app may append events from its own pool.
    const outcome = await writeTx(handle.db, async (tx) => {
      const row = first(
        await tx
          .select({ id: user.id, active: user.active, passwordHash: user.passwordHash })
          .from(user)
          .where(eq(user.email, email))
          .limit(1),
      );
      if (!row) return 'unknown' as const;
      if (!row.active) return 'deactivated' as const;
      await setTemporaryPassword(tx, row.id, row.passwordHash, passwordHash, now);
      await deleteUserSessions(tx, row.id);
      await recordAudit(tx, {
        at: now,
        actorUserId: null,
        action: 'user.password_reset_local',
        entityType: 'user',
        entityId: row.id,
        before: null,
        after: null,
        requestId: null,
      });
      return 'reset' as const;
    });
    if (outcome === 'unknown') {
      return { code: 1, message: `No user with the email ${email}. Nothing changed.` };
    }
    if (outcome === 'deactivated') {
      return {
        code: 1,
        message: `${email} is deactivated, so its password was not reset. An admin can reactivate it in Settings › Users. Nothing changed.`,
      };
    }
    return { code: 0, message: resetMessage(email, password) };
  } finally {
    await handle.close();
  }
}
