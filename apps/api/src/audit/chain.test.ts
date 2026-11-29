import { asc, eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { first, writeTx } from '../db';
import { assessment, auditEvent, user } from '../db/tables';
import { createHarness, type Harness } from '../testing/harness';
import { auditHash, chainAuditLog, type AuditRow, type HashedAuditFields } from './chain';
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

/** One event in its own write transaction. */
function record(input: AuditEventInput): Promise<number | null> {
  return writeTx(h.db, (tx) => recordAudit(tx, input));
}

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

function rows(): Promise<AuditRow[]> {
  return h.db.select().from(auditEvent).orderBy(asc(auditEvent.id));
}

/** A row as the code before the chain wrote it: no prev_hash, no hash. */
function legacy(id: number, i: number) {
  return {
    id,
    at: new Date(AT.getTime() + i * 1000).toISOString(),
    actorUserId: i % 3 === 0 ? null : 'u1',
    assessmentId: i % 2 === 0 ? 'a1' : null,
    action: 'objective_result.updated',
    entityType: 'objective_result',
    entityId: `3.1.${String(i % 7)}[a]`,
    before: i % 5 === 0 ? null : JSON.stringify({ status: 'met', n: i }),
    after: JSON.stringify({ status: 'not_met', note: `n${String(i)}` }),
    requestId: i % 4 === 0 ? null : `req-${String(i)}`,
  };
}

/**
 * Inserts legacy rows one at a time, in the order given, with their ids. A Postgres identity
 * doesn't move past an id given explicitly, so it is set to the highest id after, as the
 * data-migration tool must do, and the app's next event gets the next id.
 */
async function insertLegacy(rowsToInsert: ReturnType<typeof legacy>[]): Promise<void> {
  for (const row of rowsToInsert) await h.db.insert(auditEvent).values(row);
  await h.db.execute(
    sql`select setval(pg_get_serial_sequence('audit_event', 'id'), (select max(id) from audit_event))`,
  );
}

describe('auditHash', () => {
  it('auditHash matches the pinned vector', () => {
    // Computed independently, outside this code:
    // node -e "const c=require('crypto');console.log(c.createHash('sha256').update(JSON.stringify(
    //   ['rampart-audit-v1',null,'2026-11-23T22:30:00.000Z',null,'a1','objective_result.updated',
    //    'objective_result','3.1.1[a]','{\"status\":\"met\",\"note\":null}',
    //    '{\"status\":\"not_met\",\"note\":\"Gap found\"}',null])).digest('hex'))"
    const row: HashedAuditFields = {
      prevHash: null,
      at: '2026-11-23T22:30:00.000Z',
      actorUserId: null,
      assessmentId: 'a1',
      action: 'objective_result.updated',
      entityType: 'objective_result',
      entityId: '3.1.1[a]',
      before: '{"status":"met","note":null}',
      after: '{"status":"not_met","note":"Gap found"}',
      requestId: null,
    };
    // nosemgrep: generic.secrets.security.detected-generic-secret — a pinned SHA-256 test vector, not a secret
    const pinned = '4c5fe67b88e57fb607cb07134e81cf3026dd13e6ad70a7c8eaebc287757f54d5';
    expect(auditHash(row)).toBe(pinned);

    // Every field is in the hash: changing any one, or the link, changes it.
    const changed: Partial<HashedAuditFields>[] = [
      { prevHash: pinned },
      { at: '2026-11-23T22:30:00.001Z' },
      { actorUserId: 'u1' },
      { assessmentId: null },
      { action: 'objective_result.created' },
      { entityType: 'requirement_state' },
      { entityId: '3.1.1[b]' },
      { before: null },
      { after: '{"note":"Gap found","status":"not_met"}' },
      { requestId: 'req-1' },
    ];
    for (const change of changed) {
      expect(auditHash({ ...row, ...change }), JSON.stringify(change)).not.toBe(pinned);
    }
    // A null and the text "null" differ, so stored JSON is hashed as text, never re-parsed.
    expect(auditHash({ ...row, before: 'null' })).not.toBe(auditHash({ ...row, before: null }));
  });
});

describe('hash on write', () => {
  it('recordAudit links each event to the one before', async () => {
    expect(await record(event({ requestId: 'r1' }))).toBe(1);
    expect(await record(event({ requestId: 'r2', before: null }))).toBe(2);

    // Two events in one transaction chain in order.
    await writeTx(h.db, async (tx) => {
      expect(await recordAudit(tx, event({ requestId: 'r3' }))).toBe(3);
      expect(await recordAudit(tx, event({ requestId: 'r4', after: { status: 'na' } }))).toBe(4);
    });

    const stored = await rows();
    expect(stored.map((row) => row.id)).toEqual([1, 2, 3, 4]);
    expect(stored[0]?.prevHash).toBeNull();
    for (const [index, row] of stored.entries()) {
      expect(row.hash, `row ${String(row.id)}`).toMatch(/^[0-9a-f]{64}$/);
      expect(row.hash).toBe(auditHash(row));
      if (index > 0) expect(row.prevHash).toBe(stored[index - 1]?.hash);
    }
    expect(new Set(stored.map((row) => row.hash)).size).toBe(4);

    // A no-op reads and writes nothing.
    const select = vi.fn(h.db.select.bind(h.db));
    const insert = vi.fn(h.db.insert.bind(h.db));
    const watched = { select, insert } as unknown as Pick<Harness['db'], 'insert' | 'select'>;
    expect(
      await writeTx(h.db, () => recordAudit(watched, event({ before: { a: 1 }, after: { a: 1 } }))),
    ).toBeNull();
    expect(select).not.toHaveBeenCalled();
    expect(insert).not.toHaveBeenCalled();
    expect(await rows()).toEqual(stored);

    // The next real event still links to the newest one.
    expect(await writeTx(h.db, () => recordAudit(watched, event({ requestId: 'r5' })))).toBe(5);
    expect(select).toHaveBeenCalled();
    expect((await rows())[4]?.prevHash).toBe(stored[3]?.hash);
  });

  it('a rolled-back event leaves the chain intact', async () => {
    await record(event({ requestId: 'kept' }));
    const kept = (await rows())[0];

    await expect(
      writeTx(h.db, async (tx) => {
        await recordAudit(tx, event({ requestId: 'lost-1' }));
        await recordAudit(tx, event({ requestId: 'lost-2' }));
        throw new Error('later step failed');
      }),
    ).rejects.toThrow('later step failed');
    expect(await rows()).toEqual([kept]);

    // A failing insert (a foreign key) also leaves nothing.
    // drizzle wraps the Postgres error; 23503 is a foreign key violation.
    await expect(record(event({ actorUserId: 'ghost' }))).rejects.toMatchObject({
      cause: { code: '23503' },
    });
    expect(await rows()).toEqual([kept]);

    await record(event({ requestId: 'next' }));
    const after = await rows();
    expect(after).toHaveLength(2);
    expect(after[1]).toMatchObject({ requestId: 'next', prevHash: kept?.hash });
    expect(after[1]?.hash).toBe(auditHash(after[1] as AuditRow));
  });
});

describe('legacy backfill', () => {
  it('chains legacy events once, in id order, across batches', async () => {
    // An empty log chains nothing.
    expect(await chainAuditLog(h.db)).toEqual({ chained: 0, unchained: 0 });

    // 1,201 rows across three batches of 500, inserted newest id first, with a gap at 600.
    const ids = Array.from({ length: 1201 }, (_, i) => (i < 599 ? i + 1 : i + 2));
    await insertLegacy([...ids.entries()].reverse().map(([i, id]) => legacy(id, i)));
    const before = await rows();
    expect(before.every((row) => row.hash === null && row.prevHash === null)).toBe(true);
    const updates = await h.watchAuditUpdates();

    expect(await chainAuditLog(h.db)).toEqual({ chained: 1201, unchained: 0 });

    // One UPDATE per row, in id order.
    expect(await updates()).toEqual(ids);
    const after = await rows();
    expect(after.map((row) => row.id)).toEqual(ids);
    let prev: string | null = null;
    for (const [index, row] of after.entries()) {
      // Nothing else changes.
      expect({ ...row, prevHash: null, hash: null }).toEqual(before[index]);
      expect(row.prevHash, `row ${String(row.id)}`).toBe(prev);
      expect(row.hash).toBe(auditHash(row));
      prev = row.hash;
    }

    // A second run fills nothing and writes nothing.
    expect(await chainAuditLog(h.db)).toEqual({ chained: 0, unchained: 0 });
    expect(await updates()).toHaveLength(1201);
    expect(await rows()).toEqual(after);

    // New events link to the backfilled chain.
    await record(event());
    expect((await rows()).at(-1)?.prevHash).toBe(prev);
  });

  it('leaves unhashed events alone once the chain has started', async () => {
    await record(event());
    await insertLegacy([legacy(2, 2), legacy(3, 3)]);
    const before = await rows();
    const updates = await h.watchAuditUpdates();

    expect(await chainAuditLog(h.db)).toEqual({ chained: 0, unchained: 2 });
    expect(await updates()).toEqual([]);
    expect(await rows()).toEqual(before);
    expect((await rows())[1]).toMatchObject({ prevHash: null, hash: null });
  });

  it('the backfill is one transaction', async () => {
    await insertLegacy([1, 2, 3, 4, 5].map((i) => legacy(i, i)));
    const undo = await h.failAuditUpdate(3, 'stopped at row 3');
    const updates = await h.watchAuditUpdates();

    // drizzle wraps the error the trigger raised.
    await expect(chainAuditLog(h.db)).rejects.toMatchObject({
      cause: { message: 'stopped at row 3' },
    });
    // Rows 1 and 2 were filled inside the transaction, then rolled back with it.
    expect(await updates()).toEqual([]);
    const after = await rows();
    expect(after.map((row) => [row.id, row.prevHash, row.hash])).toEqual([
      [1, null, null],
      [2, null, null],
      [3, null, null],
      [4, null, null],
      [5, null, null],
    ]);

    // Once the cause is gone, a rerun chains them all.
    await undo();
    expect(await chainAuditLog(h.db)).toEqual({ chained: 5, unchained: 0 });
    const chained = await rows();
    expect(chained.find((row) => row.id === 1)?.hash).toBe(
      auditHash(chained.find((row) => row.id === 1) as AuditRow),
    );
    const fifth = first(await h.db.select().from(auditEvent).where(eq(auditEvent.id, 5)));
    expect(fifth?.prevHash).toBe(chained[3]?.hash);
  });
});
