import { eq } from 'drizzle-orm';
import { afterEach, expect, it } from 'vitest';
import { session, user } from '../../../db/pg/schema';
import { describePg } from '../../testing/pg/env';
import { createHarnessDb, type HarnessDb } from '../../testing/pg/harness-db';
import { lockSession, unlockSession, type SessionStore } from '../sessions';
import {
  acceptStep,
  markEnrolled,
  replaceRecoveryCodes,
  spendRecoveryCode,
  storePendingSecret,
} from './repository';

const open: HarnessDb[] = [];
afterEach(async () => {
  for (const h of open.splice(0)) await h.close();
});

/**
 * The repository on a Postgres database. The app's types still name SQLite until the switch, and
 * these functions use only the query builder both engines share.
 */
function store(h: HarnessDb): SessionStore {
  return h.db as unknown as SessionStore;
}

describePg('write-once updates on Postgres', () => {
  it('answer true for the change and false for a repeat', async () => {
    const h = await createHarnessDb();
    open.push(h);
    const db = store(h);
    const now = h.clock.now();
    const at = now.toISOString();
    await h.db.insert(user).values({
      id: 'u1',
      email: 'ada@example.com',
      displayName: 'Ada',
      role: 'admin',
      passwordHash: 'not-a-hash',
      createdAt: at,
      updatedAt: at,
    });
    await h.db
      .insert(session)
      .values({ id: 's1', userId: 'u1', csrfToken: 'c', createdAt: at, lastSeenAt: at });

    expect(await storePendingSecret(db, 'u1', 'v1.pending', now)).toBe(true);
    expect(await markEnrolled(db, 'u1', 'v1.other', 100, now)).toBe(false);
    expect(await markEnrolled(db, 'u1', 'v1.pending', 100, now)).toBe(true);
    expect(await markEnrolled(db, 'u1', 'v1.pending', 100, now)).toBe(false);
    expect(await storePendingSecret(db, 'u1', 'v1.newer', now)).toBe(false);

    expect(await acceptStep(db, 'u1', 101)).toBe(true);
    expect(await acceptStep(db, 'u1', 101)).toBe(false);
    expect(await acceptStep(db, 'u1', 100)).toBe(false);

    await replaceRecoveryCodes(db, 'u1', ['hash-a', 'hash-b'], now);
    expect(await spendRecoveryCode(db, 'u1', 'hash-a', now)).toBe(true);
    expect(await spendRecoveryCode(db, 'u1', 'hash-a', now)).toBe(false);
    expect(await spendRecoveryCode(db, 'u1', 'hash-c', now)).toBe(false);

    expect(await lockSession(db, 's1', now)).toBe(true);
    expect(await lockSession(db, 's1', now)).toBe(false);
    expect(await unlockSession(db, 's1', now)).toBe(true);
    expect(await unlockSession(db, 's1', now)).toBe(false);
    const [row] = await h.db.select().from(session).where(eq(session.id, 's1'));
    expect(row?.lockedAt).toBeNull();
  });
});
