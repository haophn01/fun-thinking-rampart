// Two-connection races on one leased Postgres database. SQLite's single writer hid these; on
// Postgres two app processes write at once, and `writeTx`'s advisory lock is what keeps the
// replay guard, recovery codes and the audit chain to one winner. Each test drives two pools (or
// two apps on two pools) at the same database, as two server processes would.
import { and, asc, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app';
import { chainAuditLog, verifyAuditChain } from '../audit/chain';
import { recordAudit } from '../audit/record';
import { sessionCookieName } from '../auth/cookie';
import { base32Decode } from '../auth/mfa/base32';
import {
  generateRecoveryCodes,
  hashRecoveryCode,
  normalizeRecoveryCode,
} from '../auth/mfa/recovery-codes';
import { replaceRecoveryCodes, unusedRecoveryCodes } from '../auth/mfa/repository';
import { totpAt, totpStep } from '../auth/mfa/totp';
import { CSRF_HEADER, errorEnvelopeSchema } from '../contract';
import {
  ADMIN,
  HARNESS_MFA_SECRET,
  createHarness,
  type Client,
  type Harness,
} from '../testing/harness';
import { first, openPgDb, writeTx, type PgHandle } from './index';
import { auditEvent, mfaRecoveryCode, user } from './tables';

const VERIFY = '/api/session/mfa/verify';
const STEP_MS = 30_000;
const AT = new Date('2026-11-23T22:30:00.000Z');

const harnesses: Harness[] = [];
const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const undo of cleanups.splice(0).reverse()) await undo();
  for (const made of harnesses.splice(0)) await made.close();
});

async function harness(): Promise<Harness> {
  const made = await createHarness({ logLevel: 'silent' });
  harnesses.push(made);
  return made;
}

/** A second pool on the harness's database, as another server process would open. */
function secondPool(h: Harness): PgHandle {
  const handle = openPgDb(h.url, { max: 4 });
  cleanups.push(() => handle.close());
  return handle;
}

/** A second app on its own pool, same database, clock, keys and store: another process. */
function secondApp(h: Harness): FastifyInstance {
  const pool = secondPool(h);
  const app = buildApp({
    config: h.config,
    db: pool.db,
    now: () => h.clock.now(),
    store: h.store,
    logStream: { write: () => undefined },
  });
  // Closed before its pool (cleanups run in reverse).
  cleanups.push(() => app.close());
  return app;
}

/** POST /api/session/mfa/verify on `app` with the client's session cookie and CSRF token. */
function verifyOn(
  app: FastifyInstance,
  h: Harness,
  c: Client,
  body: unknown,
): Promise<LightMyRequestResponse> {
  if (c.cookie === null || c.csrfToken === null) throw new Error('the client has no session');
  return app.inject({
    method: 'POST',
    url: VERIFY,
    headers: {
      cookie: `${sessionCookieName(h.config)}=${c.cookie}`,
      [CSRF_HEADER]: c.csrfToken,
      'content-type': 'application/json',
    },
    payload: JSON.stringify(body),
  });
}

function codeOf(response: LightMyRequestResponse): string {
  return errorEnvelopeSchema.parse(response.json()).error.code;
}

async function adminRow(h: Harness) {
  const row = first(await h.db.select().from(user).where(eq(user.email, ADMIN.email)).limit(1));
  if (!row) throw new Error('no admin');
  return row;
}

/** Two MFA-pending sessions of the admin: one challenge each, as two browsers would have. */
async function twoPendingSessions(h: Harness): Promise<[Client, Client]> {
  const one = await h.signIn(ADMIN.email, ADMIN.password, { mfa: 'as_stored' });
  const two = await h.signIn(ADMIN.email, ADMIN.password, { mfa: 'as_stored' });
  return [one, two];
}

/** The status codes of a pair of answers, sorted, with the loser's error code. */
function outcome(answers: LightMyRequestResponse[]) {
  const statuses = answers.map((a) => a.statusCode).sort();
  const loser = answers.find((a) => a.statusCode !== 200);
  return { statuses, loserCode: loser === undefined ? null : codeOf(loser) };
}

describe('MFA races across connections', () => {
  it('the replay guard has one winner across connections', async () => {
    const h = await harness();
    await h.setupAdmin();
    const other = secondApp(h);
    const secret = base32Decode(HARNESS_MFA_SECRET);

    for (let round = 0; round < 20; round += 1) {
      // A fresh step each round, so the last round's accepted step doesn't refuse this one.
      h.clock.advance(STEP_MS);
      const now = h.clock.now();
      const code = totpAt(secret, now);
      const [one, two] = await twoPendingSessions(h);

      const answers = await Promise.all([
        verifyOn(h.app, h, one, { code }),
        verifyOn(other, h, two, { code }),
      ]);

      const label = `round ${String(round)}`;
      expect(outcome(answers), label).toEqual({
        statuses: [200, 401],
        loserCode: 'invalid_mfa_code',
      });
      expect((await adminRow(h)).mfaLastStep, label).toBe(totpStep(now));
    }
  });

  it('a recovery code is spent once across connections', async () => {
    const h = await harness();
    await h.setupAdmin();
    const other = secondApp(h);
    const adminId = (await adminRow(h)).id;
    const codes = generateRecoveryCodes();
    const hashes = codes.map((code) => {
      const normalized = normalizeRecoveryCode(code);
      if (normalized === null) throw new Error('a generated code did not normalize');
      return hashRecoveryCode(h.keys.recoveryCode, normalized);
    });
    await writeTx(h.db, (tx) => replaceRecoveryCodes(tx, adminId, hashes, h.clock.now()));
    expect(await unusedRecoveryCodes(h.db, adminId)).toBe(10);

    // Five rounds, each racing one code from both apps.
    for (let round = 0; round < 5; round += 1) {
      h.clock.advance(1000);
      const now = h.clock.now();
      const code = codes[round] ?? '';
      const [one, two] = await twoPendingSessions(h);

      const answers = await Promise.all([
        verifyOn(h.app, h, one, { recoveryCode: code }),
        verifyOn(other, h, two, { recoveryCode: code }),
      ]);

      const label = `round ${String(round)}`;
      expect(outcome(answers), label).toEqual({
        statuses: [200, 401],
        loserCode: 'invalid_mfa_code',
      });
      // Spent once: only this code's row is newly used, at this round's time, and set only once.
      const used = await h.db
        .select({ codeHash: mfaRecoveryCode.codeHash, usedAt: mfaRecoveryCode.usedAt })
        .from(mfaRecoveryCode)
        .where(and(eq(mfaRecoveryCode.userId, adminId), isNotNull(mfaRecoveryCode.usedAt)))
        .orderBy(asc(mfaRecoveryCode.usedAt));
      expect(used.length, label).toBe(round + 1);
      expect(used.at(-1), label).toEqual({ codeHash: hashes[round], usedAt: now.toISOString() });
      expect(await unusedRecoveryCodes(h.db, adminId), label).toBe(9 - round);
    }
  });
});

/** One audit event in its own write transaction on `db`. */
function append(db: PgHandle['db'], n: number) {
  return writeTx(db, (tx) =>
    recordAudit(tx, {
      at: new Date(AT.getTime() + n * 1000),
      actorUserId: null,
      action: 'objective_result.updated',
      entityType: 'objective_result',
      entityId: `3.1.1[a]`,
      before: { n: n - 1 },
      after: { n },
      requestId: `req-${String(n)}`,
    }),
  );
}

async function auditRows(h: Harness) {
  return h.db.select().from(auditEvent).orderBy(asc(auditEvent.id));
}

/** `count` legacy events (no prev_hash, no hash) with ids 1..count, as a migrated DB holds. */
async function insertLegacy(h: Harness, count: number): Promise<void> {
  const rows = Array.from({ length: count }, (_, index) => {
    const i = index + 1;
    return {
      id: i,
      at: new Date(AT.getTime() - (count - i) * 1000).toISOString(),
      actorUserId: null,
      assessmentId: null,
      action: 'objective_result.updated',
      entityType: 'objective_result',
      entityId: `3.1.${String(i % 7)}[a]`,
      before: JSON.stringify({ status: 'met', n: i }),
      after: JSON.stringify({ status: 'not_met', n: i }),
      requestId: `legacy-${String(i)}`,
    };
  });
  await h.db.insert(auditEvent).values(rows);
  // The data-migration tool moves the identity past the ids it copied; so does this.
  await h.db.execute(
    sql`select setval(pg_get_serial_sequence('audit_event', 'id'), (select max(id) from audit_event))`,
  );
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('audit chain races across connections', () => {
  it('audit appends never fork the chain', async () => {
    const h = await harness();
    const other = secondPool(h);

    // Interleaved: A, B, A, B, ... all started at once.
    const writes: Promise<number | null>[] = [];
    for (let n = 1; n <= 50; n += 1) writes.push(append(n % 2 === 1 ? h.db : other.db, n));
    const ids = await Promise.all(writes);
    expect(new Set(ids).size).toBe(50);

    const rows = await auditRows(h);
    expect(rows).toHaveLength(50);
    let previous: string | null = null;
    for (const row of rows) {
      expect(row.prevHash, `event ${String(row.id)}`).toBe(previous);
      previous = row.hash;
    }
    const result = await verifyAuditChain(h.db, h.clock.now());
    expect(result).toMatchObject({ ok: true, checked: 50, total: 50, firstBroken: null });
  });

  it("backfill and appends don't interleave", async () => {
    // Three start orders: the backfill first, the appends first, and the appends a moment into
    // the backfill's walk. Either one holds the lock for its whole run.
    const starts = ['backfill first', 'appends first', 'appends mid-walk'] as const;
    for (const start of starts) {
      const h = await harness();
      const other = secondPool(h);
      await insertLegacy(h, 600);

      const appends = async () => {
        if (start === 'appends mid-walk') await sleep(20);
        const ids: (number | null)[] = [];
        // Started together, they queue on pool B; each still takes the cross-pool lock.
        const writes = Array.from({ length: 10 }, (_, i) => append(other.db, 1000 + i));
        for (const id of await Promise.all(writes)) ids.push(id);
        return ids;
      };
      const [chained, appended] =
        start === 'appends first'
          ? await Promise.all([appends(), chainAuditLog(h.db)]).then(([a, c]) => [c, a] as const)
          : await Promise.all([chainAuditLog(h.db), appends()]);
      expect(
        appended.every((id) => id !== null && id > 600),
        start,
      ).toBe(true);

      const result = await verifyAuditChain(h.db, h.clock.now());
      expect(result.total, start).toBe(610);
      const legacyHashed = await h.db
        .select({ id: auditEvent.id })
        .from(auditEvent)
        .where(and(isNotNull(auditEvent.hash), sql`${auditEvent.id} <= 600`));
      if (result.ok) {
        // The backfill ran first: all 610 in one chain.
        expect(chained, start).toEqual({ chained: 600, unchained: 0 });
        expect(result, start).toMatchObject({ checked: 610, firstBroken: null });
        expect(legacyHashed, start).toHaveLength(600);
      } else {
        // An append started the chain first: the backfill chained nothing, and Verify names the
        // first legacy event as unchained, never a mismatch.
        expect(chained, start).toEqual({ chained: 0, unchained: 600 });
        expect(result.checked, start).toBe(0);
        expect(result.firstBroken, start).toMatchObject({ id: 1, problem: 'unchained' });
        expect(legacyHashed, start).toHaveLength(0);
      }
      // The appends link to each other either way.
      const tail = (await auditRows(h)).filter((row) => row.id > 600);
      expect(
        tail.every((row) => row.hash !== null),
        start,
      ).toBe(true);
      for (let i = 1; i < tail.length; i += 1) {
        expect(tail[i]?.prevHash, start).toBe(tail[i - 1]?.hash);
      }
      // No legacy row slipped past the backfill unhashed while appends chained around it.
      const unhashed = await h.db
        .select({ id: auditEvent.id })
        .from(auditEvent)
        .where(isNull(auditEvent.hash));
      expect(unhashed.length, start).toBe(result.ok ? 0 : 600);

      for (const undo of cleanups.splice(0).reverse()) await undo();
      await h.close();
      harnesses.splice(harnesses.indexOf(h), 1);
    }
  });
});
