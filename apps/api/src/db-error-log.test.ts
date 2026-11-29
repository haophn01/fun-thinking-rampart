// The api's log when a write fails at the database with a 500. Here the failure is a lock
// timeout: another connection holds the user's row, as a long transaction elsewhere would, so the
// write waits out writeTx's lock_timeout. drizzle's error for the statement that waited holds
// the statement and its parameters, the new password's hash or the sealed two-step secret.
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { errorEnvelopeSchema } from './contract';
import { first, openPgDb } from './db';
import { user } from './db/tables';
import { ADMIN, createHarness, type Harness } from './testing/harness';

const harnesses: Harness[] = [];
afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.close();
});

/**
 * Runs `request` while another connection holds the user's row FOR NO KEY UPDATE, the lock an
 * UPDATE of it needs, and releases the row after.
 */
async function withRowHeld<T>(h: Harness, userId: string, request: () => Promise<T>): Promise<T> {
  const other = openPgDb(h.url, { max: 1 });
  const holder = await other.sql.reserve();
  try {
    await holder`begin`;
    await holder`select id from "user" where id = ${userId} for no key update`;
    return await request();
  } finally {
    await holder`rollback`;
    holder.release();
    await other.close();
  }
}

/** Text no log line may hold: hashes, sealed secrets, and any of the statements' SQL. */
const NEVER = [
  /\$argon2id\$/,
  /\$pbkdf2-sha256\$/,
  /v1\.[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/,
  /update "user"/i,
  /insert into/i,
  /password_hash/,
  /mfa_secret_enc/,
  /for key share/i,
  /Failed query/,
  /params:/,
];

describe('database errors in the log', () => {
  it('a failed write logs no secret', { timeout: 60_000 }, async () => {
    const h = await createHarness({ logLevel: 'info' });
    harnesses.push(h);

    // The admin before two-step sign-in: enrolling seals a new secret into their row.
    const pending = await h.setupAdmin({}, { mfa: 'as_stored' });
    const stored = first(
      await h.db
        .select({ id: user.id, passwordHash: user.passwordHash })
        .from(user)
        .where(eq(user.email, ADMIN.email)),
    );
    if (stored === undefined) throw new Error('no admin row');
    const enroll = await withRowHeld(h, stored.id, () => pending.post('/api/session/mfa/enroll'));

    // Signed in fully, a password change hashes the new password into the same row.
    const admin = await h.signIn(ADMIN.email, ADMIN.password);
    const change = await withRowHeld(h, stored.id, () =>
      admin.post('/api/session/password', {
        currentPassword: ADMIN.password,
        newPassword: 'a different passphrase 4417',
      }),
    );

    for (const response of [enroll, change]) {
      expect(response.statusCode, response.body).toBe(500);
      expect(errorEnvelopeSchema.parse(response.json()).error.code).toBe('internal_error');
    }
    // Each failure is logged once, by its class and SQLSTATE: 55P03, lock_not_available.
    const failures = h.logs.filter((line) => line.msg === 'request failed');
    expect(failures.map((line) => line.err)).toEqual([
      { type: 'DrizzleQueryError', errorCode: '55P03' },
      { type: 'DrizzleQueryError', errorCode: '55P03' },
    ]);
    for (const [index, line] of h.logs.entries()) {
      const text = JSON.stringify(line);
      expect(text, `line ${String(index + 1)}`).not.toContain(stored.passwordHash);
      for (const pattern of NEVER) expect(text, `line ${String(index + 1)}`).not.toMatch(pattern);
    }
  });
});
