import { randomBytes } from 'node:crypto';
import postgres from 'postgres';
import { redactPassword } from '../../security/database-url';

/** A scratch database: empty (not migrated), dropped by `drop()`. */
export interface ScratchDatabase {
  name: string;
  /** The admin URL with only its path changed to this database. */
  url: string;
  /** `DROP DATABASE … WITH (FORCE)`; a second call is a no-op. */
  drop(): Promise<void>;
}

const LABEL = /^[a-z0-9]{1,16}$/;

/** `rampart_t_<epochSeconds>_<8 hex>`, the prefix every test database name starts with. */
export function testDatabasePrefix(now = new Date()): string {
  return `rampart_t_${String(Math.floor(now.getTime() / 1000))}_${randomBytes(4).toString('hex')}`;
}

/** `rampart_t_<epochSeconds>_<8 hex>_s_<label>`. */
export function scratchDatabaseName(label: string, now = new Date()): string {
  if (!LABEL.test(label)) throw new Error('scratch database label must match [a-z0-9]{1,16}');
  return `${testDatabasePrefix(now)}_s_${label}`;
}

/** `url` with its path set to `/<name>`; credentials, host and query are kept as written. */
export function withDatabase(url: string, name: string): string {
  const parsed = new URL(url);
  parsed.pathname = `/${name}`;
  return parsed.toString();
}

async function adminRun(adminUrl: string, statement: string): Promise<void> {
  const sql = postgres(adminUrl, { max: 1, connect_timeout: 10, onnotice: () => undefined });
  try {
    await sql.unsafe(statement);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    // No cause: it could carry the URL's password; the message carries the redacted reason.
    // eslint-disable-next-line preserve-caught-error
    throw new Error(redactPassword(reason, adminUrl));
  } finally {
    await sql.end({ timeout: 5 });
  }
}

/** Creates an empty database named for `label` (`[a-z0-9]{1,16}`) on the server of `adminUrl`. */
export async function createScratchDatabase(
  adminUrl: string,
  label: string,
): Promise<ScratchDatabase> {
  const name = scratchDatabaseName(label);
  const url = withDatabase(adminUrl, name);
  // The name is built from the checked label and hex, so it needs no escaping beyond the quotes.
  await adminRun(adminUrl, `CREATE DATABASE "${name}"`);
  let dropping: Promise<void> | undefined;
  return {
    name,
    url,
    drop: () => {
      dropping ??= adminRun(adminUrl, `DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      return dropping;
    },
  };
}
