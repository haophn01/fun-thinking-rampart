import { createHash } from 'node:crypto';
import { asc, count, desc, eq, gt, isNotNull, isNull } from 'drizzle-orm';
import { first, readTx, writeTx, type AppDb, type Queryable } from '../db';
import { auditEvent } from '../db/tables';
import type { AuditVerifyResponse } from '../contract';

/** One stored audit row, as its columns hold it. */
export type AuditRow = typeof auditEvent.$inferSelect;

/** What the hash covers: every stored column except `id` and the hash itself. */
export type HashedAuditFields = Omit<AuditRow, 'id' | 'hash'>;

const SHA256_HEX = /^[0-9a-f]{64}$/;

/** Rows read per query when walking the whole log. */
const BATCH = 500;

/**
 * The event's hash in the chain: lowercase SHA-256 hex of the UTF-8 JSON of the stored column
 * values in a fixed order, after a version tag. `before` and `after` are the stored JSON text,
 * never re-parsed. `id` is left out: the hash is set before the row has one, and the `prev_hash`
 * links keep the order.
 */
export function auditHash(row: HashedAuditFields): string {
  const form = JSON.stringify([
    'rampart-audit-v1',
    row.prevHash,
    row.at,
    row.actorUserId,
    row.assessmentId,
    row.action,
    row.entityType,
    row.entityId,
    row.before,
    row.after,
    row.requestId,
  ]);
  return createHash('sha256').update(form, 'utf8').digest('hex');
}

/** The hash of the newest event that has one, or null when none has: what the next event links to. */
export async function latestAuditHash(db: Pick<Queryable, 'select'>): Promise<string | null> {
  const row = first(
    await db
      .select({ hash: auditEvent.hash })
      .from(auditEvent)
      .where(isNotNull(auditEvent.hash))
      .orderBy(desc(auditEvent.id))
      .limit(1),
  );
  return row?.hash ?? null;
}

export interface ChainResult {
  /** Events this run filled. */
  chained: number;
  /** Events with no hash left after this run. */
  unchained: number;
}

async function unhashedCount(db: Pick<Queryable, 'select'>): Promise<number> {
  const row = first(
    await db.select({ n: count() }).from(auditEvent).where(isNull(auditEvent.hash)),
  );
  return row?.n ?? 0;
}

/**
 * The one-time backfill of events written before the chain existed. In one `writeTx`, and only
 * while no event has a hash: walks every row in id order and fills its `prev_hash` and `hash`
 * with one UPDATE each, changing nothing else (migration 0006's trigger allows exactly that,
 * once). After the chain has started it fills nothing and reports the rows with no hash, so a row
 * slipped in later by raw SQL is never blessed into the chain. A failure rolls back every fill.
 */
export async function chainAuditLog(db: AppDb): Promise<ChainResult> {
  // The write lock is taken up front, so another connection can't append mid-walk.
  return writeTx(db, async (tx) => {
    const started = first(
      await tx
        .select({ id: auditEvent.id })
        .from(auditEvent)
        .where(isNotNull(auditEvent.hash))
        .limit(1),
    );
    if (started !== undefined) return { chained: 0, unchained: await unhashedCount(tx) };

    let chained = 0;
    let prevHash: string | null = null;
    let last = 0;
    for (;;) {
      const batch = await tx
        .select()
        .from(auditEvent)
        .where(gt(auditEvent.id, last))
        .orderBy(asc(auditEvent.id))
        .limit(BATCH);
      for (const row of batch) {
        const hash = auditHash({ ...row, prevHash });
        await tx.update(auditEvent).set({ prevHash, hash }).where(eq(auditEvent.id, row.id));
        prevHash = hash;
        chained += 1;
      }
      const end = batch.at(-1);
      if (end === undefined || batch.length < BATCH) break;
      last = end.id;
    }
    return { chained, unchained: 0 };
  });
}

/**
 * Walks every event in id order and stops at the first broken one: no hash (`unchained`), a
 * `prev_hash` that isn't the previous event's hash (`prev_mismatch`: an earlier event was changed
 * or removed), or a hash that doesn't match the row (`hash_mismatch`: it was changed). One
 * `readTx`, so the walk sees one snapshot. It can't detect removal of the newest events: the
 * head isn't anchored outside the DB, so `headHash` is returned for the user to record.
 */
export async function verifyAuditChain(db: AppDb, now: Date): Promise<AuditVerifyResponse> {
  return readTx(db, async (tx) => {
    const total = first(await tx.select({ n: count() }).from(auditEvent))?.n ?? 0;
    const head = first(
      await tx
        .select({ hash: auditEvent.hash })
        .from(auditEvent)
        .orderBy(desc(auditEvent.id))
        .limit(1),
    );

    let checked = 0;
    let expected: string | null = null;
    let firstBroken: AuditVerifyResponse['firstBroken'] = null;
    let last = 0;
    walk: for (;;) {
      const batch = await tx
        .select()
        .from(auditEvent)
        .where(gt(auditEvent.id, last))
        .orderBy(asc(auditEvent.id))
        .limit(BATCH);
      for (const row of batch) {
        const problem =
          row.hash === null
            ? 'unchained'
            : row.prevHash !== expected
              ? 'prev_mismatch'
              : row.hash !== auditHash(row)
                ? 'hash_mismatch'
                : null;
        if (problem !== null) {
          firstBroken = { id: row.id, at: row.at, action: row.action, problem };
          break walk;
        }
        checked += 1;
        expected = row.hash;
      }
      const end = batch.at(-1);
      if (end === undefined || batch.length < BATCH) break;
      last = end.id;
    }

    return {
      ok: firstBroken === null,
      checked,
      total,
      // A tampered head that isn't a SHA-256 at all is already broken; show no hash for it.
      headHash: head?.hash != null && SHA256_HEX.test(head.hash) ? head.hash : null,
      firstBroken,
      verifiedAt: now.toISOString(),
    };
  });
}
