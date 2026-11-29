import { asc } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { auditVerifyResponseSchema, type AuditVerifyResponse } from '../contract';
import { writeTx } from '../db';
import { auditEvent } from '../db/tables';
import { START, createHarness, type Client, type Harness } from '../testing/harness';
import { auditHash, type AuditRow } from './chain';
import { prepareDatabase } from './prepare';
import { recordAudit } from './record';

const VERIFY = '/api/audit/verify';

const harnesses: Harness[] = [];
afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.close();
});

function rows(h: { db: Harness['db'] }): Promise<AuditRow[]> {
  return h.db.select().from(auditEvent).orderBy(asc(auditEvent.id));
}

/** A signed-in admin, setup's events, and `extra` more written through recordAudit. */
async function world(extra = 3): Promise<{ h: Harness; admin: Client }> {
  const h = await createHarness();
  harnesses.push(h);
  const admin = await h.setupAdmin();
  for (let i = 0; i < extra; i += 1) {
    await writeTx(h.db, (tx) =>
      recordAudit(tx, {
        at: new Date(START.getTime() + i * 1000),
        actorUserId: admin.user?.id ?? null,
        action: 'objective_result.updated',
        entityType: 'objective_result',
        entityId: '3.1.1[a]',
        before: i === 0 ? null : { status: 'met', n: i - 1 },
        after: { status: 'met', n: i },
        requestId: `req-${String(i)}`,
      }),
    );
  }
  return { h, admin };
}

async function verify(c: Client): Promise<AuditVerifyResponse> {
  const response = await c.get(VERIFY);
  expect(response.statusCode, response.body).toBe(200);
  return auditVerifyResponseSchema.parse(response.json());
}

describe('verifies the audit log', () => {
  it('GET /api/audit/verify passes on a fresh log and an empty one', async () => {
    const { h, admin } = await world();
    // Setup, a setting change through the api, and the three written above.
    const notice = await admin.put('/api/settings/sign-in-notice', {
      text: 'Authorized use only.',
    });
    expect(notice.statusCode, notice.body).toBe(200);
    const stored = await rows(h);
    expect(stored.length).toBeGreaterThanOrEqual(5);

    const result = await verify(admin);
    expect(result).toEqual({
      ok: true,
      checked: stored.length,
      total: stored.length,
      headHash: stored.at(-1)?.hash,
      firstBroken: null,
      verifiedAt: h.clock.now().toISOString(),
    });
    // Verify writes nothing, not even an event of its own.
    expect(await rows(h)).toEqual(stored);

    // An empty log is intact, with nothing to check and no head.
    for (const row of stored) await h.deleteAuditEvent(row.id);
    expect(await verify(admin)).toMatchObject({
      ok: true,
      checked: 0,
      total: 0,
      headHash: null,
      firstBroken: null,
    });

    // Signed out, it's refused.
    expect((await h.client().get(VERIFY)).statusCode).toBe(401);
  });

  it('passes on a migrated DB', { timeout: 60_000 }, async () => {
    // A log the code before the chain wrote: events with no hash, as the old recordAudit stored
    // them. (The legacy-migration path itself is prepare.test.ts's.)
    const h = await createHarness({ logLevel: 'silent' });
    harnesses.push(h);
    for (let i = 0; i < 7; i += 1) {
      await h.db.insert(auditEvent).values({
        at: new Date(START.getTime() - (7 - i) * 60_000).toISOString(),
        action: 'objective_result.updated',
        entityType: 'objective_result',
        entityId: `3.1.${String(i)}[a]`,
        before: i % 2 === 0 ? null : '{"status":"met"}',
        after: '{"status":"not_met"}',
        requestId: i % 3 === 0 ? null : `old-${String(i)}`,
      });
    }

    const log: { level: string; obj: unknown; msg: string }[] = [];
    await prepareDatabase({ url: h.url, db: h.db }, {
      info: (obj: unknown, msg: string) => log.push({ level: 'info', obj, msg }),
      warn: (obj: unknown, msg: string) => log.push({ level: 'warn', obj, msg }),
    } as never);
    expect(log).toEqual([{ level: 'info', obj: { chained: 7 }, msg: 'audit events chained' }]);

    // More writes through the running app, after the backfill.
    const admin = await h.setupAdmin();
    const result = await verify(admin);
    const stored = await rows(h);
    expect(stored.length).toBeGreaterThan(7);
    expect(stored[7]?.prevHash).toBe(stored[6]?.hash);
    expect(result).toMatchObject({
      ok: true,
      checked: stored.length,
      total: stored.length,
      headHash: stored.at(-1)?.hash,
      firstBroken: null,
    });
  });

  it('names the edited event', async () => {
    const { h, admin } = await world(4);
    const target = (await rows(h))[2] as AuditRow;
    await h.tamperAudit(target.id, { after: '{"status":"met","n":"forged"}' });

    const result = await verify(admin);
    expect(result).toMatchObject({
      ok: false,
      checked: target.id - 1,
      total: (await rows(h)).length,
      firstBroken: {
        id: target.id,
        at: target.at,
        action: target.action,
        problem: 'hash_mismatch',
      },
    });
  });

  it('names the event after a re-hashed or deleted one', async () => {
    // Re-hashed: the edited row's own hash is made to match, so the next row's link breaks.
    const edited = await world(4);
    const [, , third, fourth] = await rows(edited.h);
    if (third === undefined || fourth === undefined) throw new Error('too few events');
    const forged = { ...third, after: '{"status":"met","n":"forged"}' };
    await edited.h.tamperAudit(third.id, { after: forged.after, hash: auditHash(forged) });
    expect(await verify(edited.admin)).toMatchObject({
      ok: false,
      checked: fourth.id - 1,
      firstBroken: { id: fourth.id, problem: 'prev_mismatch' },
    });

    // Deleted: the row after the gap links to a hash that is gone.
    const removed = await world(4);
    const [, , gone, next] = await rows(removed.h);
    if (gone === undefined || next === undefined) throw new Error('too few events');
    await removed.h.deleteAuditEvent(gone.id);
    expect(await verify(removed.admin)).toMatchObject({
      ok: false,
      checked: gone.id - 1,
      total: (await rows(removed.h)).length,
      firstBroken: { id: next.id, at: next.at, action: next.action, problem: 'prev_mismatch' },
    });
  });

  it('names an event added outside Rampart', async () => {
    const { h, admin } = await world(2);
    const hashed = await rows(h);
    const lastHashed = hashed.at(-1) as AuditRow;
    // A plain insert leaves prev_hash and hash empty; nothing fills them later.
    await h.db.insert(auditEvent).values({
      at: '2026-01-01T00:00:00.000Z',
      action: 'user.updated',
      entityType: 'user',
      entityId: 'x',
      after: '{}',
    });
    const slipped = (await rows(h)).at(-1) as AuditRow;

    // Events written after it link past it, to the last hashed one.
    const notice = await admin.put('/api/settings/sign-in-notice', {
      text: 'Authorized use only.',
    });
    expect(notice.statusCode, notice.body).toBe(200);
    const newest = (await rows(h)).at(-1) as AuditRow;
    expect(newest.prevHash).toBe(lastHashed.hash);

    expect(await verify(admin)).toEqual({
      ok: false,
      checked: hashed.length,
      total: hashed.length + 2,
      headHash: newest.hash,
      firstBroken: {
        id: slipped.id,
        at: '2026-01-01T00:00:00.000Z',
        action: 'user.updated',
        problem: 'unchained',
      },
      verifiedAt: h.clock.now().toISOString(),
    });

    // A raw row as the newest shows no head hash, and a head that isn't a hash at all shows none.
    await h.db.insert(auditEvent).values({
      at: 'x',
      action: 'y',
      entityType: 'z',
      entityId: 'w',
      hash: 'not a hash',
    });
    expect((await verify(admin)).headHash).toBeNull();
  });

  it('a removed newest event is not detected (documented limit)', async () => {
    const { h, admin } = await world(3);
    const before = await verify(admin);
    expect(before.ok).toBe(true);
    const stored = await rows(h);
    await h.deleteAuditEvent((stored.at(-1) as AuditRow).id);

    const after = await verify(admin);
    expect(after).toMatchObject({
      ok: true,
      checked: stored.length - 1,
      total: stored.length - 1,
      headHash: stored.at(-2)?.hash,
    });
    expect(after.headHash).not.toBe(before.headHash);
  });
});
