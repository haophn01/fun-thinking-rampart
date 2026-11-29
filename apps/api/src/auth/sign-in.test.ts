import { asc, eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { first } from '../db';
import { auditEvent, session, user } from '../db/tables';
import { errorEnvelopeSchema, sessionResponseSchema } from '../contract';
import { ADMIN, createHarness, type Client, type Harness } from '../testing/harness';

const MINUTE = 60_000;
const CARL = { email: 'carl@example.com', password: 'carl secret password' };

const harnesses: Harness[] = [];
afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.close();
});

/** An app with an admin and a contributor, Carl. */
async function world(): Promise<{ h: Harness; admin: Client; carlId: string }> {
  const h = await createHarness();
  harnesses.push(h);
  const admin = await h.setupAdmin();
  const created = await admin.post('/api/users', {
    ...CARL,
    displayName: 'Carl',
    role: 'contributor',
  });
  expect(created.statusCode).toBe(201);
  const carlId = created.json<{ user: { id: string } }>().user.id;
  return { h, admin, carlId };
}

function attempt(h: Harness, password: string, email = CARL.email) {
  return h.client().post('/api/session', { email, password });
}

async function carlRow(h: Harness, carlId: string) {
  const row = first(await h.db.select().from(user).where(eq(user.id, carlId)).limit(1));
  if (!row) throw new Error('carl is missing');
  return row;
}

async function actions(h: Harness): Promise<string[]> {
  return (await h.db.select().from(auditEvent).orderBy(asc(auditEvent.id))).map(
    (event) => event.action,
  );
}

describe('credentials', () => {
  it('answers a wrong password, an unknown email and an inactive user the same way', async () => {
    const { h, admin, carlId } = await world();
    await admin.post('/api/users', {
      email: 'ivy@example.com',
      displayName: 'Ivy',
      role: 'contributor',
      password: 'ivy secret password',
    });
    const ivy = first(
      await h.db.select().from(user).where(eq(user.email, 'ivy@example.com')).limit(1),
    );
    await admin.patch(`/api/users/${ivy?.id ?? ''}`, { active: false });

    const wrong = await attempt(h, 'not the password');
    const unknown = await attempt(h, CARL.password, 'nobody@example.com');
    const inactive = await attempt(h, 'ivy secret password', 'ivy@example.com');
    const strip = (body: string) => {
      const parsed = errorEnvelopeSchema.parse(JSON.parse(body));
      return {
        code: parsed.error.code,
        message: parsed.error.message,
        details: parsed.error.details,
      };
    };
    for (const response of [wrong, unknown, inactive]) {
      expect(response.statusCode).toBe(401);
      expect(strip(response.body)).toEqual({
        code: 'invalid_credentials',
        message: 'Email or password is incorrect.',
        details: undefined,
      });
      expect(response.headers['set-cookie']).toBeUndefined();
    }
    // Only the existing, active account counts a failure.
    expect((await carlRow(h, carlId)).failedSignIns).toBe(1);

    // The email is matched without case or surrounding space.
    const ok = await attempt(h, CARL.password, '  CARL@example.com ');
    expect(ok.statusCode).toBe(200);
    expect(sessionResponseSchema.parse(ok.json()).user?.email).toBe(CARL.email);
  });

  it('makes a new session on sign-in and deletes the one the cookie held', async () => {
    const { h, carlId } = await world();
    const c = await h.signIn(CARL.email, CARL.password);
    const first = c.cookie;
    const firstCsrf = c.csrfToken;
    expect(await h.db.select().from(session).where(eq(session.userId, carlId))).toHaveLength(1);

    const again = await c.post('/api/session', CARL, { headers: { 'x-csrf-token': null } });
    expect(again.statusCode).toBe(200);
    expect(c.cookie).not.toBeNull();
    expect(c.cookie).not.toBe(first);
    expect(c.csrfToken).not.toBe(firstCsrf);
    expect(await h.db.select().from(session).where(eq(session.userId, carlId))).toHaveLength(1);

    // The old token no longer works.
    const stale = h.client();
    stale.cookie = first;
    const status = sessionResponseSchema.parse((await stale.get('/api/session')).json());
    expect(status.user).toBeNull();
    expect((await stale.get('/api/users')).statusCode).toBe(401);

    expect((await actions(h)).filter((action) => action === 'auth.signed_in')).toHaveLength(2);
  });

  it('rejects a malformed body with 400', async () => {
    const { h } = await world();
    for (const body of [
      { email: CARL.email },
      { ...CARL, extra: 1 },
      { email: '', password: 'x' },
    ]) {
      const response = await h.client().post('/api/session', body);
      expect(response.statusCode, JSON.stringify(body)).toBe(400);
    }
  });
});

describe('lockout edges', () => {
  it('locks on the 5th failure, refuses with 429 until locked_until, then counts from zero', async () => {
    const { h, carlId } = await world();
    for (let i = 1; i <= 4; i += 1) {
      const response = await attempt(h, `wrong ${String(i)} password`);
      expect(response.statusCode).toBe(401);
      expect((await carlRow(h, carlId)).failedSignIns).toBe(i);
      expect((await carlRow(h, carlId)).lockedUntil).toBeNull();
    }
    expect(await actions(h)).not.toContain('auth.locked_out');

    const fifth = await attempt(h, 'wrong 5 password');
    expect(fifth.statusCode).toBe(401);
    expect(errorEnvelopeSchema.parse(fifth.json()).error.code).toBe('invalid_credentials');
    const lockedUntil = new Date(h.clock.now().getTime() + 15 * MINUTE);
    expect((await carlRow(h, carlId)).lockedUntil).toBe(lockedUntil.toISOString());
    const lockEvents = await h.db
      .select()
      .from(auditEvent)
      .where(eq(auditEvent.action, 'auth.locked_out'));
    expect(lockEvents).toHaveLength(1);
    expect(lockEvents[0]).toMatchObject({ entityType: 'user', entityId: carlId });

    // While locked, even the right password is refused and nothing is counted.
    h.clock.advance(15 * MINUTE - 1500);
    const locked = await attempt(h, CARL.password);
    expect(locked.statusCode).toBe(429);
    const envelope = errorEnvelopeSchema.parse(locked.json());
    expect(envelope.error.code).toBe('too_many_attempts');
    expect(envelope.error.details).toEqual({ retryAfterSeconds: 2 });
    expect(locked.headers['retry-after']).toBe('2');
    expect(locked.headers['set-cookie']).toBeUndefined();
    const lockedWrong = await attempt(h, 'still wrong password');
    expect(lockedWrong.statusCode).toBe(429);
    expect((await carlRow(h, carlId)).failedSignIns).toBe(5);

    // One millisecond before the end still waits at least a second.
    h.clock.set(new Date(lockedUntil.getTime() - 1));
    const almost = await attempt(h, CARL.password);
    expect(almost.statusCode).toBe(429);
    expect(errorEnvelopeSchema.parse(almost.json()).error.details).toEqual({
      retryAfterSeconds: 1,
    });
    expect(almost.headers['retry-after']).toBe('1');

    // At locked_until the lock is over and the count restarts at zero.
    h.clock.set(lockedUntil);
    const after = await attempt(h, 'wrong again password');
    expect(after.statusCode).toBe(401);
    expect((await carlRow(h, carlId)).failedSignIns).toBe(1);
    expect((await carlRow(h, carlId)).lockedUntil).toBeNull();

    const ok = await attempt(h, CARL.password);
    expect(ok.statusCode).toBe(200);
    expect((await carlRow(h, carlId)).failedSignIns).toBe(0);
    expect((await actions(h)).filter((action) => action === 'auth.locked_out')).toHaveLength(1);
  });

  it('a refused sign-in keeps its failure count', async () => {
    const { h, carlId } = await world();
    const stored = async () => {
      const row = first(await h.db.select().from(user).where(eq(user.id, carlId)).limit(1));
      if (!row) throw new Error('carl is missing');
      return row;
    };
    const lockouts = async () =>
      (await h.db.select().from(auditEvent).where(eq(auditEvent.action, 'auth.locked_out'))).length;

    // Each refusal commits its count before the 401, even four sent at once.
    const refused = await Promise.all(
      [1, 2, 3, 4].map((i) => attempt(h, `wrong ${String(i)} password`)),
    );
    expect(refused.map((response) => response.statusCode)).toEqual([401, 401, 401, 401]);
    expect(await stored()).toMatchObject({ failedSignIns: 4, lockedUntil: null });

    // The 5th still answers 401, and its lock and audit event are kept.
    const fifth = await attempt(h, 'wrong 5 password');
    expect(fifth.statusCode).toBe(401);
    expect(errorEnvelopeSchema.parse(fifth.json()).error.code).toBe('invalid_credentials');
    expect(await stored()).toMatchObject({
      failedSignIns: 5,
      lockedUntil: new Date(h.clock.now().getTime() + 15 * MINUTE).toISOString(),
    });
    expect(await lockouts()).toBe(1);
    expect((await attempt(h, CARL.password)).statusCode).toBe(429);
  });

  it('lets a right password in exactly at locked_until', async () => {
    const { h, carlId } = await world();
    for (let i = 0; i < 5; i += 1) await attempt(h, 'wrong password!!');
    const until = (await carlRow(h, carlId)).lockedUntil ?? '';
    h.clock.set(new Date(until));
    const ok = await attempt(h, CARL.password);
    expect(ok.statusCode).toBe(200);
    expect(await carlRow(h, carlId)).toMatchObject({ failedSignIns: 0, lockedUntil: null });
  });

  it('resets the count on success and never counts unknown emails', async () => {
    const { h, carlId } = await world();
    for (let i = 0; i < 4; i += 1) await attempt(h, 'wrong password!!');
    expect((await carlRow(h, carlId)).failedSignIns).toBe(4);
    expect((await attempt(h, CARL.password)).statusCode).toBe(200);
    expect((await carlRow(h, carlId)).failedSignIns).toBe(0);
    // Four more failures do not lock: the count restarted.
    for (let i = 0; i < 4; i += 1) await attempt(h, 'wrong password!!');
    expect((await carlRow(h, carlId)).lockedUntil).toBeNull();

    for (let i = 0; i < 10; i += 1) {
      const response = await attempt(h, 'whatever password', 'ghost@example.com');
      expect(response.statusCode).toBe(401);
    }
    expect(await actions(h)).not.toContain('auth.locked_out');
    // The admin was never touched by Carl's failures.
    expect((await attempt(h, ADMIN.password, ADMIN.email)).statusCode).toBe(200);
  });
});
