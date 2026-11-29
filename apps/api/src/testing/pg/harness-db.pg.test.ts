import { asc, eq } from 'drizzle-orm';
import { afterEach, expect, it } from 'vitest';
import {
  assessment,
  auditEvent,
  evidenceItem,
  evidenceVersion,
  session,
  user,
} from '../../db/tables';
import { sha256Hex } from '../../../storage';
import { base32Decode } from '../../auth/mfa/base32';
import { totpAt } from '../../auth/mfa/totp';
import { tokenDigest } from '../../auth/sessions';
import { decryptSecret, encryptSecret } from '../../security/secrets';
import { HARNESS_MFA_SECRET, START } from '../harness';
import { leaseDatabase, type Lease } from './databases';
import { describePg } from './env';
import { createHarnessDb, type HarnessDb } from './harness-db';

const AT = '2026-11-20T10:00:00.000Z';
/** Test fixture: a second base32 TOTP secret, not the harness's. */
// nosemgrep: generic.secrets.security.detected-generic-secret.detected-generic-secret
const OTHER_SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';

const open: { close(): Promise<void> }[] = [];

afterEach(async () => {
  for (const item of open.splice(0)) await item.close();
});

async function harness(): Promise<HarnessDb> {
  const h = await createHarnessDb();
  open.push(h);
  return h;
}

async function lease(): Promise<Lease> {
  const leased = await leaseDatabase();
  open.push({ close: () => leased.release() });
  return leased;
}

async function addUser(
  h: HarnessDb,
  id: string,
  email: string,
  extra: Partial<typeof user.$inferInsert> = {},
): Promise<void> {
  await h.db.insert(user).values({
    id,
    email,
    displayName: id,
    role: 'admin',
    passwordHash: 'x',
    ...extra,
  });
}

async function userRow(h: HarnessDb, id: string) {
  const [row] = await h.db.select().from(user).where(eq(user.id, id));
  if (row === undefined) throw new Error(`no user ${id}`);
  return row;
}

const codeOf = (secret: string, at: Date) => totpAt(base32Decode(secret), at);

describePg('the Postgres harness DB helpers', () => {
  it('totp reads the stored secret', async () => {
    const h = await harness();
    await addUser(h, 'u1', 'x@y');
    await expect(h.totp('x@y')).rejects.toThrow(/^no stored MFA secret for x@y$/);
    await expect(h.totp('nobody@y')).rejects.toThrow(/^no stored MFA secret for nobody@y$/);

    await h.enrollForHarness('u1');
    const at = new Date('2026-11-23T10:15:00.000Z');
    expect(await h.totp('x@y', at)).toBe(codeOf(HARNESS_MFA_SECRET, at));
    // The harness clock by default; the email is matched trimmed and in any case.
    h.clock.set(new Date('2026-11-24T08:00:00.000Z'));
    expect(await h.totp(' X@Y ')).toBe(codeOf(HARNESS_MFA_SECRET, h.clock.now()));
    expect(await h.totp(' X@Y ')).not.toBe(codeOf(HARNESS_MFA_SECRET, at));
  });

  it('MFA and password helpers match the SQLite harness', async () => {
    const h = await harness();
    expect(h.clock.now()).toEqual(START);
    await addUser(h, 'u1', 'new@example.com');
    const enrolledAt = '2026-01-01T00:00:00.000Z';
    const otherEnc = encryptSecret(h.keys.mfaSecret, OTHER_SECRET, 'user:u2');
    await addUser(h, 'u2', 'old@example.com', {
      mfaSecretEnc: otherEnc,
      mfaLastStep: 42,
      mfaEnrolledAt: enrolledAt,
    });

    await h.enrollForHarness('u1');
    await h.enrollForHarness('u2');
    const u1 = await userRow(h, 'u1');
    expect(u1.mfaSecretEnc).not.toBeNull();
    // A column, not a secret: gitleaks takes this line for a generic key.
    const sealed = u1.mfaSecretEnc ?? ''; // gitleaks:allow
    expect(decryptSecret(h.keys.mfaSecret, sealed, 'user:u1')).toBe(HARNESS_MFA_SECRET);
    expect({ step: u1.mfaLastStep, at: u1.mfaEnrolledAt }).toEqual({
      step: null,
      at: START.toISOString(),
    });
    const u2 = await userRow(h, 'u2');
    expect({ enc: u2.mfaSecretEnc, step: u2.mfaLastStep, at: u2.mfaEnrolledAt }).toEqual({
      enc: otherEnc,
      step: 42,
      at: enrolledAt,
    });

    const [cookieA, cookieB] = ['cookie-a', 'cookie-b'];
    for (const cookie of [cookieA, cookieB]) {
      await h.db.insert(session).values({
        id: tokenDigest(cookie),
        userId: 'u1',
        csrfToken: `csrf-${cookie}`,
        createdAt: AT,
        lastSeenAt: AT,
        mfaPending: true,
      });
    }
    await h.makeSessionFull(cookieA);
    const pending = await h.db
      .select({ id: session.id, mfaPending: session.mfaPending })
      .from(session)
      .orderBy(asc(session.csrfToken));
    expect(pending).toEqual([
      { id: tokenDigest(cookieA), mfaPending: false },
      { id: tokenDigest(cookieB), mfaPending: true },
    ]);

    await addUser(h, 'admin', 'admin@example.com', { mustChangePassword: true });
    await addUser(h, 'other', 'other@example.com', { mustChangePassword: true });
    await h.clearMustChangePassword(' Admin@Example.com ');
    expect((await userRow(h, 'admin')).mustChangePassword).toBe(false);
    expect((await userRow(h, 'other')).mustChangePassword).toBe(true);
  });

  it('seedFileVersion', async () => {
    const h = await harness();
    await addUser(h, 'creator', 'c@example.com');
    await addUser(h, 'editor', 'e@example.com');
    await h.db.insert(assessment).values({ id: 'a1', catalogVersion: 'r2' });
    await h.db.insert(evidenceItem).values({
      id: 'e1',
      assessmentId: 'a1',
      title: 'Evidence',
      containsCui: false,
      createdBy: 'creator',
      createdAt: AT,
      updatedBy: 'editor',
      updatedAt: AT,
    });
    const first = new TextEncoder().encode('first file');
    const second = new TextEncoder().encode('second, longer file');
    expect(await h.seedFileVersion({ evidenceItemId: 'e1', bytes: first, fileName: 'a.pdf' })).toBe(
      1,
    );
    h.clock.advance(60_000);
    expect(
      await h.seedFileVersion({ evidenceItemId: 'e1', bytes: second, fileName: 'b.pdf' }),
    ).toBe(2);

    const rows = await h.db
      .select()
      .from(evidenceVersion)
      .where(eq(evidenceVersion.evidenceId, 'e1'))
      .orderBy(asc(evidenceVersion.version));
    const fileOf = (bytes: Uint8Array, fileName: string, version: number, createdAt: Date) => ({
      evidenceId: 'e1',
      version,
      containsCui: false,
      fileName,
      size: bytes.byteLength,
      sha256: sha256Hex(bytes),
      storageKey: sha256Hex(bytes),
      referenceLocation: null,
      referenceNote: null,
      createdBy: 'creator',
      createdAt: createdAt.toISOString(),
    });
    expect(rows).toEqual([
      fileOf(first, 'a.pdf', 1, START),
      fileOf(second, 'b.pdf', 2, new Date(START.getTime() + 60_000)),
    ]);
    expect(h.store.keys().sort()).toEqual([sha256Hex(first), sha256Hex(second)].sort());
    expect(await h.store.get(sha256Hex(second), sha256Hex(second))).toEqual(second);
    expect(await h.db.select().from(auditEvent)).toEqual([]);

    await expect(
      h.seedFileVersion({ evidenceItemId: 'nope', bytes: first, fileName: 'c.pdf' }),
    ).rejects.toThrow(/^no evidence item nope$/);
  });

  it('secretKeyHex must be 64 hex', async () => {
    const message = 'secretKeyHex must be 64 hex characters';
    // Refused before a database is leased: nothing to release.
    await expect(createHarnessDb({ secretKeyHex: 'abc' })).rejects.toThrow(message);
    await expect(createHarnessDb({ secretKeyHex: 'g'.repeat(64) })).rejects.toThrow(message);
    await expect(createHarnessDb({ secretKeyHex: `${'a'.repeat(64)}0` })).rejects.toThrow(message);
    await expect(createHarnessDb({ secretKeyHex: '' })).rejects.toThrow(message);

    // null is a random 32-byte key, a new one each time; upper-case hex is a key like any other.
    const one = await createHarnessDb({ secretKeyHex: null });
    open.push(one);
    const two = await createHarnessDb({ secretKeyHex: null });
    open.push(two);
    expect(one.secretKey).toHaveLength(32);
    expect(one.secretKey.equals(two.secretKey)).toBe(false);
    const upper = await createHarnessDb({ secretKeyHex: 'AB'.repeat(32) });
    open.push(upper);
    expect(upper.secretKey.equals(Buffer.alloc(32, 0xab))).toBe(true);
  });

  it('close releases once', async () => {
    const h = await createHarnessDb();
    const name = new URL(h.url).pathname.slice(1);
    await h.close();
    await expect(h.close()).resolves.toBeUndefined();
    await expect(h.handle.sql`select 1`).rejects.toThrow();

    // Back in the pool exactly once: the next lease reuses it, the one after can't.
    const reused = await lease();
    const fresh = await lease();
    expect(reused.name).toBe(name);
    expect(fresh.name).not.toBe(name);
  });
});
