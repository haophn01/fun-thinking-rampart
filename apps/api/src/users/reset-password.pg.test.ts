// `pnpm admin:reset-password <email>` against a real database: the harness's, reached on a pool of
// the command's own (as the command reaches the running app's), then used through the api the way
// the user would after the reset.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { asc, eq } from 'drizzle-orm';
import type { LightMyRequestResponse } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { auditEvent, passwordHistory, session, user } from '../db/tables';
import { first } from '../db';
import { verifyAuditChain } from '../audit/chain';
import { errorEnvelopeSchema, sessionResponseSchema } from '../contract';
import { verifyPassword } from '../auth/password';
import { ADMIN, createHarness, type Client, type Harness } from '../testing/harness';
import { expectNoSecrets } from '../testing/redaction';
import { runResetPassword } from './reset-password';
import { TEMPORARY_PASSWORD_PATTERN } from './temporary-password';

const apiRoot = resolve(import.meta.dirname, '..', '..');
const MINUTE = 60_000;
const ACTION = 'user.password_reset_local';
const CARL = {
  email: 'carl@example.com',
  displayName: 'Carl Contributor',
  role: 'contributor',
  password: 'carls first temporary one',
} as const;
const CHOSEN = 'carl chose this himself';
const DANA = { ...CARL, email: 'dana@example.com', displayName: 'Dana Contributor' } as const;

const harnesses: Harness[] = [];
afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.close();
});

async function harness(): Promise<Harness> {
  const h = await createHarness();
  harnesses.push(h);
  return h;
}

function codeOf(response: LightMyRequestResponse): string {
  return errorEnvelopeSchema.parse(response.json()).error.code;
}

async function userRow(h: Harness, email: string) {
  const row = first(await h.db.select().from(user).where(eq(user.email, email)).limit(1));
  if (!row) throw new Error(`no ${email}`);
  return row;
}

/** The one temporary password in the command's message; fails unless there is exactly one. */
function passwordIn(message: string): string {
  const found = message.match(new RegExp(TEMPORARY_PASSWORD_PATTERN.source, 'g')) ?? [];
  expect(found, message).toHaveLength(1);
  return found[0] ?? '';
}

/** Runs the command's own code on the harness's database, at the harness's clock. */
function reset(h: Harness, email: string) {
  return runResetPassword([email], h.url, { now: h.clock.now() });
}

const resets = async (h: Harness) =>
  (await h.db.select().from(auditEvent).orderBy(asc(auditEvent.id))).filter(
    (event) => event.action === ACTION,
  );

/** Sign-in by the api alone: no MFA step, no flag cleared; the answer as it came. */
function tryPassword(h: Harness, email: string, password: string) {
  return h.client().post('/api/session', { email, password });
}

/** Carl, with a password he chose, signed in on a laptop and a phone; the admin signed in too. */
async function carlWithSessions(h: Harness) {
  const admin = await h.setupAdmin();
  const created = await admin.post('/api/users', CARL);
  expect(created.statusCode, created.body).toBe(201);
  const first = await h.signIn(CARL.email, CARL.password, { temporary: true });
  const changed = await first.post('/api/session/password', {
    currentPassword: CARL.password,
    newPassword: CHOSEN,
  });
  expect(changed.statusCode, changed.body).toBe(200);
  const laptop = await h.signIn(CARL.email, CHOSEN);
  const phone = await h.signIn(CARL.email, CHOSEN);
  const carlId = (await userRow(h, CARL.email)).id;
  return { admin, carlId, carlClients: [first, laptop, phone] as Client[] };
}

describe('resets a forgotten password from the Rampart computer', () => {
  it('sets a temporary password, ends only their sessions, keeps history and writes one event', async () => {
    const h = await harness();
    const { admin, carlId, carlClients } = await carlWithSessions(h);
    const chosenHash = (await userRow(h, CARL.email)).passwordHash;
    const adminSessions = (await h.db.select().from(session)).filter(
      (row) => row.userId !== carlId,
    );
    expect(adminSessions.length).toBeGreaterThan(0);

    h.clock.advance(MINUTE);
    const result = await reset(h, CARL.email);
    expect(result.code, result.message).toBe(0);
    const temporary = passwordIn(result.message);
    expect(result.message).toContain(`Password reset for ${CARL.email}.`);

    const row = await userRow(h, CARL.email);
    expect(row).toMatchObject({
      mustChangePassword: true,
      failedSignIns: 0,
      lockedUntil: null,
      passwordChangedAt: h.clock.now().toISOString(),
      active: true,
    });
    expect(await verifyPassword(row.passwordHash, temporary)).toBe(true);
    // The replaced hash is remembered, as an admin's reset remembers it.
    const history = await h.db
      .select()
      .from(passwordHistory)
      .where(eq(passwordHistory.userId, carlId))
      .orderBy(asc(passwordHistory.id));
    expect(history.at(-1)?.passwordHash).toBe(chosenHash);

    // Every session of Carl's ended; the admin's are as they were.
    expect(await h.db.select().from(session).where(eq(session.userId, carlId))).toEqual([]);
    for (const client of carlClients) {
      expect((await client.get('/api/users')).statusCode).toBe(401);
    }
    const others = (await h.db.select().from(session)).filter((r) => r.userId !== carlId);
    expect(others.map((r) => r.id).sort()).toEqual(adminSessions.map((r) => r.id).sort());
    expect((await admin.get('/api/users')).statusCode).toBe(200);

    // One event, by no signed-in user, holding no password and no hash.
    const events = await resets(h);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      actorUserId: null,
      requestId: null,
      entityType: 'user',
      entityId: carlId,
      before: null,
      after: null,
      at: h.clock.now().toISOString(),
    });
    const allEvents = JSON.stringify(await h.db.select().from(auditEvent));
    expect(allEvents).not.toContain(temporary);
    expect(allEvents).not.toContain(row.passwordHash);
    // The event links into the chain.
    expect(await verifyAuditChain(h.db, h.clock.now())).toMatchObject({ ok: true });
    // The admin's audit log shows it.
    const log = await admin.get('/api/audit');
    expect(log.statusCode, log.body).toBe(200);
    expect(log.body).toContain(ACTION);
  });

  it('a locked account signs in at once with the temporary password; the old one is refused', async () => {
    const h = await harness();
    await carlWithSessions(h);
    for (let n = 0; n < 5; n += 1) {
      await tryPassword(h, CARL.email, 'not carls password at all');
    }
    const locked = await tryPassword(h, CARL.email, CHOSEN);
    expect(locked.statusCode, locked.body).toBe(429);
    expect((await userRow(h, CARL.email)).lockedUntil).not.toBeNull();

    const result = await reset(h, CARL.email);
    expect(result.code, result.message).toBe(0);
    const temporary = passwordIn(result.message);

    // Well inside the 15 minutes the lock had left.
    const signedIn = await tryPassword(h, CARL.email, temporary);
    expect(signedIn.statusCode, signedIn.body).toBe(200);
    expect(sessionResponseSchema.parse(signedIn.json()).mustChangePassword).toBe(true);
    const old = await tryPassword(h, CARL.email, CHOSEN);
    expect(old.statusCode).toBe(401);
    expect(codeOf(old)).toBe('invalid_credentials');
  });

  it('the forced change follows the history and blocklist rules, then the account works', async () => {
    const h = await harness();
    await carlWithSessions(h);
    const result = await reset(h, CARL.email);
    const temporary = passwordIn(result.message);

    // MFA first, as every sign-in; then only the change answers.
    const carl = await h.signIn(CARL.email, temporary, { temporary: true });
    expect(codeOf(await carl.get('/api/assessment'))).toBe('password_change_required');
    const change = (newPassword: string) =>
      carl.post('/api/session/password', { currentPassword: temporary, newPassword });
    expect(codeOf(await change(temporary))).toBe('password_reused');
    expect(codeOf(await change(CHOSEN))).toBe('password_reused');
    expect(codeOf(await change('PassWord1234'))).toBe('password_too_common');
    const fresh = await change('carls brand new password');
    expect(fresh.statusCode, fresh.body).toBe(200);
    expect((await carl.get('/api/assessment')).statusCode).toBe(200);
    expect((await userRow(h, CARL.email)).mustChangePassword).toBe(false);

    // Neither the temporary password nor the new one reached a log line.
    expectNoSecrets(h.logs, [temporary, 'carls brand new password']);
  });

  it('twice gives two different passwords and two events; only the newest works', async () => {
    const h = await harness();
    await carlWithSessions(h);
    const one = passwordIn((await reset(h, CARL.email)).message);
    h.clock.advance(MINUTE);
    const two = passwordIn((await reset(h, CARL.email)).message);
    expect(two).not.toBe(one);
    expect(await resets(h)).toHaveLength(2);
    expect((await tryPassword(h, CARL.email, one)).statusCode).toBe(401);
    expect((await tryPassword(h, CARL.email, two)).statusCode).toBe(200);
  });

  it('the only admin gets back in', async () => {
    const h = await harness();
    await h.setupAdmin();
    const result = await reset(h, ADMIN.email);
    expect(result.code, result.message).toBe(0);
    const temporary = passwordIn(result.message);
    const admin = await h.signIn(ADMIN.email, temporary, { temporary: true });
    const changed = await admin.post('/api/session/password', {
      currentPassword: temporary,
      newPassword: 'the admin remembers this one',
    });
    expect(changed.statusCode, changed.body).toBe(200);
    expect((await admin.get('/api/users')).statusCode).toBe(200);
  });
});

describe('which account', () => {
  it('matches the email as sign-in does: trimmed and in any case', async () => {
    const h = await harness();
    const { carlId } = await carlWithSessions(h);
    const result = await reset(h, '  Carl@Example.COM ');
    expect(result.code, result.message).toBe(0);
    expect(result.message).toContain('carl@example.com');
    expect((await resets(h)).map((event) => event.entityId)).toEqual([carlId]);
    expect((await tryPassword(h, CARL.email, passwordIn(result.message))).statusCode).toBe(200);
  });

  it('refuses an unknown email and changes nothing', async () => {
    const h = await harness();
    await carlWithSessions(h);
    const before = await userRow(h, CARL.email);
    const result = await reset(h, 'nobody@example.com');
    expect(result.code).toBe(1);
    expect(result.message).toBe('No user with the email nobody@example.com. Nothing changed.');
    expect(result.message).not.toMatch(TEMPORARY_PASSWORD_PATTERN);
    expect(await resets(h)).toEqual([]);
    expect(await userRow(h, CARL.email)).toEqual(before);
  });

  it('refuses a deactivated account and changes nothing', async () => {
    const h = await harness();
    const { admin, carlId } = await carlWithSessions(h);
    await admin.post('/api/users', DANA);
    const off = await admin.patch(`/api/users/${carlId}`, { active: false });
    expect(off.statusCode, off.body).toBe(200);
    const before = await userRow(h, CARL.email);
    const sessionsBefore = await h.db.select().from(session);

    const result = await reset(h, CARL.email);
    expect(result.code).toBe(1);
    expect(result.message).toBe(
      'carl@example.com is deactivated, so its password was not reset. An admin can reactivate it in Settings › Users. Nothing changed.',
    );
    expect(result.message).not.toMatch(TEMPORARY_PASSWORD_PATTERN);
    expect(await resets(h)).toEqual([]);
    expect(await userRow(h, CARL.email)).toEqual(before);
    expect(await h.db.select().from(session)).toEqual(sessionsBefore);
  });
});

describe('the command itself', () => {
  // Spawns the CLI (tsx); Windows CI needs more than vitest's 30 s.
  it('prints the password once, on stdout, and exits 0', { timeout: 120_000 }, async () => {
    const h = await harness();
    await carlWithSessions(h);
    const run = (args: string[]) => {
      const result = spawnSync(
        process.execPath,
        ['--import', 'tsx', 'src/users/reset-password-cli.ts', ...args],
        {
          cwd: apiRoot,
          env: {
            PATH: process.env.PATH ?? '',
            SYSTEMROOT: process.env.SYSTEMROOT ?? '',
            DATABASE_URL: h.url,
          },
          encoding: 'utf8',
          timeout: 60_000,
        },
      );
      return { status: result.status, stdout: result.stdout, stderr: result.stderr };
    };

    const done = run([CARL.email]);
    expect(done.status, done.stderr).toBe(0);
    expect(done.stderr).toBe('');
    const temporary = passwordIn(done.stdout);
    expect((await tryPassword(h, CARL.email, temporary)).statusCode).toBe(200);

    const unknown = run(['nobody@example.com']);
    expect(unknown.status).toBe(1);
    expect(unknown.stdout).toBe('');
    expect(unknown.stderr).toContain('No user with the email nobody@example.com.');
    expect(await resets(h)).toHaveLength(1);
  });
});
