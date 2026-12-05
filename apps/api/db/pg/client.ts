import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { readDatabaseUrl, type SslMode } from '../../src/security/database-url';
import { rememberSecret } from '../../src/security/secret-values';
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
  /** The server's `statement_timeout` for each connection, in ms; 0 turns it off. */
  statementTimeoutMs?: number;
  /** The server's `idle_in_transaction_session_timeout` for each connection, in ms; 0 is off. */
  idleInTransactionTimeoutMs?: number;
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

/** The largest time limit the server takes, in ms (its int GUCs stop at INT_MAX). */
const MAX_LIMIT_MS = 2_147_483_647;

/** `value` as a server time limit in ms: 0 (off) or a positive integer, else a `RangeError`. */
function timeLimit(name: string, value: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > MAX_LIMIT_MS) {
    throw new RangeError(
      `${name} must be 0 (off) or a positive integer of ms up to ${String(MAX_LIMIT_MS)}`,
    );
  }
  // -0 is 0, and the server reads it as off either way.
  return value === 0 ? 0 : value;
}

/**
 * Opens a pool on the Postgres at `url`, its password remembered by the log guard
 * (`secret-values.ts`). It connects lazily, on the first query, and only where
 * the URL says (`pgConnectionOptions`); a URL with a parameter other than sslmode,
 * channel_binding or application_name throws before anything connects. Errors from postgres.js
 * name the host and port, never the password.
 *
 * Each connection starts with the server's `statement_timeout` (30 s by default) and
 * `idle_in_transaction_session_timeout` (60 s), sent as startup parameters, so one stuck
 * statement or forgotten transaction can't hold the write lock for ever: the server cancels the
 * statement (57014, the connection stays) or ends the connection (the pool opens another). 0
 * turns a limit off, sent as 0 so no role or database default applies either; any other value
 * that isn't a positive integer throws `RangeError` before anything connects.
 */
export function openPgDb(
  url: string,
  {
    max = 10,
    connectTimeoutSeconds = 10,
    statementTimeoutMs = 30_000,
    idleInTransactionTimeoutMs = 60_000,
  }: PgOpenOptions = {},
): PgHandle {
  const statementTimeout = timeLimit('statementTimeoutMs', statementTimeoutMs);
  const idleInTransactionTimeout = timeLimit(
    'idleInTransactionTimeoutMs',
    idleInTransactionTimeoutMs,
  );
  const options = pgConnectionOptions(url);
  // Before anything can fail and be logged: no log line ever holds the pool's password.
  rememberSecret(options.pass);
  const sql = postgres({
    ...options,
    max,
    connect_timeout: connectTimeoutSeconds,
    idle_timeout: 20,
    onnotice: () => undefined,
    connection: {
      ...options.connection,
      statement_timeout: statementTimeout,
      idle_in_transaction_session_timeout: idleInTransactionTimeout,
    },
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
