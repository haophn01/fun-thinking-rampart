import type Database from 'better-sqlite3';
import { DrizzleQueryError } from 'drizzle-orm/errors';
import { redactPassword } from '../../src/security/database-url';

// Rule 7: no line, error or exception the tool prints holds a secret. An error the tool didn't
// expect is printed only as its name and message, and drizzle's query error never as itself:
// its message carries the query's parameters, which are stored values (hashes, sealed secrets).

/** Shorter values would match ordinary text by chance; none of the secrets below is that short. */
const MIN_SECRET_LENGTH = 6;

/** Longer messages are cut: a server message is a sentence, never a dump. */
const MAX_MESSAGE_LENGTH = 500;

/**
 * Masks every secret the run knows in text it prints about a failure: the `DATABASE_URL`
 * password (raw and decoded), `S3_SECRET_ACCESS_KEY`, the master key (hex and base64), and the
 * source's sealed secrets, password and recovery-code hashes and session tokens' digests.
 */
export class Scrubber {
  private readonly secrets = new Set<string>();

  constructor(
    private readonly databaseUrl: string,
    secrets: readonly string[] = [],
  ) {
    this.add(...secrets);
  }

  add(...values: readonly (string | null | undefined)[]): void {
    for (const value of values) {
      if (typeof value === 'string' && value.length >= MIN_SECRET_LENGTH) this.secrets.add(value);
    }
  }

  addKey(key: Buffer): void {
    const hex = key.toString('hex');
    this.add(hex, hex.toUpperCase(), key.toString('base64'), key.toString('base64url'));
  }

  /** The working copy's secrets: everything a stored row holds that no line may show. */
  addSource(copy: Database.Database): void {
    const column = (query: string) => copy.prepare(query).pluck().all() as (string | null)[];
    this.add(
      ...column('select password_hash from user'),
      ...column('select mfa_secret_enc from user'),
      ...column('select password_hash from password_history'),
      ...column('select code_hash from mfa_recovery_code'),
      ...column('select id from session'),
      ...column('select csrf_token from session'),
    );
  }

  scrub(text: string): string {
    let out = redactPassword(text, this.databaseUrl);
    for (const secret of this.secrets) out = out.split(secret).join('***');
    return out;
  }
}

/**
 * An unexpected error as one line: its name, any code it carries, and its message, scrubbed. A
 * drizzle query error is replaced by the server's error inside it.
 */
export function describeError(error: unknown, scrubber: Scrubber): string {
  let at: unknown = error;
  for (let depth = 0; at instanceof DrizzleQueryError; depth += 1) {
    // Its own message is the query and its parameters: never shown, even with nothing inside.
    if (at.cause === undefined || depth === 5) return 'DrizzleQueryError: a database query failed';
    at = at.cause;
  }
  if (!(at instanceof Error)) return 'an unknown error';
  const code = 'code' in at && typeof at.code === 'string' ? at.code : '';
  const named = code === '' || at.message.includes(code) ? at.name : `${at.name} ${code}`;
  return scrubber.scrub(`${named}: ${at.message}`).slice(0, MAX_MESSAGE_LENGTH);
}

/** Whether `error` or a cause of it is Postgres's lock timeout (SQLSTATE 55P03). */
export function isLockTimeout(error: unknown): boolean {
  let at: unknown = error;
  for (let depth = 0; depth < 5 && at instanceof Error; depth += 1) {
    if ('code' in at && at.code === '55P03') return true;
    at = at.cause;
  }
  return false;
}
