import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { DrizzleQueryError } from 'drizzle-orm/errors';
import { afterEach, expect, it } from 'vitest';
import { expectNoSecrets } from '../../src/testing/redaction';
import { describeError, isLockTimeout, Scrubber } from './errors';
import { inspectSource } from './source';
import { buildSqliteFixture } from './testing/fixture';
import { suiteTempDir } from '../../src/testing/temp-dir';

const tempDir = suiteTempDir();

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function scratch(): string {
  const dir = tempDir('errors-test');
  dirs.push(dir);
  return dir;
}

// nosemgrep: generic.secrets.security.detected-generic-secret.detected-generic-secret — a made-up password for the scrub test
const PASSWORD = 'p@ss/w:rd-for-tests'; // gitleaks:allow
const URL = `postgres://tool:${encodeURIComponent(PASSWORD)}@db.example.com:5432/rampart`;
// nosemgrep: generic.secrets.security.detected-generic-secret.detected-generic-secret — a made-up S3 secret for the scrub test
const S3_SECRET = 'made-up-s3-secret-for-tests'; // gitleaks:allow

/** An error as postgres.js makes one: a name, a SQLSTATE code and the server's message. */
function postgresError(code: string, message: string): Error {
  const error = new Error(message);
  error.name = 'PostgresError';
  return Object.assign(error, { code });
}

it('an unexpected error shows its name, code and message, never a query or its parameters', () => {
  const scrubber = new Scrubber(URL, [S3_SECRET]);
  const sealed = 'v1.sealed-secret-in-a-parameter'; // gitleaks:allow
  const query = new DrizzleQueryError(
    'insert into "user" ("password_hash", "mfa_secret_enc") values ($1, $2)',
    ['$argon2id$a-hash-in-a-parameter', sealed], // gitleaks:allow
    postgresError('23505', 'duplicate key value violates unique constraint "user_email_unique"'),
  );
  const shown = describeError(query, scrubber);
  expect(shown).toBe(
    'PostgresError 23505: duplicate key value violates unique constraint "user_email_unique"',
  );
  // Drizzle's own message would have carried both parameters and the query.
  expect(query.message).toContain(sealed);
  expectNoSecrets([shown], [sealed, '$argon2id$a-hash-in-a-parameter', 'password_hash']);

  // With no server error inside, nothing of it is shown.
  expect(describeError(new DrizzleQueryError('select $1', [sealed]), scrubber)).toBe(
    'DrizzleQueryError: a database query failed',
  );
  expect(describeError('a thrown string', scrubber)).toBe('an unknown error');
});

it('every secret the run knows is masked in an error message', async () => {
  const install = await buildSqliteFixture(join(scratch(), 'install'));
  const source = inspectSource({
    sqlitePath: install.sqlitePath,
    filesPath: install.filesPath,
    workDir: scratch(),
  });
  const scrubber = new Scrubber(URL, [S3_SECRET]);
  try {
    scrubber.addSource(source.db);
  } finally {
    source.close();
  }
  const key = Buffer.from(install.keyHex, 'hex');
  scrubber.addKey(key);
  // What the install stores, read from a byte copy of its own.
  const look = join(scratch(), 'look.sqlite');
  writeFileSync(look, readFileSync(install.sqlitePath));
  const sqlite = new Database(look);
  let stored: string[];
  try {
    stored = [
      'select password_hash from user',
      'select mfa_secret_enc from user',
      'select password_hash from password_history',
      'select code_hash from mfa_recovery_code',
      'select id from session',
      'select csrf_token from session',
    ].flatMap((query) => sqlite.prepare(query).pluck().all() as string[]);
  } finally {
    sqlite.close();
  }
  expect(stored.length).toBeGreaterThan(15);
  stored.push(install.keyHex, install.keyHex.toUpperCase(), key.toString('base64'));
  const leaky = new Error(
    [PASSWORD, encodeURIComponent(PASSWORD), S3_SECRET, ...stored].join(' | '),
  );
  const shown = describeError(leaky, scrubber);
  expect(shown.startsWith('Error: ***')).toBe(true);
  expectNoSecrets([shown], [PASSWORD, encodeURIComponent(PASSWORD), S3_SECRET, ...stored]);
  expect(shown.length).toBeLessThanOrEqual(500);
});

it('a lock timeout is found anywhere in the cause chain', () => {
  const timeout = postgresError('55P03', 'canceling statement due to lock timeout');
  expect(isLockTimeout(timeout)).toBe(true);
  expect(isLockTimeout(new DrizzleQueryError('select 1', [], timeout))).toBe(true);
  expect(isLockTimeout(new Error('outer', { cause: new Error('inner', { cause: timeout }) }))).toBe(
    true,
  );
  expect(isLockTimeout(postgresError('23505', 'duplicate key'))).toBe(false);
  expect(isLockTimeout('55P03')).toBe(false);
});
