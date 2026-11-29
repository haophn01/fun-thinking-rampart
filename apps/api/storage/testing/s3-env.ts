import type { S3Config } from '../../src/config';

// The S3 tests' gate (pg-foundation C1's rule), shared by the store's suites, the CI services
// check and e2e. Plain TypeScript with no vitest import, so Playwright can load it too.

/** The five variables the S3 tests need, in the order a missing one is named. */
export const S3_TEST_VARS = [
  'TEST_S3_ENDPOINT',
  'TEST_S3_BUCKET',
  'TEST_S3_ACCESS_KEY',
  'TEST_S3_SECRET',
  'TEST_S3_REGION',
] as const;

export type S3TestGate =
  { state: 'run'; config: S3Config } | { state: 'skip' } | { state: 'fail'; message: string };

/**
 * `run` with the bucket's settings when all five `TEST_S3_*` are set (the endpoint without its
 * trailing slashes); `skip` when any is unset or empty; `fail` instead of `skip` when
 * `TEST_S3_REQUIRED` is exactly `true`, naming the first missing variable and never a value.
 */
export function s3TestGate(env: Readonly<Record<string, string | undefined>>): S3TestGate {
  const value = (name: (typeof S3_TEST_VARS)[number]) => env[name] ?? '';
  const missing = S3_TEST_VARS.find((name) => value(name) === '');
  if (missing !== undefined) {
    return env.TEST_S3_REQUIRED === 'true'
      ? {
          state: 'fail',
          message: `${missing} is not set; TEST_S3_REQUIRED=true needs the S3 tests to run`,
        }
      : { state: 'skip' };
  }
  return {
    state: 'run',
    config: {
      endpoint: value('TEST_S3_ENDPOINT').replace(/\/+$/, ''),
      bucket: value('TEST_S3_BUCKET'),
      accessKeyId: value('TEST_S3_ACCESS_KEY'),
      secretAccessKey: value('TEST_S3_SECRET'),
      region: value('TEST_S3_REGION'),
    },
  };
}
