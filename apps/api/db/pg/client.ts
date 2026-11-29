import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { readDatabaseUrl, type SslMode } from '../../src/security/database-url';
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

type PgOptions = postgres.Options<Record<string, never>>;

/** Thrown before any connection for a URL that `loadConfig` would refuse; never holds the URL. */
export class DatabaseUrlError extends Error {
  constructor(problem: string) {
    super(`the database URL ${problem}`);
    this.name = 'DatabaseUrlError';
  }
}

/**
 * What postgres.js 4.1.1 makes of each sslmode in a URL, given as its option instead, so every
 * mode behaves as it always has: none and disable are plain; allow and prefer ask, and stay plain
 * only when the server says no; require encrypts without checking the certificate; verify-ca
 * checks the certificate and the host name, exactly as postgres.js has always run verify-full.
 */
const POSTGRES_SSL = {
  none: false,
  disable: false,
  allow: 'allow',
  prefer: 'prefer',
  require: 'require',
  'verify-ca': 'verify-full',
  'verify-full': 'verify-full',
} as const satisfies Record<SslMode | 'none', PgOptions['ssl']>;

/**
 * The options postgres.js connects with for `url`, from the URL's own parts only: the host, the
 * port (5432 when it has none), the database, the user and password, TLS from its sslmode, its
 * channel_binding (prefer, postgres.js's default, when it has none) and `applicationName` unless
 * it names its own. Given as options, they leave postgres.js no URL query to read and no PG*
 * variable to fall back on: not PGHOST, PGPORT, PGDATABASE, PGUSER, PGSSLMODE, PGSSL,
 * PGSSLNEGOTIATION, PGCHANNELBINDING, PGAPPNAME or PGDEBUG. Only an empty password still falls
 * back, to PGPASSWORD and the password file, as libpq's does. Throws `DatabaseUrlError` for a URL
 * `loadConfig` refuses.
 */
export function pgConnectionOptions(url: string, applicationName = 'rampart'): PgOptions {
  const reading = readDatabaseUrl(url);
  if (reading.target === null) throw new DatabaseUrlError(reading.problem);
  const { target } = reading;
  return {
    host: [target.host],
    port: [target.port],
    database: target.database,
    user: target.user,
    pass: target.password,
    ssl: POSTGRES_SSL[target.sslmode ?? 'none'],
    sslnegotiation: null,
    channel_binding: target.channelBinding ?? 'prefer',
    // Never on: it would put a failed query's text and parameters on its error, for any log.
    debug: false,
    connection: { application_name: target.applicationName ?? applicationName },
  };
}

/**
 * Opens a pool on the Postgres at `url`. It connects lazily, on the first query, and only where
 * the URL says (`pgConnectionOptions`); a URL with a parameter other than sslmode,
 * channel_binding or application_name throws before anything connects. Errors from postgres.js
 * name the host and port, never the password.
 */
export function openPgDb(
  url: string,
  { max = 10, connectTimeoutSeconds = 10 }: PgOpenOptions = {},
): PgHandle {
  const sql = postgres({
    ...pgConnectionOptions(url),
    max,
    connect_timeout: connectTimeoutSeconds,
    idle_timeout: 20,
    onnotice: () => undefined,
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
