import { asc, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { first, readTx, writeTx } from '../db';
import { assessment, auditEvent, user } from '../db/tables';
import { createHarness, type Harness } from '../testing/harness';
import { recordAudit, type AuditEventInput } from './record';

const AT = new Date('2026-11-23T22:30:00.000Z');

let h: Harness;

beforeEach(async () => {
  h = await createHarness({ logLevel: 'silent' });
  await h.db.insert(assessment).values({ id: 'a1', catalogVersion: 'nist-800-171-r2@1.0.0' });
  await h.db.insert(user).values({
    id: 'u1',
    email: 'admin@example.com',
    displayName: 'Admin',
    role: 'admin',
    passwordHash: '$argon2id$fake',
  });
});

afterEach(async () => {
  await h.close();
});

function event(overrides: Partial<AuditEventInput> = {}): AuditEventInput {
  return {
    at: AT,
    actorUserId: 'u1',
    assessmentId: 'a1',
    action: 'objective_result.updated',
    entityType: 'objective_result',
    entityId: '3.1.1[a]',
    before: { status: 'met', note: null },
    after: { status: 'not_met', note: 'Gap found' },
    requestId: 'req-1',
    ...overrides,
  };
}

function rows() {
  return h.db.select().from(auditEvent).orderBy(asc(auditEvent.id));
}

async function count(): Promise<number> {
  return (await rows()).length;
}

/** One event in its own write transaction. */
function record(input: AuditEventInput): Promise<number | null> {
  return writeTx(h.db, (tx) => recordAudit(tx, input));
}

async function assessmentType(): Promise<string | undefined> {
  return first(await h.db.select().from(assessment).limit(1))?.type;
}

describe('recordAudit', () => {
  describe('records changes', () => {
    it('stores before and after as JSON, with before null on create', async () => {
      // A create: before is null, after is stored as JSON, and every column is filled.
      const createdId = await record(
        event({
          action: 'user.created',
          entityType: 'user',
          entityId: 'u1',
          assessmentId: null,
          before: null,
          after: { email: 'admin@example.com', role: 'admin', active: true },
        }),
      );
      expect(createdId).toBe(1);
      expect(await rows()).toEqual([
        {
          id: 1,
          at: '2026-11-23T22:30:00.000Z',
          actorUserId: 'u1',
          assessmentId: null,
          action: 'user.created',
          entityType: 'user',
          entityId: 'u1',
          before: null,
          after: '{"email":"admin@example.com","role":"admin","active":true}',
          requestId: 'req-1',
          // The first event links to nothing. Its hash, computed independently:
          // node -e "const c=require('crypto');console.log(c.createHash('sha256').update(
          //   JSON.stringify(['rampart-audit-v1',null,'2026-11-23T22:30:00.000Z','u1',null,
          //   'user.created','user','u1',null,
          //   '{\"email\":\"admin@example.com\",\"role\":\"admin\",\"active\":true}',
          //   'req-1'])).digest('hex'))"
          prevHash: null,
          // nosemgrep: generic.secrets.security.detected-generic-secret — a pinned SHA-256 test vector, not a secret
          hash: '026bffef5807e80e6b583c99d83cff90155b7f2f419eeb9b68c0ac39bb63cff7',
        },
      ]);

      // An update stores both sides; ids keep growing.
      const updatedId = await record(event());
      expect(updatedId).toBe(2);
      const updated = (await rows())[1];
      expect(JSON.parse(updated?.before ?? 'null')).toEqual({ status: 'met', note: null });
      expect(JSON.parse(updated?.after ?? 'null')).toEqual({
        status: 'not_met',
        note: 'Gap found',
      });
      expect(updated?.assessmentId).toBe('a1');

      // Optional fields default to null.
      const bare: AuditEventInput = {
        at: AT,
        actorUserId: null,
        action: 'auth.signed_out',
        entityType: 'user',
        entityId: 'u1',
        before: null,
        after: null,
      };
      const bareId = await record(bare);
      expect(bareId).toBe(3);
      expect((await rows())[2]).toMatchObject({
        actorUserId: null,
        assessmentId: null,
        requestId: null,
      });
    });

    it('writes nothing when before deep-equals after', async () => {
      const same = await record(
        event({
          before: { status: 'met', note: null, nested: { a: [1, 2] } },
          // Key order differs and an undefined key is dropped, as JSON would store it.
          after: { nested: { a: [1, 2] }, note: null, status: 'met', extra: undefined },
        }),
      );
      expect(same).toBeNull();
      expect(await count()).toBe(0);

      // Array order matters, and so does a value's type.
      expect(await record(event({ before: { a: [1, 2] }, after: { a: [2, 1] } }))).toBe(1);
      expect(await record(event({ before: { a: 1 }, after: { a: '1' } }))).toBe(2);
      expect(await record(event({ before: { a: null }, after: {} }))).toBe(3);
      expect(await count()).toBe(3);
    });

    it('records an event with no field data, where before and after are both null', async () => {
      // A password reset or a sign-in has nothing to diff, but still happened.
      const id = await record(
        event({
          action: 'user.password_reset',
          entityType: 'user',
          entityId: 'u1',
          before: null,
          after: null,
        }),
      );
      expect(id).toBe(1);
      expect((await rows())[0]).toMatchObject({
        action: 'user.password_reset',
        before: null,
        after: null,
      });
    });

    it('strips password, passwordHash, token and csrfToken at any depth', async () => {
      const before = {
        role: 'contributor',
        password: 'hunter2-hunter2',
        passwordHash: '$argon2id$old',
        profile: { token: 'tok', csrfToken: 'csrf', name: 'Old' },
        sessions: [{ token: 'a', keep: 1 }, { csrfToken: 'b' }],
      };
      const after = {
        role: 'admin',
        password: 'correct-horse-battery',
        passwordHash: '$argon2id$new',
        profile: { token: 'tok2', csrfToken: 'csrf2', name: 'New' },
        sessions: [{ token: 'c', keep: 2 }],
      };
      const beforeCopy = structuredClone(before);
      const id = await record(event({ before, after }));
      expect(id).toBe(1);
      const row = (await rows())[0];
      expect(JSON.parse(row?.before ?? 'null')).toEqual({
        role: 'contributor',
        profile: { name: 'Old' },
        sessions: [{ keep: 1 }, {}],
      });
      expect(JSON.parse(row?.after ?? 'null')).toEqual({
        role: 'admin',
        profile: { name: 'New' },
        sessions: [{ keep: 2 }],
      });
      for (const secret of ['hunter2', 'argon2id', 'tok', 'csrf', 'correct-horse']) {
        expect(JSON.stringify(row)).not.toContain(secret);
      }
      // The caller's objects are not changed.
      expect(before).toEqual(beforeCopy);
    });

    it('a change only to a secret field is still recorded, with the secret stripped', async () => {
      const id = await record(
        event({
          before: { passwordHash: '$argon2id$old' },
          after: { passwordHash: '$argon2id$new' },
        }),
      );
      expect(id).toBe(1);
      expect((await rows())[0]).toMatchObject({ before: '{}', after: '{}' });
    });
  });

  it('recordAudit needs writeTx', async () => {
    // Outside a write transaction it refuses, and writes nothing.
    await expect(Promise.resolve().then(() => recordAudit(h.db, event()))).rejects.toThrow(
      'recordAudit must run inside writeTx',
    );
    expect(await count()).toBe(0);
    // A read transaction is not a write one.
    await expect(readTx(h.db, (tx) => recordAudit(tx, event()))).rejects.toThrow(
      'recordAudit must run inside writeTx',
    );
    expect(await count()).toBe(0);

    // Inside one, ids grow from 1 and each event links to the one before.
    const ids = await writeTx(h.db, async (tx) => [
      await recordAudit(tx, event({ requestId: 'r1' })),
      await recordAudit(tx, event({ requestId: 'r2' })),
    ]);
    expect(ids).toEqual([1, 2]);
    const [one, two] = await rows();
    expect(one?.prevHash).toBeNull();
    expect(two?.prevHash).toBe(one?.hash);
  });

  it("shares the caller's transaction", async () => {
    // Rolled back: neither the change nor its event is stored.
    await expect(
      writeTx(h.db, async (tx) => {
        await tx.update(assessment).set({ type: 'c3pao' }).where(eq(assessment.id, 'a1'));
        expect(await recordAudit(tx, event({ action: 'assessment.updated' }))).toBe(1);
        throw new Error('later step failed');
      }),
    ).rejects.toThrow('later step failed');
    expect(await count()).toBe(0);
    expect(await assessmentType()).toBe('self');

    // A failing audit insert (here a foreign key, 23503, which drizzle wraps) rolls the change
    // back too.
    await expect(
      writeTx(h.db, async (tx) => {
        await tx.update(assessment).set({ type: 'c3pao' }).where(eq(assessment.id, 'a1'));
        await recordAudit(tx, event({ actorUserId: 'ghost' }));
      }),
    ).rejects.toMatchObject({ cause: { code: '23503' } });
    expect(await count()).toBe(0);
    expect(await assessmentType()).toBe('self');

    // Committed: both are stored.
    const id = await writeTx(h.db, async (tx) => {
      await tx.update(assessment).set({ type: 'c3pao' }).where(eq(assessment.id, 'a1'));
      return await recordAudit(
        tx,
        event({
          action: 'assessment.updated',
          entityType: 'assessment',
          entityId: 'a1',
          before: { type: 'self' },
          after: { type: 'c3pao' },
        }),
      );
    });
    // A Postgres identity isn't transactional: the two rolled-back inserts used ids 1 and 2, so
    // the stored event is 3. The chain links by prev_hash in id order, so a gap is harmless.
    expect(id).toBe(3);
    expect(await count()).toBe(1);
    expect(await assessmentType()).toBe('c3pao');
  });

  it('rejects a value it cannot store without writing', async () => {
    const cyclic: Record<string, unknown> = { a: 1 };
    cyclic.self = cyclic;
    await expect(record(event({ after: cyclic }))).rejects.toThrow(TypeError);
    await expect(record(event({ at: new Date('nope') }))).rejects.toThrow(RangeError);
    expect(await count()).toBe(0);
  });
});
