import { randomUUID } from 'node:crypto';
import { catalogKey, loadCatalog } from '@rampart/catalog';
import { count, eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { assessment, user } from '../db/tables';
import { recordAudit } from '../audit/record';
import {
  ERROR_MESSAGES,
  SETUP_ON_THIS_COMPUTER,
  sessionResponseSchema,
  setupRequestSchema,
  signInRequestSchema,
  type SessionResponse,
} from '../contract';
import { AppError } from '../errors';
import { respond } from '../respond';
import type { ApiDeps } from '../routes';
import { fromAnotherComputer } from '../security/this-computer';
import { getSignInNotice, getSignInNoticeText, noticeDigest } from '../settings/repository';
import { clearSessionCookie, readSessionToken, setSessionCookie } from './cookie';
import { assertAccountUnlocked, clearFailures, recordFailure } from './lockout';
import { hashPassword, passwordSchemeFor, verifyPassword } from './password';
import { checkNewPassword } from './password-policy';
import {
  createSession,
  deleteSession,
  deleteSessionByToken,
  mfaStateOf,
  type SessionStore,
} from './sessions';
import { first, writeTx } from '../db';

const INVALID_CREDENTIALS = 'Email or password is incorrect.';

async function setupRequired(db: SessionStore): Promise<boolean> {
  const row = first(await db.select({ n: count() }).from(user).limit(1));
  return (row?.n ?? 0) === 0;
}

/**
 * The digest the sign-in must carry while a notice is set, or null when there is none. A missing
 * or stale digest is refused before anything else is looked at, so it counts no failure.
 */
async function acknowledgedDigest(
  db: SessionStore,
  sent: string | undefined,
): Promise<string | null> {
  const text = await getSignInNoticeText(db);
  if (text === null) return null;
  const digest = noticeDigest(text);
  if (sent !== digest) {
    throw new AppError('notice_not_acknowledged', ERROR_MESSAGES.notice_not_acknowledged);
  }
  return digest;
}

async function signIn(
  deps: ApiDeps,
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<SessionResponse> {
  const body = signInRequestSchema.parse(request.body);
  await acknowledgedDigest(deps.db, body.noticeDigest);
  const now = deps.now();
  const found = first(await deps.db.select().from(user).where(eq(user.email, body.email)).limit(1));
  const account = found?.active === true ? found : undefined;

  assertAccountUnlocked(reply, account?.lockedUntil ?? null, now);
  // Unknown emails and inactive users still pay for a verify in the mode's scheme, so timing
  // says nothing.
  const matched = await verifyPassword(
    account?.passwordHash ?? null,
    body.password,
    passwordSchemeFor(deps.config),
  );
  if (!account) throw new AppError('invalid_credentials', INVALID_CREDENTIALS);
  if (!matched) {
    await recordFailure(deps, account.id, now, request.id);
    throw new AppError('invalid_credentials', INVALID_CREDENTIALS);
  }

  const created = await writeTx(deps.db, async (tx) => {
    // Checked again: the notice may have changed while the password was being verified.
    const digest = await acknowledgedDigest(tx, body.noticeDigest);
    await clearFailures(tx, account.id);
    // No fixation: the cookie's old session, whoever it belonged to, is gone.
    await deleteSessionByToken(tx, readSessionToken(request, deps));
    if (digest !== null) {
      await recordAudit(tx, {
        at: now,
        actorUserId: account.id,
        action: 'auth.notice_acknowledged',
        entityType: 'user',
        entityId: account.id,
        before: null,
        after: { digest },
        requestId: request.id,
      });
    }
    await recordAudit(tx, {
      at: now,
      actorUserId: account.id,
      action: 'auth.signed_in',
      entityType: 'user',
      entityId: account.id,
      before: null,
      after: null,
      requestId: request.id,
    });
    // The password is only the first step: the session waits for the code, or for enrollment.
    return {
      session: await createSession(tx, account.id, now, { mfaPending: true }),
      signInNotice: await getSignInNotice(tx),
    };
  });
  setSessionCookie(reply, deps, created.session.token);
  return {
    setupRequired: false,
    user: {
      id: account.id,
      email: account.email,
      displayName: account.displayName,
      role: account.role,
    },
    csrfToken: created.session.csrfToken,
    locked: false,
    mustChangePassword: account.mustChangePassword,
    signInNotice: created.signInNotice,
    mfa: mfaStateOf(account.mfaEnrolledAt, true),
  };
}

async function setup(
  deps: ApiDeps,
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<SessionResponse> {
  // Before the first admin, an installed Rampart takes setup only from the PC it is on: refused
  // before the body is read, so another computer learns nothing and nothing is written.
  if (fromAnotherComputer(deps.config, request.ip) && (await setupRequired(deps.db))) {
    throw new AppError('forbidden', SETUP_ON_THIS_COMPUTER);
  }
  const body = setupRequestSchema.parse(request.body);
  const complete = () => new AppError('setup_complete', 'Setup is already complete.');
  if (!(await setupRequired(deps.db))) throw complete();
  checkNewPassword(body.password);
  const passwordHash = await hashPassword(body.password, passwordSchemeFor(deps.config));
  const now = deps.now();
  const at = now.toISOString();

  const result = await writeTx(deps.db, async (tx) => {
    // Checked again inside the transaction, so two racing setups can't both win.
    if (!(await setupRequired(tx))) throw complete();
    await deleteSessionByToken(tx, readSessionToken(request, deps));
    const userId = randomUUID();
    const admin = {
      email: body.email,
      displayName: body.displayName,
      role: 'admin' as const,
      active: true,
    };
    await tx.insert(user).values({
      id: userId,
      ...admin,
      passwordHash,
      passwordChangedAt: at,
      createdAt: at,
      updatedAt: at,
    });
    await recordAudit(tx, {
      at: now,
      actorUserId: userId,
      action: 'user.created',
      entityType: 'user',
      entityId: userId,
      before: null,
      after: admin,
      requestId: request.id,
    });

    const existing = first(await tx.select({ id: assessment.id }).from(assessment).limit(1));
    if (!existing) {
      const assessmentId = randomUUID();
      const created = {
        type: 'self' as const,
        conditionalStatusDate: null,
        catalogVersion: catalogKey(loadCatalog()),
      };
      await tx
        .insert(assessment)
        .values({ id: assessmentId, ...created, createdAt: at, updatedAt: at });
      await recordAudit(tx, {
        at: now,
        actorUserId: userId,
        assessmentId,
        action: 'assessment.created',
        entityType: 'assessment',
        entityId: assessmentId,
        before: null,
        after: created,
        requestId: request.id,
      });
    }
    // The new admin enrolls before anything else.
    return { userId, session: await createSession(tx, userId, now, { mfaPending: true }) };
  });

  setSessionCookie(reply, deps, result.session.token);
  return {
    setupRequired: false,
    user: { id: result.userId, email: body.email, displayName: body.displayName, role: 'admin' },
    csrfToken: result.session.csrfToken,
    locked: false,
    mustChangePassword: false,
    // No user existed before setup, so no notice can be set: the settings row needs an author.
    signInNotice: await getSignInNotice(deps.db),
    mfa: 'enroll',
  };
}

async function signOut(deps: ApiDeps, request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const auth = request.auth;
  if (auth !== null) {
    await writeTx(deps.db, async (tx) => {
      await deleteSession(tx, auth.id);
      await recordAudit(tx, {
        at: deps.now(),
        actorUserId: auth.user.id,
        action: 'auth.signed_out',
        entityType: 'user',
        entityId: auth.user.id,
        before: null,
        after: null,
        requestId: request.id,
      });
    });
  }
  clearSessionCookie(reply, deps);
}

/** Session status, setup, sign-in and sign-out. All public; the guard still reads the cookie. */
export function registerAuthRoutes(app: FastifyInstance, deps: ApiDeps): void {
  app.get('/api/session', { config: { public: true } }, async (request) => {
    const required = await setupRequired(deps.db);
    return respond(sessionResponseSchema, {
      setupRequired: required,
      user: request.auth?.user ?? null,
      csrfToken: request.auth?.csrfToken ?? null,
      locked: request.auth?.locked ?? false,
      mustChangePassword: request.auth?.mustChangePassword ?? false,
      signInNotice: await getSignInNotice(deps.db),
      mfa: request.auth?.mfa ?? 'none',
      ...(required && fromAnotherComputer(deps.config, request.ip) ? { setupHere: false } : {}),
    });
  });

  app.post('/api/setup', { config: { public: true, skipCsrf: true } }, async (request, reply) => {
    const body = respond(sessionResponseSchema, await setup(deps, request, reply));
    return reply.code(201).send(body);
  });

  app.post('/api/session', { config: { public: true, skipCsrf: true } }, async (request, reply) =>
    respond(sessionResponseSchema, await signIn(deps, request, reply)),
  );

  app.delete('/api/session', { config: { public: true } }, async (request, reply) => {
    await signOut(deps, request, reply);
    return reply.code(204).send();
  });
}
