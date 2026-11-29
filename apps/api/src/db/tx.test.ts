import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { errorEnvelopeSchema } from '../contract';
import { AppError } from '../errors';
import { createHarness, type Harness } from '../testing/harness';
import { first, inWriteTx, openPgDb, ping, readTx, writeTx, WRITE_LOCK_KEY } from './index';
import { assessment } from './tables';

const CATALOG = 'nist-800-171-r2@1.0.0';

const harnesses: Harness[] = [];

async function harness(): Promise<Harness> {
  const made = await createHarness({ logLevel: 'silent' });
  harnesses.push(made);
  return made;
}

afterEach(async () => {
  for (const made of harnesses.splice(0)) await made.close();
});

async function ids(h: Harness): Promise<string[]> {
  const rows = await h.db.select({ id: assessment.id }).from(assessment).orderBy(assessment.id);
  return rows.map((row) => row.id);
}

describe('writeTx', () => {
  it('writeTx commits, or rolls back on throw', async () => {
    const h = await harness();

    // Resolve: the writes commit and the value comes back.
    const value = await writeTx(h.db, async (tx) => {
      await tx.insert(assessment).values({ id: 'kept', catalogVersion: CATALOG });
      return 'done';
    });
    expect(value).toBe('done');
    expect(await ids(h)).toEqual(['kept']);

    // Reject: every write rolls back and the same error comes out.
    const failure = new Error('later step failed');
    await expect(
      writeTx(h.db, async (tx) => {
        await tx.insert(assessment).values({ id: 'lost-1', catalogVersion: CATALOG });
        await tx.update(assessment).set({ type: 'c3pao' }).where(eq(assessment.id, 'kept'));
        throw failure;
      }),
    ).rejects.toBe(failure);
    expect(await ids(h)).toEqual(['kept']);
    const [kept] = await h.db.select().from(assessment);
    expect(kept?.type).toBe('self');

    // An AppError rolls back too.
    const refusal = new AppError('not_found', 'Not here');
    await expect(
      writeTx(h.db, async (tx) => {
        await tx.insert(assessment).values({ id: 'lost-2', catalogVersion: CATALOG });
        throw refusal;
      }),
    ).rejects.toBe(refusal);
    expect(await ids(h)).toEqual(['kept']);

    // A failing statement rolls back the writes before it.
    await expect(
      writeTx(h.db, async (tx) => {
        await tx.insert(assessment).values({ id: 'lost-3', catalogVersion: CATALOG });
        await tx.insert(assessment).values({ id: 'kept', catalogVersion: CATALOG });
      }),
    ).rejects.toThrow();
    expect(await ids(h)).toEqual(['kept']);

    // The database still takes writes after all that.
    await writeTx(h.db, async (tx) => {
      await tx.insert(assessment).values({ id: 'next', catalogVersion: CATALOG });
    });
    expect(await ids(h)).toEqual(['kept', 'next']);

    // A lock timeout that isn't positive is refused before anything runs.
    const never = vi.fn(() => Promise.resolve());
    await expect(writeTx(h.db, never, { lockTimeoutMs: 0 })).rejects.toThrow(RangeError);
    expect(never).not.toHaveBeenCalled();
  });

  it('writers run one at a time', async () => {
    const h = await harness();
    const steps: string[] = [];
    let seen: string[] = [];

    const one = writeTx(h.db, async (tx) => {
      steps.push('one starts');
      await tx.insert(assessment).values({ id: 'from-one', catalogVersion: CATALOG });
      // Time for the other writer to cut in, if it could.
      await new Promise((resolve) => setTimeout(resolve, 25));
      steps.push('one ends');
    });
    const two = writeTx(h.db, async (tx) => {
      steps.push('two starts');
      const rows = await tx.select({ id: assessment.id }).from(assessment);
      seen = rows.map((row) => row.id);
      await tx.insert(assessment).values({ id: 'from-two', catalogVersion: CATALOG });
      steps.push('two ends');
    });
    await Promise.all([one, two]);

    expect(steps).toEqual(['one starts', 'one ends', 'two starts', 'two ends']);
    // The second one's first read sees the first one's commit.
    expect(seen).toEqual(['from-one']);
    expect(await ids(h)).toEqual(['from-one', 'from-two']);

    // A writer that fails doesn't stop the next one.
    const failed = writeTx(h.db, () => Promise.reject(new Error('nope')));
    const after = writeTx(h.db, async (tx) => {
      await tx.insert(assessment).values({ id: 'after', catalogVersion: CATALOG });
    });
    await expect(failed).rejects.toThrow('nope');
    await after;
    expect(await ids(h)).toEqual(['after', 'from-one', 'from-two']);
  });

  it("transactions don't nest", async () => {
    const h = await harness();
    const inner = vi.fn(() => Promise.resolve('ran'));

    await writeTx(h.db, async (tx) => {
      await tx.insert(assessment).values({ id: 'outer-write', catalogVersion: CATALOG });
      await expect(writeTx(h.db, inner)).rejects.toThrow('already in a transaction');
      await expect(readTx(h.db, inner)).rejects.toThrow('already in a transaction');
    });
    expect(inner).not.toHaveBeenCalled();
    // The outer one caught both refusals, so it still committed.
    expect(await ids(h)).toEqual(['outer-write']);

    const value = await readTx(h.db, async () => {
      await expect(writeTx(h.db, inner)).rejects.toThrow('already in a transaction');
      await expect(readTx(h.db, inner)).rejects.toThrow('already in a transaction');
      return 'read';
    });
    expect(value).toBe('read');
    expect(inner).not.toHaveBeenCalled();

    // After both, transactions start again.
    expect(await writeTx(h.db, inner)).toBe('ran');
    expect(await readTx(h.db, inner)).toBe('ran');
  });

  it('readTx is one read-only snapshot', async () => {
    const h = await harness();
    await writeTx(h.db, async (tx) => {
      expect(inWriteTx()).toBe(true);
      await tx.insert(assessment).values({ id: 'a1', catalogVersion: CATALOG });
    });
    expect(inWriteTx()).toBe(false);

    const seen = await readTx(h.db, async (tx) => {
      expect(inWriteTx()).toBe(false);
      await expect(
        (async () => {
          await tx.insert(assessment).values({ id: 'from-read', catalogVersion: CATALOG });
        })(),
      ).rejects.toThrow();
      await expect(
        (async () => {
          await tx.update(assessment).set({ type: 'c3pao' }).where(eq(assessment.id, 'a1'));
        })(),
      ).rejects.toThrow();
      const rows = await tx.select({ id: assessment.id }).from(assessment);
      return rows.map((row) => row.id);
    });
    expect(seen).toEqual(['a1']);
    // Nothing the read tried was stored.
    expect(await ids(h)).toEqual(['a1']);
    const [row] = await h.db.select().from(assessment);
    expect(row?.type).toBe('self');

    // A read that throws gives back its error, and writes still work after it.
    const failure = new Error('read failed');
    await expect(readTx(h.db, () => Promise.reject(failure))).rejects.toBe(failure);
    await writeTx(h.db, async (tx) => {
      await tx.insert(assessment).values({ id: 'a2', catalogVersion: CATALOG });
    });
    expect(await ids(h)).toEqual(['a1', 'a2']);
  });

  it('first and ping', async () => {
    expect(first<string>([])).toBeUndefined();
    expect(first(['a', 'b'])).toBe('a');

    const h = await harness();
    await ping(h.db);
    const up = await h.client().get('/api/health');
    expect(up.statusCode).toBe(200);
    expect(up.json()).toEqual({ status: 'ok', db: 'ok' });

    await h.closeDatabase();
    await expect(ping(h.db)).rejects.toThrow();
    const down = await h.client().get('/api/health');
    expect(down.statusCode).toBe(503);
    const body = errorEnvelopeSchema.parse(down.json());
    expect(body.error.code).toBe('db_unavailable');
    expect(body.error.requestId).toBe(down.headers['x-request-id']);
  });
});

/** A second pool on the harness's database, as another app process would have. */
const pools: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const pool of pools.splice(0)) await pool.close();
});

function secondPool(h: Harness) {
  const handle = openPgDb(h.url, { max: 2 });
  pools.push(handle);
  return handle;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('writeTx on Postgres', () => {
  it('the write lock spans pools', async () => {
    const h = await harness();
    const other = secondPool(h);
    const steps: string[] = [];
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let locked: () => void = () => undefined;
    const isLocked = new Promise<void>((resolve) => {
      locked = resolve;
    });

    const one = writeTx(other.db, async (tx) => {
      await tx.insert(assessment).values({ id: 'from-pool-b', catalogVersion: CATALOG });
      steps.push('b holds the lock');
      locked();
      await held;
      steps.push('b commits');
    });
    await isLocked;
    let seen: string[] = [];
    const two = writeTx(h.db, async (tx) => {
      steps.push('a starts');
      // READ COMMITTED: the first read after the lock sees the other pool's commit.
      const rows = await tx.select({ id: assessment.id }).from(assessment);
      seen = rows.map((row) => row.id);
      await tx.insert(assessment).values({ id: 'from-pool-a', catalogVersion: CATALOG });
    });
    // Long enough for pool A to have started, had the lock let it.
    await sleep(150);
    expect(steps).toEqual(['b holds the lock']);
    release();
    await Promise.all([one, two]);

    expect(steps).toEqual(['b holds the lock', 'b commits', 'a starts']);
    expect(seen).toEqual(['from-pool-b']);
    expect(await ids(h)).toEqual(['from-pool-a', 'from-pool-b']);
  });

  it('a lock wait times out', async () => {
    const h = await harness();
    const other = secondPool(h);
    // Another session holds the write lock, as a writer in another process would.
    const holder = await other.sql.reserve();
    try {
      await holder`select pg_advisory_lock(${WRITE_LOCK_KEY})`;
      const fn = vi.fn(async (tx: Parameters<Parameters<typeof writeTx>[1]>[0]) => {
        await tx.insert(assessment).values({ id: 'never', catalogVersion: CATALOG });
      });
      const started = Date.now();
      const error: unknown = await writeTx(h.db, fn, { lockTimeoutMs: 200 }).catch(
        (caught: unknown) => caught,
      );
      const waited = Date.now() - started;
      expect(error).toBeInstanceOf(Error);
      expect(JSON.stringify(error, Object.getOwnPropertyNames(error)) + String(error)).toMatch(
        /55P03|lock timeout/,
      );
      expect(waited).toBeGreaterThanOrEqual(150);
      expect(waited).toBeLessThan(2000);
      expect(fn).not.toHaveBeenCalled();
      expect(await ids(h)).toEqual([]);
    } finally {
      await holder`select pg_advisory_unlock(${WRITE_LOCK_KEY})`;
      holder.release();
    }
    // With the lock free again, writes go through.
    await writeTx(h.db, async (tx) => {
      await tx.insert(assessment).values({ id: 'after', catalogVersion: CATALOG });
    });
    expect(await ids(h)).toEqual(['after']);
  });

  it('readTx is one read-only snapshot on Postgres', async () => {
    const h = await harness();
    const other = secondPool(h);
    await writeTx(h.db, async (tx) => {
      await tx.insert(assessment).values({ id: 'before', catalogVersion: CATALOG });
    });

    let firstDone: () => void = () => undefined;
    const afterFirstRead = new Promise<void>((resolve) => {
      firstDone = resolve;
    });
    let commitDone: () => void = () => undefined;
    const committed = new Promise<void>((resolve) => {
      commitDone = resolve;
    });
    const reading = readTx(h.db, async (tx) => {
      const firstRead = (await tx.select({ id: assessment.id }).from(assessment)).map(
        (row) => row.id,
      );
      firstDone();
      await committed;
      const secondRead = (await tx.select({ id: assessment.id }).from(assessment)).map(
        (row) => row.id,
      );
      return { firstRead, secondRead };
    });
    await afterFirstRead;
    // Another pool commits while the read is open.
    await writeTx(other.db, async (tx) => {
      await tx.insert(assessment).values({ id: 'mid-read', catalogVersion: CATALOG });
    });
    commitDone();
    const reads = await reading;
    expect(reads).toEqual({ firstRead: ['before'], secondRead: ['before'] });
    // Outside the snapshot the commit is there.
    expect(await ids(h)).toEqual(['before', 'mid-read']);
  });
});
