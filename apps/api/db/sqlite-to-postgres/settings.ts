import { databaseUsesTls, type Config } from '../../src/config';
import { readDatabaseUrl } from '../../src/security/database-url';

// Rule 7, in transit: the tool carries every password hash and sealed secret, so a database or a
// bucket on another computer is only reached encrypted. And both are required: the tool has no
// folder store or SQLite target. Each message names the setting, never any part of its value.

/** The names that mean this computer; an http URL's IPv6 host keeps its brackets. */
const LOOPBACK = new Set(['127.0.0.1', '::1', '[::1]', 'localhost']);

/** Why the settings can't be used for a run, or an empty list. */
export function settingsProblems(config: Pick<Config, 'databaseUrl' | 's3'>): string[] {
  const problems: string[] = [];
  if (config.databaseUrl === null) {
    problems.push(
      'DATABASE_URL is not set: give the empty Postgres to copy into (postgres://user:password@host:port/database)',
    );
  } else {
    // The host openPgDb connects to, read by the rule loadConfig checked the URL with, so a query
    // that could send postgres.js elsewhere never gets this far.
    const database = readDatabaseUrl(config.databaseUrl);
    if (database.target === null) {
      problems.push(`DATABASE_URL ${database.problem}`);
    } else if (
      !LOOPBACK.has(database.target.host.toLowerCase()) &&
      !databaseUsesTls(config.databaseUrl)
    ) {
      problems.push(
        'DATABASE_URL names another computer, so it needs sslmode=require, verify-ca or verify-full',
      );
    }
  }
  if (config.s3 === null) {
    problems.push(
      'the S3_ settings are not set: give the bucket for the files (S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY, S3_REGION)',
    );
  } else {
    const endpoint = new URL(config.s3.endpoint);
    if (!LOOPBACK.has(endpoint.hostname.toLowerCase()) && endpoint.protocol !== 'https:') {
      problems.push('S3_ENDPOINT names another computer, so it needs https');
    }
  }
  return problems;
}
