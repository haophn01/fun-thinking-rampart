import { AsyncLocalStorage } from 'node:async_hooks';
import { sql } from 'drizzle-orm';
import type Database from 'better-sqlite3';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { runMigrations } from '../../db/client';
import type * as schema from '../../db/schema';

/**
 * The engine seam: the only `src/` module that names a database engine. Waves 1-2 of pg-port run
 * it on SQLite (better-sqlite3); X1 swaps its insides for Postgres and every caller stays as is.
 */

/** The app's database. */
export type AppDb = BetterSQLite3Database<typeof schema>;

/** What `writeTx` and `readTx` hand their callback. On SQLite the transaction is the connection. */
export type AppTx = AppDb;

/** What a function takes when it may run in or out of a transaction. */
export type Queryable = AppDb;

/**
 * The advisory lock every write transaction takes on Postgres ("RAMW"), so writes run one at a
 * time across pools and processes as they did on SQLite. Not the migration lock's key.
 */
export const WRITE_LOCK_KEY = 0x52414d57;

export interface WriteTxOptions {
  /** How long a write waits for the write lock before it fails (Postgres only). */
  lockTimeoutMs?: number;
}

type TxKind = 'write' | 'read';

/** Which transaction, if any, the current async call chain runs inside. */
const current = new AsyncLocalStorage<TxKind>();

/** Each database's queue: the promise the next transaction waits on. */
const queues = new WeakMap<object, Promise<void>>();

/** Runs `fn` once every transaction queued before it on `db` has finished. */
async function queued<T>(db: AppDb, fn: () => Promise<T>): Promise<T> {
  const before = queues.get(db) ?? Promise.resolve();
  let release: () => void = () => undefined;
  const done = new Promise<void>((resolve) => {
    release = resolve;
  });
  queues.set(
    db,
    before.then(() => done),
  );
  await before;
  try {
    return await fn();
  } finally {
    release();
  }
}

function refuseNesting(): void {
  if (current.getStore() !== undefined) throw new Error('already in a transaction');
}

/** Runs one statement of transaction control on the connection. */
function control(db: AppDb, statement: string): void {
  db.run(sql.raw(statement));
}

/** The raw connection under the drizzle database. */
function connection(db: AppDb): Database.Database {
  return (db as AppDb & { $client: Database.Database }).$client;
}

/** Rolls back if a transaction is still open (SQLite ends one itself on some errors). */
function rollback(db: AppDb): void {
  if (connection(db).inTransaction) control(db, 'ROLLBACK');
}

/**
 * The single writer: every app write runs inside one. `fn`'s writes commit together when it
 * resolves, and all roll back when it rejects (an `AppError` included), with the same error
 * rethrown. Writers on one database run one after the other, so each one's first read sees the
 * commit of the one before. A refusal that must keep its own writes (a failure count, an audit
 * event) returns an outcome, and the caller throws after the commit.
 *
 * Starting a transaction inside one rejects with `already in a transaction` before `fn` runs.
 * SQLite: a per-database queue, then `BEGIN IMMEDIATE` ... `COMMIT`. `lockTimeoutMs` is for
 * Postgres's advisory lock and does nothing here.
 */
export async function writeTx<T>(
  db: AppDb,
  fn: (tx: AppTx) => Promise<T>,
  options: WriteTxOptions = {},
): Promise<T> {
  refuseNesting();
  const { lockTimeoutMs = 10_000 } = options;
  if (!(lockTimeoutMs > 0)) throw new RangeError('lockTimeoutMs must be positive');
  return queued(db, async () => {
    control(db, 'BEGIN IMMEDIATE');
    let value: T;
    try {
      value = await current.run('write', () => fn(db));
    } catch (error) {
      rollback(db);
      throw error;
    }
    control(db, 'COMMIT');
    return value;
  });
}

/**
 * One read snapshot: `fn`'s reads see the database as of one moment, and any write inside it
 * rejects and stores nothing. It queues with the writers, and doesn't nest either.
 * SQLite: `BEGIN`, with `PRAGMA query_only` on until it ends.
 */
export async function readTx<T>(db: AppDb, fn: (tx: AppTx) => Promise<T>): Promise<T> {
  refuseNesting();
  return queued(db, async () => {
    control(db, 'BEGIN');
    connection(db).pragma('query_only = ON');
    try {
      return await current.run('read', () => fn(db));
    } finally {
      connection(db).pragma('query_only = OFF');
      rollback(db);
    }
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
export function ping(db: AppDb): Promise<void> {
  return Promise.resolve().then(() => {
    db.all(sql`select 1`);
  });
}

/** Brings the database's schema up to date. Reruns are no-ops. */
export function migrateDatabase(db: AppDb): Promise<void> {
  runMigrations(db);
  return Promise.resolve();
}
