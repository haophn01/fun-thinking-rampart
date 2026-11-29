import type { FastifyBaseLogger } from 'fastify';
import { migrateDatabase, type AppDb } from '../db';
import { chainAuditLog } from './chain';

/** The database `prepareDatabase` brings up to date. */
export interface PreparedDatabase {
  /** Its URL: migrations run on a connection of their own, under the migration lock. */
  url: string;
  /** A pool on it, for the backfill. */
  db: AppDb;
  /** Where the migrations are, for a bundled caller (the built server). */
  migrationsFolder?: string;
}

/**
 * Brings the database up to date before anything uses it: applies pending migrations, then the
 * one-time hash backfill of audit events written before the chain existed. Logs info
 * `{ chained }` when it filled any, and warns `{ unchained }` when events without a hash remain
 * after the chain started (Verify names the first). Throws on any failure; callers log it as
 * fatal and exit 1.
 */
export async function prepareDatabase(
  { url, db, migrationsFolder }: PreparedDatabase,
  log: Pick<FastifyBaseLogger, 'info' | 'warn'>,
): Promise<void> {
  await migrateDatabase(url, migrationsFolder === undefined ? {} : { migrationsFolder });
  const { chained, unchained } = await chainAuditLog(db);
  if (chained > 0) log.info({ chained }, 'audit events chained');
  if (unchained > 0) {
    log.warn({ unchained }, 'audit events without a hash; Verify names the first');
  }
}
