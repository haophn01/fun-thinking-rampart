import postgres from 'postgres';
import { describe } from 'vitest';

/** What the Postgres global setup throws in CI when there is no database to test against. */
export const PG_REQUIRED_IN_CI = 'TEST_DATABASE_URL is not set; CI must run the Postgres tests';

/** The lowest `server_version_num` the Postgres code supports (17.0). */
export const MIN_SERVER_VERSION_NUM = 170000;

/** The admin URL of the Postgres the tests use, or null when it is unset or empty. */
export function pgTestUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  const url = env.TEST_DATABASE_URL;
  return url === undefined || url === '' ? null : url;
}

/** `describe` when `env` names a test database, otherwise `describe.skip`. */
export function describePgFor(env: NodeJS.ProcessEnv): ReturnType<typeof describe.skipIf> {
  return describe.skipIf(pgTestUrl(env) === null);
}

/** `describe` for suites that need Postgres: they skip when TEST_DATABASE_URL is unset. */
export const describePg = describePgFor(process.env);

/**
 * The test database URL, or null to skip the Postgres tests. CI (`CI=true`) must run them, so
 * there a missing URL throws instead.
 */
export function checkPgTestEnv(env: NodeJS.ProcessEnv = process.env): string | null {
  const url = pgTestUrl(env);
  if (url === null && env.CI === 'true') throw new Error(PG_REQUIRED_IN_CI);
  return url;
}

/** `text` with the URL's password (raw and decoded) replaced, so no message can leak it. */
export function redactPassword(text: string, url: string): string {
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

/** host:port/database of a URL, never its credentials. */
export function describeUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.hostname}:${parsed.port || '5432'}${parsed.pathname}`;
  } catch {
    return 'an unparsable URL';
  }
}

interface ServerFacts {
  version_num: number;
  version: string;
  rolsuper: boolean;
  rolcreatedb: boolean;
}

/**
 * Throws, naming the problem, unless `url` reaches Postgres 17 or newer as a role that can create
 * databases. No message contains the URL's password.
 */
export async function checkPgServer(url: string): Promise<void> {
  let facts: ServerFacts | undefined;
  try {
    const sql = postgres(url, { max: 1, connect_timeout: 10, onnotice: () => undefined });
    try {
      [facts] = await sql<ServerFacts[]>`
        select current_setting('server_version_num')::int as version_num,
          current_setting('server_version') as version, r.rolsuper, r.rolcreatedb
        from pg_roles r where r.rolname = current_user`;
    } finally {
      await sql.end({ timeout: 5 });
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    // No cause: it could carry the URL's password; the message carries the redacted reason.
    // eslint-disable-next-line preserve-caught-error
    throw new Error(
      `cannot connect to TEST_DATABASE_URL (${describeUrl(url)}): ${redactPassword(reason, url)}`,
    );
  }
  if (facts === undefined) throw new Error('TEST_DATABASE_URL: the current role was not found');
  if (facts.version_num < MIN_SERVER_VERSION_NUM) {
    throw new Error(`Postgres 17 or newer needed, found ${facts.version}`);
  }
  if (!facts.rolsuper && !facts.rolcreatedb) {
    throw new Error(
      'the TEST_DATABASE_URL role needs SUPERUSER or CREATEDB to make test databases',
    );
  }
}
