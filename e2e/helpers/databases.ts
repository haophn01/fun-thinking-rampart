// The e2e servers' own Postgres databases, on the server at TEST_DATABASE_URL. Names follow the
// api tests' scratch naming (`apps/api/src/testing/pg/scratch.ts`), so H1's 6 h cleanup drops a
// run's leftovers. That module can't be imported here: it reaches `vitest` through `env.ts`, and
// Playwright refuses to load vitest. The pool comes from the api's own `openPgDb`.
import { randomBytes } from 'node:crypto';
import { openPgDb } from '../../apps/api/db/pg/client.ts';

/** What `pnpm e2e` says when there is no Postgres to give the servers. */
export const E2E_DATABASE_URL_REQUIRED =
  'TEST_DATABASE_URL is not set: pnpm e2e gives every server its own Postgres database (see the Smoke recipe)';

/** What the TLS probe says when the server at TEST_DATABASE_URL doesn't speak TLS. */
export const E2E_NEEDS_TLS =
  'pnpm e2e needs a Postgres with TLS at TEST_DATABASE_URL (the hosted check uses sslmode=require)';

/** Every e2e server and whether its URL demands TLS: only the hosted one, as hosted mode must. */
export const E2E_SERVERS = {
  web: { tls: false },
  auth: { tls: false },
  look: { tls: false },
  hosted: { tls: true },
} as const satisfies Record<string, { tls: boolean }>;

export type E2eServer = keyof typeof E2E_SERVERS;

/** The env key the global setup records a server's database URL under. */
export function e2eDatabaseEnvKey(server: string): string {
  return `E2E_DATABASE_URL_${server.toUpperCase()}`;
}

const SERVER_NAME = /^[a-z0-9]{1,13}$/;

/** A database this helper names: `rampart_t_<epoch>_<8 hex>_s_e2e<name>`. */
export const E2E_DATABASE_NAME = /^rampart_t_\d+_[0-9a-f]{8}_s_e2e[a-z0-9]{1,13}$/;

/** TEST_DATABASE_URL, or a throw naming it when it is unset or empty. */
export function requireE2eDatabaseUrl(env: NodeJS.ProcessEnv): string {
  const url = env.TEST_DATABASE_URL;
  if (url === undefined || url === '') throw new Error(E2E_DATABASE_URL_REQUIRED);
  return url;
}

/** `url` with exactly one `sslmode=require`, whatever sslmode it had; the rest is kept. */
export function withSslmodeRequire(url: string): string {
  const parsed = new URL(url);
  parsed.searchParams.delete('sslmode');
  parsed.searchParams.append('sslmode', 'require');
  return parsed.toString();
}

export interface E2eDatabaseOptions {
  /** The server's admin URL; TEST_DATABASE_URL by default. */
  adminUrl?: string;
  /** Give the URL `sslmode=require`, replacing any other sslmode. */
  tls?: boolean;
  now?: Date;
}

/**
 * The name and URL of a new e2e database for `name` (1 to 13 of `[a-z0-9]`). Pure: it makes
 * nothing; `createE2eDatabases` does. The URL is the admin URL with only its path changed (and,
 * with `tls`, its sslmode).
 */
export function e2eDatabase(
  name: string,
  { adminUrl, tls = false, now = new Date() }: E2eDatabaseOptions = {},
): { name: string; url: string } {
  if (!SERVER_NAME.test(name)) throw new Error('e2e database name must match [a-z0-9]{1,13}');
  const epoch = String(Math.floor(now.getTime() / 1000));
  const database = `rampart_t_${epoch}_${randomBytes(4).toString('hex')}_s_e2e${name}`;
  const parsed = new URL(adminUrl ?? requireE2eDatabaseUrl(process.env));
  parsed.pathname = `/${database}`;
  const url = parsed.toString();
  return { name: database, url: tls ? withSslmodeRequire(url) : url };
}

/** The database URL the global setup recorded for `server`, or a throw saying it didn't run. */
export function e2eDatabaseUrl(server: string, env: NodeJS.ProcessEnv = process.env): string {
  const key = e2eDatabaseEnvKey(server);
  const url = env[key];
  if (url === undefined || url === '') {
    throw new Error(`${key} is not set: the e2e global setup (e2e/global-setup.ts) makes it`);
  }
  return url;
}

/**
 * What the hosted e2e server adds to its env: its database over TLS, and S3 placeholders, which
 * hosted mode with a DATABASE_URL requires. Until object-storage the app reads no S3_ setting and
 * nothing contacts the endpoint (`.invalid` never resolves); object-storage swaps in RustFS.
 */
export function hostedEnv(databaseUrl: string) {
  return {
    DATABASE_URL: withSslmodeRequire(databaseUrl),
    S3_ENDPOINT: 'https://s3.rampart-e2e.invalid',
    S3_BUCKET: 'rampart',
    S3_ACCESS_KEY_ID: 'e2e-placeholder',
    S3_SECRET_ACCESS_KEY: 'e2e-placeholder-secret', // gitleaks:allow
  };
}

/** `text` with the URL's password (raw and decoded) replaced, so no message can leak it. */
function redact(text: string, url: string): string {
  let password: string;
  try {
    password = new URL(url).password;
  } catch {
    return text;
  }
  if (password === '') return text;
  let decoded = password;
  try {
    decoded = decodeURIComponent(password);
  } catch {
    // A malformed escape: only the raw form can appear.
  }
  return text.split(password).join('***').split(decoded).join('***');
}

/** Runs `work` on a one-connection pool at `url`; errors carry no password. */
async function withSql<T>(
  url: string,
  work: (sql: ReturnType<typeof openPgDb>['sql']) => Promise<T>,
): Promise<T> {
  const handle = openPgDb(url, { max: 1 });
  try {
    return await work(handle.sql);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    // No cause: it could carry the URL's password; the message carries the redacted reason.
    // eslint-disable-next-line preserve-caught-error
    throw new Error(redact(reason, url));
  } finally {
    await handle.close();
  }
}

/**
 * Resolves when `url` (forced to `sslmode=require`) connects and the session is encrypted;
 * otherwise rejects with `E2E_NEEDS_TLS` and the redacted reason.
 */
export async function probeTls(url: string): Promise<void> {
  const tlsUrl = withSslmodeRequire(url);
  let encrypted: boolean;
  try {
    encrypted = await withSql(tlsUrl, async (sql) => {
      const [row] = await sql<{ ssl: boolean }[]>`
        select ssl from pg_stat_ssl where pid = pg_backend_pid()`;
      return row?.ssl === true;
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    // eslint-disable-next-line preserve-caught-error
    throw new Error(`${E2E_NEEDS_TLS}: ${redact(reason, url)}`);
  }
  if (!encrypted) throw new Error(`${E2E_NEEDS_TLS}: the session is not encrypted`);
}

function checkedName(name: string): string {
  // Interpolated into SQL below: only names this helper makes get that far.
  if (!E2E_DATABASE_NAME.test(name)) throw new Error('not an e2e database name');
  return name;
}

/** Creates the named databases on the admin URL's server, in order. */
export async function createE2eDatabases(adminUrl: string, names: readonly string[]) {
  await withSql(adminUrl, async (sql) => {
    for (const name of names) await sql.unsafe(`CREATE DATABASE "${checkedName(name)}"`);
  });
}

/** Drops the named databases (those that exist), closing their connections first. */
export async function dropE2eDatabases(adminUrl: string, names: readonly string[]) {
  if (names.length === 0) return;
  await withSql(adminUrl, async (sql) => {
    for (const name of names) {
      await sql.unsafe(`DROP DATABASE IF EXISTS "${checkedName(name)}" WITH (FORCE)`);
    }
  });
}
