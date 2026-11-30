import { AsyncLocalStorage } from 'node:async_hooks';
import { sql, type ExtractTablesWithRelations } from 'drizzle-orm';
import type { PostgresJsQueryResultHKT } from 'drizzle-orm/postgres-js';
import type { PgTransaction } from 'drizzle-orm/pg-core';
import { openPgDb, type PgAppDb, type PgHandle, type PgOpenOptions } from '../../db/pg/client';
import { runPgMigrations, type PgMigrateOptions } from '../../db/pg/migrate';
import type * as schema from '../../db/pg/schema';

/**
 * The engine seam: the only `src/` module that names a database engine. Since pg-port X1 it runs
 * on Postgres (postgres.js); SQLite remains only as legacy code under `apps/api/db/`.
 */

/** The app's database: a drizzle database on a postgres.js pool. */
export type AppDb = PgAppDb;

/** What `writeTx` and `readTx` hand their callback: one Postgres transaction. */
export type AppTx = PgTransaction<
  PostgresJsQueryResultHKT,
  typeof schema,
  ExtractTablesWithRelations<typeof schema>
>;

/** What a function takes when it may run in or out of a transaction. */
export type Queryable = AppDb | AppTx;

export { openPgDb, type PgHandle, type PgOpenOptions };

/** A second name for a table in one query (a self-join, or two joins to `user`). */
export { alias } from 'drizzle-orm/pg-core';

/**
 * The advisory lock every write transaction takes ("RAMW"), so writes run one at a time across
 * pools and processes, as they did on SQLite. Not the migration lock's key.
 */
export const WRITE_LOCK_KEY = 0x52414d57;

export interface WriteTxOptions {
  /** How long a write waits for the write lock before it fails (55P03). */
  lockTimeoutMs?: number;
  /** How long a write waits in its pool's queue before it gives up (`WriteQueueTimeoutError`). */
  queueTimeoutMs?: number;
}

/** A writer that waited longer than its `queueTimeoutMs` in its pool's queue; it never ran. */
export class WriteQueueTimeoutError extends Error {
  constructor(queueTimeoutMs: number) {
    super(`the write waited over ${String(queueTimeoutMs)} ms in the queue and never ran`);
    this.name = 'WriteQueueTimeoutError';
  }
}

type TxKind = 'write' | 'read';

/** Which transaction, if any, the current async call chain runs inside. */
const current = new AsyncLocalStorage<TxKind>();

/** Each pool's queue of writers: the promise the next writer waits on. */
const queues = new WeakMap<object, Promise<void>>();

/** The longest a timer waits (2^31 - 1 ms); a longer one would fire at once. */
const MAX_TIMER_MS = 2_147_483_647;

/**
 * Runs `fn` once every writer queued before it on `db` has finished. Writers on one pool wait
 * here, in order, rather than each holding a pooled connection while it waits for the lock.
 * One that waits over `queueTimeoutMs` rejects with `WriteQueueTimeoutError` and never runs
 * `fn`; its place passes on only when the writer ahead of it finishes, so the ones behind it
 * still run one at a time and in order.
 */
async function queued<T>(db: AppDb, queueTimeoutMs: number, fn: () => Promise<T>): Promise<T> {
  const before = queues.get(db) ?? Promise.resolve();
  let release: () => void = () => undefined;
  const done = new Promise<void>((resolve) => {
    release = resolve;
  });
  // The next writer waits for this one's turn to come and go: `before`, then `done`.
  queues.set(
    db,
    before.then(() => done),
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  const gaveUp = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new WriteQueueTimeoutError(queueTimeoutMs));
    }, queueTimeoutMs);
  });
  try {
    await Promise.race([before, gaveUp]);
  } catch (error) {
    // Released now, the next writer still waits for `before` first.
    release();
    throw error;
  } finally {
    clearTimeout(timer);
  }
  try {
    return await fn();
  } finally {
    release();
  }
}

function refuseNesting(): void {
  if (current.getStore() !== undefined) throw new Error('already in a transaction');
}

/**
 * The single writer: every app write runs inside one. `fn`'s writes commit together when it
 * resolves, and all roll back when it rejects (an `AppError` included), with the same error
 * rethrown. Writers run one after the other, across pools and processes, so each one's first
 * read sees the commit of the one before (READ COMMITTED). A refusal that must keep its own
 * writes (a failure count, an audit event) returns an outcome, and the caller throws after the
 * commit.
 *
 * Starting a transaction inside one rejects with `already in a transaction` before `fn` runs.
 * Postgres: writers on one pool queue in order, and one that waits there over `queueTimeoutMs`
 * (30 s) rejects with `WriteQueueTimeoutError` before `fn` runs, writes nothing and never runs
 * later. Then `db.transaction` at READ COMMITTED, whose first statements are `SET LOCAL
 * lock_timeout` and `pg_advisory_xact_lock(WRITE_LOCK_KEY)`. A lock wait over `lockTimeoutMs`
 * (10 s) rejects (55P03) before `fn` runs, and writes nothing. Each limit must be a positive
 * integer, or the call rejects with `RangeError` before it queues.
 */
export async function writeTx<T>(
  db: AppDb,
  fn: (tx: AppTx) => Promise<T>,
  options: WriteTxOptions = {},
): Promise<T> {
  refuseNesting();
  const { lockTimeoutMs = 10_000, queueTimeoutMs = 30_000 } = options;
  if (!(lockTimeoutMs > 0) || !Number.isInteger(lockTimeoutMs)) {
    throw new RangeError('lockTimeoutMs must be a positive integer');
  }
  if (!(queueTimeoutMs > 0) || !Number.isInteger(queueTimeoutMs) || queueTimeoutMs > MAX_TIMER_MS) {
    throw new RangeError(
      `queueTimeoutMs must be a positive integer of ms up to ${String(MAX_TIMER_MS)}`,
    );
  }
  return queued(db, queueTimeoutMs, () =>
    db.transaction(
      async (tx) => {
        // A checked integer, so it can be spliced in: SET takes no bind parameters.
        await tx.execute(sql.raw(`set local lock_timeout = ${String(lockTimeoutMs)}`));
        await tx.execute(sql`select pg_advisory_xact_lock(${WRITE_LOCK_KEY})`);
        return current.run('write', () => fn(tx));
      },
      { isolationLevel: 'read committed' },
    ),
  );
}

/** The query builders that write. */
const WRITES = new Set<PropertyKey>(['insert', 'update', 'delete']);

/**
 * `tx` with its write builders refusing before anything is sent. A write Postgres refused would
 * abort the whole transaction (25P02 on every later read); refused here, the snapshot stays
 * usable, as SQLite's `query_only` left it. READ ONLY still refuses raw SQL that writes.
 */
function readOnly(tx: AppTx): AppTx {
  return new Proxy(tx, {
    get(target, property, receiver) {
      if (WRITES.has(property)) {
        return () => {
          throw new Error('readTx is read-only: no writes');
        };
      }
      return Reflect.get(target, property, receiver) as unknown;
    },
  });
}

/**
 * One read snapshot: `fn`'s reads see the database as of one moment, and any write inside it
 * rejects and stores nothing. It doesn't nest either. Postgres: a REPEATABLE READ, READ ONLY
 * transaction; it takes no lock, so it never waits for a writer.
 */
export async function readTx<T>(db: AppDb, fn: (tx: AppTx) => Promise<T>): Promise<T> {
  refuseNesting();
  return db.transaction((tx) => current.run('read', () => fn(readOnly(tx))), {
    isolationLevel: 'repeatable read',
    accessMode: 'read only',
  });
}

/** Whether the caller runs inside a `writeTx` (false inside a `readTx`). */
export function inWriteTx(): boolean {
  return current.getStore() === 'write';
}

/** The first row, or undefined: the engine-neutral `.get()`. */
export function first<T>(rows: readonly T[]): T | undefined {
  return rows[0];
}

/** Resolves when the database answers `select 1`; rejects when it can't. */
export async function ping(db: AppDb): Promise<void> {
  await db.execute(sql`select 1`);
}

/**
 * Brings the schema of the database at `url` up to date, under the migration lock, so starts
 * that race apply each migration once. Reruns are no-ops. A bundled caller (the built server)
 * passes `migrationsFolder`.
 */
export function migrateDatabase(url: string, options: PgMigrateOptions = {}): Promise<void> {
  return runPgMigrations(url, options);
}

/** SQLSTATE 22021: text the database can't store (Postgres text can't hold U+0000). */
const UNTRANSLATABLE_TEXT = '22021';

/**
 * Whether `error`, or any error in its `cause` chain, is the database refusing text it can't
 * store: a NUL byte in a value or a parameter.
 */
export function isUnstorableText(error: unknown): boolean {
  const seen = new Set<unknown>();
  let at: unknown = error;
  while (at instanceof Error && !seen.has(at)) {
    seen.add(at);
    if ((at as { code?: unknown }).code === UNTRANSLATABLE_TEXT) return true;
    at = at.cause;
  }
  return false;
}
