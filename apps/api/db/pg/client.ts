import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as pgSchema from './schema';

export type PgAppDb = PostgresJsDatabase<typeof pgSchema>;

export interface PgHandle {
  /** The postgres.js pool, for raw SQL and transactions drizzle doesn't cover. */
  sql: postgres.Sql;
  db: PgAppDb;
  /** Ends the pool, waiting for running queries. A second call is a no-op. */
  close(): Promise<void>;
}

export interface PgOpenOptions {
  /** Pool size. */
  max?: number;
  /** How long a connection attempt may take before the query fails. */
  connectTimeoutSeconds?: number;
}

/**
 * Opens a pool on the Postgres at `url`. It connects lazily, on the first query. TLS comes only
 * from the URL's `sslmode`. Errors from postgres.js name the host and port, never the password.
 */
export function openPgDb(
  url: string,
  { max = 10, connectTimeoutSeconds = 10 }: PgOpenOptions = {},
): PgHandle {
  const sql = postgres(url, {
    max,
    connect_timeout: connectTimeoutSeconds,
    idle_timeout: 20,
    onnotice: () => undefined,
    connection: { application_name: 'rampart' },
  });
  let closing: Promise<void> | undefined;
  return {
    sql,
    db: drizzle(sql, { schema: pgSchema }),
    close: () => {
      closing ??= sql.end({ timeout: 5 });
      return closing;
    },
  };
}
