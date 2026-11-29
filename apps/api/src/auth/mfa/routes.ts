// The session's MFA routes: enroll (a new pending secret), confirm (finish enrollment, recovery
// codes) and verify (the sign-in challenge). Registered inside the guarded plugin: each needs a
// session and the CSRF token. The guard doesn't gate on MFA yet (A2 does).
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { recordAudit } from '../../audit/record';
import {
  ERROR_MESSAGES,
  PRODUCT_NAME,
  mfaConfirmRequestSchema,
  mfaEnrolledResponseSchema,
  mfaEnrollmentResponseSchema,
  mfaVerifyRequestSchema,
  sessionResponseSchema,
  type MfaEnrolledResponse,
  type MfaEnrollmentResponse,
  type SessionResponse,
} from '../../contract';
import { AppError } from '../../errors';
import { respond } from '../../respond';
import type { ApiDeps } from '../../routes';
import { decryptSecret, encryptSecret } from '../../security/secrets';
import { getSignInNotice } from '../../settings/repository';
import { clearSessionCookie, setSessionCookie } from '../cookie';
import { assertAccountUnlocked, clearFailures, recordFailure } from '../lockout';
import { rotateSession, type ActiveSession, type SessionStore } from '../sessions';
import { base32Decode, base32Encode } from './base32';
import { qrPath } from './qr';
import { generateRecoveryCodes, hashRecoveryCode, normalizeRecoveryCode } from './recovery-codes';
import {
  acceptStep,
  findMfaAccount,
  markEnrolled,
  replaceRecoveryCodes,
  sessionMfaPending,
  storePendingSecret,
  unusedRecoveryCodes,
  spendRecoveryCode,
  type MfaAccount,
} from './repository';
import { generateSecret, matchTotp, otpauthUri } from './totp';
import { writeTx } from '../../db';

const SIGNED_OUT = 'Sign in to continue.';

function sessionOf(request: FastifyRequest): ActiveSession {
  if (request.auth === null) throw new AppError('unauthenticated', SIGNED_OUT);
  return request.auth;
}

async function accountOf(deps: ApiDeps, userId: string): Promise<MfaAccount> {
  const account = await findMfaAccount(deps.db, userId);
  if (!account) throw new AppError('unauthenticated', SIGNED_OUT);
  return account;
}

function wrongStep(): AppError {
  return new AppError('mfa_wrong_step', ERROR_MESSAGES.mfa_wrong_step);
}

function invalidCode(): AppError {
  return new AppError('invalid_mfa_code', ERROR_MESSAGES.invalid_mfa_code);
}

/** What an MFA secret is sealed to: its user, so a row copied to another user won't open. */
function secretAad(userId: string): string {
  return `user:${userId}`;
}

/**
 * The stored secret's bytes. One that won't decrypt (the key changed) is logged by user id only
 * and answers a generic 500: an admin reset or the CLI recovers the account.
 */
function storedSecret(deps: ApiDeps, request: FastifyRequest, account: MfaAccount): Buffer {
  try {
    if (account.secretEnc === null) throw new Error('no stored secret');
    return base32Decode(
      decryptSecret(deps.keys.mfaSecret, account.secretEnc, secretAad(account.id)),
    );
  } catch {
    request.log.error({ userId: account.id }, 'The stored MFA secret could not be decrypted');
    throw new Error('The stored MFA secret could not be decrypted');
  }
}

/** The full session's answer after an MFA step, with the (rotated) session's CSRF token. */
async function fullSession(
  deps: ApiDeps,
  auth: ActiveSession,
  account: MfaAccount,
  csrfToken: string,
): Promise<SessionResponse> {
  return {
    setupRequired: false,
    user: auth.user,
    csrfToken,
    locked: false,
    mustChangePassword: account.mustChangePassword,
    signInNotice: await getSignInNotice(deps.db),
    mfa: 'none',
  };
}

/** A pending (unconfirmed) secret that still decrypts, or null. */
function pendingSecretBytes(deps: ApiDeps, account: MfaAccount): Buffer | null {
  if (account.secretEnc === null) return null;
  try {
    return base32Decode(
      decryptSecret(deps.keys.mfaSecret, account.secretEnc, secretAad(account.id)),
    );
  } catch {
    return null;
  }
}

/**
 * `POST /api/session/mfa/enroll`: the pending secret if one is stored and still decrypts, so a
 * reload of the enrollment page keeps a QR the user already scanned; otherwise a new secret,
 * stored sealed with the last step cleared. Not audited: only finishing enrollment is. 409 once
 * enrolled.
 */
async function enroll(deps: ApiDeps, request: FastifyRequest): Promise<MfaEnrollmentResponse> {
  const auth = sessionOf(request);
  const account = await accountOf(deps, auth.user.id);
  if (account.enrolledAt !== null) throw wrongStep();
  const pending = pendingSecretBytes(deps, account);
  if (pending !== null) {
    const pendingUri = otpauthUri({
      issuer: PRODUCT_NAME,
      account: account.email,
      secret: pending,
    });
    return { secret: base32Encode(pending), otpauthUri: pendingUri, qr: qrPath(pendingUri) };
  }
  const secret = generateSecret();
  const encoded = base32Encode(secret);
  const sealed = encryptSecret(deps.keys.mfaSecret, encoded, secretAad(account.id));
  const stored = await writeTx(deps.db, (tx) =>
    storePendingSecret(tx, account.id, sealed, deps.now()),
  );
  if (!stored) throw wrongStep();
  const uri = otpauthUri({ issuer: PRODUCT_NAME, account: account.email, secret });
  return { secret: encoded, otpauthUri: uri, qr: qrPath(uri) };
}

/** Ten new recovery codes, as shown once, and the hashes stored in their place. */
function newRecoveryCodes(deps: ApiDeps): { codes: string[]; hashes: string[] } {
  const codes = generateRecoveryCodes();
  const hashes = codes.map((code) => {
    const normalized = normalizeRecoveryCode(code);
    if (normalized === null) throw new Error('a generated recovery code did not normalize');
    return hashRecoveryCode(deps.keys.recoveryCode, normalized);
  });
  return { codes, hashes };
}

/**
 * `POST /api/session/mfa/enroll/confirm`, in order: body, state (409 unless a secret is pending),
 * code. A wrong code is 401 and never counts in the lockout. A right one, in one transaction,
 * enrolls the user at the matched step, replaces their recovery codes, rotates the session (not
 * pending) and writes `auth.mfa_enrolled`.
 */
async function confirm(
  deps: ApiDeps,
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<MfaEnrolledResponse> {
  const auth = sessionOf(request);
  const body = mfaConfirmRequestSchema.parse(request.body);
  const account = await accountOf(deps, auth.user.id);
  const pendingSecret = account.secretEnc;
  if (account.enrolledAt !== null || pendingSecret === null) throw wrongStep();
  const now = deps.now();
  const step = matchTotp(storedSecret(deps, request, account), body.code, now);
  if (step === null) throw invalidCode();
  const { codes, hashes } = newRecoveryCodes(deps);

  const rotated = await writeTx(deps.db, async (tx) => {
    // A newer enroll replaced the secret, or another confirm finished first.
    if (!(await markEnrolled(tx, account.id, pendingSecret, step, now))) throw wrongStep();
    await replaceRecoveryCodes(tx, account.id, hashes, now);
    const next = await rotateSession(tx, auth.id, now);
    if (next === null) throw new AppError('unauthenticated', SIGNED_OUT);
    await recordAudit(tx, {
      at: now,
      actorUserId: account.id,
      action: 'auth.mfa_enrolled',
      entityType: 'user',
      entityId: account.id,
      before: null,
      after: null,
      requestId: request.id,
    });
    return next;
  });
  setSessionCookie(reply, deps, rotated.token);
  return { ...(await fullSession(deps, auth, account, rotated.csrfToken)), recoveryCodes: codes };
}

/** What `auth.mfa_verified` records about the step that passed. */
type VerifiedBy = { method: 'totp' } | { method: 'recovery_code'; remaining: number };

/**
 * A wrong (or replayed) code at the challenge. It counts in the account's run of failures with
 * sign-in, unlock and change password; the failure that locks the account also ended every
 * session of the user, so the cookie is cleared and the answer is 401 `unauthenticated`.
 */
async function failedCode(
  deps: ApiDeps,
  request: FastifyRequest,
  reply: FastifyReply,
  userId: string,
  now: Date,
): Promise<AppError> {
  const locked = await recordFailure(deps, userId, now, request.id, { fromSession: true });
  if (!locked) return invalidCode();
  clearSessionCookie(reply, deps);
  return new AppError('unauthenticated', SIGNED_OUT);
}

/**
 * `POST /api/session/mfa/verify`, in order: body, state (409 unless the user is enrolled and the
 * session is pending), account lock (429, not counted), code, replay. A TOTP code passes only when
 * its step is higher than the last one accepted, and a recovery code only while unused, each by a
 * conditional UPDATE in the same transaction that rotates the session (not pending), clears the
 * failures and writes `auth.mfa_verified`. Anything else counts as a failure.
 */
async function verify(
  deps: ApiDeps,
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<SessionResponse> {
  const auth = sessionOf(request);
  const body = mfaVerifyRequestSchema.parse(request.body);
  const account = await accountOf(deps, auth.user.id);
  if (account.enrolledAt === null || (await sessionMfaPending(deps.db, auth.id)) !== true) {
    throw wrongStep();
  }
  const now = deps.now();
  assertAccountUnlocked(reply, account.lockedUntil, now);

  let pass: (tx: SessionStore) => Promise<VerifiedBy | null>;
  if ('code' in body) {
    const step = matchTotp(storedSecret(deps, request, account), body.code, now);
    pass = async (tx) =>
      step !== null && (await acceptStep(tx, account.id, step)) ? { method: 'totp' } : null;
  } else {
    const hash = hashRecoveryCode(deps.keys.recoveryCode, body.recoveryCode);
    pass = async (tx) =>
      (await spendRecoveryCode(tx, account.id, hash, now))
        ? { method: 'recovery_code', remaining: await unusedRecoveryCodes(tx, account.id) }
        : null;
  }

  const rotated = await writeTx(deps.db, async (tx) => {
    const by = await pass(tx);
    if (by === null) return null;
    await clearFailures(tx, account.id);
    const next = await rotateSession(tx, auth.id, now);
    if (next === null) throw new AppError('unauthenticated', SIGNED_OUT);
    await recordAudit(tx, {
      at: now,
      actorUserId: account.id,
      action: 'auth.mfa_verified',
      entityType: 'user',
      entityId: account.id,
      before: null,
      after: by,
      requestId: request.id,
    });
    return next;
  });
  if (rotated === null) throw await failedCode(deps, request, reply, account.id, now);
  setSessionCookie(reply, deps, rotated.token);
  return await fullSession(deps, auth, account, rotated.csrfToken);
}

/** The session's MFA routes. Inside the guarded plugin: each needs a session and CSRF. */
export function registerMfaRoutes(app: FastifyInstance, deps: ApiDeps): void {
  app.post('/api/session/mfa/enroll', async (request) =>
    respond(mfaEnrollmentResponseSchema, await enroll(deps, request)),
  );

  app.post('/api/session/mfa/enroll/confirm', async (request, reply) =>
    respond(mfaEnrolledResponseSchema, await confirm(deps, request, reply)),
  );

  app.post('/api/session/mfa/verify', async (request, reply) =>
    respond(sessionResponseSchema, await verify(deps, request, reply)),
  );
}
